/**
 * The pure half of `bin/verification-sweep`: which suites exist, how the flags
 * select them, how a failed suite's captured output is boiled down to the
 * lines that name the failures, and the command that reruns what failed. The
 * runner in `bin/verification-sweep.ts` does the spawning.
 */

import type { ChangedFile, ChangeScan } from './changed-files.js'
import type { HungSuite, SuiteKind } from './hung-suite.js'
import type { RelatedSuite } from './related-tests.js'
import type { Verdict } from './rerun-verdicts.js'
import type { SuiteName } from './suite-selection.js'
import process from 'node:process'
import { DEFAULT_SUITE_IDLE_MIN, HUNG_EXIT, stripAnsi, SUITE_IDLE_ENV } from './hung-suite.js'
import { KILL_GRACE_MS } from './idle-watchdog.js'
import { isVerdictLine, parseVerdicts, RERUN_MARKER } from './rerun-verdicts.js'
import { decideSuites } from './suite-selection.js'
import { workerEnv } from './vitest-workers.js'

export interface Suite {
  /** The short name the flags and the report use. */
  name: SuiteName
  /** The sibling script under `bin/` that is the suite. */
  script: string
  /** Which output format `extractFailures` reads. */
  kind: SuiteKind
}

// Cheapest first: the order of a serial sweep, of the report and of the rerun command.
export const SUITES: readonly Suite[] = [
  { name: 'unit', script: 'test-unit.ts', kind: 'vitest' },
  { name: 'check', script: 'check.ts', kind: 'check' },
  { name: 'be', script: 'test-be.ts', kind: 'vitest' },
  { name: 'fe', script: 'test-fe.ts', kind: 'vitest' },
  { name: 'e2e', script: 'test-e2e.ts', kind: 'playwright' },
]

/**
 * The stages of the sweep. The stages run in turn. The lanes of one stage run
 * side by side, and the suites of one lane run in turn. Run one after another,
 * most of a sweep leaves the machine idle: `be` runs on one worker, and `e2e`
 * on one worker and one dev server.
 *
 * Stage 1, `unit` then `check`, alone. `check` writes `.nuxt/tsconfig.*.json`
 * (its Nuxt typecheck pass prepares the types), and every vitest run reads those
 * files when it starts. A run that read a half-written file fails: "Failed to
 * load tsconfig '.nuxt/tsconfig.app.json': EOF while parsing". `unit` has no
 * rerun, so that failure would make the sweep red. So no suite starts beside
 * `check`. Both are also the cheap suites, and they fail first.
 *
 * Stage 2, `fe`, `be` and `e2e`, side by side. None of them writes `.nuxt/`:
 * the E2E dev server builds into a directory of its own (shared/e2e-build-dir.ts).
 * - `be` runs on one worker, and `fe` on three while it runs beside the others
 *   (`FE_WORKERS_BESIDE`), so the three do not ask for more cores than there are.
 * - `e2e` runs on the host, on a database of its own (`<app>_test_e2e`, e2e.ts).
 *   On one database, `be` would drop the schema under the dev server.
 */
export const STAGES: readonly (readonly (readonly SuiteName[])[])[] = [
  [['unit', 'check']],
  [['fe'], ['be'], ['e2e']],
]

/**
 * The stages of a light sweep (`--light`): `check` first, then `unit`, alone
 * for the reason `STAGES` gives, then the same three lanes. Each test suite
 * runs only the spec files its fate names.
 */
export const LIGHT_STAGES: typeof STAGES = [
  [['check', 'unit']],
  [['fe'], ['be'], ['e2e']],
]

/**
 * Pure. The selected suites as the stages that run in turn, each a list of lanes
 * that run side by side; a lane or a stage with no selected suite is left out.
 * `serial` gives one stage of one lane: the first stage's suites in its own
 * order, then the rest in sweep order.
 */
export function planStages(suites: readonly Suite[], serial: boolean, stages: typeof STAGES = STAGES): Suite[][][] {
  if (serial) {
    const first = (stages[0] ?? []).flat().flatMap(name => suites.filter(s => s.name === name))
    return suites.length ? [[[...first, ...suites.filter(s => !first.includes(s))]]] : []
  }
  return stages
    .map(stage => stage
      .map(lane => lane.flatMap(name => suites.filter(s => s.name === name)))
      .filter(lane => lane.length > 0))
    .filter(stage => stage.length > 0)
}

