import type { StackContext } from './docker.js'
import pg from 'pg'

/**
 * Where `bin/test-e2e` points the browser suite: a database of its own in the
 * stack's test database server, the one `db-test` publishes on the block's
 * `dbTest` port. Which stack that is — which environment — is the caller's
 * StackContext's (docker.ts), never decided here. Everything but the database
 * work is pure.
 */

/**
 * A database the E2E run points at: the URL of a database in the test server
 * it can connect to as admin (`server`), and its own URL and name.
 */
export interface E2eDatabase {
  server: string
  url: string
  name: string
}

/** What the E2E database's name adds to the backend suite's. */
export const E2E_DB_SUFFIX = '_e2e'

/**
 * Pure. The database the E2E run owns: the backend suite's test database URL,
 * with `E2E_DB_SUFFIX` on the database name. The two suites then run side by
 * side in a sweep: on one database, the backend suite dropped the schema under
 * the E2E dev server, and each suite deleted the other's rows. Both databases
 * are in the stack's one `db-test` server.
 */
export function e2eDatabaseUrl(testDbUrl: string): { url: string, name: string } {
  const url = new URL(testDbUrl)
  const name = `${decodeURIComponent(url.pathname.replace(/^\//, ''))}${E2E_DB_SUFFIX}`
  url.pathname = `/${encodeURIComponent(name)}`
  return { url: url.toString(), name }
}

/**
 * Pure. The stack's test database as a process on the host reaches it — the
 * context's `testDatabaseUrl`, which `checkoutStackContext` works out from app.json
 * for its environment: `localhost` on the block's `dbTest` port, the
 * `<app>_test` user and database, the password `.env` holds — and the E2E
 * database beside it. The browser and the dev server both run on the host, so
 * neither takes the container's `db-test:5432`.
 */
export function hostE2eDatabase(ctx: Pick<StackContext, 'testDatabaseUrl'>): E2eDatabase {
  return { server: ctx.testDatabaseUrl, ...e2eDatabaseUrl(ctx.testDatabaseUrl) }
}

/**
 * Pure. A database named by a URL the caller gave (`PW_DATABASE_URL`), in the
 * shape `hostE2eDatabase` answers: it is its own server, and must exist.
 */
export function givenDatabase(url: string): E2eDatabase {
  return { server: url, url, name: decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) }
}

/**
 * Make the E2E database in the test server when it is not there yet, then
 * empty its schema: the Playwright global setup pushes the schema again, so a
 * run starts from no drift. `CREATE DATABASE` has no IF NOT EXISTS and cannot
 * run in a transaction, so it is asked for only when the catalogue lacks it.
 */
export async function prepareE2eDatabase(own: E2eDatabase): Promise<void> {
  const admin = new pg.Client({ connectionString: own.server })
  await admin.connect()
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [own.name])
    if (!rowCount)
      await admin.query(`CREATE DATABASE "${own.name.replaceAll('"', '""')}"`)
  }
  finally {
    await admin.end()
  }
  const db = new pg.Client({ connectionString: own.url })
  await db.connect()
  try {
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
  }
  finally {
    await db.end()
  }
}
