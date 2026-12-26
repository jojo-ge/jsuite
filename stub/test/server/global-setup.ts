import { afterAll, beforeAll, beforeEach } from 'vitest'
import { installRuntimeConfigStub, resetRuntimeConfig } from './runtime-config'
import { cleanDb, setupTestDb, teardownTestDb } from './setup'

// Nitro auto-imports don't exist in the plain-node server test environment, so
// the ones server modules call at import or run time are installed as globals.
//
// `useRuntimeConfig` is called by `useDrizzle` (server/database/index.ts);
// tests that need to *drive* it use `stubRuntimeConfig` from ./runtime-config.
installRuntimeConfigStub()

beforeAll(async () => {
  await setupTestDb()
})

afterAll(async () => {
  await teardownTestDb()
})

// Every test starts from an empty database, so no spec reads another's rows.
beforeEach(async () => {
  resetRuntimeConfig()
  await cleanDb()
})
