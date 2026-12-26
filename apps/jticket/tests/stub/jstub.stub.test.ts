// `jsuite stub test` (TICK-1653, DOC-305): does the stub still make a working
// app? It makes a throwaway app with `jsuite stub new`, driven through its
// flags as a person would at a prompt, checks it from outside — the files it
// holds, the command's exit code, the pages its stack serves — and removes
// everything it made when it ends, passed or failed. The wizard's own smoke
// test is the app's sweep (TICK-1666, TICK-1685): at the full level — no
// `--only` — `verification-sweep --all`, and with `--only <suites>` those
// suites of it, through the wizard's `--smoke`. `--only check,unit` is the
// light level: no database suite, no Playwright spec, and only the `app`
// container started (`APP_ALONE_SUITES`, the wizard's `--start-app-only`).
// The wizard then makes the app's first commit, which the test reads and
// never makes itself: one commit, naming this checkout's jSuite commit, and
// no remote. The wizard leaves out its jTicket step (`--no-jticket-setup`),
// and its last line names that step as the one left. After the
// sweep, the test's own `slots` check (TICK-1671) makes slot 1 and reads its
// page on the slot's `localhost` port, then makes a sandbox, runs a filtered
// backend spec in it with no test database URL in the shell, and removes it
// with the one teardown command; slot 1 goes with the app at the end, its dev
// server and its `<name>-slot-1` project with it. `--only slots` runs it alone.
// Then the `fleet` check (TICK-1676) cuts a sandbox inside slot 1 (making the
// slot when `slots` did not), runs the app's Fleet `state` and `locks`
// commands as jTicket would, passes their output through jTicket's own
// `cleanFleetState` and `cleanFleetLocks`, and fails when either refuses it or
// the state lacks the main checkout, slot 1 or the sandbox as its child. It
// registers nothing in jTicket. `--only fleet` runs it alone. Then the
// `jticket` check (TICK-1681) reads the calls the app's `jticket-setup` would
// send, off its own `jticket-setup --print`, which sends none, and passes the guide and
// the Fleet record through jTicket's own readers: it fails unless
// `guideSlotVar` answers `slot_environment` from the guide's "Project
// variables" section, and for each source either lists that the app lacks.
// `--only jticket` runs it alone.
//
// Last, at the full level only, the Nuxt UI shape (TICK-1686): the default
// app is removed, the lock kept, and a second app is made with `--nuxt-ui`,
// its smoke test that shape's `check`, `fe` and `e2e`. Its install is the
// wizard's frozen one from the option's own lockfile (bin/stub-nuxt-ui), so
// a lockfile out of step with the stub's package.json fails the run there.
//
// Not part of `pnpm test`: it runs under vitest.stub.config.ts, which
// `jsuite stub test` (bin/stub.mjs) runs with its flags in the environment —
// JSTUB_TEST_KEEP=1 for `--keep`, JSTUB_TEST_ONLY=<suites> for `--only`.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acquireLock,
  appCommitted,
  appDir,
  appHistory,
  COMMIT_IDENTITY,
  composeProjects,
  dockerAnswers,
  environmentPort,
  endRun,
  FLEET_LOCKS_ARGV,
  FLEET_LOCKS_TIMEOUT_MS,
  FLEET_STATE_ARGV,
  FLEET_STATE_TIMEOUT_MS,
  fleetLocksOf,
  fleetPlacesProblems,
  fleetStateOf,
  fleetSteps,
  filesUnlikeStub,
  firstCommitProblems,
  lockPath,
  makesNuxtUiShape,
  NUXT_UI_DIR,
  NUXT_UI_FILES,
  NUXT_UI_SUITES,
  nuxtUiWizardArgs,
  parseOnly,
  pickName,
  placeholderHits,
  readRecords,
  registeredAppNames,
  registeredUnder,
  runArgv,
  SANDBOX_BRANCH,
  SANDBOX_DIR,
  sandboxProject,
  sandboxSteps,
  SETUP_CALLS_ARGV,
  SETUP_CALLS_TIMEOUT_MS,
  setupCallsOf,
  setupProblems,
  SLOT,
  SLOT_LIST_TIMEOUT_MS,
  slotLayoutProblems,
  slotListArgv,
  slotProject,
  slotSteps,
  STATE_DIR,
  startWizard,
  stubFilesFor,
  type AppHistory,
  type StubRun,
  type Step,
  sweepArgs,
  sweepLeftovers,
  sweeps,
  TEST_ROOT,
  wholeStack,
  writeRecord,
  type Level,
  type Wizard,
  wizardArgs,
} from './stubTest'

