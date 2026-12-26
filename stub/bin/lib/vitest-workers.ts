import process from 'node:process'

/**
 * Worker caps for the vitest runs that take no lock: a filtered `bin/test-fe`, and
 * `bin/test-unit`. Nothing queues them, so several run at once, one per session, and
 * each one's worker count is what bounds the machine's load.
 *
 * Without a cap a filtered frontend run takes the `nuxt` project's half the cores
 * (vitest.config.ts) and a unit run takes vitest's default, all but one. Four sessions
 * side by side then ask for two to four times the cores there are, and every run slows:
 * a unit run measured at 14 s took 45 to 108 s that way.
 *
 * The backend suite needs no cap here: `bin/test-be`, whole or filtered, runs one
 * file at a time, because its specs share one test database (the `server`
 * project's `fileParallelism: false`, vitest.config.ts).
 *
 * The cap reaches vitest as `VITEST_MAX_WORKERS` in the container, which overrides each
 * project's own `maxWorkers` (vitest.config.ts). The same variable set in the host
 * shell wins over the cap: `VITEST_MAX_WORKERS=6 bin/test-unit`.
 */

/** A filtered `bin/test-fe`: every file boots a Nuxt app, about two cores a worker. */
export const FILTERED_FE_WORKERS = 2
/** `bin/test-unit`, whole or filtered: plain node, about one core a worker. */
export const UNIT_WORKERS = 3

/** vitest takes a count or a percentage of the cores. */
const WORKER_COUNT = /^\d+%?$/

/**
 * Pure. The environment to hand the container's vitest: the host's own
 * `VITEST_MAX_WORKERS` when it holds a count, else `cap`, else nothing (`cap` is
 * null for a run that keeps its config's count, the full frontend suite).
 */
export function workerEnv(cap: number | null, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const asked = env.VITEST_MAX_WORKERS?.trim()
  if (asked && WORKER_COUNT.test(asked))
    return { VITEST_MAX_WORKERS: asked }
  return cap === null ? {} : { VITEST_MAX_WORKERS: String(cap) }
}
