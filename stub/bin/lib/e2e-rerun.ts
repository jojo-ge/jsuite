import type { JudgedRun } from './judged-run.js'
import type { FileResult } from './rerun-verdicts.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { parseRunSelection } from './e2e-browsers.js'
import { judgeRun } from './judged-run.js'
import { relativeToRoot } from './rerun-verdicts.js'

/**
 * `bin/test-e2e`'s judged run (`judged-run.ts`). After a failed full
 * Playwright run, the failed spec files rerun once, one at a time, and only a
 * file that failed alone fails the run. The pure half here turns Playwright's
 * JSON report into the runner-neutral `FileResult`s `rerun-verdicts.ts`
 * judges, so every runner shares one judge, one `RERUN_LIMIT` and one verdict
 * format.
 *
 * The judge is the only layer that forgives a failure.
 * `playwright.config.ts` sets `retries: 2` when `CI` is set. Stacked on the
 * judge, a test that passed on a retry would count as ok with no verdict line,
 * and a test that failed all three tries would get a fourth alone. So both
 * runs of a judged run pass `--retries=0` (`e2eJudgedArgs`), with `CI` set or
 * not, as vitest's runs have none. A filtered run runs as given and keeps the
 * config's retries.
 */

/** Gitignored (`.cache`), under the checkout `bin/test-e2e` runs for. */
export const E2E_REPORT_DIR = '.cache/e2e-rerun'

/**
 * Where the rerun puts its screenshots and error contexts. Playwright empties its
 * output directory when a run starts, so on the default `test-results/` the rerun
 * removed the full run's failures. Those are the only record of what the page
 * showed when a test failed under load and then passed alone.
 */
export const E2E_RERUN_OUTPUT_DIR = `${E2E_REPORT_DIR}/rerun-results`

/** Playwright's own: the JSON reporter writes to this file instead of stdout. */
export const JSON_OUTPUT_ENV = 'PLAYWRIGHT_JSON_OUTPUT_FILE'

/** Playwright's interactive modes: a person drives them, so nothing judges them. */
const INTERACTIVE_FLAGS = new Set(['--ui', '--debug'])

/**
 * Pure. Does this Playwright argument list narrow the run, so that it runs once,
 * as given? A spec filter, `--grep`, `--last-failed`, a shard and any other
 * flag `parseRunSelection` reads as narrowing, a `--project` filter, a run that
 * launches nothing (`--list`), and an interactive run all do. Only a run of
 * every test is judged.
 */
export function isFilteredE2eRun(args: readonly string[]): boolean {
  const selection = parseRunSelection([...args])
  return selection.narrowed
    || selection.projectFilters !== null
    || selection.launchesNothing
    || args.some(arg => INTERACTIVE_FLAGS.has(arg.split('=')[0]!))
}

/**
 * The reporters of a judged run: the config's console reporter (`github` on
 * CI, else `list`) and the JSON report the judge reads, which goes to the file
 * `JSON_OUTPUT_ENV` names. They come after the caller's arguments, so a
 * `--reporter` of the caller's own gives way: the judge needs its report.
 */
export function e2eReportArgs(ci: boolean): string[] {
  return [`--reporter=${ci ? 'github' : 'list'},json`]
}

/**
 * Pure. What a judged run adds to the caller's arguments, in its full run and
 * in its rerun: no Playwright retries, so the judge alone decides what a
 * failure means (see the header), and the reporters. They come last, so the
 * caller's own `--retries` gives way as its `--reporter` does.
 */
export function e2eJudgedArgs(ci: boolean): string[] {
  return ['--retries=0', ...e2eReportArgs(ci)]
}

/**
 * Pure. A Playwright file filter that matches exactly one repo-relative spec
 * path. Playwright reads a filter as a case-insensitive regular expression
 * searched in the absolute path, so `notes/a.spec.ts` alone would also match
 * `old-notes/a.spec.ts` and `notes/a-spec-ts`. The leading `/` and the `$` pin
 * both ends; the escapes keep each character literal.
 */
