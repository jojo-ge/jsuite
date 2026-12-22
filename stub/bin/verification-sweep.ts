#!/usr/bin/env -S pnpm exec tsx
import type { ChangeScan } from './lib/changed-files.js'
import type { WatchedChild } from './lib/idle-watchdog.js'
import type { Suite, SuiteResult, SweepOptions, SweepPlan } from './lib/verification-sweep.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { hostChanges } from './lib/changed-files.js'
import { activeStack, suiteTagVarFor } from './lib/docker.js'
import { acquireHostLock, acquireSuiteLock, skipLocksVarFor } from './lib/host-lock.js'
import { formatElapsed, HUNG_EXIT, hungAfter, hungLine, suiteIdleMs } from './lib/hung-suite.js'
import { spawnWatched } from './lib/idle-watchdog.js'
import { listRelatedTests, RELATED_PROJECTS, relatedSources } from './lib/related-tests.js'
import { formatVerdicts } from './lib/rerun-verdicts.js'
import { killTaggedInApp } from './lib/suite-tag.js'
import { runPreflightedSweep } from './lib/sweep-preflight.js'
import { banner, bold, cyan, dim, fail, gray, info, step, success, warn } from './lib/ui.js'
import { besideEnv, changedE2eSpecs, describeStages, extractFailures, failedNames, LIGHT_STAGES, lightCandidates, needsChangeScan, ownHang, parseSweepArgs, planLight, planStages, planSweep, rerunCommand, rerunVerdicts, selectionNotice, STAGES, SUITES, SWEEP_IDLE_MARGIN_MS, sweepExitCode, USAGE } from './lib/verification-sweep.js'

// Every suite is one of the sibling scripts, run as its own process with its
// output captured to a log. The suites run in stages, and the lanes of a stage
// run side by side (`STAGES` in lib/verification-sweep.ts says which, and why);
// `--serial` runs them in turn. The sweep itself prints one progress line per
// suite and, at the end, the failures only — each under the suite it came
// from — and, as its very last line, the command that reruns the suites that
// failed. The scripts keep their own behaviour, so what passes here passes
// when run by hand, and a suite's quirks (the browser check, test-be's schema
// reset, the judged reruns) live in one place.
//
// Which suites run is the selector's call (lib/suite-selection.ts): the changed
// files are read from git here, on the host, and a suite they cannot reach is
// skipped with its reason printed. `--all`, `--only`, the default branch, a
// `proj/…` integration branch (checked out, or detached at its tip), an empty
// diff and any git failure turn selection off.
//
// `--light` is the light check of a merge: `check`, then in each test suite only
// the spec files the changed files relate to, which vitest lists in the app
// container (lib/related-tests.ts), and in `e2e` only the spec files that were
// themselves changed. It never runs a whole suite, so it takes the slot's lock
// and never the machine's, and a suite with no related test is skipped.
//
// A suite that prints nothing for the idle limit is hung: it is killed, on the
// host and in the container, reported as hung, and the sweep goes on to the
// next suite of its lane, as after a failure. Without that, one hung vitest
// holds the machine's suite lock for hours, and every full run of the app
// queues behind it.

let opts: SweepOptions
try {
  opts = parseSweepArgs(process.argv.slice(2))
}
catch (err) {
  fail(err instanceof Error ? err.message : String(err))
  process.exit(2)
}
if (opts.help) {
  console.log(USAGE)
  process.exit(0)
}
// Read before the preflight and the lock, so a bad value never waits its turn to fail.
let idleMs: number
try {
  idleMs = suiteIdleMs(process.env)
}
catch (err) {
  fail(err instanceof Error ? err.message : String(err))
  process.exit(2)
}

const ctx = activeStack()
const app = ctx.app.name
const binDir = fileURLToPath(new URL('.', import.meta.url))
// The changed files come from git here, on the host, for the selection and for a light sweep alike.
const scan = needsChangeScan(opts) ? hostChanges(ctx.projectDir, { since: opts.since ?? undefined }) : null

banner('Verification Sweep')
info(`Stack: ${ctx.projectName} at ${ctx.projectDir}`)

/** What one sweep runs: the plan, and the plan as stages of lanes. */
interface Pass {
  plan: SweepPlan
  suites: Suite[]
  stages: Suite[][][]
  /** Whether any stage has more than one lane. */
  sideBySide: boolean
  /** The suites of a stage with more than one lane: each runs beside another suite. */
  beside: Set<string>
  /** What each suite's script is handed: nothing, or a light sweep's spec files. */
  args: Map<string, readonly string[]>
}

/** How many of a light suite's spec files the plan lists; the rest are in the suite's log. */
const LISTED_SPEC_FILES = 10

