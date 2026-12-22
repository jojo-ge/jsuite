// `jsuite stub test` (TICK-1653, DOC-305): does the stub still make a working
// app? It makes a throwaway app with `jsuite stub new`, driven through its
// flags as a person would at a prompt, checks it from outside — the files it
// holds, the command's exit code, the pages its stack serves — and removes
// everything it made when it ends, passed or failed. Then it commits the app
// and runs the app's own sweep (TICK-1666): at the full level — no `--only` —
// `verification-sweep --all`, and with `--only <suites>` those suites of it.
// `--only check,unit` is the light level: no database suite, no Playwright
// spec, and only the `app` container started (`APP_ALONE_SUITES`).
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
  appAloneSteps,
  appDir,
  commitSteps,
  composeProjects,
  dockerAnswers,
  endRun,
  lockPath,
  parseOnly,
  pickName,
  placeholderHits,
  readRecords,
  registeredAppNames,
  STATE_DIR,
  startWizard,
  type StubRun,
  type Step,
  sweepArgs,
  sweepLeftovers,
  TEST_ROOT,
  wholeStack,
  writeRecord,
  type Level,
  type Wizard,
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

interface Made { name: string, dir: string, log: string, exit: number | null, output: string }
interface Ran { step: string, command: string, exit: number | null, output: string }
let locked = false
let made: Made | null = null
/** The steps after the wizard, in order: the app container alone (when no whole stack), then the commit. The first to fail stops them. */
const steps: Ran[] = []
// Set before the wizard starts, so afterAll can stop it and remove the app
// when beforeAll's hook timeout fires while the wizard still runs.
const run: StubRun = { name: null, wizard: null }

/** Starts `jsuite stub new` with these flags, its output into `log`, the step lines echoed as they come. */
function runWizard(args: string[], log: string): Wizard {
  return startWizard(join(CHECKOUT, 'jsuite'), ['stub', 'new', ...args], {
    cwd: CHECKOUT,
    log,
    echo: (text) => {
      for (const line of text.split('\n')) if (/^(→|Made |jsuite stub:)/.test(line)) say(line)
    },
  })
}

/** Runs one step in the app's folder, as `run.wizard` so afterAll can stop it, its output added to the log. */
async function runStep({ step, cmd, args }: Step, dir: string, log: string, echo = false): Promise<Ran> {
  const command = [cmd, ...args].join(' ')
  say(`→ ${step}: ${command}`)
  run.wizard = startWizard(cmd, args, { cwd: dir, log, append: true, echo: (text) => {
    if (echo) for (const line of text.split('\n')) if (line.trim()) say(`  ${line}`)
  } })
  const ran = { step, command, ...(await run.wizard.done) }
  steps.push(ran)
  return ran
}

/** A failed step's message: what ran, how it ended, the end of its output, and where the whole of it is. */
function failure(ran: Ran | undefined, log: string) {
  return ran ? `\`${ran.command}\` exited ${ran.exit}:\n${tail(ran.output)}\n(whole output: ${log})` : 'it did not run: an earlier step failed'
}

/** Each of these steps ran after the wizard, and passed. */
function expectPassed(planned: Step[]) {
  for (const { step } of planned) {
    const ran = steps.find((r) => r.step === step)
    expect(ran?.exit, `${step}: ${failure(ran, made?.log ?? '')}`).toBe(0)
  }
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
  say(`making ${name} in ${dir}${start ? '' : ' (--no-start: the suites picked need only the app container)'}; the run's output is in ${log}`)

  // No --base: the wizard takes the first free block.
  run.wizard = runWizard([name, '--dir', dir, ...(start ? [] : ['--no-start'])], log)
  made = { name, dir, log, ...(await run.wizard.done) }
  if (made.exit !== 0) return

  for (const step of [...(start ? [] : appAloneSteps(name)), ...commitSteps()])
    if ((await runStep(step, dir, log)).exit !== 0) return
})

afterAll(async () => {
  if (!locked) return
  // The wizard is stopped and the app removed before the lock is let go.
  const end = await endRun(TEST_ROOT, run, { keep: KEEP })
  if (end.cutShort)
    say(`the wizard was still running when beforeAll ended: stopped it and ${end.wizard!.tree.length - 1} processes it started${end.wizard!.killed.length ? ` (${end.wizard!.killed.length} needed SIGKILL)` : ''}${KEEP ? '; --keep keeps only an app the wizard finished' : ''}`)
  if (end.kept) say(`--keep: ${end.name} is left in ${appDir(TEST_ROOT, end.name!)} and marked kept`)
  if (end.removed)
    say(`removed ${end.name}: its folder${end.removed.projects.length ? ` and ${end.removed.projects.map((p) => `${p.project} (${p.volumes} volumes)`).join(', ')}` : ''}`)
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
  const base = () => {
    const { portBase } = JSON.parse(readFileSync(join(made!.dir, 'app.json'), 'utf8'))
    return portBase as number
  }

  it('`jsuite stub new` starts the app it made', () => {
    expect(made?.exit, made ? `the wizard exited ${made.exit}:\n${tail(made.output)}\n(whole output: ${made.log})` : 'no app made').toBe(0)
  })

  it('the note list page answers on the app’s localhost port', async () => {
    expect(made?.exit).toBe(0)
    const res = await fetch(`http://localhost:${base()}/`, { signal: AbortSignal.timeout(60_000) })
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
    const res = await fetch(`http://localhost:${base()}/api/notes`, { signal: AbortSignal.timeout(60_000) })
    const body = await res.json()
    expect(res.status, JSON.stringify(body).slice(0, 500)).toBe(200)
    expect(Array.isArray(body.data)).toBe(true)
    expect(body.data.length).toBeGreaterThan(0)
    expect(body.meta.total).toBeGreaterThanOrEqual(body.data.length)
  })
})

describe.runIf(!!level && !start)('start — the app container starts alone', () => {
  it('`jsuite stub new --no-start` makes the app', () => {
    expect(made?.exit, made ? `the wizard exited ${made.exit}:\n${tail(made.output)}\n(whole output: ${made.log})` : 'no app made').toBe(0)
  })

  it('the install, `env` and `docker compose up --no-deps app` start it, and nothing else', () => {
    expect(made?.exit, 'no app made').toBe(0)
    expectPassed(appAloneSteps(made!.name))
    // Compose's own list of the project's containers, stopped ones included: `app` and no other.
    const ps = spawnSync('docker', ['compose', 'ps', '-a', '--format', '{{.Service}}'], { cwd: made!.dir, encoding: 'utf8' })
    expect(ps.status, ps.stderr).toBe(0)
    expect(ps.stdout.split('\n').filter(Boolean)).toEqual(['app'])
  })
})

describe.runIf(!!level)(`sweep — the app's own \`${level ? sweepArgs(level).join(' ') : ''}\` passes`, () => {
  it('the test commits the app the wizard made', () => {
    expectPassed(commitSteps())
  })

  // The app's sweep reports only its failures, so the whole of its output is echoed.
  it('the sweep is green', async () => {
    const committed = made?.exit === 0 && steps.length > 0 && steps.every((r) => r.exit === 0)
    expect(committed, 'nothing to sweep: an earlier step failed').toBe(true)
    const ran = await runStep({ step: 'sweep', cmd: `./${made!.name}`, args: sweepArgs(level!) }, made!.dir, made!.log, true)
    expect(ran.exit, failure(ran, made!.log)).toBe(0)
  }, 90 * 60_000)
})
