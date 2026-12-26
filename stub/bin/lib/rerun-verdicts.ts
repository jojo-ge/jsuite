/**
 * The pure, runner-neutral half of a full run's second look. A full suite
 * under parallel load fails on timeouts in files that pass alone. So after a full run fails, its runner
 * reruns only the failed files, once, one file at a time, and judges each one:
 * `failed alone` is a real failure and fails the run; `passed alone` is a load
 * flake, listed and forgiven. `bin/lib/judged-run.ts` runs the two passes.
 *
 * Each runner's adapter turns its own report into `FileResult`s: so far
 * Playwright's (`bin/lib/e2e-rerun.ts`), for `bin/test-e2e`; a vitest runner
 * takes the same judge through an adapter of its own. This module knows no
 * runner: it judges those results, and prints and parses the verdict lines, so
 * a sweep over the suites reads exactly what the runner wrote.
 */

/**
 * Above this many failed files the run is broken, not loaded, and a serial
 * rerun would cost most of a second full run. The runner then skips it.
 */
export const RERUN_LIMIT = 25

/** The line the runner prints before the rerun; the sweep reads only what follows it. */
export const RERUN_MARKER = 'Rerunning the failed files alone'

export type VerdictKind = 'failed alone' | 'passed alone'

export interface Verdict {
  /** Repo-relative path, as the runner takes it as a filter. */
  file: string
  verdict: VerdictKind
}

/**
 * One file of a run, as an adapter reads it from its runner's report. A file
 * the adapter cannot call passed or failed is left out: the full run then does
 * not rerun it, and the rerun does not pass it.
 */
export interface FileResult {
  /** Repo-relative path. */
  file: string
  failed: boolean
}

/** A run's files, or `null` when it wrote no report: the run died before its reporter. */
export type FileResults = readonly FileResult[] | null

/** `/app/test/nuxt/x.test.ts` under `/app` → `test/nuxt/x.test.ts`; a path outside the root stays as it is. */
export function relativeToRoot(file: string, root: string): string {
  const prefix = root.endsWith('/') ? root : `${root}/`
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}

/**
 * The failed files of a run, each once and sorted. `null` when there is no
 * report, and nothing can be judged.
 */
export function failedFiles(results: FileResults): string[] | null {
  if (!results)
    return null
  return [...new Set(results.filter(r => r.failed).map(r => r.file))].sort()
}

/**
 * One verdict per failed file. A file passed alone only when the rerun's
 * results name it as passed; no report, or a file the results do not name,
 * reads as `failed alone`, since a doubt must fail the run, never pass it.
 */
export function judgeRerun(failed: readonly string[], rerun: FileResults): Verdict[] {
  const passed = new Set((rerun ?? []).filter(r => !r.failed).map(r => r.file))
  return failed.map(file => ({ file, verdict: passed.has(file) ? 'passed alone' : 'failed alone' }))
}

/**
 * What a full run's exit code and results ask for next:
 * `pass`, `keep` the full run's failing code because no rerun can judge it,
 * or `rerun` the named files alone.
 */
export type FullRunNext =
  | { next: 'pass' }
  | { next: 'keep', code: number, reason: string }
  | { next: 'rerun', files: string[] }

/**
 * The decision after the full run. A run that passed is done. A failed run
 * keeps its own exit code when its report is missing, names no failed file
 * (an unhandled error, a crash before the reporter), or names more than
 * `RERUN_LIMIT`; otherwise its failed files are rerun alone.
 */
export function afterFullRun(code: number, results: FileResults): FullRunNext {
  if (code === 0)
    return { next: 'pass' }
  const failed = failedFiles(results)
  if (failed === null)
    return { next: 'keep', code, reason: `The full run exited ${code} and wrote no JSON report, so no file can be rerun alone.` }
  if (!failed.length)
    return { next: 'keep', code, reason: `The full run exited ${code} with no failed file to rerun (an unhandled error, or a failure outside any file).` }
  if (failed.length > RERUN_LIMIT)
    return { next: 'keep', code, reason: `${failed.length} files failed, more than the ${RERUN_LIMIT} a rerun judges: that is a broken run, not a loaded one.` }
  return { next: 'rerun', files: failed }
}

export interface RerunOutcome {
  /** The exit code the runner ends with. */
  code: 0 | 1
  /** `fail` when the run fails; `warn` when every file was a load flake. */
  level: 'fail' | 'warn'
  message: string
}

/**
 * The decision after the rerun: any file that failed alone fails the run with
 * code 1; a run whose every file passed alone passes with code 0. No verdict
 * at all is a doubt, and a doubt fails the run.
 */
export function afterRerun(verdicts: readonly Verdict[]): RerunOutcome {
  if (!verdicts.length)
    return { code: 1, level: 'fail', message: 'The rerun has no verdict to judge.' }
  const failedAlone = verdicts.filter(v => v.verdict === 'failed alone').length
  const flakes = verdicts.length - failedAlone
  if (failedAlone)
    return { code: 1, level: 'fail', message: `${failedAlone} file(s) failed alone.${flakes ? ` ${flakes} more passed alone (load flakes).` : ''}` }
  return { code: 0, level: 'warn', message: `${flakes} load flake(s): each failed in the full run and passed alone.` }
}

/** One line per verdict, failures first. `parseVerdicts` reads these lines back. */
export function formatVerdicts(verdicts: readonly Verdict[]): string[] {
  const order = (v: Verdict) => (v.verdict === 'failed alone' ? 0 : 1)
  return [...verdicts]
    .sort((a, b) => order(a) - order(b) || a.file.localeCompare(b.file))
    .map(v => `  ${v.verdict}  ${v.file}${v.verdict === 'passed alone' ? '  (load flake)' : ''}`)
}

const VERDICT_LINE = /^\s*(failed alone|passed alone) {2}(\S+)/

/** The verdict lines in a runner's captured output (ANSI already stripped), in order. */
export function parseVerdicts(lines: readonly string[]): Verdict[] {
  return lines.flatMap((line) => {
    const m = VERDICT_LINE.exec(line)
    return m ? [{ verdict: m[1] as VerdictKind, file: m[2]! }] : []
  })
}

export function isVerdictLine(line: string): boolean {
  return VERDICT_LINE.test(line)
}

/**
 * Why the run fails although every failed file passed alone, or `null` when
 * it may pass. The rerun's exit code is the rerun's own check for an error outside any file:
 * a non-zero code beside verdicts that all passed is a failure no verdict
 * names.
 */
export function rerunExitReason(rerunCode: number, verdicts: readonly Verdict[]): string | null {
  if (rerunCode === 0 || verdicts.some(v => v.verdict === 'failed alone'))
    return null
  return `Every failed file passed alone, but the rerun exited ${rerunCode}: an unhandled error, or a failure outside any file, that no verdict names.`
}
