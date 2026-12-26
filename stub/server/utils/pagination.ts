import type { SQL } from 'drizzle-orm'
import type { AnyPgTable, PgSelect } from 'drizzle-orm/pg-core'
import type { Db } from '../database'
import type { PaginatedResponse, PaginationInput, PaginationMeta } from '../types/pagination'
import { count } from 'drizzle-orm'

/**
 * Apply offset-based pagination to any Drizzle `select()` query.
 *
 * Returns `{ data, meta }` where `meta` includes total count, page info, etc.
 *
 * The `table` param is the schema table used for the count query.
 * Pass the same `where` clause you applied to `query` so the total
 * reflects the filtered set, not the entire table.
 *
 * @example
 * // In a service method:
 * async list(db: Db, input: PaginationInput) {
 *   const query = db.select().from(schema.thing).$dynamic();
 *   return paginate(db, query, schema.thing, input);
 * }
 *
 * @example
 * // With filters:
 * async listByOwner(db: Db, ownerId: string, input: PaginationInput) {
 *   const where = eq(schema.thing.ownerId, ownerId);
 *   const query = db.select().from(schema.thing).where(where).$dynamic();
 *   return paginate(db, query, schema.thing, input, where);
 * }
 */
export async function paginate<T extends PgSelect>(
  db: Db,
  query: T,
  table: AnyPgTable,
  { page, limit }: PaginationInput,
  where?: SQL,
): Promise<PaginatedResponse<Awaited<T>[number]>> {
  const offset = (page - 1) * limit

  const [dataResult, countResult] = await Promise.all([
    query.limit(limit).offset(offset),
    db.select({ total: count() }).from(table).where(where),
  ])

  const total = countResult[0]?.total ?? 0

  return { data: dataResult as Awaited<T>[number][], meta: paginationMeta(total, { page, limit }) }
}

/**
 * Build the pagination `meta` block from a total the caller counted itself.
 *
 * {@link paginate} counts with a single-table `count()`, which cannot express a
 * total that depends on joins (rows filtered by a column of another table). Such a service runs its own count query and
 * assembles the response with this helper, so every paginated endpoint still
 * returns one identically-shaped `meta`.
 */
export function paginationMeta(total: number, { page, limit }: PaginationInput): PaginationMeta {
  const totalPages = Math.ceil(total / limit)

  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  }
}
