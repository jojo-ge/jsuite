#!/usr/bin/env -S pnpm exec tsx
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { loadCheckGuards, runCheckGuards } from './lib/guard-registry.js'
import { encodeIgnoredPaths, IGNORED_PATHS_ENV, listIgnoredPaths } from './lib/ignored-diagnostics.js'
import { hostGit, lintRewriteMessage, runLintStep, snapshotDirtyFiles } from './lib/lint-rewrites.js'
import { listTrackedFiles } from './lib/tracked-files.js'
import { activeStack, runInApp } from './lib/docker.js'
import { acquireHostLock } from './lib/host-lock.js'
import { assertInstallMatchesLockfile } from './lib/install-freshness.js'
import { typecheckEnv } from './lib/typecheck.js'
import { banner, fail, info, step, success } from './lib/ui.js'

// This checkout, not the main one: run from a worktree, the guards must judge
// the branch under test. `bin/` sits directly under the repo root.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// The order is guards, install probe, lock, container steps. Each step that
// can stop the run comes after every step that needs less to run: the guards
// need neither the container nor the lock, so their verdicts print even when
// the stack is down or its install is stale. bin/lib/__tests__/check-order.test.ts
// pins it.

banner('Guards')
// Plain node and `git ls-files`: no container and no lock, so these run first and
// fail before any container spins up. Every guard registers itself: bin/lib/guard-registry.ts
// finds each `*-guard.ts` and `*-register.ts` module and runs its `checkGuard`.
// Each guard's file header says what it refuses and why.
step('Checking the guards in bin/lib...')
try {
  const guards = await loadCheckGuards(fileURLToPath(new URL('./lib/', import.meta.url)))
  const { notes, failures } = runCheckGuards(guards, { repoRoot, tracked: listTrackedFiles(repoRoot) })
  for (const note of notes)
    info(`  ${note}`)
  if (failures.length > 0) {
    console.log()
    fail(failures.map(({ name, message }) => `[${name}] ${message}`).join('\n\n'))
    process.exit(1)
  }
}
catch (err) {
  console.log()
  fail(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
success('Guards passed!')

// The first container step. Stops on a stale container install. Why, and
// where the call goes: its JSDoc.
assertInstallMatchesLockfile()

// The container steps below hold the slot's verify lock, and a slot runs one of those at a time:
// bin/lib/host-lock.ts queues this behind any other check of the slot. The slot's lock only,
// never the machine's: lint and typecheck keep about one core busy, while the machine's lock
// is for whole test suites. Which slot is the stack's environment (bin/lib/docker.ts).
await acquireHostLock(activeStack(), 'bin/check')

banner('Lint & Typecheck')
// eslint --fix with a content cache in the container's node_modules, keyed by the
// lockfile's hash: bin/lib/eslint-run.ts. A fix that rewrites a file fails the
// check and names it, so no rewrite rides behind a green gate:
// bin/lib/lint-rewrites.ts.
const git = hostGit(repoRoot)
const lint = runLintStep(
  () => snapshotDirtyFiles(repoRoot, git),
  () => runInApp('pnpm', ['exec', 'tsx', 'bin/lib/eslint-run.ts'], { noexit: true }),
)
if (lint.rewritten.length > 0)
  fail(lintRewriteMessage(lint.rewritten))
if (lint.status !== 0)
  process.exit(lint.status)
// The Nuxt pass covers app/, server/, layers/ and test/nuxt/ only. The second
// pass reaches the rest of test/ and bin/ — see tsconfig.test.json — and the
// third the Playwright specs and their config, with the `dom` lib
// (tsconfig.e2e.json).
// The Nuxt pass is `nuxi typecheck` rebuilt in bin/lib/nuxt-typecheck.ts:
// nuxi itself exits 0 when vue-tsc dies of a heap OOM, which passes the gate
// unchecked. Every pass runs with the raised heap of typecheckEnv().
// It drops diagnostics in files git ignores, which only the host can list:
// the container of a sandbox or a slot has no git directory.
const typecheck = { env: typecheckEnv() }
const ignored = encodeIgnoredPaths(listIgnoredPaths(git))
runInApp('pnpm', ['exec', 'tsx', 'bin/lib/nuxt-typecheck.ts'], { env: { ...typecheck.env, [IGNORED_PATHS_ENV]: ignored } })
runInApp('pnpm', ['exec', 'vue-tsc', '--noEmit', '-p', 'tsconfig.test.json'], typecheck)
runInApp('pnpm', ['exec', 'vue-tsc', '--noEmit', '-p', 'tsconfig.e2e.json'], typecheck)
console.log()
success('Lint and typecheck passed!')
