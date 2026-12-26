/* eslint-disable no-console */

import type pg from 'pg'
import type { MigrationPlan } from './migration-plan'
import fs from 'node:fs'
import path from 'node:path'
import { planMigration } from './migration-plan'
import { createPgPool } from './pool'

const DEFAULT_MIGRATIONS_FOLDER = './server/database/migrations'

/**
 * Bookkeeping location and shape are drizzle's, unchanged: this runner reads
 * and writes the same `drizzle.__drizzle_migrations` rows `drizzle-kit`'s
 * migrator does, so the migrations already applied in production are still
 * recognised as applied and nothing re-runs.
 */
const DEFAULT_MIGRATIONS_SCHEMA = 'drizzle'
const DEFAULT_MIGRATIONS_TABLE = '__drizzle_migrations'

/**
 * Session-level advisory lock held for the length of the run — an arbitrary
 * constant, unique to this app's migrate job.
 *
 * drizzle's migrator needed no lock: one transaction meant two concurrent jobs
 * serialised on the table locks and the loser's work rolled back. Per-migration
 * commits remove that accident, so a redeployed-while-running job could
 * otherwise interleave with the first and apply the same file twice.
 */
const MIGRATION_ADVISORY_LOCK_KEY = 6_193_047_326_014

/**
 * How long any one statement may wait for a lock before Postgres aborts it
 * with `55P03 lock_not_available`.
 *
 * Without this the migrate job waits forever, and an unbounded wait is not
 * "the deploy is slow" — a blocked `ACCESS EXCLUSIVE` request sits at the
 * HEAD of the table's lock queue, so every ordinary reader that arrives
 * behind it queues too. One long-running app transaction on a table the
 * migration alters therefore takes that table offline for readers for as
 * long as the holder runs, and one file can take several consecutive
 * `ACCESS EXCLUSIVE` locks on one table.
 *
 * With it, the migration is the thing that dies: the statement aborts, the
 * queue behind it drains immediately, and the migrate job fails — which,
 * run before a deploy, cancels it and leaves the revision that was already
 * serving. That is the recoverable direction, and re-running the job resumes
 * at the file that failed (see `applyMigration`).
 *
 * The bound is **per lock acquisition**, not per job: a file that waits on
 * several locks can spend a multiple of this. Lower it for a deploy into
 * heavy write traffic; the cost of a lower value is a cancelled deploy that
 * has to be retried.
 */
const DEFAULT_LOCK_TIMEOUT_MS = 5_000

export interface MigrateOptions {
  migrationsFolder?: string
  migrationsSchema?: string
  migrationsTable?: string
  advisoryLockKey?: number
  /** Per-statement lock wait, in milliseconds. See `DEFAULT_LOCK_TIMEOUT_MS`. */
  lockTimeoutMs?: number
  log?: (message: string) => void
}

interface JournalEntry {
  tag: string
  when: number
}

/** Postgres identifiers are interpolated, so refuse anything that needs escaping. */
const SAFE_IDENTIFIER = /^[a-z_][\w$]*$/i

function quoteIdentifier(name: string): string {
  if (!SAFE_IDENTIFIER.test(name))
    throw new Error(`Unsafe SQL identifier: ${name}`)
  return `"${name}"`
}

/**
 * Read the journal and every file it names, in journal order.
 *
 * Deliberately not drizzle's `readMigrationFiles`: that one drops the tag, and
 * the tag is what a job log needs to say which migration is running and which
 * one failed.
 */
export function readMigrationPlans(migrationsFolder: string): MigrationPlan[] {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json')
  if (!fs.existsSync(journalPath))
    throw new Error(`Can't find ${journalPath}`)

  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] }

  return journal.entries.map((entry) => {
    const sqlPath = path.join(migrationsFolder, `${entry.tag}.sql`)
    if (!fs.existsSync(sqlPath))
      throw new Error(`Journal names ${entry.tag} but ${sqlPath} does not exist`)
    return planMigration({
      tag: entry.tag,
      folderMillis: entry.when,
      sql: fs.readFileSync(sqlPath, 'utf8'),
    })
  })
}

async function ensureBookkeeping(client: pg.PoolClient, schema: string, table: string): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(schema)}`)
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${quoteIdentifier(schema)}.${quoteIdentifier(table)} (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `)
}

/**
 * The high-water mark, drizzle's rule: a file is pending when its journal
 * `when` is greater than the newest `created_at` on record. `-1` when nothing
 * has been applied, so every file is pending.
 */
async function appliedThrough(client: pg.PoolClient, schema: string, table: string): Promise<number> {
  const { rows } = await client.query<{ created_at: string | null }>(
    `SELECT max(created_at) AS created_at FROM ${quoteIdentifier(schema)}.${quoteIdentifier(table)}`,
  )
  const newest = rows[0]?.created_at
  return newest === null || newest === undefined ? -1 : Number(newest)
}

