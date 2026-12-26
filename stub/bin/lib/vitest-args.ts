/**
 * The one question a runner asks of the arguments it forwards to vitest: does
 * this argv narrow the run? A narrowed run — a path, `-t`, `--changed` — is
 * cheap and never queues on the host verify lock (host-lock.ts); the bare run
 * is the full suite and does. Decided at the top of each script, not in the
 * lock helper.
 *
 * A misread costs differently each way. A filtered run read as full only
 * queues when it need not. A full run read as filtered skips the lock and runs
 * beside another full suite, which is the failure the lock exists to prevent.
 * So every doubt resolves to "full".
 */
/**
 * Every vitest 4 top-level option that takes a value, required (`<n>`) or
 * optional (`[n]`), in camelCase. cac consumes the next bare argument for
 * both kinds, so that argument is the flag's value and never a test filter.
 * `testNamePattern` and `changed` are left out: they narrow the run anyway.
 * Source: the option table in vitest's `dist/chunks/cac.*.js`.
 */
const VALUE_OPTIONS = new Set([
  'api', 'attachmentsDir', 'bail', 'browser', 'compare', 'config', 'configLoader',
  'diff', 'dir', 'environment', 'exclude', 'execArgv', 'experimental', 'hookTimeout',
  'host', 'inspect', 'inspectBrk', 'json', 'listTags', 'maxConcurrency', 'maxWorkers',
  'mergeReports', 'minWorkers', 'mode', 'outputFile', 'outputJson', 'pool', 'port',
  'project', 'reporter', 'reporters', 'retry', 'root', 'sequence', 'shard', 'silent',
  'slowTestThreshold', 'staticParseConcurrency', 'tagsFilter', 'teardownTimeout',
  'testTimeout', 'update', 'vmMemoryLimit',
])

/** Single-dash shorthands that take a value (`-t` is a filter, handled apart). */
const VALUE_SHORTHANDS = new Set(['-c', '-r', '-u'])

/** `--hook-timeout` and `--hookTimeout` are one option to vitest. */
function camelCase(name: string): string {
  return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
}

/** Does this argument consume the next one as its value? */
function takesValue(flag: string): boolean {
  if (VALUE_SHORTHANDS.has(flag))
    return true
  if (!flag.startsWith('--') || flag.includes('='))
    return false
  const name = camelCase(flag.slice(2))
  // A dotted option (`--sequence.seed`, `--coverage.provider`) is a sub-option,
  // and nearly all of them take a value. Reading a boolean one as value-taking
  // only reads a following path as full: the safe direction.
  return VALUE_OPTIONS.has(name) || name.includes('.')
}

/** A name filter: `-t`, `--testNamePattern`, `--test-name-pattern`, with or without `=`. */
export const NAME_FILTER = /^(?:-t|--testNamePattern|--test-name-pattern)(?:=|$)/

/**
 * `-t <pattern>` and `--changed [since]` take the next bare argument as their
 * value too. They are left out of `VALUE_OPTIONS` because they narrow the run
 * either way, but their value is still no file filter.
 */
const NARROWING_WITH_VALUE = /^(?:-t|--testNamePattern|--test-name-pattern|--changed)$/

/** Is this argument a file filter, not a flag and not a flag's value? */
export function isFileFilter(argv: readonly string[], i: number): boolean {
  const arg = argv[i]!
  const prev = argv[i - 1] ?? ''
  return !arg.startsWith('-')
    && !takesValue(prev)
    && !NARROWING_WITH_VALUE.test(prev)
    // A bare number is a value of a flag this list has not met, never a path.
    && !/^\d+$/.test(arg)
}

/** Does this argv narrow the run: a file filter, a name filter or `--changed`? Every doubt reads as full. */
export function isFilteredRun(argv: readonly string[]): boolean {
  return argv.some((arg, i) => NAME_FILTER.test(arg) || /^--changed(?:=|$)/.test(arg) || isFileFilter(argv, i))
}