/** Pure. The stages in words: `unit then check, then fe | be | e2e`. */
export function describeStages(stages: readonly (readonly (readonly Pick<Suite, 'name'>[])[])[]): string {
  return stages.map(stage => stage.map(lane => lane.map(s => s.name).join(' then ')).join(' | ')).join(', then ')
}

/**
 * `fe`'s workers while it runs beside another suite; alone it keeps its config's
 * half the cores. On half the cores beside `be` and `e2e`, the three ask for
 * every core, and a loaded machine turns slow tests into load flakes. `fe` has
 * the time to give: `e2e` beside it takes longer, so the sweep is no slower.
 */
export const FE_WORKERS_BESIDE = 3

/**
 * Pure. What a suite's environment gains because its stage has more than one
 * lane: `VITEST_MAX_WORKERS` for `fe`, which `bin/test-fe` forwards to vitest.
 * A count that the caller set in the shell wins (`workerEnv`).
 */
export function besideEnv(suite: Pick<Suite, 'name'>, beside: boolean, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return suite.name === 'fe' && beside ? workerEnv(FE_WORKERS_BESIDE, env) : {}
}

/**
 * How much longer than the idle limit the sweep waits on a silent suite. The
 * container steps of `test-be` and `test-fe` have a watchdog of their own on the
 * same limit (hung-suite.ts), which names the step and kills what it left in the
 * container; the sweep's own, this much later, is for a suite that has none
 * (`check`, `e2e`, `unit`) or whose own failed to end it.
 */
export const SWEEP_IDLE_MARGIN_MS = KILL_GRACE_MS + 50_000

export interface SweepOptions {
  /** Run exactly these suites, with no selection. */
  only: string[] | null
  /** Never run these, whatever the selection says. */
  skip: string[]
  /** Run every suite: no selection. */
  all: boolean
  /** The light check: `check`, and in each test suite only the spec files the changes relate to. */
  light: boolean
  /** Take the merge base with this ref instead of the default branch. */
  since: string | null
  /** Print each failed suite's whole captured output, not just the failure lines. */
  details: boolean
  /** Stream every suite's output live as well as capturing it. */
  verbose: boolean
  /** Run the suites one at a time, with no lanes. */
  serial: boolean
  help: boolean
}

/** The stages of a sweep in words, from their suite names. */
function stagesInWords(stages: typeof STAGES): string {
  return describeStages(stages.map(stage => stage.map(lane => lane.map(name => ({ name })))))
}

export const USAGE = [
  'Usage: ./stubapp verification-sweep [--all | --only <suites>] [--light] [--skip <suites>] [--since <ref>] [--serial] [--details] [--verbose]',
  '',
  'Runs the verification suites the branch\'s changes need and reports only the failures, by suite.',
  `The suites run in stages; the lanes of a stage run side by side: ${stagesInWords(STAGES)}.`,
  'The changes are the diff from the merge base with the default branch to the working tree, plus',
  'untracked files. Every suite runs on the default branch, on a proj/… integration branch, when',
  'nothing changed, and when git fails.',
  '',
  `  suites      ${SUITES.map(s => s.name).join(', ')} (comma-separated for --only/--skip)`,
  '  --all       run every suite, with no selection (the gate at an integration tip)',
  '  --only      run these suites and no others, with no selection',
  '  --skip      never run these suites; applies on top of the selection',
  '  --light     the light check: `check`, then in unit, be and fe only the spec files related to the',
  '              changed files, and in e2e only the spec files that were themselves added or changed',
  '  --since     take the merge base with <ref> instead of the default branch',
  '  --serial    run the suites one at a time, with no lanes',
  '  --details   print a failed suite\'s whole output, not just its failure lines',
  '  --verbose   stream suite output live while it is also captured',
  '',
  `--light never runs a whole suite and never turns selection off: a suite with no related test is`,
  `skipped, on any branch. Its stages are ${stagesInWords(LIGHT_STAGES)}. --only and --skip narrow it;`,
  '--all cannot be combined with it. --light with no --since reads the changes since the merge base',
  'with the default branch, as the selection does: on the default branch itself, the uncommitted work.',
  '',
  'It takes the machine\'s suite lock, then the slot\'s, and holds both for the whole pass. --light takes',
  'the slot\'s lock only, so it never queues behind another checkout\'s whole suite.',
  `A suite that prints nothing for ${DEFAULT_SUITE_IDLE_MIN} minutes is hung: it is killed, reported, and the sweep goes on to`,
  `the next suite of its lane. ${SUITE_IDLE_ENV}=<minutes> sets another limit. The sweep exits ${HUNG_EXIT} when a suite hung, and 1`,
  'when suites failed and none hung. When suites fail, the last line is the command that reruns them.',
].join('\n')