/**
 * `55P03` is the one migration failure whose SQL is fine. A job log that says
 * only "failed at statement 3" sends the reader hunting for a syntax error
 * that isn't there, so name the cause and the remedy.
 */
function lockTimeoutHint(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null ? (cause as { code?: unknown }).code : undefined
  if (code !== '55P03')
    return ''
  return ' — timed out waiting for a lock (55P03). Another transaction held a conflicting lock on the table; nothing is wrong with the SQL. Re-run the deploy.'
}

async function applyMigration(
  client: pg.PoolClient,
  plan: MigrationPlan,
  schema: string,
  table: string,
): Promise<void> {
  const record = `INSERT INTO ${quoteIdentifier(schema)}.${quoteIdentifier(table)} ("hash", "created_at") VALUES ($1, $2)`

  const run = async () => {
    for (const [index, statement] of plan.statements.entries()) {
      try {
        await client.query(statement)
      }
      catch (cause) {
        throw new Error(
          `Migration ${plan.tag} failed at statement ${index + 1} of ${plan.statements.length}${lockTimeoutHint(cause)}`,
          { cause },
        )
      }
    }
    await client.query(record, [plan.hash, plan.folderMillis])
  }

  if (!plan.transactional) {
    // Autocommit. Each statement lands on its own, which is what
    // CONCURRENTLY needs and what keeps a backfill out from under the DDL
    // lock — and what makes every statement's idempotence load-bearing.
    await run()
    return
  }

  await client.query('BEGIN')
  try {
    await run()
    await client.query('COMMIT')
  }
  catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

/**
 * Apply every pending migration, **one transaction per migration file**.
 *
 * Returns the plans it applied, newest last. See `migration-plan.ts` for what
 * one transaction per file buys and how a file opts out of it.
 */
export async function migrateDatabase(pool: pg.Pool, options: MigrateOptions = {}): Promise<MigrationPlan[]> {
  const schema = options.migrationsSchema ?? DEFAULT_MIGRATIONS_SCHEMA
  const table = options.migrationsTable ?? DEFAULT_MIGRATIONS_TABLE
  const lockKey = options.advisoryLockKey ?? MIGRATION_ADVISORY_LOCK_KEY
  const lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const log = options.log ?? console.log

  // `SET` takes no bind parameters, so the value is interpolated and has to be
  // proven safe here rather than by the driver.
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0)
    throw new Error(`lockTimeoutMs must be a positive whole number of milliseconds, got ${lockTimeoutMs}`)

  const plans = readMigrationPlans(options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER)

  const client = await pool.connect()
  let stillLocked = true
  try {
    // Deliberately BEFORE the lock_timeout is set. This lock is what serialises
    // a redeployed-while-running job against the one already going; the second
    // job should queue behind the first, not abort. It blocks nothing but
    // another migrate job, so waiting on it costs no reader anything.
    await client.query('SELECT pg_advisory_lock($1)', [lockKey])
    try {
      // Session level, so it also covers a `-- migrate:no-transaction` file,
      // whose statements run outside any transaction of ours.
      await client.query(`SET lock_timeout = ${lockTimeoutMs}`)
      log(`lock_timeout = ${lockTimeoutMs}ms.`)

      await ensureBookkeeping(client, schema, table)
      const highWaterMark = await appliedThrough(client, schema, table)
      const pending = plans.filter(plan => plan.folderMillis > highWaterMark)

      if (pending.length === 0) {
        log('No pending migrations.')
        return []
      }

      log(`${pending.length} pending migration(s).`)
      for (const plan of pending) {
        const startedAt = Date.now()
        await applyMigration(client, plan, schema, table)
        const seconds = ((Date.now() - startedAt) / 1000).toFixed(2)
        const mode = plan.transactional ? 'one transaction' : 'no transaction'
        log(`  ${plan.tag} — ${plan.statements.length} statement(s), ${mode}, ${seconds}s`)
      }
      return pending
    }
    finally {
      // The client goes back to the pool, and `lock_timeout` is a session
      // setting: left standing it would silently apply to whatever the caller
      // runs on that connection next.
      await client.query('RESET lock_timeout').catch(() => {})

      // Swallow: a failed unlock must not replace the migration error that
      // caused it. `stillLocked` carries the outcome to the release below.
      stillLocked = await client
        .query('SELECT pg_advisory_unlock($1)', [lockKey])
        .then(() => false, () => true)
    }
  }
  finally {
    // A session-level advisory lock lives on the connection, so a connection
    // that still holds one must not go back into the pool.
    client.release(stillLocked)
  }
}

export async function runMigrations(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (!url)
    throw new Error('DATABASE_URL is not set')

  const pool = createPgPool(url)

  try {
    console.log('Running migrations...')
    const applied = await migrateDatabase(pool)
    console.log(`Migrations complete (${applied.length} applied).`)
  }
  finally {
    await pool.end()
  }
}
