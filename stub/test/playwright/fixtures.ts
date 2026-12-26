import { test as base, expect } from '@playwright/test'
import { createNote } from '../server/factories/note.factory'
import { setupTestDb, teardownTestDb, truncateDb } from '../server/setup'

/**
 * The seeding adapter: every row a spec starts from is made through the
 * backend suite's factories (`test/server/factories/`), writing through the same
 * `getTestDb()` handle the backend suite uses, so the factories stay the one
 * way rows are made. Never through the app's API or its pages: a spec drives
 * the page only for what it is about.
 *
 * Nobody signs in: the app has no accounts. An app that adds them adds a
 * sign-in fixture here, per spec, beside the clean.
 */
export interface Seed {
  note: typeof createNote
}

interface WorkerFixtures {
  /** Opens the test database pool once per worker; closes it at teardown. */
  testDbPool: void
}

interface TestFixtures {
  /** The empty database every spec starts from. */
  cleanDb: void
  /** The seeding adapter, scoped to this spec's clean database. */
  seed: Seed
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  testDbPool: [async ({}, use) => { // eslint-disable-line no-empty-pattern
    await setupTestDb()
    await use()
    await teardownTestDb()
  }, { scope: 'worker', auto: true }],

  // Every spec starts from an empty database, whether it seeds or not. It
  // truncates, where the backend suite's cleanDb deletes, because the dev server
  // still holds connections and a request in flight could leave a row behind a
  // delete (test/server/setup.ts).
  cleanDb: [async ({ testDbPool }, use) => {
    void testDbPool
    await truncateDb()
    await use()
  }, { auto: true }],

  seed: async ({ cleanDb }, use) => {
    void cleanDb // depend on the clean, so nothing is seeded before it
    await use({ note: createNote })
  },
})

export { expect }
