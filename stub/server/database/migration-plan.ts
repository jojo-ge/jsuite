import crypto from 'node:crypto'

/**
 * A migration file, turned into the statements the runner will send and the
 * transaction mode it will send them in.
 */
export interface MigrationPlan {
  /** Journal tag, e.g. `0000_initial_notes`. */
  tag: string
  /** sha256 of the raw file text — the value recorded in the bookkeeping table. */
  hash: string
  /** The journal's `when`, which is what decides whether this file is pending. */
  folderMillis: number
  /** False when the file opts out with `-- migrate:no-transaction`. */
  transactional: boolean
  statements: string[]
}

/** drizzle-kit writes this between statements; it is not SQL. */
export const STATEMENT_BREAKPOINT = '--> statement-breakpoint'

/**
 * Opt a file out of the enclosing transaction. Must be on a line of its own;
 * it is a comment, so Postgres would ignore it even if a chunk still carried it.
 */
export const NO_TRANSACTION_DIRECTIVE = /^[ \t]*--[ \t]*migrate:no-transaction[ \t]*$/m

/**
 * Split one migration file into its statements and read its transaction mode.
 *
 * **The default is one transaction per file.** Every statement in the file
 * commits together, and every lock it took is released the moment the file
 * ends. That is the whole point: drizzle's own migrator wraps *all* pending
 * files in a single transaction, so an ACCESS EXCLUSIVE taken by the first
 * migration is still held while the last one runs — every live instance
 * queues behind it for the length of the entire job.
 *
 * A file whose text contains the line
 *
 * ```sql
 * -- migrate:no-transaction
 * ```
 *
 * runs its statements one at a time, with autocommit. Two reasons to reach
 * for it:
 *
 * - `CREATE INDEX CONCURRENTLY` and `DROP INDEX CONCURRENTLY` are rejected by
 *   Postgres inside a transaction block.
 * - Staged heavy work: `ADD COLUMN`, then a full-table backfill, then the
 *   constraint. In one transaction the backfill runs under the ACCESS
 *   EXCLUSIVE the `ADD COLUMN` took, which locks readers out too; committed
 *   between statements it runs under a plain ROW EXCLUSIVE.
 *
 * The cost is that a failure part-way through leaves the file partly applied
 * and unrecorded, so the next run starts it again from the top. **Every
 * statement in a no-transaction migration must therefore be idempotent** —
 * `IF EXISTS` / `IF NOT EXISTS`, a `DROP CONSTRAINT IF EXISTS` before each
 * `ADD CONSTRAINT`, a backfill with a `WHERE … IS NULL` guard.
 *
 * The hash is sha256 of the raw file text, exactly as drizzle computes it, so
 * the bookkeeping table this runner writes stays readable by drizzle's own.
 */
export function planMigration(file: { tag: string, folderMillis: number, sql: string }): MigrationPlan {
  return {
    tag: file.tag,
    hash: crypto.createHash('sha256').update(file.sql).digest('hex'),
    folderMillis: file.folderMillis,
    transactional: !NO_TRANSACTION_DIRECTIVE.test(file.sql),
    statements: file.sql
      .split(STATEMENT_BREAKPOINT)
      .map(statement => statement.trim())
      .filter(statement => statement.length > 0),
  }
}