function suiteList(flag: string, value: string | undefined): string[] {
  if (!value)
    throw new Error(`${flag} needs a comma-separated list of suites: ${SUITES.map(s => s.name).join(', ')}`)
  const names = value.split(',').map(s => s.trim()).filter(Boolean)
  for (const name of names) {
    if (!SUITES.some(s => s.name === name))
      throw new Error(`Unknown suite "${name}" for ${flag}. Suites: ${SUITES.map(s => s.name).join(', ')}`)
  }
  return names
}

/** Parse the sweep's own flags. Throws with a one-line message on a bad flag. */
export function parseSweepArgs(argv: readonly string[]): SweepOptions {
  const opts: SweepOptions = { only: null, skip: [], all: false, light: false, since: null, details: false, verbose: false, serial: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const [flag, inline] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
    const takeValue = () => inline ?? argv[++i]
    switch (flag) {
      case '--only':
        opts.only = [...(opts.only ?? []), ...suiteList(flag, takeValue())]
        break
      case '--skip':
        opts.skip.push(...suiteList(flag, takeValue()))
        break
      case '--all':
        opts.all = true
        break
      case '--light':
        opts.light = true
        break
      case '--since': {
        const ref = takeValue()
        if (!ref || ref.startsWith('-'))
          throw new Error('--since needs a git ref')
        opts.since = ref
        break
      }
      case '--details':
        opts.details = true
        break
      case '--verbose':
        opts.verbose = true
        break
      case '--serial':
        opts.serial = true
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        throw new Error(`Unknown argument "${arg}".\n${USAGE}`)
    }
  }
  // `planSweep` reads `--only` first, so `--all` beside it would be dropped unseen.
  if (opts.all && opts.only !== null)
    throw new Error('--all and --only cannot be combined: --all runs every suite, --only names the suites')
  if (opts.all && opts.light)
    throw new Error('--all and --light cannot be combined: --all runs every suite whole, --light never runs a whole suite')
  return opts
}

/** Whether the sweep asks git for the changed files: when it may select, and always for a light sweep. */
export function needsChangeScan(opts: Pick<SweepOptions, 'only' | 'all' | 'light'>): boolean {
  return opts.light || (opts.only === null && !opts.all)
}

/** jTicket's integration branches: their tip gets the full run. */
export const INTEGRATION_BRANCH_PREFIX = 'proj/'

export type SuiteFate =
  /** `args`: what the suite's script is handed. None is the whole suite; a light sweep names the spec files. */
  | { suite: Suite, run: true, reason: string, args?: readonly string[] }
  /**
   * `selector`: the changed files cannot reach it. `related`: a light sweep
   * found no test of it related to them. `skip`, `only`: that flag left it out.
   */
  | { suite: Suite, run: false, by: 'selector' | 'related' | 'skip' | 'only', reason: string }

/**
 * Why selection is off. `all` is the operator's own `--all`; every other kind
 * forced the full run on them. Code branches on `kind`, never on `reason`,
 * which is wording for the operator to read.
 */
export type FullRunKind = 'all' | 'unread' | 'git' | 'default-branch' | 'integration' | 'empty'

export interface FullRun {
  kind: FullRunKind
  reason: string
}

