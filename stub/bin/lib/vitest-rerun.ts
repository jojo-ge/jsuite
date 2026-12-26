import type { StackContext } from './docker.js'
import type { WatchedStep } from './hung-suite.js'
import type { JudgedRun } from './judged-run.js'
import type { FileResult } from './rerun-verdicts.js'
import fs from 'node:fs'
import path from 'node:path'
import { HUNG_EXIT, runWatchedInApp } from './hung-suite.js'
import { judgeRun } from './judged-run.js'
import { relativeToRoot } from './rerun-verdicts.js'

/**
 * The vitest adapter of the judged run (judged-run.ts), for `bin/test-be` and
 * `bin/test-fe`: vitest's arguments, its JSON report read as the
 * runner-neutral `FileResult`s that `rerun-verdicts.ts` judges, and the
 * unhandled-error record that `unhandled-errors-reporter.ts` writes beside the
 * report.
 *
 * Every run goes through the idle watchdog (hung-suite.ts): the full run and
 * the rerun alike. A run that hung is never judged: its rerun would forgive a
 * hang, and its report was never written.
 */

/** Where the `app` container mounts the checkout; vitest's JSON names files under it. */
export const CONTAINER_ROOT = '/app'

/** Gitignored (`.cache`), and the same directory on the host and at `/app` in the container. */
const REPORT_DIR = '.cache/vitest-rerun'

/**
 * Pure. A vitest JSON report as the judge reads it: one result per entry of
 * `testResults`, its `name` made relative to `root`. Only `failed` and
 * `passed` are read; an entry with another status, or a malformed one, is
 * left out, so the full run does not rerun it and the rerun does not pass it.
 * `null` when the report is missing or is not one: nothing can be judged.
 */
export function vitestFileResults(report: unknown, root: string = CONTAINER_ROOT): FileResult[] | null {
  if (typeof report !== 'object' || report === null || !Array.isArray((report as { testResults?: unknown }).testResults))
    return null
  return ((report as { testResults: unknown[] }).testResults).flatMap((r) => {
    if (typeof r !== 'object' || r === null)
      return []
    const { name, status } = r as { name?: unknown, status?: unknown }
    if (typeof name !== 'string' || (status !== 'failed' && status !== 'passed'))
      return []
    return [{ file: relativeToRoot(name, root), failed: status === 'failed' }]
  })
}

/** Where vitest loads `unhandled-errors-reporter.ts` from, relative to the checkout vitest runs in. */
export const UNHANDLED_ERRORS_REPORTER = './bin/lib/unhandled-errors-reporter.ts'

/**
 * The reporters every judged run uses: the usual console output, the JSON
 * report the judge reads, and the unhandled-error record the JSON report
 * leaves out.
 */
export function reportArgs(reportFile: string): string[] {
  return ['--reporter=default', '--reporter=json', `--reporter=${UNHANDLED_ERRORS_REPORTER}`, `--outputFile.json=${reportFile}`]
}

/**
 * The rerun's vitest arguments: the full run's, minus nothing (they hold no
 * filter, or the run would not have been full), one file at a time, with the
 * JSON report, then the failed files as filters.
 */
export function rerunArgs(baseArgs: readonly string[], files: readonly string[], reportFile: string): string[] {
  return [...baseArgs, '--no-file-parallelism', ...reportArgs(reportFile), ...files]
}

/** `.cache/vitest-rerun/fe-full.json` → `.cache/vitest-rerun/fe-full.unhandled.json`. */
export function unhandledRecordPath(reportFile: string): string {
  return `${reportFile.replace(/\.json$/, '')}.unhandled.json`
}

/**
 * The unhandled-error count in a record `unhandled-errors-reporter.ts` wrote;
 * `null` when the record is missing or is not one.
 */
export function unhandledErrorCount(record: unknown): number | null {
  if (typeof record !== 'object' || record === null)
    return null
  const n = (record as { unhandledErrors?: unknown }).unhandledErrors
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null
}