/** The checkout this test runs from — the main one or a worktree; its `jsuite` is the one driven. */
const CHECKOUT = join(__dirname, '..', '..', '..', '..')
const JTICKET_URL = process.env.JTICKET_URL || 'http://localhost:43000'
const KEEP = process.env.JSTUB_TEST_KEEP === '1'
const only = parseOnly(process.env.JSTUB_TEST_ONLY)
/** The level asked, or null when `--only` named a suite the sweep lacks (the first case says which). */
const level: Level | null = 'suites' in only ? only : null
/** Whether the run starts the whole stack (the wizard's own start), or the `app` container alone. */
const start = !!level && wholeStack(level)

const say = (line: string) => process.stdout.write(`jstub-test: ${line}\n`)

/** The jSuite commit this checkout is at: the one the wizard's first commit must name. */
const JSUITE_SHA = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: CHECKOUT, encoding: 'utf8' }).stdout.trim()

interface Made { name: string, dir: string, log: string, exit: number | null, output: string }
interface Ran { step: string, command: string, exit: number | null, output: string }
let locked = false
let made: Made | null = null
/** The app's git history once the wizard has finished: its first commit is the wizard's. */
let history: AppHistory | null = null
/** The steps the checks run after the wizard, in order. */
const steps: Ran[] = []
// Set before the wizard starts, so afterAll can stop it and remove the app
// when beforeAll's hook timeout fires while the wizard still runs.
const run: StubRun = { name: null, wizard: null }

/**
 * Starts `jsuite stub new` with these flags, its output into `log`, the step
 * lines echoed as they come — and, from the smoke test on, every line: the
 * app's sweep reports only its failures, so the whole of it is shown.
 */
function runWizard(args: string[], log: string): Wizard {
  let smoking = false
  return startWizard(join(CHECKOUT, 'jsuite'), ['stub', 'new', ...args], {
    cwd: CHECKOUT,
    log,
    env: { ...process.env, ...COMMIT_IDENTITY },
    echo: (text) => {
      for (const line of text.split('\n')) {
        if (line.startsWith('→ smoke test')) smoking = true
        if (/^(→|Made |jsuite stub:|One step is left)/.test(line)) say(line)
        else if (smoking && line.trim()) say(`  ${line}`)
      }
    },
  })
}

/** Runs one step in the app's folder (or its `cwd` under it), as `run.wizard` so afterAll can stop it, its output added to the log. */
async function runStep({ step, cmd, args, cwd, env }: Step, dir: string, log: string, echo = false): Promise<Ran> {
  const command = [cmd, ...args].join(' ')
  say(`→ ${step}: ${command}${cwd ? ` (in ${cwd})` : ''}`)
  run.wizard = startWizard(cmd, args, { cwd: cwd ? join(dir, cwd) : dir, log, append: true, env, echo: (text) => {
    if (echo) for (const line of text.split('\n')) if (line.trim()) say(`  ${line}`)
  } })
  const ran = { step, command, ...(await run.wizard.done) }
  steps.push(ran)
  return ran
}

/** The live jTicket lists no codebase at the made app or inside it: the run registered nothing there. */
function expectNothingRegistered() {
  return expectNothingRegisteredAt(made)
}

/** The live jTicket lists no codebase at `app` or inside it. */
async function expectNothingRegisteredAt(app: Made | null) {
  expect(app, 'no app made').not.toBeNull()
  const under = await registeredUnder(JTICKET_URL, app!.dir)
  if (under === null) say(`jTicket does not answer at ${JTICKET_URL}: nothing could have been registered there`)
  expect(under ?? []).toEqual([])
}

