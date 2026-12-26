import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'
import { stackContext } from './bin/lib/docker.js'
import { hostE2eDatabase } from './bin/lib/e2e.js'
import { E2E_BUILD_DIR, E2E_BUILD_DIR_ENV } from './shared/e2e-build-dir'

// The dev server's port, which `bin/test-e2e` picks free for every run. There
// is no default: Playwright reuses whatever already answers on the port —
// another app's dev server among them — so a fixed one would drive the wrong
// app. Run the suite with `./stubapp test-e2e`, or set PW_PORT yourself.
if (!process.env.PW_PORT)
  throw new Error('PW_PORT is unset: run the suite with `./stubapp test-e2e`, which picks a free port for the dev server, or set PW_PORT to one.')
const PORT = Number(process.env.PW_PORT)
const BASE_URL = `http://localhost:${PORT}`

// E2E runs on the host; its database is the E2E one in the checkout's stack's
// test database server, on the block's dbTest port: the stack is this
// checkout's StackContext (bin/lib/docker.ts), which alone says which
// environment it is, and bin/lib/e2e.ts names the database in it.
// `bin/test-e2e` makes that database and hands its URL over as PW_DATABASE_URL.
const TEST_DB_URL = process.env.PW_DATABASE_URL
  ?? hostE2eDatabase(stackContext(fileURLToPath(new URL('.', import.meta.url)))).url

// On the host, let Playwright use its own bundled browser. Only pin an
// executable when one is provided (a system Chromium in CI, say).
const launchOptions = process.env.PW_CHROMIUM_PATH
  ? { executablePath: process.env.PW_CHROMIUM_PATH }
  : {}

// The specs' fixtures (test/playwright/fixtures.ts) seed through the backend
// suite's factories, which reach the database `DATABASE_URL_TEST` names, and
// global setup pushes the schema there. It is set whatever the shell holds: a
// shell that exported `.env` names the backend suite's database, and the dev
// server below never reads that one. PW_DATABASE_URL is the caller's override.
process.env.DATABASE_URL_TEST = TEST_DB_URL

export default defineConfig({
  testDir: 'test/playwright',
  globalSetup: './test/playwright/global-setup.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // For a filtered run. A judged run of every test passes `--retries=0`: the
  // judge is its only second look (bin/lib/e2e-rerun.ts).
  retries: process.env.CI ? 2 : 0,
  // One worker: every spec empties the one E2E database before it starts.
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',

  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  // Chromium only. An app adds another engine — and its browser to
  // `test:e2e:install` — when it has a spec that needs one
  // (bin/lib/__tests__/e2e-browsers.test.ts holds the two together).
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions,
      },
    },
  ],

  webServer: {
    command: `pnpm dev --port ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      NUXT_DATABASE_URL: TEST_DB_URL,
      DATABASE_URL: TEST_DB_URL,
      DATABASE_URL_TEST: TEST_DB_URL,
      // A build directory of its own, so this server never rewrites the
      // `.nuxt/` that other suites read: shared/e2e-build-dir.ts.
      [E2E_BUILD_DIR_ENV]: E2E_BUILD_DIR,
    },
  },
})
