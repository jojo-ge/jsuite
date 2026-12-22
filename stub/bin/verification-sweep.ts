#!/usr/bin/env -S pnpm exec tsx
import type { WatchedChild } from './lib/idle-watchdog.js'
import type { Suite, SuiteResult, SweepOptions } from './lib/verification-sweep.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { hostChanges } from './lib/changed-files.js'
import { activeStack, suiteTagVarFor } from './lib/docker.js'
import { acquireSuiteLock, SKIP_LOCKS_VAR } from './lib/host-lock.js'
import { formatElapsed, HUNG_EXIT, hungAfter, hungLine, suiteIdleMs } from './lib/hung-suite.js'
import { spawnWatched } from './lib/idle-watchdog.js'
import { formatVerdicts } from './lib/rerun-verdicts.js'
import { killTaggedInApp } from './lib/suite-tag.js'
import { runPreflightedSweep } from './lib/sweep-preflight.js'
import { banner, bold, cyan, dim, fail, gray, info, step, success, warn } from './lib/ui.js'
import { besideEnv, describeStages, extractFailures, failedNames, needsChangeScan, ownHang, parseSweepArgs, planStages, planSweep, rerunCommand, rerunVerdicts, selectionNotice, SUITES, SWEEP_IDLE_MARGIN_MS, sweepExitCode, USAGE } from './lib/verification-sweep.js'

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
const plan = planSweep(opts, needsChangeScan(opts) ? hostChanges(ctx.projectDir, { since: opts.since ?? undefined }) : null)
const suites = plan.fates.flatMap(f => f.run ? [f.suite] : [])
const selectorSkips = plan.fates.filter(f => !f.run && f.by === 'selector')
const flagSkips = plan.fates.filter(f => !f.run && f.by === 'skip')

banner('Verification Sweep')
info(`Stack: ${ctx.projectName} at ${ctx.projectDir}`)
const notice = selectionNotice(plan)
if (notice.level === 'warn')
  warn(notice.text)
else
  info(notice.text)
for (const fate of plan.fates) {
  if (fate.run && plan.fullRun === null)
    info(`run  ${bold(fate.suite.name)} ${gray(fate.reason)}`)
  else if (!fate.run && fate.by === 'selector')
    info(`skip ${bold(fate.suite.name)} ${gray(fate.reason)}`)
}
for (const fate of flagSkips)
  info(`skip ${bold(fate.suite.name)} ${gray(fate.reason)}`)
if (!suites.length) {
  fail('No suites selected.')
  process.exit(2)
}
const stages = planStages(suites, opts.serial)
const sideBySide = stages.some(stage => stage.length > 1)
// The suites of a stage with more than one lane: each runs beside another suite.
const beside = new Set(stages.filter(stage => stage.length > 1).flat(2).map(s => s.name))
const feWorkers = besideEnv({ name: 'fe' }, beside.has('fe')).VITEST_MAX_WORKERS
info(sideBySide
  ? `Suites, \`|\` for side by side: ${describeStages(stages)}${feWorkers ? `; fe on ${feWorkers} workers` : ''}`
  : `Suites: ${suites.map(s => s.name).join(', ')}`)

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), `${app}-verification-sweep-`))
info(`Logs: ${logDir}`)
info(`Idle limit: a suite that prints nothing for ${formatElapsed(idleMs)} is killed and reported as hung.`)
console.log()

// The sweep holds the machine's suite lock and the slot's for the whole pass
// (below), so the suites it spawns must not queue on them behind their own
// parent. That also keeps a suite's idle timer off any queue: a suite never
// waits on a lock. The tag names the suite's processes in the container, for
// the kill after a hang.
function envFor(suite: Suite, tag: string): NodeJS.ProcessEnv {
  return { ...process.env, [SKIP_LOCKS_VAR]: '1', [suiteTagVarFor(app)]: tag, ...besideEnv(suite, beside.has(suite.name)) }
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
function liveWriter(suite: Suite): (chunk: Buffer) => void {
  if (!sideBySide)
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
async function runSuite(suite: Suite): Promise<SuiteResult> {
  const logPath = path.join(logDir, `${suite.name}.log`)
  const log = fs.openSync(logPath, 'w')
  try {
    return await watchSuite(suite, logPath, log)
  }
  finally {
    fs.closeSync(log)
  }
}

async function watchSuite(suite: Suite, logPath: string, log: number): Promise<SuiteResult> {
  const chunks: Buffer[] = []
  const start = Date.now()
  const tag = randomUUID()
  const live = opts.verbose ? liveWriter(suite) : null
  const onOutput = (chunk: Buffer) => {
    chunks.push(chunk)
    fs.writeSync(log, chunk)
    live?.(chunk)
  }
  const child = spawnWatched(path.join(binDir, suite.script), [], {
    cwd: process.cwd(),
    env: envFor(suite, tag),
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
async function runLane(lane: readonly Suite[]): Promise<SuiteResult[]> {
  const results: SuiteResult[] = []
  for (const suite of lane) {
    if (interrupted)
      break
    step(`${bold(suite.name)} ${gray(`bin/${suite.script}`)}`)
    const result = await runSuite(suite)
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
async function runEverySuite(): Promise<SuiteResult[]> {
  const start = Date.now()
  const results: SuiteResult[] = []
  for (const stage of stages) {
    if (interrupted)
      break
    results.push(...(await Promise.all(stage.map(runLane))).flat())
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
// the app on the machine at a time), then the suites.
const results = await runPreflightedSweep(ctx, suites, {
  acquireLock: () => acquireSuiteLock('bin/verification-sweep'),
  runSuites: runEverySuite,
})

const failed = results.filter(r => r.code !== 0)
const skippedNote = [
  selectorSkips.length ? `skipped by selection: ${selectorSkips.map(f => f.suite.name).join(', ')}` : '',
  flagSkips.length ? `skipped by --skip: ${flagSkips.map(f => f.suite.name).join(', ')}` : '',
].filter(Boolean).join('; ')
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
process.stdout.write(`${rerunCommand(app, failed)}\n`, () => process.exit(sweepExitCode(results)))