/** A failed step's message: what ran, how it ended, the end of its output, and where the whole of it is. */
function failure(ran: Ran | undefined, log: string) {
  return ran ? `\`${ran.command}\` exited ${ran.exit}:\n${tail(ran.output)}\n(whole output: ${log})` : 'it did not run: an earlier step failed'
}

/** The made app's port base, from its app.json. */
function portBase(): number {
  const { portBase } = JSON.parse(readFileSync(join(made!.dir, 'app.json'), 'utf8'))
  return portBase as number
}

/** Asks `url` until it answers 200 or `ms` is out: a dev server answers 503 while it builds. */
async function pageAt(url: string, ms = 180_000): Promise<{ status: number | null, type: string, body: string }> {
  const deadline = Date.now() + ms
  let last = { status: null as number | null, type: '', body: '' }
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      last = { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.text() }
      if (res.status === 200) return last
    } catch {}
    await new Promise((r) => setTimeout(r, 1_000))
  }
  return last
}

function tail(text: string, n = 40) {
  return text.trimEnd().split('\n').slice(-n).join('\n')
}

function listKept() {
  const kept = readRecords(TEST_ROOT).filter((r) => r.keptAt)
  if (!kept.length) return
  say(`kept apps, left alone (remove one by hand: docker compose -p <name> down -v --rmi local, then its folder):`)
  for (const r of kept) say(`  ${r.name} — ${appDir(TEST_ROOT, r.name)} (kept ${r.keptAt})`)
}

beforeAll(async () => {
  // A suite --only does not know makes nothing; the case below says why.
  if (!level) return
  mkdirSync(TEST_ROOT, { recursive: true })

  const lock = acquireLock(TEST_ROOT)
  if (!lock.ok)
    throw new Error(`another stub test holds the lock (pid ${lock.holder.pid}, since ${lock.holder.startedAt}); one runs on the machine at a time. If that process is not a stub test, remove ${lockPath(TEST_ROOT)}.`)
  locked = true
  if (lock.tookOver) say(`took the lock over from a run that is gone (pid ${lock.tookOver.pid}, ${lock.tookOver.startedAt})`)

  // Under the lock, nothing recorded and unkept belongs to a live run.
  const sweep = sweepLeftovers(TEST_ROOT)
  for (const r of sweep.removed)
    say(`removed a crashed run's leftover, ${r.name}${r.projects.length ? ` and its projects ${r.projects.map((p) => p.project).join(', ')}` : ''}${r.dockerDown ? ' (Docker is not answering: its projects are left for the next run)' : ''}`)
  for (const name of sweep.unknown) say(`left alone: ${join(TEST_ROOT, name)}, which this test has no record of`)
  listKept()

  const registered = await registeredAppNames(JTICKET_URL)
  if (registered === null) say(`jTicket does not answer at ${JTICKET_URL}: the name is checked against Docker and ${TEST_ROOT} alone`)
  const name = pickName({
    root: TEST_ROOT,
    projects: dockerAnswers() ? composeProjects() : [],
    registered: registered ?? [],
  })
  const dir = appDir(TEST_ROOT, name)
  run.name = name
  writeRecord(TEST_ROOT, { name, madeAt: new Date().toISOString() })
  // The last run's output only: it outlives a failed run's cleanup, and is overwritten by the next.
  const log = join(TEST_ROOT, STATE_DIR, 'last.log')
  say(`making ${name} in ${dir}${start ? '' : ' (--start-app-only: the suites picked need only the app container)'}; the run's output is in ${log}`)

  // The name was checked against Docker and TEST_ROOT above. The wizard runs
  // the level's sweep as its smoke test, and commits the app.
  run.wizard = runWizard(wizardArgs(name, dir, level), log)
  made = { name, dir, log, ...(await run.wizard.done) }
  if (made.exit === 0) history = appHistory(dir)
})

