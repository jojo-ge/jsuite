/**
 * Which spec files a light sweep runs in the vitest suites: the ones related
 * to the changed files (`verification-sweep --light`).
 *
 * "Related" is vitest's own word and its own answer. A spec is related when
 * it is one of the files, or imports one, directly or through other modules,
 * as vitest's transform sees the imports: Nuxt's auto-imports count, and so
 * does an `import()` of a plain string, which is how a route spec loads the
 * routes it serves (test/server/serve-routes.ts). A file no spec imports
 * relates to none: a migration, a doc, `package.json`, and a setup file vitest
 * loads for a spec. The full gate carries those. A file every spec imports
 * relates every spec: the run is still a filtered one.
 *
 * The answer comes from `related-tests-probe.ts`, run in the `app` container,
 * where vitest and the Nuxt config load. The changed files come from git on
 * the host, where the repository is (changed-files.ts): a container has none.
 */
import type { ChangedFile } from './changed-files.js'
import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import type { SuiteName } from './suite-selection.js'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { appExecArgs, suiteTagVarFor } from './docker.js'
import { killTaggedInApp } from './suite-tag.js'
import { formatElapsed } from './ui.js'

/**
 * The suites a light sweep narrows to their related spec files, each with the
 * vitest project its script runs (`--project` in `bin/test-be` and `bin/test-fe`;
 * `bin/test-unit` runs `unit` from vitest.unit.config.ts).
 */
export const RELATED_PROJECTS = { unit: 'unit', be: 'server', fe: 'nuxt' } as const satisfies Partial<Record<SuiteName, string>>
export type RelatedSuite = keyof typeof RELATED_PROJECTS
export const RELATED_SUITES = Object.keys(RELATED_PROJECTS) as RelatedSuite[]

/** The related spec files of each suite, repo-relative and sorted. */
export type RelatedTests = Record<RelatedSuite, string[]>

/** Where the probe is, from the checkout the container mounts. */
export const RELATED_PROBE = 'bin/lib/related-tests-probe.ts'
/** What starts the probe's one line of output. */
export const RELATED_PREFIX = 'RELATED_TESTS='

/** No spec in any suite: the answer for no changed file, which needs no probe. */
export function noRelatedTests(): RelatedTests {
  return { unit: [], be: [], fe: [] }
}

/**
 * Pure. The paths the probe is asked about: every changed path once, a
 * rename under both of its names. A deleted file's path is kept: it matches no
 * module, and the probe needs no disk read here to drop it.
 */
export function relatedSources(changed: readonly ChangedFile[]): string[] {
  return [...new Set(changed.flatMap(change => typeof change === 'string' ? [change] : [change.from, change.to]))]
}

/**
 * Pure. The probe's stdout as the related spec files of each suite, or `null`
 * when it holds no well-formed `RELATED_TESTS=` line. A vitest project that no
 * suite runs is left out: no script would run its specs.
 */
export function parseRelatedOutput(stdout: string): RelatedTests | null {
  const line = stdout.split('\n').find(l => l.startsWith(RELATED_PREFIX))
  if (!line)
    return null
  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice(RELATED_PREFIX.length))
  }
  catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return null
  const byProject = parsed as Record<string, unknown>
  const tests = noRelatedTests()
  for (const suite of RELATED_SUITES) {
    const files = byProject[RELATED_PROJECTS[suite]] ?? []
    if (!Array.isArray(files) || !files.every(file => typeof file === 'string' && file !== ''))
      return null
    tests[suite] = [...new Set(files as string[])].sort()
  }
  return tests
}

export type RelatedListing = { ok: true, tests: RelatedTests } | { ok: false, error: string }

const ERROR_TAIL_LINES = 8

/**
 * How long the probe may take. It lists in seconds and prints nothing until it
 * is done, so no idle watchdog fits it; the sweep holds the slot's lock while
 * it waits, and a probe that never ended would hold it for good.
 */
export const RELATED_PROBE_LIMIT_MS = 5 * 60_000

/** One captured `docker` call that is stopped at the probe's limit: its status is then null. */
const runBounded: DockerRun = (args, cwd) => {
  const result = spawnSync('docker', args, { cwd, encoding: 'utf8', timeout: RELATED_PROBE_LIMIT_MS, maxBuffer: 64 * 1024 * 1024 })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * Asks the probe, in the stack's `app` container, which spec files are related
 * to `files`. A probe that fails, prints no answer or is stopped at its limit
 * is a result the caller reports: a light sweep that cannot tell what is
 * related runs nothing, since it never falls back to a whole suite. A stopped
 * probe's processes outlive the docker client in the container, so the probe
 * carries a suite tag and they are killed by it (suite-tag.ts).
 */
export function listRelatedTests(ctx: Pick<StackContext, 'app' | 'compose' | 'projectDir'>, files: readonly string[], run: DockerRun = runBounded): RelatedListing {
  if (!files.length)
    return { ok: true, tests: noRelatedTests() }
  const tag = randomUUID()
  const tagged = { ...process.env, [suiteTagVarFor(ctx.app.name)]: tag }
  const result = run(appExecArgs(ctx, 'pnpm', ['exec', 'tsx', RELATED_PROBE, ...files], { noTty: true }, tagged), ctx.projectDir)
  const tests = result.status === 0 ? parseRelatedOutput(result.stdout) : null
  if (tests !== null)
    return { ok: true, tests }
  const said = `${result.stderr}\n${result.stdout}`.split('\n').map(l => l.trimEnd()).filter(Boolean).slice(-ERROR_TAIL_LINES)
  if (result.status === null) {
    const killed = killTaggedInApp(ctx, tag, run)
    const left = killed === null ? 'the app container could not be scanned for what it left' : `${killed} process(es) it left in the app container were killed`
    return { ok: false, error: [`${RELATED_PROBE}: it did not end within ${formatElapsed(RELATED_PROBE_LIMIT_MS)} and was stopped; ${left}`, ...said].join('\n') }
  }
  const why = result.status === 0 ? 'it printed no answer' : `it exited ${result.status}`
  return { ok: false, error: [`${RELATED_PROBE}: ${why}`, ...said].join('\n') }
}
