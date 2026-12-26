import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import type { Suite } from './verification-sweep.js'
import process from 'node:process'
import { composePrefix } from './docker.js'
import { assertInstallMatchesLockfile } from './install-freshness.js'
import { runDocker } from './stack.js'
import { fail, info } from './ui.js'

/**
 * The order of `verification-sweep`: the app container's check and its install
 * probe, then the suite locks, then the suites. A stale install exits 2 before
 * the sweep queues for the locks, so it never waits its turn only to test the
 * old dependencies.
 *
 * The sweep hands its lock and its suite loop in, so the suites run only
 * through here, and the spec drives the order over a stubbed docker.
 */
export interface SweepSteps<T> {
  /** Takes the machine's and the slot's suite locks. */
  acquireLock: () => Promise<unknown>
  /** Runs every selected suite. */
  runSuites: () => Promise<T>
  /** How the checks reach docker; a stub in the specs. */
  run?: DockerRun
}

export async function runPreflightedSweep<T>(ctx: StackContext, suites: readonly Suite[], steps: SweepSteps<T>): Promise<T> {
  sweepPreflight(ctx, suites, steps.run)
  await steps.acquireLock()
  return steps.runSuites()
}

/**
 * Exit 2 unless the stack can run the container suites: its `app` container
 * is up and its install matches the lockfile. An e2e-only sweep runs on the
 * host and checks nothing here.
 */
export function sweepPreflight(ctx: StackContext, suites: readonly Suite[], run: DockerRun = runDocker): void {
  if (!suites.some(s => s.name !== 'e2e'))
    return
  // Without `app`, every container suite fails with the same docker error, so ask once rather than report it four times.
  const ps = run([...composePrefix(ctx), 'ps', '--status', 'running', '--services'], ctx.projectDir)
  const running = new Set(ps.stdout.split('\n').map(s => s.trim()).filter(Boolean))
  if (ps.status !== 0 || !running.has('app')) {
    fail('The main stack\'s app container is not running, and every suite but e2e execs into it.')
    info(`Start it with \`./${ctx.app.name} up\`.`)
    process.exit(2)
  }
  // Stale install → exit 2 before the lock; the reason is at assertInstallMatchesLockfile.
  assertInstallMatchesLockfile({ ctx, trailer: 'No suite ran.', run })
}
