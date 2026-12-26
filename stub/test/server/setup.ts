import type { Db } from '../../server/database'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from '../../server/database/schema'
import 'dotenv/config'

let pool: pg.Pool | null = null
let db: Db | null = null

/** The test database's handle, for the factories and for a spec's own reads. */
export function getTestDb() {
  if (!db)
    throw new Error('Test database not initialized; call setupTestDb() first')
  return db
}

/**
 * Where the test database is, for a spec that builds a pool of its own: the
 * checkout's `DATABASE_URL_TEST`, which `./stubapp env` writes from the port
 * block. There is no default, so a spec never reaches a database by guess.
 */
export function testDatabaseUrl(): string {
  const url = process.env.DATABASE_URL_TEST
  if (!url)
    throw new Error('DATABASE_URL_TEST is not set: `./stubapp test-be` sets it for the container; from a shell, run `./stubapp env`, which writes it into .env')
  return url
}

export async function setupTestDb() {
  pool = new pg.Pool({ connectionString: testDatabaseUrl() })
  db = drizzle(pool, { schema })
}

export async function teardownTestDb() {
  await pool?.end()
  pool = null
  db = null
}

/**
 * The tables a clean starts from. A clean also empties every table with a
 * foreign-key path to one of them, which is what `TRUNCATE … CASCADE` reaches.
 * A new table goes here, or references one that is here.
 */
const CLEAN_ROOT_TABLES = [
  'note',
] as const

/**
 * Empty the backend test database before a spec. Run before every backend test
 * (`global-setup.ts`), so no spec sees another's rows: each makes its own,
 * through the factories.
 *
 * It deletes rather than truncates: a `TRUNCATE … CASCADE` costs tens of
 * milliseconds even on empty tables, a `DELETE` about one, and a clean runs
 * before every test. The foreign-key checks are off for the transaction
 * (`session_replication_role = replica`, which the superuser test role may
 * set), so the order of the deletes does not matter. The table set comes from
 * the catalogue on every clean, so a table a spec created since the last clean
 * is in it.
 *
 * Nothing else may write while it runs: with the checks off, a row written
 * beside the clean can survive as an orphan. The backend suite runs one spec
 * file at a time (vitest.config.ts), so nothing does.
 */
export async function cleanDb() {
  const d = getTestDb()
  await d.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`)
    const tables = await reachFromRoots(tx)
    if (tables.length)
      await tx.execute(sql.raw(tables.map(t => `DELETE FROM ${t};`).join('\n')))
  })
}

/** How long {@link truncateDb} tries for its locks, by default, before it gives up. */
const TRUNCATE_LOCK_DEADLINE_MS = 15_000
/** The pause between two of {@link truncateDb}'s tries for its locks. */
const TRUNCATE_LOCK_RETRY_MS = 20

/**
 * The clean for a database other sessions are writing to: one
 * `TRUNCATE … CASCADE` over the same root tables as {@link cleanDb}. It takes
 * an exclusive lock on every table it empties, so it waits for a request in
 * flight and no row written beside it survives. The Playwright fixture runs it
 * before every spec, while the E2E dev server holds connections.
 *
 * It takes all its locks, or none. A bare `TRUNCATE` locks its tables one at a
 * time and waits at each one held, keeping the ones it has; a request still in
 * flight from the previous spec that locks the same tables in another order
 * then holds what the clean waits for while waiting for what the clean holds,
 * and Postgres kills one side with `deadlock detected`. Here one
 * `LOCK TABLE … NOWAIT` asks for every table in one transaction. When a reader
 * holds one, the lock fails at once, the transaction rolls back and lets go of
 * the rest, and the clean tries again a moment later. It never waits while it
 * holds a lock, so it cannot be one side of a deadlock. A reader that keeps a
 * lock past `lockDeadlineMs` fails the clean with the lock error.
 */
export async function truncateDb({ lockDeadlineMs = TRUNCATE_LOCK_DEADLINE_MS } = {}) {
  const d = getTestDb()
  const deadline = Date.now() + lockDeadlineMs
  for (;;) {
    try {
      await d.transaction(async (tx) => {
        const tables = await reachFromRoots(tx)
        if (!tables.length)
          return
        await tx.execute(sql.raw(`LOCK TABLE ${tables.join(', ')} IN ACCESS EXCLUSIVE MODE NOWAIT`))
        await tx.execute(sql.raw(`TRUNCATE TABLE ${tables.join(', ')} CASCADE`))
      })
      return
    }
    catch (error) {
      if (!isLockNotAvailable(error) || Date.now() >= deadline)
        throw error
      await new Promise(resolve => setTimeout(resolve, TRUNCATE_LOCK_RETRY_MS))
    }
  }
}

/** Postgres' `lock_not_available` (55P03), which `NOWAIT` raises; drizzle wraps it in `cause`. */
export function isLockNotAvailable(error: unknown) {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code
  return code(error) === '55P03' || code((error as { cause?: unknown } | null)?.cause) === '55P03'
}

/**
 * The root tables and every table with a foreign-key path to one of them,
 * read from the catalogue. `regclass::text` quotes a name that needs it.
 */
async function reachFromRoots(tx: Pick<Db, 'execute'>) {
  const { rows } = await tx.execute<{ t: string }>(sql`
    WITH RECURSIVE reach AS (
      SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND c.relname = ANY(${sql.param([...CLEAN_ROOT_TABLES])}::text[])
      UNION
      SELECT k.conrelid FROM pg_constraint k JOIN reach r ON k.confrelid = r.oid
       WHERE k.contype = 'f'
    )
    SELECT oid::regclass::text AS t FROM reach`)
  return rows.map(({ t }) => t)
}
