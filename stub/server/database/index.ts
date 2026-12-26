import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { createPgPool } from './pool'
import * as schema from './schema'

export type Db = NodePgDatabase<typeof schema>

let _pool: pg.Pool | null = null
let _db: Db | null = null

export function usePgPool(): pg.Pool {
  if (_pool)
    return _pool
  const config = useRuntimeConfig()
  _pool = createPgPool(config.databaseUrl as string)
  return _pool
}

export function useDrizzle(): Db {
  if (_db)
    return _db
  _db = drizzle(usePgPool(), { schema })
  return _db
}

export { schema }