// Prints the plan, and ends the sweep when it holds nothing to run.
function announce(plan: SweepPlan): Pass {
  const suites = plan.fates.flatMap(f => f.run ? [f.suite] : [])
  const notice = selectionNotice(plan)
  if (notice.level === 'warn')
    warn(notice.text)
  else
    info(notice.text)
  for (const fate of plan.fates) {
    if (fate.run && plan.fullRun === null) {
      info(`run  ${bold(fate.suite.name)} ${gray(fate.reason)}`)
      for (const file of fate.args?.slice(0, LISTED_SPEC_FILES) ?? [])
        info(`       ${gray(file)}`)
      if (fate.args && fate.args.length > LISTED_SPEC_FILES)
        info(`       ${gray(`and ${fate.args.length - LISTED_SPEC_FILES} more`)}`)
    }
    else if (!fate.run && (fate.by === 'selector' || fate.by === 'related')) {
      info(`skip ${bold(fate.suite.name)} ${gray(fate.reason)}`)
    }
  }
  for (const fate of plan.fates) {
    if (!fate.run && fate.by === 'skip')
      info(`skip ${bold(fate.suite.name)} ${gray(fate.reason)}`)
  }
  if (!suites.length) {
    // A light sweep whose suites have no related test has nothing to fail: skipped is not red.
    const unrelated = plan.fates.flatMap(f => !f.run && f.by === 'related' ? [f.suite.name] : [])
    if (unrelated.length) {
      console.log()
      success(`Nothing to run. Skipped, no related test: ${unrelated.join(', ')}.`)
      process.exit(0)
    }
    fail('No suites selected.')
    process.exit(2)
  }
  const stages = planStages(suites, opts.serial, opts.light ? LIGHT_STAGES : STAGES)
  const sideBySide = stages.some(stage => stage.length > 1)
  const beside = new Set(stages.filter(stage => stage.length > 1).flat(2).map(s => s.name))
  const feWorkers = besideEnv({ name: 'fe' }, beside.has('fe')).VITEST_MAX_WORKERS
  info(sideBySide
    ? `Suites, \`|\` for side by side: ${describeStages(stages)}${feWorkers ? `; fe on ${feWorkers} workers` : ''}`
    : `Suites: ${stages.flat(2).map(s => s.name).join(', ')}`)
  const args = new Map(plan.fates.flatMap(f => f.run && f.args ? [[f.suite.name, f.args] as const] : []))
  return { plan, suites, stages, sideBySide, beside, args }
}

// A light sweep plans under its lock: the related spec files come from vitest in
// the app container, which the preflight has just found up. A listing that fails
// ends it with nothing run: it never falls back to a whole suite.
function lightPass(changes: Extract<ChangeScan, { ok: true }>): Pass {
  const wanted = lightCandidates(opts).some(suite => suite.name in RELATED_PROJECTS)
  const sources = wanted ? relatedSources(changes.files) : []
  if (sources.length)
    step(`Listing the spec files related to ${sources.length} changed file(s)...`)
  const listing = listRelatedTests(ctx, sources)
  if (!listing.ok) {
    fail(`The related spec files could not be listed.\n${listing.error}`)
    info('No suite ran.')
    process.exit(2)
  }
  const e2e = changedE2eSpecs(changes.files, file => fs.existsSync(path.join(ctx.projectDir, file)))
  return announce(planLight(opts, changes, { ...listing.tests, e2e }))
}

/** A sweep before its lock: the suites it may run, which the preflight checks for, and the step that plans the pass under the lock. */
interface Planning {
  candidates: readonly Suite[]
  plan: () => Pass
}

function planning(): Planning {
  if (!opts.light) {
    // The selection is planned here, before the preflight, so a sweep with nothing selected never waits on a lock.
    const pass = announce(planSweep(opts, scan))
    return { candidates: pass.suites, plan: () => pass }
  }
  // Before the preflight and the lock too: with no changed files to read, a light sweep runs nothing.
  if (scan === null || !scan.ok) {
    fail(`--light reads the changed files from git, and git failed (${scan?.error ?? 'no scan'}).`)
    info('No suite ran.')
    process.exit(2)
  }
  const changes = scan
  return { candidates: lightCandidates(opts), plan: () => lightPass(changes) }
}
const planned = planning()

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), `${app}-verification-sweep-`))
info(`Logs: ${logDir}`)
info(`Idle limit: a suite that prints nothing for ${formatElapsed(idleMs)} is killed and reported as hung.`)
console.log()

// The sweep holds the machine's suite lock and the slot's for the whole pass
// (below), so the suites it spawns must not queue on them behind their own
// parent. That also keeps a suite's idle timer off any queue: a suite never
// waits on a lock. The tag names the suite's processes in the container, for
// the kill after a hang.
function envFor(pass: Pass, suite: Suite, tag: string): NodeJS.ProcessEnv {
  return { ...process.env, [skipLocksVarFor(app)]: '1', [suiteTagVarFor(app)]: tag, ...besideEnv(suite, pass.beside.has(suite.name)) }
}

