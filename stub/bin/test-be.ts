#!/usr/bin/env -S pnpm exec tsx
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { activeStack } from './lib/docker.js'
import { acquireSuiteLock } from './lib/host-lock.js'
import { formatElapsed, HUNG_EXIT, runWatchedInApp, suiteIdleMs } from './lib/hung-suite.js'
import { assertInstallMatchesLockfile } from './lib/install-freshness.js'
import { containerTestDatabaseUrl } from './lib/stack.js'
import { banner, fail, info, success } from './lib/ui.js'
import { isFilteredRun } from './lib/vitest-args.js'
import { runVitestSuite, watchedVitest } from './lib/vitest-rerun.js'

banner('Backend Tests')

const ctx = activeStack()

// The test database is `DATABASE_URL_TEST`: the shell's, else the checkout's
// `.env`, so no shell has to export it. The specs run in the `app` container, so
// a URL on the stack's published port goes in as `db-test:5432`, and one the
// container cannot reach is refused (bin/lib/stack.ts).
const envFile = path.join(ctx.projectDir, '.env')
let TEST_DB_URL: string
let idleMs: number
try {
  TEST_DB_URL = containerTestDatabaseUrl(ctx.app, ctx.environment, process.env, fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '')
  idleMs = suiteIdleMs(process.env)
}
catch (err) {
  fail((err as Error).message)
  process.exit(2)
}

// Stops on a stale container install. Why, and where the call goes: its JSDoc.
assertInstallMatchesLockfile()

// Extra arguments go to vitest: `test-be test/server/services/note.service.test.ts`
// or `-t "creates a note"`. A narrowed run is cheap and never queues; the bare run is
// the full suite, and the machine runs one of the app's full suites at a time
// (bin/lib/host-lock.ts): the machine's lock, then the slot's.
const extra = process.argv.slice(2)
const filtered = isFilteredRun(extra)
if (filtered)
  info('Filtered run: no lock taken.')
else
  await acquireSuiteLock(ctx, 'bin/test-be')

// Every container step runs under the idle watchdog: one that prints nothing for
// the idle limit is stopped and named, and the run exits 124 (bin/lib/hung-suite.ts).
// The worker cap is the `server` project's own: one file at a time, since every
// spec file shares the one test database (vitest.config.ts).
async function inApp(cmd: string, args: string[], env: Record<string, string> = {}): Promise<void> {
  const code = await runWatchedInApp(ctx, cmd, args, { suite: 'be', kind: 'vitest', idleMs, env })
  if (code === HUNG_EXIT)
    process.exit(HUNG_EXIT)
  if (code !== 0) {
    fail(`Exited with code ${code}`)
    process.exit(code)
  }
}

info(`Resetting the test database schema. A step that prints nothing for ${formatElapsed(idleMs)} is stopped.`)
await inApp('node', [
  '-e',
  `const{Pool}=require('pg');new Pool({connectionString:process.env.DATABASE_URL_TEST}).query('DROP SCHEMA public CASCADE; CREATE SCHEMA public').then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)})`,
], { DATABASE_URL_TEST: TEST_DB_URL })

// `--force`: the step has no TTY to answer a prompt on, and the schema is empty.
await inApp('pnpm', ['exec', 'drizzle-kit', 'push', '--force'], { DATABASE_URL: TEST_DB_URL })

// A full run judges its own failures (bin/lib/vitest-rerun.ts): the spec files that
// failed rerun once, one at a time, and only a file that failed alone fails the run.
// A narrowed run runs once, as given.
const code = await runVitestSuite({
  label: 'be',
  vitestArgs: ['--project', 'server', ...extra],
  filtered,
  projectDir: ctx.projectDir,
  run: watchedVitest(ctx, { suite: 'be', idleMs, env: { DATABASE_URL_TEST: TEST_DB_URL } }),
})
if (code === HUNG_EXIT)
  process.exit(HUNG_EXIT)
if (code !== 0) {
  fail(`Exited with code ${code}`)
  process.exit(code)
}

success('All backend tests passed!')
