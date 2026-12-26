import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres'
import type { PgTransaction } from 'drizzle-orm/pg-core'
import type { Db } from '../database'
import type * as schema from '../database/schema'

export type Transaction = PgTransaction<
  NodePgQueryResultHKT,
  typeof schema,
  ExtractTablesWithRelations<typeof schema>
>

interface TransactionOptions {
  isolationLevel?: 'read uncommitted' | 'read committed' | 'repeatable read' | 'serializable'
  accessMode?: 'read only' | 'read write'
  deferrable?: boolean
}

/**
 * Run a callback inside a database transaction on `db`, the request's handle
 * from the handler context (ADR-0005).
 * The `tx` object satisfies `Db`, so it can be passed directly
 * into any service that accepts a `Db` parameter.
 *
 * If the callback throws, the transaction is rolled back automatically.
 * If it returns, the transaction is committed.
 */
export async function useTransaction<T>(
  db: Db,
  fn: (tx: Transaction) => Promise<T>,
  opts?: TransactionOptions,
): Promise<T> {
  return db.transaction(fn, opts)
}