// A suite runs in a process group of its own (idle-watchdog.ts), so the terminal's
// Ctrl-C reaches only the sweep, which hands the signal to the group of every
// suite that runs, one per lane.
const running = new Set<WatchedChild>()
let interrupted = false
let interruptCode = 130
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  process.on(signal, () => {
    interrupted = true
    interruptCode = code
    const reached = [...running].filter(child => child.signalGroup(signal))
    if (!reached.length)
      process.exit(code)
  })
}

// `--verbose` beside lanes: each line names its suite, since the lanes print at once.
function liveWriter(pass: Pass, suite: Suite): (chunk: Buffer) => void {
  if (!pass.sideBySide)
    return chunk => process.stdout.write(chunk)
  let partial = ''
  return (chunk) => {
    const lines = (partial + chunk.toString('utf8')).split('\n')
    partial = lines.pop() ?? ''
    for (const line of lines)
      process.stdout.write(`${gray(`[${suite.name}]`)} ${line}\n`)
  }
}

// The idle timer starts at the spawn, inside `spawnWatched`. `runEverySuite` is
// reached only after the locks are taken, so the timer never runs in the queue.
// The sweep's own limit is a margin past the suites' (SWEEP_IDLE_MARGIN_MS):
// `test-be` and `test-fe` stop a silent container step themselves, and say where.
async function runSuite(pass: Pass, suite: Suite): Promise<SuiteResult> {
  const logPath = path.join(logDir, `${suite.name}.log`)
  const log = fs.openSync(logPath, 'w')
  try {
    return await watchSuite(pass, suite, logPath, log)
  }
  finally {
    fs.closeSync(log)
  }
}

async function watchSuite(pass: Pass, suite: Suite, logPath: string, log: number): Promise<SuiteResult> {
  const chunks: Buffer[] = []
  const start = Date.now()
  const tag = randomUUID()
  const live = opts.verbose ? liveWriter(pass, suite) : null
  const onOutput = (chunk: Buffer) => {
    chunks.push(chunk)
    fs.writeSync(log, chunk)
    live?.(chunk)
  }
  // A light sweep hands the suite its spec files: a filtered run of the same script.
  const child = spawnWatched(path.join(binDir, suite.script), [...pass.args.get(suite.name) ?? []], {
    cwd: process.cwd(),
    env: envFor(pass, suite, tag),
    idleMs: idleMs + SWEEP_IDLE_MARGIN_MS,
    onOutput,
  })
  running.add(child)
  const exit = await child.done
  running.delete(child)
  const output = Buffer.concat(chunks).toString('utf8')
  const elapsedMs = Date.now() - start

  // The suite's own watchdog stopped a container step: it printed where, and killed what the step left.
  const own = interrupted ? null : ownHang(exit.code, output)
  if (own !== null) {
    const hung = { after: own, idleMs }
    fail(`${suite.name} ${hungLine(hung)} ${dim(`(${formatElapsed(elapsedMs)})`)}`)
    return { suite, code: HUNG_EXIT, elapsedMs, logPath, output, hung }
  }
  if (!exit.hung || interrupted) {
    return { suite, code: exit.code, elapsedMs, logPath, output }
  }

  const hung = { after: hungAfter(suite.kind, output), idleMs: idleMs + SWEEP_IDLE_MARGIN_MS }
  fail(`${suite.name} ${hungLine(hung)} ${dim(`(${formatElapsed(elapsedMs)})`)}`)
  const notes = [`${suite.name} ${hungLine(hung)}. Its process group got SIGTERM, then SIGKILL.`]
  // E2E runs on the host; every other suite execs into the `app` container, where
  // a process outlives the docker client that started it (suite-tag.ts).
  if (suite.name !== 'e2e') {
    const killed = killTaggedInApp(ctx, tag)
    if (killed === null) {
      notes.push('The app container could not be scanned for the processes it left; look with `docker top`.')
      warn(notes.at(-1)!)
    }
    else {
      notes.push(`Killed ${killed} process(es) it left in the app container.`)
      info(notes.at(-1)!)
    }
  }
  fs.writeSync(log, `\n[verification-sweep] ${notes.join(' ')}\n`)
  return { suite, code: HUNG_EXIT, elapsedMs, logPath, output, hung }
}