afterAll(async () => {
  if (!locked) return
  // The wizard is stopped and the app removed before the lock is let go.
  const end = await endRun(TEST_ROOT, run, { keep: KEEP })
  if (end.cutShort)
    say(`the wizard was still running when beforeAll ended: stopped it and ${end.wizard!.tree.length - 1} processes it started${end.wizard!.killed.length ? ` (${end.wizard!.killed.length} needed SIGKILL)` : ''}${KEEP ? '; --keep keeps only an app the wizard finished' : ''}`)
  if (end.kept) say(`--keep: ${end.name} is left in ${appDir(TEST_ROOT, end.name!)} and marked kept`)
  if (end.removed)
    say(`removed ${end.name}: its folder${end.removed.projects.length ? ` and ${end.removed.projects.map((p) => `${p.project} (${p.volumes} volumes)`).join(', ')}` : ''}${end.removed.slots.length ? `, after its own \`slot destroy\` of ${end.removed.slots.map((s) => `slot ${s.slot} (exit ${s.status ?? 'none'})`).join(', ')}` : ''}${end.removed.servers.stopped.length ? `, after stopping ${end.removed.servers.stopped.length} slot dev server(s) left` : ''}`)
  listKept()
})

// Runs whatever --only says, so a misspelt suite fails the run rather than skip every check.
it('--only names suites that exist', () => {
  expect('problem' in only ? only.problem : null).toBeNull()
})

describe.runIf(!!level)('placeholder — the rename leaves no stubapp behind', () => {
  it('copied the stub into the app', () => {
    expect(made && existsSync(join(made.dir, 'app.json')), made ? tail(made.output) : 'no app made').toBe(true)
  })

  it('leaves no form of the placeholder in a file name or a file', () => {
    const hits = made && existsSync(made.dir) ? placeholderHits(made.dir) : ['the app was not made']
    expect(hits, `the placeholder is left in ${made?.name}:\n${hits.slice(0, 50).join('\n')}`).toEqual([])
  })
})

describe.runIf(start)('start — the stack starts and serves the notes', () => {
  it('`jsuite stub new` starts the app it made', () => {
    expect(made?.exit, made ? `the wizard exited ${made.exit}:\n${tail(made.output)}\n(whole output: ${made.log})` : 'no app made').toBe(0)
  })

  it('the note list page answers on the app’s localhost port', async () => {
    expect(made?.exit).toBe(0)
    const res = await fetch(`http://localhost:${portBase()}/`, { signal: AbortSignal.timeout(60_000) })
    const html = await res.text()
    expect(res.status, html.slice(0, 500)).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/text\/html/)
    // The pages render in the browser (ssr is off): the server answers with
    // the app's shell, titled with the app's name until the page sets its own.
    expect(html).toContain('<div id="__nuxt">')
    expect(html).toContain(`<title>${made!.name}</title>`)
  })

  it('the list route answers with the seeded notes', async () => {
    expect(made?.exit).toBe(0)
    const res = await fetch(`http://localhost:${portBase()}/api/notes`, { signal: AbortSignal.timeout(60_000) })
    const body = await res.json()
    expect(res.status, JSON.stringify(body).slice(0, 500)).toBe(200)
    expect(Array.isArray(body.data)).toBe(true)
    expect(body.data.length).toBeGreaterThan(0)
    expect(body.meta.total).toBeGreaterThanOrEqual(body.data.length)
  })
})

describe.runIf(!!level && !start)('start — the app container starts alone', () => {
  it('`jsuite stub new --start-app-only` makes the app', () => {
    expect(made?.exit, made ? `the wizard exited ${made.exit}:\n${tail(made.output)}\n(whole output: ${made.log})` : 'no app made').toBe(0)
  })

  it('the wizard starts the `app` container, and nothing else', () => {
    expect(made?.exit, 'no app made').toBe(0)
    // Through the app's own runner, which holds the compose call (TICK-1923).
    expect(made!.output).toContain(`\n→ app container: ./${made!.name} up --app-only\n`)
    // Compose's own list of the project's containers, stopped ones included: `app` and no other.
    const ps = spawnSync('docker', ['compose', 'ps', '-a', '--format', '{{.Service}}'], { cwd: made!.dir, encoding: 'utf8' })
    expect(ps.status, ps.stderr).toBe(0)
    expect(ps.stdout.split('\n').filter(Boolean)).toEqual(['app'])
  })
})

