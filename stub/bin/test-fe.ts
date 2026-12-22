#!/usr/bin/env -S pnpm exec tsx
import process from 'node:process'
import { activeStack } from './lib/docker.js'
import { acquireSuiteLock } from './lib/host-lock.js'
import { formatElapsed, HUNG_EXIT, suiteIdleMs } from './lib/hung-suite.js'
import { assertInstallMatchesLockfile } from './lib/install-freshness.js'
import { banner, fail, info, success } from './lib/ui.js'
import { isFilteredRun } from './lib/vitest-args.js'
import { runVitestSuite, watchedVitest } from './lib/vitest-rerun.js'
import { FILTERED_FE_WORKERS, workerEnv } from './lib/vitest-workers.js'

banner('Frontend Tests')

const ctx = activeStack()

let idleMs: number
try {
  idleMs = suiteIdleMs(process.env)
}
catch (err) {
  fail((err as Error).message)
  process.exit(2)
}

// Stops on a stale container install. Why, and where the call goes: its JSDoc.
assertInstallMatchesLockfile()

// Extra arguments go to vitest (a spec path, `-t`, `--changed`). A narrowed run never
// queues and runs once, as given, on `FILTERED_FE_WORKERS` workers (bin/lib/vitest-workers.ts);
// the bare run is the full suite, one of the app's full suites on the machine at a time
// (bin/lib/host-lock.ts): the machine's lock, then the slot's. It keeps the `nuxt`
// project's own worker count (vitest.config.ts).
const extra = process.argv.slice(2)
const filtered = isFilteredRun(extra)
if (filtered)
  info(`Filtered run: no lock taken, on ${workerEnv(FILTERED_FE_WORKERS).VITEST_MAX_WORKERS} workers.`)
else
  await acquireSuiteLock(ctx, 'bin/test-fe')

// The run goes through the idle watchdog: one that prints nothing for the idle limit is
// stopped and named, and the run exits 124 (bin/lib/hung-suite.ts). A full run judges its
// own failures (bin/lib/vitest-rerun.ts): the spec files that failed rerun once, one at a
// time, and only a file that failed alone fails the run. A narrowed run runs once, as given.
info(`A run that prints nothing for ${formatElapsed(idleMs)} is stopped.`)
const code = await runVitestSuite({
  label: 'fe',
  vitestArgs: ['--project', 'nuxt', ...extra],
  filtered,
  projectDir: ctx.projectDir,
  run: watchedVitest(ctx, { suite: 'fe', idleMs, env: workerEnv(filtered ? FILTERED_FE_WORKERS : null) }),
})
if (code === HUNG_EXIT)
  process.exit(HUNG_EXIT)
if (code !== 0) {
  fail(`Exited with code ${code}`)
  process.exit(code)
}

success('All frontend tests passed!')