export interface SweepPlan {
  /** One line on how the suites were chosen. */
  mode: string
  /** Set when selection is off for a reason the operator should see: every suite runs. */
  fullRun: FullRun | null
  /** Every suite, in sweep order. */
  fates: SuiteFate[]
}

function shortSha(sha: string): string {
  return sha.slice(0, 9)
}

/**
 * Why selection is off and every suite runs, or null when the selector may
 * decide. The integration tip gets the full run before its merge to the
 * default branch.
 */
function fullRunOf(opts: Pick<SweepOptions, 'all'>, scan: ChangeScan | null): FullRun | null {
  if (opts.all)
    return { kind: 'all', reason: '--all is set' }
  if (scan === null)
    return { kind: 'unread', reason: 'the changed files were not read' }
  if (!scan.ok)
    return { kind: 'git', reason: `git failed (${scan.error})` }
  if (scan.branch === scan.defaultBranch)
    return { kind: 'default-branch', reason: `the branch is the default branch, ${scan.branch}` }
  if (scan.branch?.startsWith(INTEGRATION_BRANCH_PREFIX))
    return { kind: 'integration', reason: `${scan.branch} is an integration branch, whose tip gets the full run` }
  if (scan.tipOf.includes(scan.defaultBranch))
    return { kind: 'default-branch', reason: `the detached HEAD is the tip of the default branch, ${scan.defaultBranch}` }
  const integrationTip = scan.tipOf.find(name => name.startsWith(INTEGRATION_BRANCH_PREFIX))
  if (integrationTip !== undefined)
    return { kind: 'integration', reason: `the detached HEAD is the tip of ${integrationTip}, an integration branch, whose tip gets the full run` }
  if (!scan.files.length)
    return { kind: 'empty', reason: `nothing changed since the merge base with ${scan.baseRef} (${shortSha(scan.base)})` }
  return null
}

/** The fate `--only` or `--skip` gives a suite, or null when neither names it out. */
function flagFate(opts: Pick<SweepOptions, 'only' | 'skip'>, suite: Suite): SuiteFate | null {
  if (opts.only !== null && !opts.only.includes(suite.name))
    return { suite, run: false, by: 'only', reason: 'not named by --only' }
  return opts.skip.includes(suite.name) ? { suite, run: false, by: 'skip', reason: 'named by --skip' } : null
}

/**
 * Pure. Which suites run and why. `--only` names them exactly; otherwise
 * the selector decides from the changed files, unless a full-run reason holds.
 * `--skip` applies last, on top of either.
 */
export function planSweep(opts: Pick<SweepOptions, 'only' | 'skip' | 'all'>, scan: ChangeScan | null): SweepPlan {
  // A suite the selector already skipped keeps that reason.
  const skipFlag = (fate: SuiteFate): SuiteFate => fate.run ? flagFate(opts, fate.suite) ?? fate : fate
  if (opts.only !== null) {
    return {
      mode: '--only names the suites, so nothing is selected',
      fullRun: null,
      fates: SUITES.map(suite => flagFate(opts, suite) ?? { suite, run: true, reason: 'named by --only' }),
    }
  }
  const fullRun = fullRunOf(opts, scan)
  if (fullRun !== null || scan === null || !scan.ok) {
    return {
      mode: `every suite runs: ${fullRun?.reason}`,
      fullRun,
      fates: SUITES.map(suite => skipFlag({ suite, run: true, reason: 'full run' })),
    }
  }
  const decisions = new Map(decideSuites(scan.files).map(d => [d.suite, d]))
  return {
    mode: `selected from ${scan.files.length} changed file(s) since the merge base with ${scan.baseRef} (${shortSha(scan.base)})`,
    fullRun: null,
    fates: SUITES.map((suite) => {
      // decideSuites answers for every SuiteName, so a miss is a broken invariant, not a case.
      const decision = decisions.get(suite.name)
      if (!decision)
        throw new Error(`decideSuites gave no decision for suite "${suite.name}"`)
      return skipFlag(decision.run
        ? { suite, run: true, reason: decision.reason }
        : { suite, run: false, by: 'selector', reason: decision.reason })
    }),
  }
}