describe.runIf(!!level && sweeps(level))(`sweep — the wizard's smoke test, the app's own \`${level ? sweepArgs(level).join(' ') : ''}\`, passes`, () => {
  // The wizard ran it, before its commit; a red one stops the wizard there.
  it('the sweep ran once, and is green', () => {
    expect(made, 'no app made').not.toBeNull()
    const line = `→ smoke test: ./${made!.name} ${sweepArgs(level!).join(' ')}`
    expect(made!.output.split('\n').filter((l) => l.startsWith('→ smoke test')), `the wizard ran no such smoke test:\n${tail(made!.output)}`).toEqual([line])
    expect(made!.exit, `the wizard exited ${made!.exit}:\n${tail(made!.output)}\n(whole output: ${made!.log})`).toBe(0)
  })
})

describe.runIf(!!level)('commit — the wizard\'s first commit, and the jTicket step left', () => {
  it('the app holds one commit, the wizard\'s, naming this jSuite commit, and no remote', () => {
    expect(made?.exit, made ? `the wizard exited ${made.exit}:\n${tail(made.output)}` : 'no app made').toBe(0)
    expect(firstCommitProblems(history!, JSUITE_SHA)).toEqual([])
    // It holds the copy of stub/ and nothing the start or the smoke test wrote; nothing is left uncommitted.
    expect(history!.files).toEqual(stubFilesFor(CHECKOUT, made!.name))
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: made!.dir, encoding: 'utf8' })
    expect(status.stdout).toBe('')
  })

  it('leaves out the jTicket step, its last line naming `./<app> jticket-setup` as the one step left', async () => {
    expect(made?.exit, 'no app made').toBe(0)
    expect(made!.output).not.toMatch(/→ jticket setup/)
    expect(made!.output.trimEnd().split('\n').at(-1)).toBe(`One step is left: ./${made!.name} jticket-setup, which --no-jticket-setup left out.`)
    await expectNothingRegistered()
  })
})

// The test's own check of slots and sandboxes, after the sweep, so the sweep
// runs on a machine no slot's dev server loads. Each step needs the one
// before it; the first to fail leaves the rest with nothing to work on.
describe.runIf(!!level?.checks.includes('slots'))('slots — slot 1 and a sandbox, worked as a person would', () => {
  /** The steps of this check that ran, by name. */
  const ran = new Map<string, Ran>()
  const passed = (step: string) => ran.get(step)?.exit === 0
  async function stepOf(planned: Step) {
    const r = await runStep(planned, made!.dir, made!.log, true)
    ran.set(planned.step, r)
    return r
  }
  const sandbox = () => sandboxSteps(made!.name)
  const committed = () => appCommitted(made?.exit, history)

  it('`slot create 1` makes slot 1, and its page answers on the slot’s localhost port', async () => {
    expect(committed(), 'nothing to make a slot in: an earlier step failed').toBe(true)
    const created = await stepOf(slotSteps(made!.name)[0]!)
    expect(created.exit, failure(created, made!.log)).toBe(0)
    expect(composeProjects()).toContain(slotProject(made!.name, SLOT))

    const page = await pageAt(`http://localhost:${environmentPort(portBase(), SLOT)}/`)
    expect(page.status, page.body.slice(0, 500)).toBe(200)
    expect(page.type).toMatch(/text\/html/)
    expect(page.body).toContain('<div id="__nuxt">')
    expect(page.body).toContain(`<title>${made!.name}</title>`)
  }, 30 * 60_000)

  it('`slot list --json` puts slot 1, its project, its port and its dev server\'s pid where the test and its cleanup look', () => {
    expect(passed('slot create'), 'no slot: `slot create` failed').toBe(true)
    expect(slotLayoutProblems(runArgv(slotListArgv(made!.name), made!.dir, SLOT_LIST_TIMEOUT_MS), made!.dir, made!.name, portBase())).toEqual([])
  })

  it('`wt-create` makes a sandbox: its checkout in the app, and its own compose project', async () => {
    expect(committed(), 'nothing to cut a sandbox in: an earlier step failed').toBe(true)
    const created = await stepOf(sandbox()[0]!)
    expect(created.exit, failure(created, made!.log)).toBe(0)
    expect(existsSync(join(made!.dir, SANDBOX_DIR, 'app.json'))).toBe(true)
    expect(composeProjects()).toContain(sandboxProject(made!.name, SANDBOX_BRANCH))
  }, 30 * 60_000)

  it('a filtered backend spec passes in the sandbox, with no test database URL in the shell', async () => {
    expect(passed('wt-create'), 'no sandbox: `wt-create` failed').toBe(true)
    const spec = sandbox()[1]!
    expect(spec.env).not.toHaveProperty('DATABASE_URL_TEST')
    const tested = await stepOf(spec)
    expect(tested.exit, failure(tested, made!.log)).toBe(0)
  }, 30 * 60_000)

  it('`slot destroy-sandbox 0 <slug> --yes --force` removes it: its checkout, and its project with its volumes', async () => {
    expect(passed('wt-create'), 'no sandbox: `wt-create` failed').toBe(true)
    const destroyed = await stepOf(sandbox()[2]!)
    expect(destroyed.exit, failure(destroyed, made!.log)).toBe(0)
    expect(existsSync(join(made!.dir, SANDBOX_DIR))).toBe(false)
    // composeProjects reads containers, volumes and networks alike.
    expect(composeProjects()).not.toContain(sandboxProject(made!.name, SANDBOX_BRANCH))
  }, 10 * 60_000)
})

