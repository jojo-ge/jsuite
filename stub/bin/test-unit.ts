#!/usr/bin/env -S pnpm exec tsx
import process from 'node:process'
import { runInApp } from './lib/docker.js'
import { assertInstallMatchesLockfile } from './lib/install-freshness.js'
import { banner, success } from './lib/ui.js'
import { UNIT_WORKERS, workerEnv } from './lib/vitest-workers.js'

banner('Unit Tests')
// Stops on a stale container install. Why, and where the call goes: its JSDoc.
assertInstallMatchesLockfile()

// The `unit` project covers plain-node specs: test/unit/* and bin/**/__tests__/*.
// No database, no Nuxt environment — safe to run before anything else, and it
// takes no lock in any form: it finishes in seconds. Since nothing queues it,
// it runs on `UNIT_WORKERS` workers (bin/lib/vitest-workers.ts). Extra arguments
// go to vitest (a spec path, `-t`).
runInApp('pnpm', ['exec', 'vitest', 'run', '--project', 'unit', ...process.argv.slice(2)], { env: workerEnv(UNIT_WORKERS) })

console.log()
success('All unit tests passed!')