/** Where the Playwright specs live: `testDir` in playwright.config.ts. */
export const E2E_SPEC_FOLDER = 'test/playwright'
// Playwright's default `testMatch`, which the config keeps.
const E2E_SPEC_FILE = /\.(?:spec|test)\.[cm]?[jt]sx?$/

/**
 * Pure. The E2E spec files a light sweep runs: the changed ones that are
 * files now, so an added or edited spec and a rename's new path, never a
 * deleted one. A changed source file brings in no spec: the full gate carries
 * E2E for those.
 */
export function changedE2eSpecs(changed: readonly ChangedFile[], exists: (file: string) => boolean): string[] {
  const paths = changed.map(change => typeof change === 'string' ? change : change.to)
  return [...new Set(paths)]
    .filter(file => file.startsWith(`${E2E_SPEC_FOLDER}/`) && E2E_SPEC_FILE.test(file) && exists(file))
    .sort()
}

/**
 * Pure. A spec file's path as the filter Playwright reads it as: a regular
 * expression, so the path is escaped to match itself and nothing else. Unescaped,
 * `notes/[id].spec.ts` is a character class that matches no such file.
 */
export function e2eSpecFilter(file: string): string {
  return file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The spec files each test suite of a light sweep runs: `check` has none, it always runs whole. */
export type LightTests = Record<RelatedSuite | 'e2e', readonly string[]>

/** Pure. The suites `--only` and `--skip` leave a light sweep: what its preflight checks for, before the related tests are known. */
export function lightCandidates(opts: Pick<SweepOptions, 'only' | 'skip'>): Suite[] {
  return SUITES.filter(suite => flagFate(opts, suite) === null)
}

function specFiles(n: number): string {
  return `${n} spec file${n === 1 ? '' : 's'}`
}

/**
 * Pure. The plan of a light sweep. `check` always runs, whole: the guards,
 * lint and typecheck have no narrower form. `unit`, `be` and `fe` run the spec
 * files related to the changed files (`tests`, from related-tests.ts), and
 * `e2e` the spec files that were themselves changed (`changedE2eSpecs`), each
 * as an exact filter. A suite with none is skipped, and that is no failure. No branch and no empty
 * diff turns this into a full run: a light sweep never runs a whole suite.
 * `--only` and `--skip` narrow it.
 */
export function planLight(opts: Pick<SweepOptions, 'only' | 'skip'>, scan: Extract<ChangeScan, { ok: true }>, tests: LightTests): SweepPlan {
  const since = `since the merge base with ${scan.baseRef} (${shortSha(scan.base)})`
  const fateOf = (suite: Suite): SuiteFate => {
    if (suite.name === 'check')
      return { suite, run: true, reason: 'always runs, whole' }
    const e2e = suite.name === 'e2e'
    const files = tests[suite.name]
    if (files.length) {
      return e2e
        ? { suite, run: true, reason: `${specFiles(files.length)} added or changed`, args: files.map(e2eSpecFilter) }
        : { suite, run: true, reason: `${specFiles(files.length)} related to the changed files`, args: files }
    }
    const reason = !scan.files.length
      ? `nothing changed ${since}`
      : e2e ? 'no E2E spec file was added or changed' : 'no test is related to the changed files'
    return { suite, run: false, by: 'related', reason }
  }
  return {
    mode: `the light check, from ${scan.files.length} changed file(s) ${since}`,
    fullRun: null,
    fates: SUITES.map(suite => flagFate(opts, suite) ?? fateOf(suite)),
  }
}

/**
 * Pure. The line that says how the suites were chosen: a warning when the
 * full run was forced on the operator, info when they chose it or the
 * selector decided. Reads `fullRun.kind`, so rewording a reason moves nothing.
 */
export function selectionNotice(plan: SweepPlan): { level: 'warn' | 'info', text: string } {
  return plan.fullRun !== null && plan.fullRun.kind !== 'all'
    ? { level: 'warn', text: `Selection off, ${plan.mode}.` }
    : { level: 'info', text: `Selection: ${plan.mode}.` }
}

export const FALLBACK_TAIL_LINES = 30

function tail(lines: string[]): string[] {
  const kept = lines.filter(l => l.trim())
  const last = kept.slice(-FALLBACK_TAIL_LINES)
  return [`(no failure markers found; the last ${last.length} line(s) of the log)`, ...last]
}

function pushUnique(out: string[], line: string): void {
  if (!out.includes(line))
    out.push(line)
}

// A line that opens a vitest failure block or a `bin/` script's own failure
// line (`ui.fail` prints `×` without a TTY, `✖` with one).
const UI_FAIL = /^\s*[×✖✘] \S/
const VITEST_FAIL = /^\s*FAIL\s+\S/
const VITEST_SUMMARY = /^\s*(Test Files|Tests|Errors)\s+\d/
const ERROR_LINE = /^\s*(?:[A-Z]\w*)?Error\b[: ]/

// A full `bin/test-fe`, `bin/test-be` or `bin/test-e2e` that failed reruns its
// failed files alone. Its first pass then names files that only failed under
// load, so the lines that count start at the rerun marker: the rerun's own
// failures and counts, then one verdict line per file.
function afterLastRerun(lines: string[]): string[] {
  const at = lines.findLastIndex(l => l.includes(RERUN_MARKER))
  return at === -1 ? lines : lines.slice(at)
}

function vitestFailures(all: string[]): string[] {
  const lines = afterLastRerun(all)
  const out: string[] = []
  let wantReason = false
  for (const line of lines) {
    if (isVerdictLine(line)) {
      out.push(line.trim())
      wantReason = false
    }
    else if (VITEST_FAIL.test(line)) {
      pushUnique(out, line.trim())
      wantReason = true
    }
    else if (wantReason && ERROR_LINE.test(line)) {
      out.push(`    ${line.trim()}`)
      wantReason = false
    }
    else if (VITEST_SUMMARY.test(line)) {
      out.push(line.trim())
    }
  }
  return out
}

const TSC_ERROR = /\berror TS\d+:/
const TSC_SUMMARY = /^Found \d+ errors?/
const ESLINT_PROBLEM = /^\s+\d+:\d+\s+(error|warning)\s/
const ESLINT_PATH = /^\S+\.(?:[cm]?[jt]sx?|vue|json|md|ya?ml)$/

function checkFailures(lines: string[]): string[] {
  const out: string[] = []
  let pendingPath: string | null = null
  for (const line of lines) {
    if (ESLINT_PATH.test(line)) {
      pendingPath = line.trim()
    }
    else if (ESLINT_PROBLEM.test(line)) {
      if (pendingPath !== null) {
        out.push(pendingPath)
        pendingPath = null
      }
      out.push(`    ${line.trim()}`)
    }
    else if (TSC_ERROR.test(line) || TSC_SUMMARY.test(line) || UI_FAIL.test(line)) {
      pushUnique(out, line.trim())
    }
  }
  return out
}

const PW_SUMMARY = /^\s+\d+ (failed|flaky|interrupted|did not run)\b/
const PW_LISTED = /^\s+\[[^\]]+\] › /
const PW_PASSED = /^\s+\d+ (passed|skipped)\b/
// The dev server's own warnings and errors. They matter only when Playwright
// never reached its summary: a dev server that never answered says nothing
// but "Timed out waiting ... from config.webServer", and the reason is in
// these lines — a host install behind the lockfile prints "could not be
// resolved" for each new package, then nothing. Once the run has a summary,
// the failing tests name themselves and the server chatter is noise.
const PW_WEBSERVER_WARN = /^\[WebServer\].*\b(WARN|ERROR)\b/