// The Fleet contract, checked with jTicket's own functions (TICK-1676): after
// the slots check, which made slot 1 when it ran; else this check makes it.
describe.runIf(!!level?.checks.includes('fleet'))('fleet — the app\'s Fleet output passes jTicket\'s own checks', () => {
  const committed = () => appCommitted(made?.exit, history)
  let cut: Ran | null = null

  it('slot 1, and a sandbox cut from inside it', async () => {
    expect(committed(), 'nothing to make a slot in: an earlier step failed').toBe(true)
    const slot = slotSteps(made!.name)[0]!
    const created = steps.find((r) => r.step === slot.step) ?? await runStep(slot, made!.dir, made!.log, true)
    expect(created.exit, failure(created, made!.log)).toBe(0)
    cut = await runStep(fleetSteps(made!.name)[0]!, made!.dir, made!.log, true)
    expect(cut.exit, failure(cut, made!.log)).toBe(0)
  }, 30 * 60_000)

  it(`\`${FLEET_STATE_ARGV.join(' ')}\` passes jTicket's cleanFleetState, and lists the main checkout, slot 1 and its sandbox as its child`, () => {
    expect(cut?.exit, 'no sandbox in slot 1: an earlier step failed').toBe(0)
    const state = fleetStateOf(runArgv(FLEET_STATE_ARGV, made!.dir, FLEET_STATE_TIMEOUT_MS))
    expect(state.ok ? null : state.error).toBeNull()
    const problems = state.ok ? fleetPlacesProblems(state.value, made!.dir) : []
    expect(problems, JSON.stringify(state.ok ? state.value : null, null, 2).slice(0, 4000)).toEqual([])
  }, 5 * 60_000)

  it(`\`${FLEET_LOCKS_ARGV.join(' ')}\` passes jTicket's cleanFleetLocks`, () => {
    expect(made?.exit, 'no app made').toBe(0)
    const locks = fleetLocksOf(runArgv(FLEET_LOCKS_ARGV, made!.dir, FLEET_LOCKS_TIMEOUT_MS))
    expect(locks.ok ? null : locks.error).toBeNull()
    expect(locks.ok && locks.value.length, 'the app lists no lock').toBeGreaterThan(0)
  }, 5 * 60_000)

  it('registers nothing in the live jTicket: no codebase at the app or inside it', expectNothingRegistered)
})

// What jTicket reads of the app (TICK-1681): the guide and the Fleet record
// `jticket-setup` would send, printed by the app's own `jticket-setup --print`
// and sent nowhere, through jTicket's own readers.
describe.runIf(!!level?.checks.includes('jticket'))('jticket — jTicket reads the app\'s guide and Fleet record as the app means them', () => {
  it('the guide answers `slot_environment` from its "Project variables" section, and every source the guide and the Fleet record list is in the app', () => {
    expect(made?.exit, 'no app made').toBe(0)
    const calls = setupCallsOf(runArgv(SETUP_CALLS_ARGV, made!.dir, SETUP_CALLS_TIMEOUT_MS))
    expect(calls.ok ? null : calls.error).toBeNull()
    expect(calls.ok ? setupProblems(calls.value, made!.dir) : []).toEqual([])
  }, 5 * 60_000)

  it('registers nothing in the live jTicket: no codebase at the app or inside it', expectNothingRegistered)
})