export function specFileFilter(file: string): string {
  return `/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
}

/**
 * Pure. The rerun's Playwright arguments: the full run's (which hold no
 * filter, or it would not have been judged), on one worker, into an output
 * directory of its own (`E2E_RERUN_OUTPUT_DIR`), with the judged run's own
 * arguments, then one exact filter per failed file.
 */
export function e2eRerunArgs(baseArgs: readonly string[], files: readonly string[], ci: boolean): string[] {
  return [...baseArgs, '--workers=1', `--output=${E2E_RERUN_OUTPUT_DIR}`, ...e2eJudgedArgs(ci), ...files.map(specFileFilter)]
}

interface PwSpec { ok?: unknown }
interface PwSuite { file?: unknown, specs?: unknown, suites?: unknown }

function specsOf(suite: PwSuite): PwSpec[] {
  const own = Array.isArray(suite.specs) ? suite.specs.filter((s): s is PwSpec => typeof s === 'object' && s !== null) : []
  const nested = Array.isArray(suite.suites) ? suite.suites.flatMap(s => (typeof s === 'object' && s !== null ? specsOf(s as PwSuite) : [])) : []
  return [...own, ...nested]
}

/**
 * Pure. A Playwright JSON report as the results `rerun-verdicts.ts` judges:
 * one per spec file, its path the report's `config.rootDir` joined to the
 * file and made relative to `runDir`, the checkout Playwright ran from. A file
 * failed when any test in it is not ok. A flaky test (failed, then passed on a
 * retry) is ok, as Playwright counts it; a judged run has no retries
 * (`e2eJudgedArgs`), so its reports hold none. `null` when the report is
 * missing or is not one: nothing can be judged.
 */
export function playwrightFileResults(report: unknown, runDir: string): FileResult[] | null {
  if (typeof report !== 'object' || report === null)
    return null
  const { config, suites } = report as { config?: unknown, suites?: unknown }
  const rootDir = typeof config === 'object' && config !== null ? (config as { rootDir?: unknown }).rootDir : undefined
  if (typeof rootDir !== 'string' || !Array.isArray(suites))
    return null
  return suites.flatMap((suite) => {
    if (typeof suite !== 'object' || suite === null || typeof (suite as PwSuite).file !== 'string')
      return []
    const specs = specsOf(suite as PwSuite)
    if (!specs.length)
      return []
    const file = relativeToRoot(path.posix.join(rootDir, (suite as { file: string }).file), runDir)
    return [{ file, failed: specs.some(spec => spec.ok !== true) }]
  })
}

/**
 * Pure. Why a failed full run keeps its exit code although it names failed
 * files, or `null` when nothing outside them failed. Playwright's top-level
 * `errors` hold what belongs to no test: a global setup that threw, a worker
 * that crashed, an error at the top of a spec file. No rerun of a file can
 * clear one (the rule vitest's unhandled errors follow). A missing report
 * is left to `afterFullRun`, which already says so; a report without the
 * array is a doubt, and a doubt fails the run.
 */
export function playwrightErrorReason(code: number, report: unknown): string | null {
  if (typeof report !== 'object' || report === null)
    return null
  const errors = (report as { errors?: unknown }).errors
  if (!Array.isArray(errors))
    return `The full run exited ${code} and its JSON report has no errors list, so a failure outside its failed files cannot be ruled out.`
  if (!errors.length)
    return null
  const first = errors[0] as { message?: unknown }
  const message = typeof first?.message === 'string' ? first.message.split('\n')[0]!.trim() : ''
  return `The full run exited ${code} with ${errors.length} error(s) outside any test${message ? ` (${message})` : ''}, which belong to no failed file, so no rerun can forgive them.`
}

function readReport(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  }
  catch {
    return null
  }
}

export interface PlaywrightSuiteOptions {
  /** The checkout Playwright runs from: the sandbox, its host mirror, or the main checkout. */
  runDir: string
  /** Where the JSON reports go: `E2E_REPORT_DIR` under this checkout. */
  reportRoot: string
  /** The Playwright arguments the caller passed. */
  args: readonly string[]
  env: NodeJS.ProcessEnv
}

function playwright(opts: PlaywrightSuiteOptions, args: readonly string[], reportFile: string | null): number {
  const env = reportFile ? { ...opts.env, [JSON_OUTPUT_ENV]: reportFile } : opts.env
  const run = spawnSync('pnpm', ['exec', 'playwright', 'test', ...args], { stdio: 'inherit', cwd: opts.runDir, env })
  return run.status ?? 1
}

/**
 * The Playwright run `bin/test-e2e` makes once its setup is done, and the one
 * place its filtered-or-judged rule lives. A filtered run (`isFilteredE2eRun`)
 * runs once, as given, and returns Playwright's code. A run of every test goes
 * through `judgeRun`: its failed files rerun once on one worker, and the code
 * is 0 when each passed alone.
 */
export async function runPlaywrightSuite(opts: PlaywrightSuiteOptions): Promise<JudgedRun> {
  if (isFilteredE2eRun(opts.args))
    return { code: playwright(opts, opts.args, null), verdicts: [] }

  const ci = Boolean(opts.env.CI)
  const dir = path.join(opts.reportRoot, E2E_REPORT_DIR)
  const fullReport = path.join(dir, 'e2e-full.json')
  const rerunReport = path.join(dir, 'e2e-rerun.json')
  for (const file of [fullReport, rerunReport])
    fs.rmSync(file, { force: true })

  return judgeRun({
    full: () => {
      const code = playwright(opts, [...opts.args, ...e2eJudgedArgs(ci)], fullReport)
      const report = readReport(fullReport)
      return { code, results: playwrightFileResults(report, opts.runDir), outside: () => playwrightErrorReason(code, report) }
    },
    rerun: (failed) => {
      const code = playwright(opts, e2eRerunArgs(opts.args, failed, ci), rerunReport)
      return { code, results: playwrightFileResults(readReport(rerunReport), opts.runDir) }
    },
  })
}