/**
 * Why a failed full run must keep its exit code although it names failed
 * files, or `null` when nothing outside those files failed. An unhandled error
 * belongs to no failed file, so no rerun of one can clear it; a missing record
 * is a doubt, and a doubt fails the run.
 */
export function unhandledErrorReason(code: number, unhandledErrors: number | null): string | null {
  if (unhandledErrors === null)
    return `The full run exited ${code} and wrote no unhandled-error record, so a failure outside its failed files cannot be ruled out.`
  if (unhandledErrors > 0)
    return `The full run exited ${code} with ${unhandledErrors} unhandled error(s), which belong to no failed file, so no rerun can forgive them.`
  return null
}

/** The line a full run that hung gets in place of a judgement. */
export const HUNG_NOT_JUDGED = 'The full run hung, so it is not judged: no file is rerun.'

function readReport(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return null
  }
}

/** One vitest run in the app container: the arguments after `pnpm exec vitest run`, resolving to its exit code. */
export type VitestRun = (args: readonly string[]) => Promise<number>

/** A vitest run under the idle watchdog in the stack's `app` container (hung-suite.ts): `HUNG_EXIT` when it hung. */
export function watchedVitest(ctx: StackContext, step: Omit<WatchedStep, 'kind'>): VitestRun {
  return args => runWatchedInApp(ctx, 'pnpm', ['exec', 'vitest', 'run', ...args], { ...step, kind: 'vitest' })
}

export interface VitestSuite {
  /** Names the reports: `be`, `fe`. */
  label: string
  /** The arguments after `pnpm exec vitest run`, the caller's own included. */
  vitestArgs: readonly string[]
  /** Whether the caller's arguments narrow the run (`isFilteredRun`): a narrowed run is not judged. */
  filtered: boolean
  /** The checkout on the host, where the container's reports land. */
  projectDir: string
  run: VitestRun
}

/**
 * A full vitest run, judged (`judged-run.ts`): if it failed, its failed files
 * rerun once, one at a time, and only a file that failed alone fails the run.
 * An unhandled error beside the failed files keeps the full run's code, read
 * from the record `unhandled-errors-reporter.ts` writes. A run that hung keeps
 * `HUNG_EXIT`, the full run's or the rerun's.
 */
export async function runJudged(suite: VitestSuite): Promise<JudgedRun> {
  const fullReport = `${REPORT_DIR}/${suite.label}-full.json`
  const rerunReport = `${REPORT_DIR}/${suite.label}-rerun.json`
  const onHost = (file: string) => path.join(suite.projectDir, file)
  for (const file of [fullReport, rerunReport, unhandledRecordPath(fullReport), unhandledRecordPath(rerunReport)])
    fs.rmSync(onHost(file), { force: true })

  let hung = false
  const judged = await judgeRun({
    full: async () => {
      const code = await suite.run([...suite.vitestArgs, ...reportArgs(fullReport)])
      hung = code === HUNG_EXIT
      return {
        code,
        results: vitestFileResults(readReport(onHost(fullReport))),
        outside: () => hung ? HUNG_NOT_JUDGED : unhandledErrorReason(code, unhandledErrorCount(readReport(onHost(unhandledRecordPath(fullReport))))),
      }
    },
    rerun: async (failed) => {
      const code = await suite.run(rerunArgs(suite.vitestArgs, failed, rerunReport))
      hung = code === HUNG_EXIT
      return { code, results: vitestFileResults(readReport(onHost(rerunReport))) }
    },
  })
  return hung ? { ...judged, code: HUNG_EXIT } : judged
}

/**
 * The vitest run a runner script makes once its own setup is done: the one
 * place the filtered-or-judged rule lives. A filtered run runs once, as given.
 * The full suite goes through `runJudged`. Resolves to the code the script
 * ends with: 0 when the suite passed, `HUNG_EXIT` when a run hung.
 *
 * The host lock stays with each script, which takes it before this call (and
 * `bin/test-be` before its schema push), and only for a full run.
 */
export async function runVitestSuite(suite: VitestSuite): Promise<number> {
  if (suite.filtered)
    return suite.run(suite.vitestArgs)
  return (await runJudged(suite)).code
}