// The Nuxt UI shape (TICK-1686, DOC-305), at the full level only, after
// every check of the default shape: the default app is removed first — one
// stack at a time, unless --keep keeps it running — with the lock kept, then a second app is made with
// `--nuxt-ui`, its smoke test that shape's `check`, `fe` and `e2e`. Its
// install is the wizard's frozen one, from the option's own lockfile: a
// lockfile out of step with the stub's package.json fails it there.
describe.runIf(!!level && makesNuxtUiShape(level))(`nuxt ui — the Nuxt UI shape installs frozen from its own lockfile and passes ${NUXT_UI_SUITES.join(', ')}`, () => {
  let ui: Made | null = null
  let uiHistory: AppHistory | null = null

  beforeAll(async () => {
    const end = await endRun(TEST_ROOT, run, { keep: KEEP, release: false })
    if (end.kept) say(`--keep: ${end.name} is left in ${appDir(TEST_ROOT, end.name!)} and marked kept`)
    if (end.removed) say(`removed ${end.name} before the Nuxt UI shape`)
    run.name = null
    run.wizard = null

    const registered = await registeredAppNames(JTICKET_URL)
    const name = pickName({ root: TEST_ROOT, projects: dockerAnswers() ? composeProjects() : [], registered: registered ?? [] })
    const dir = appDir(TEST_ROOT, name)
    run.name = name
    writeRecord(TEST_ROOT, { name, madeAt: new Date().toISOString() })
    const log = join(TEST_ROOT, STATE_DIR, 'last-nuxt-ui.log')
    say(`making ${name} in ${dir} with Nuxt UI; the run's output is in ${log}`)
    run.wizard = runWizard(nuxtUiWizardArgs(name, dir), log)
    ui = { name, dir, log, ...(await run.wizard.done) }
    if (ui.exit === 0) uiHistory = appHistory(dir)
  })

  it('installs frozen, then runs check, fe and e2e as the wizard\'s smoke test, green', () => {
    expect(ui, 'no app made').not.toBeNull()
    // The install is the frozen one: pnpm fails it, before anything else, on a lockfile out of step.
    const install = ui!.output.split('\n').filter((l) => l.startsWith('→ install'))
    expect(install, tail(ui!.output)).toEqual(['→ install: pnpm install --frozen-lockfile'])
    expect(ui!.output).not.toMatch(/pnpm add\b/)
    const smoke = ui!.output.split('\n').filter((l) => l.startsWith('→ smoke test'))
    expect(smoke, tail(ui!.output)).toEqual([`→ smoke test: ./${ui!.name} verification-sweep --only ${NUXT_UI_SUITES.join(',')}`])
    expect(ui!.exit, `the wizard exited ${ui!.exit}:\n${tail(ui!.output)}\n(whole output: ${ui!.log})`).toBe(0)
  })

  it('holds the stub\'s files, the option\'s four its own way and every other as the default shape has it, the lockfile the option\'s', () => {
    expect(ui?.exit, 'no app made').toBe(0)
    expect(filesUnlikeStub(CHECKOUT, ui!.dir, ui!.name)).toEqual([...NUXT_UI_FILES])
    expect(readFileSync(join(ui!.dir, 'pnpm-lock.yaml'))).toEqual(readFileSync(join(CHECKOUT, NUXT_UI_DIR, 'pnpm-lock.yaml')))
    expect(JSON.parse(readFileSync(join(ui!.dir, 'package.json'), 'utf8')).dependencies).toHaveProperty('@nuxt/ui')
  })

  it('the app holds one commit, the wizard\'s, naming this jSuite commit, and no remote; nothing is registered', async () => {
    expect(ui?.exit, 'no app made').toBe(0)
    expect(firstCommitProblems(uiHistory!, JSUITE_SHA)).toEqual([])
    expect(uiHistory!.files).toEqual(stubFilesFor(CHECKOUT, ui!.name))
    await expectNothingRegisteredAt(ui)
  })
})
