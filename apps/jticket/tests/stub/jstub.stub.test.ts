// `jsuite stub test` (TICK-1653, DOC-305): does the stub still make a working
// app? It makes a throwaway app with `jsuite stub new`, driven through its
// flags as a person would at a prompt, checks it from outside — the files it
// holds, the command's exit code, the pages its stack serves — and removes
// everything it made when it ends, passed or failed. Each later build adds its
// own checks here, each a suite `--only` can pick.
//
// Not part of `pnpm test`: it runs under vitest.stub.config.ts, which
// `jsuite stub test` (bin/stub.mjs) runs with its flags in the environment —
// JSTUB_TEST_KEEP=1 for `--keep`, JSTUB_TEST_ONLY=<suites> for `--only`.
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acquireLock,
  appDir,
  composeProjects,
  dockerAnswers,
  lockPath,
  markKept,
  parseOnly,
  pickName,
  placeholderHits,
  readRecords,
  registeredAppNames,
  releaseLock,
  remainsOf,
  removeApp,
  STATE_DIR,
  sweepLeftovers,
  TEST_ROOT,
  writeRecord,
  type Suite,
} from './stubTest'

/** The checkout this test runs from — the main one or a worktree; its `jsuite` is the one driven. */
const CHECKOUT = join(__dirname, '..', '..', '..', '..')
const JTICKET_URL = process.env.JTICKET_URL || 'http://localhost:43000'
const KEEP = process.env.JSTUB_TEST_KEEP === '1'
const only = parseOnly(process.env.JSTUB_TEST_ONLY)
const picked = (suite: Suite) => 'suites' in only && only.suites.includes(suite)

const say = (line: string) => process.stdout.write(`jstub-test: ${line}\n`)

interface Made { name: string, dir: string, log: string, exit: number | null, output: string }
let locked = false
let made: Made | null = null

/** Runs `jsuite stub new` with these flags, its output into `log`, the step lines echoed as they come. */
function runWizard(args: string[], log: string): Promise<{ exit: number | null, output: string }> {
  return new Promise((resolve) => {
    const file = createWriteStream(log)
    let output = ''
    const child = spawn(join(CHECKOUT, 'jsuite'), ['stub', 'new', ...args], { cwd: CHECKOUT, stdio: ['ignore', 'pipe', 'pipe'] })
    const take = (chunk: Buffer) => {
      const text = chunk.toString()
      output += text
      file.write(text)
      for (const line of text.split('\n')) if (/^(→|Made |jsuite stub:)/.test(line)) say(line)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('error', (error) => {
      output += `\n${error.message}`
      file.end(() => resolve({ exit: null, output }))
    })
    child.on('close', (exit) => file.end(() => resolve({ exit, output })))
  })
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
  if ('problem' in only) return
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
  const start = picked('start')
  const name = pickName({
    root: TEST_ROOT,
    projects: dockerAnswers() ? composeProjects() : [],
    registered: registered ?? [],
  })
  const dir = appDir(TEST_ROOT, name)
  writeRecord(TEST_ROOT, { name, madeAt: new Date().toISOString() })
  // The last run's output only: it outlives a failed run's cleanup, and is overwritten by the next.
  const log = join(TEST_ROOT, STATE_DIR, 'last.log')
  say(`making ${name} in ${dir}${start ? '' : ' (--no-start: no suite picked needs the stack)'}; the wizard's output is in ${log}`)

  // No --base: the wizard takes the first free block.
  const res = await runWizard([name, '--dir', dir, ...(start ? [] : ['--no-start'])], log)
  made = { name, dir, log, ...res }
})

afterAll(() => {
  if (!locked) return
  try {
    if (made && KEEP) {
      markKept(TEST_ROOT, made.name)
      say(`--keep: ${made.name} is left in ${made.dir} and marked kept`)
    } else if (made) {
      const removed = removeApp(TEST_ROOT, made.name)
      const left = remainsOf(TEST_ROOT, made.name)
      if (left.folder || left.projects.length || removed.dockerDown)
        throw new Error(`${made.name} was not removed whole: ${JSON.stringify({ ...left, dockerDown: removed.dockerDown })}`)
      say(`removed ${made.name}: its folder${removed.projects.length ? ` and ${removed.projects.map((p) => `${p.project} (${p.volumes} volumes)`).join(', ')}` : ''}`)
    }
    listKept()
  } finally {
    releaseLock(TEST_ROOT)
  }
})

// Runs whatever --only says, so a misspelt suite fails the run rather than skip every check.
it('--only names suites that exist', () => {
  expect('problem' in only ? only.problem : null).toBeNull()
})

describe.runIf(picked('placeholder'))('placeholder — the rename leaves no stubapp behind', () => {
  it('copied the stub into the app', () => {
    expect(made && existsSync(join(made.dir, 'app.json')), made ? tail(made.output) : 'no app made').toBe(true)
  })

  it('leaves no form of the placeholder in a file name or a file', () => {
    const hits = made && existsSync(made.dir) ? placeholderHits(made.dir) : ['the app was not made']
    expect(hits, `the placeholder is left in ${made?.name}:\n${hits.slice(0, 50).join('\n')}`).toEqual([])
  })
})

describe.runIf(picked('start'))('start — the stack starts and serves the notes', () => {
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