function playwrightFailures(all: string[]): string[] {
  const lines = afterLastRerun(all)
  const out: string[] = []
  const webServer: string[] = []
  let inList = false
  let reachedSummary = false
  for (const line of lines) {
    if (isVerdictLine(line)) {
      out.push(line.trim())
      inList = false
    }
    else if (PW_SUMMARY.test(line)) {
      out.push(line.trim())
      inList = true
      reachedSummary = true
    }
    else if (inList && PW_LISTED.test(line)) {
      out.push(`    ${line.trim()}`)
    }
    else if (inList && (PW_PASSED.test(line) || !line.trim())) {
      inList = false
    }
    else if (PW_PASSED.test(line)) {
      reachedSummary = true
    }
    else if (PW_WEBSERVER_WARN.test(line)) {
      pushUnique(webServer, line.trim())
    }
    else if (UI_FAIL.test(line) || ERROR_LINE.test(line)) {
      pushUnique(out, line.trim())
    }
  }
  return reachedSummary ? out : [...webServer, ...out]
}

/**
 * The lines of a failed suite's output that say what failed. For a run that
 * reached its reporter that is the failing test names (with a one-line reason
 * for vitest) and the pass/fail counts; for `check`, the type and lint errors
 * and the guards' messages. A run that died before any reporter — a missing
 * container, a crashed collector — has no such markers, and the last lines of
 * its log stand in.
 */
