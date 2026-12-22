import type { Db } from '../../server/database'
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
    throw new Error('DATABASE_URL_TEST is not set: run `./stubapp env`, which writes it into .env')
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