// One lane: its suites in turn. A failed or hung suite does not stop the lane.
async function runLane(pass: Pass, lane: readonly Suite[]): Promise<SuiteResult[]> {
  const results: SuiteResult[] = []
  for (const suite of lane) {
    if (interrupted)
      break
    step(`${bold(suite.name)} ${gray(`bin/${suite.script}`)}`)
    const result = await runSuite(pass, suite)
    results.push(result)
    if (interrupted)
      break
    // `runSuite` printed a hung suite's line, beside what it killed.
    if (result.hung)
      continue
    if (result.code === 0) {
      // A full vitest or E2E suite that passed after its rerun forgave its load
      // flakes; name them, so the pass says what it forgave.
      const flakes = rerunVerdicts(suite.kind, result.output)
      success(`${suite.name} passed ${dim(`(${formatElapsed(result.elapsedMs)})`)}${flakes.length ? `, ${flakes.length} load flake(s) passed alone:` : ''}`)
      for (const line of formatVerdicts(flakes))
        console.log(`  ${line}`)
    }
    else {
      fail(`${suite.name} failed with exit ${result.code} ${dim(`(${formatElapsed(result.elapsedMs)})`)}`)
    }
  }
  return results
}

// The stages in turn, the lanes of each at once. The results come back in sweep
// order, whatever the lanes.
async function runEverySuite(pass: Pass): Promise<SuiteResult[]> {
  const start = Date.now()
  const results: SuiteResult[] = []
  for (const stage of pass.stages) {
    if (interrupted)
      break
    results.push(...(await Promise.all(stage.map(lane => runLane(pass, lane)))).flat())
  }
  if (interrupted) {
    console.log()
    warn(`Interrupted. Logs: ${logDir}`)
    process.exit(interruptCode)
  }
  const order = (r: SuiteResult): number => SUITES.findIndex(s => s.name === r.suite.name)
  results.sort((a, b) => order(a) - order(b))
  const sum = results.reduce((ms, r) => ms + r.elapsedMs, 0)
  console.log()
  info(`Wall time: ${formatElapsed(Date.now() - start)}. The suites' own times add up to ${formatElapsed(sum)}.`)
  return results
}

// The preflight, then the machine's suite lock and the slot's (one whole pass of
// the app on the machine at a time), then the suites. A light sweep runs no
// whole suite, so it takes the slot's lock alone, as `check` does: it never
// queues behind another checkout's full suite.
const { pass, results } = await runPreflightedSweep(ctx, planned.candidates, {
  acquireLock: () => opts.light ? acquireHostLock(ctx, 'bin/verification-sweep --light') : acquireSuiteLock(ctx, 'bin/verification-sweep'),
  runSuites: async () => {
    const pass = planned.plan()
    return { pass, results: await runEverySuite(pass) }
  },
})

const failed = results.filter(r => r.code !== 0)
const skippedNote = ([['selector', 'skipped by selection'], ['related', 'skipped, no related test'], ['skip', 'skipped by --skip']] as const)
  .flatMap(([by, words]) => {
    const names = pass.plan.fates.flatMap(f => !f.run && f.by === by ? [f.suite.name] : [])
    return names.length ? [`${words}: ${names.join(', ')}`] : []
  })
  .join('; ')
console.log()
if (!failed.length) {
  success(`All ${results.length} suite(s) passed: ${results.map(r => r.suite.name).join(', ')}.${skippedNote ? ` ${skippedNote[0]!.toUpperCase()}${skippedNote.slice(1)}.` : ''}`)
  process.exit(0)
}

banner(`Failures: ${failedNames(failed)}`)
for (const result of failed) {
  console.log(`  ${cyan(bold(result.suite.name))} ${gray(`bin/${result.suite.script}, ${result.hung ? hungLine(result.hung) : `exit ${result.code}`}, ${formatElapsed(result.elapsedMs)}`)}`)
  info(`log: ${result.logPath}`)
  const lines = opts.details ? result.output.split('\n') : extractFailures(result.suite.kind, result.output)
  for (const line of lines)
    console.log(`    ${line}`)
  console.log()
}
const hungSuites = failed.filter(r => r.hung)
fail(`${failed.length} of ${results.length} suite(s) failed${hungSuites.length ? `, ${hungSuites.length} of them hung (${hungSuites.map(r => r.suite.name).join(', ')})` : ''}.${skippedNote ? ` Passed: ${results.filter(r => r.code === 0).map(r => r.suite.name).join(', ') || 'none'}; ${skippedNote}.` : ''}`)
// The last line: the exact command that reruns what failed, plain, for a sweep session to copy.
// The exit waits for it to be written: on a pipe, an exit straight after a write can cut it off.
// 1 for failures; `HUNG_EXIT` when a suite hung, so a caller can tell "red" from "not known".
process.stdout.write(`${rerunCommand(app, failed, opts.light ? opts : null)}\n`, () => process.exit(sweepExitCode(results)))