export function extractFailures(kind: SuiteKind, output: string): string[] {
  const lines = stripAnsi(output).split('\n').map(l => l.replace(/\s+$/, ''))
  const found = kind === 'vitest'
    ? vitestFailures(lines)
    : kind === 'check'
      ? checkFailures(lines)
      : playwrightFailures(lines)
  return found.length ? found : tail(lines)
}

/**
 * The per-file verdicts a vitest or Playwright runner printed after rerunning
 * its failed files alone, as the sweep reprints them. A suite that passed
 * with load flakes has only `passed alone` lines; one that failed has at
 * least one `failed alone`. Empty for any other run.
 */
export function rerunVerdicts(kind: SuiteKind, output: string): Verdict[] {
  if (kind !== 'vitest' && kind !== 'playwright')
    return []
  return parseVerdicts(afterLastRerun(stripAnsi(output).split('\n')))
}

// The verdict a suite's own watchdog prints for a step it stopped (hung-suite.ts's `hungLine`).
const OWN_HANG = /^\s*[×✖✘] (\S+) hung after (.+): it printed nothing for \S+ and was killed\s*$/

/**
 * Pure. Where a suite that exited `HUNG_EXIT` said its own watchdog stopped it
 * (`test-be` and `test-fe` watch their container steps), or null when it said
 * no such thing: the code alone does not make a hang, since a suite may exit
 * 124 by itself.
 */
export function ownHang(code: number, output: string): string | null {
  if (code !== HUNG_EXIT)
    return null
  const lines = stripAnsi(output).split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = OWN_HANG.exec(lines[i]!)
    if (match)
      return match[2]!
  }
  return null
}

export interface SuiteResult {
  suite: Suite
  /** `HUNG_EXIT` for a hung suite, whatever its killed process reported. */
  code: number
  elapsedMs: number
  logPath: string
  output: string
  /** Set when the suite printed nothing for the idle limit and was killed. */
  hung?: HungSuite
}

/** Pure. The sweep's exit code: 0, `HUNG_EXIT` when a suite hung, 1 for any other failure. */
export function sweepExitCode(results: readonly Pick<SuiteResult, 'code' | 'hung'>[]): number {
  if (results.some(r => r.hung))
    return HUNG_EXIT
  return results.some(r => r.code !== 0) ? 1 : 0
}

/** Pure. The suite names of the failures banner; a hung one says so. */
export function failedNames(failed: readonly Pick<SuiteResult, 'suite' | 'hung'>[]): string {
  return failed.map(r => r.hung ? `${r.suite.name} (hung)` : r.suite.name).join(', ')
}

/**
 * Pure. The last line of a red sweep: the exact command that reruns the suites
 * that failed, hung ones among them, in sweep order. A sweep session copies the
 * names from it into its merge report's `failed` list, so it is one line, with
 * nothing before or after the command. `app` is the runner's name, app.json's.
 * A light sweep's line stays light, with its `--since`: rerunning what failed
 * must not turn into a whole suite.
 */
export function rerunCommand(app: string, failed: readonly Pick<SuiteResult, 'suite'>[], light: Pick<SweepOptions, 'since'> | null = null): string {
  const names = SUITES.filter(s => failed.some(r => r.suite.name === s.name)).map(s => s.name)
  const mode = light === null ? '' : `--light ${light.since === null ? '' : `--since ${light.since} `}`
  return `./${app} verification-sweep ${mode}--only ${names.join(',')}`
}
