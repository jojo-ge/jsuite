// The parts of `jsuite stub test` that decide something (TICK-1653, DOC-305):
// where the throwaway apps live, how one is named, the lock that lets one run
// at a time, the record of each app the test made, what removing one deletes,
// and what counts as the placeholder left behind.
//
// Nothing here is imported from the wizard (bin/stub.mjs, bin/lib/stub.mjs):
// the test drives `jsuite stub new` through its flags, as a person would, and
// restates the one rule it needs — the name rule — rather than borrowing it.
//
// What it may delete is held to two places: folders directly under the test's
// root whose name passes the name rule, and the Docker projects named after
// such an app (`<name>`, and `<name>-…` — a name has no hyphen, so that prefix
// matches no other app's projects). It writes nothing to jTicket: the one
// call it makes there is a GET.
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where every throwaway app is made: the same path from the main checkout and from a worktree. */
export const TEST_ROOT = join(homedir(), 'code', 'jstub-test')

/** The test's own files under the root: the lock and a record per app. Its name can never be an app's. */
export const STATE_DIR = '.jstub-test'

/**
 * The generated app's sweep suites, in its own order, which `--only` picks
 * from (TICK-1666). Restated from the stub's `SUITES` in
 * bin/lib/verification-sweep.ts, not imported; stubTest.test.ts reads that
 * file and holds the two lists in step.
 */
export const SUITES = ['unit', 'check', 'be', 'fe', 'e2e'] as const
export type Suite = (typeof SUITES)[number]

/**
 * The suites that only exec into the app's `app` container and need no
 * database: for them the test starts that container alone (`appAloneSteps`).
 * `be` and `e2e` reach the test database (`db-test`; `e2e` from a host dev
 * server Playwright boots), so either one starts the whole stack.
 */
export const APP_ALONE_SUITES: readonly Suite[] = ['unit', 'check', 'fe']

/** The name rule of DOC-303: lowercase letters and digits, starting with a letter. */
const APP_NAME = /^[a-z][a-z0-9]*$/

/** Every form of the placeholder, and any other casing of it a rename would miss. */
const PLACEHOLDER = /stubapp/i

const COMPOSE_PROJECT = 'com.docker.compose.project'

export function nameProblem(name: string): string | null {
  if (!APP_NAME.test(name)) return `"${name}" is not an app name: lowercase letters and digits, starting with a letter`
  if (name === 'tnt') return '"tnt" is trythings\''
  if (PLACEHOLDER.test(name)) return `"${name}" holds the placeholder`
  return null
}

/**
 * What a run checks: the full level — `--only` not given — runs the app's
 * whole sweep; `--only` runs the suites it names of it.
 */
export interface Level {
  full: boolean
  suites: Suite[]
}

/** `--only`'s value: the suites it names, or the full level when it is empty. */
export function parseOnly(value: string | undefined): Level | { problem: string } {
  const asked = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!asked.length) return { full: true, suites: [...SUITES] }
  const unknown = asked.filter((s) => !(SUITES as readonly string[]).includes(s))
  if (unknown.length) return { problem: `--only: no suite ${unknown.map((s) => `"${s}"`).join(', ')} in the app's sweep; its suites are ${SUITES.join(', ')}` }
  return { full: false, suites: SUITES.filter((s) => asked.includes(s)) }
}

/** Whether the level needs the whole stack, migrated and seeded, or only the `app` container. The full level's suites always do. */
export function wholeStack(level: Level): boolean {
  return level.suites.some((s) => !APP_ALONE_SUITES.includes(s))
}

/** The app's sweep at this level: the whole of it with `--all`, else `--only` those suites. */
export function sweepArgs(level: Level): string[] {
  return ['verification-sweep', ...(level.full ? ['--all'] : ['--only', level.suites.join(',')])]
}

export interface Step { step: string, cmd: string, args: string[] }

/**
 * After `jsuite stub new --no-start`, what starts the `app` container alone,
 * as a person would at the app's prompt: the frozen install, `./<name> env`
 * (which writes every `PORT_*` compose reads into `.env`), then compose's
 * `--no-deps`, so neither database nor Caddy starts. The service has no
 * health check, so `--wait` returns once the container is running, or fails
 * after five minutes; the sweep's preflight asks again that `app` is running.
 */
export function appAloneSteps(name: string): Step[] {
  if (nameProblem(name)) throw new Error(`refusing ${name}: ${nameProblem(name)}`)
  return [
    { step: 'install', cmd: 'pnpm', args: ['install', '--frozen-lockfile'] },
    { step: 'env', cmd: `./${name}`, args: ['env'] },
    { step: 'the app container alone', cmd: 'docker', args: ['compose', 'up', '-d', '--wait', '--wait-timeout', '300', '--no-deps', 'app'] },
  ]
}

/**
 * The commit the test makes in its app, which the wizard leaves uncommitted:
 * `check`'s guards read `git ls-files`, and the sweep's changed-file selection
 * reads the branch. With an identity of its own, and no hooks — the app's
 * pre-commit (gitleaks, lint-staged) is not what this commit is for.
 */
export function commitSteps(): Step[] {
  const git = ['-c', 'user.name=jstub-test', '-c', 'user.email=jstub-test@localhost', '-c', 'commit.gpgsign=false']
  return [
    { step: 'git add', cmd: 'git', args: ['add', '-A'] },
    { step: 'git commit', cmd: 'git', args: [...git, 'commit', '--no-verify', '-q', '-m', 'jstub-test: the app as made'] },
  ]
}

/** A fresh candidate name: `jst` and six random letters or digits. */
export function candidateName(random: () => number = Math.random): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let tail = ''
  for (let i = 0; i < 6; i++) tail += chars[Math.floor(random() * chars.length)]
  return `jst${tail}`
}

// ── Docker ──────────────────────────────────────────────────────────────────

export interface DockerResult { status: number | null, stdout: string, stderr: string }
export type Docker = (args: string[]) => DockerResult

export const docker: Docker = (args) => {
  const res = spawnSync('docker', args, { encoding: 'utf8' })
  return { status: res.error ? null : res.status, stdout: res.stdout ?? '', stderr: res.stderr || res.error?.message || '' }
}

function lines(out: string) {
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

function must(run: Docker, args: string[]): string {
  const res = run(args)
  if (res.status !== 0) throw new Error(`docker ${args.join(' ')} failed: ${res.stderr.trim() || `exit ${res.status}`}`)
  return res.stdout
}

/** Whether Docker answers at all. */
export function dockerAnswers(run: Docker = docker): boolean {
  return run(['version', '--format', '{{.Server.Version}}']).status === 0
}

/** Every compose project on the machine that still has a container, a volume or a network. */
export function composeProjects(run: Docker = docker): Set<string> {
  const format = `{{.Label "${COMPOSE_PROJECT}"}}`
  return new Set([
    ...lines(must(run, ['ps', '-a', '--format', format])),
    ...lines(must(run, ['volume', 'ls', '--format', format])),
    ...lines(must(run, ['network', 'ls', '--format', format])),
  ])
}

/** The projects named after the app: its main stack `<name>`, and `<name>-…` (its slots and sandboxes). */
export function appProjects(name: string, projects: Iterable<string>): string[] {
  return [...projects].filter((p) => p === name || p.startsWith(`${name}-`)).sort()
}

/**
 * Removes one compose project: its containers, the images it built, its
 * volumes and its networks, found by compose's project label — in that order,
 * so the project stays findable by its volumes and networks until its last step.
 */
export function removeProject(project: string, run: Docker = docker) {
  const filter = ['--filter', `label=${COMPOSE_PROJECT}=${project}`]
  const containers = lines(must(run, ['ps', '-aq', ...filter]))
  if (containers.length) must(run, ['rm', '-f', '-v', ...containers])
  const images = [...new Set(lines(must(run, ['image', 'ls', '-q', ...filter])))]
  if (images.length) must(run, ['image', 'rm', '-f', ...images])
  const volumes = lines(must(run, ['volume', 'ls', '-q', ...filter]))
  if (volumes.length) must(run, ['volume', 'rm', '-f', ...volumes])
  const networks = lines(must(run, ['network', 'ls', '-q', ...filter]))
  if (networks.length) must(run, ['network', 'rm', ...networks])
  return { project, containers: containers.length, images: images.length, volumes: volumes.length, networks: networks.length }
}

// ── The lock ────────────────────────────────────────────────────────────────

export interface LockHolder {
  pid: number
  startedAt: string
  /** When the holding process started, as `ps` tells it: a pid reused by another process is not the holder. */
  processStart?: string | null
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** When process `pid` started (`ps -o lstart=`), or null when there is no such process. */
export function processStart(pid: number): string | null {
  const res = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' })
  return res.status === 0 ? res.stdout.trim() || null : null
}

/** Whether the run that wrote the lock is still there: its pid alive, and still the process that took the lock. */
export function holderAlive(holder: LockHolder): boolean {
  if (!holder.pid || !pidAlive(holder.pid)) return false
  return !holder.processStart || processStart(holder.pid) === holder.processStart
}

function stateDir(root: string) {
  return join(root, STATE_DIR)
}

export function lockPath(root: string) {
  return join(stateDir(root), 'lock')
}

function readHolder(file: string): LockHolder | null {
  try {
    const holder = JSON.parse(readFileSync(file, 'utf8'))
    return typeof holder?.pid === 'number' ? holder : null
  } catch {
    return null
  }
}

function errno(error: unknown) {
  return (error as NodeJS.ErrnoException).code
}

/**
 * Takes the machine's one stub-test lock. A lock whose run is gone — its pid
 * dead, or reused by a process that started later — is a crashed run's, and is
 * taken over (`tookOver` names it); one whose run is alive refuses, naming it.
 *
 * The lock appears whole or not at all: it is written to a file of this run's
 * own, then hard-linked into place, which fails when a lock is there. A stale
 * lock is moved aside first, and what was moved is checked to be the stale one
 * read — not a lock another run took in between, which is put back.
 */
export function acquireLock(
  root: string,
  pid = process.pid,
  alive: (holder: LockHolder) => boolean = holderAlive,
): { ok: true, tookOver: LockHolder | null } | { ok: false, holder: LockHolder } {
  mkdirSync(stateDir(root), { recursive: true })
  const file = lockPath(root)
  const own = (what: string) => `${file}.${what}.${pid}.${Math.random().toString(36).slice(2)}`
  const draft = own('new')
  const mine: LockHolder = { pid, startedAt: new Date().toISOString(), processStart: processStart(pid) }
  writeFileSync(draft, `${JSON.stringify(mine)}\n`)
  let tookOver: LockHolder | null = null
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(draft, file)
        return { ok: true, tookOver }
      } catch (error) {
        if (errno(error) !== 'EEXIST') throw error
      }
      const holder = readHolder(file)
      if (!holder) return { ok: false, holder: { pid: 0, startedAt: `unreadable: ${file}` } }
      if (alive(holder)) return { ok: false, holder }
      // Its run is gone. Move the lock aside, then check what was moved.
      const aside = own('stale')
      try {
        renameSync(file, aside)
      } catch (error) {
        if (errno(error) === 'ENOENT') continue
        throw error
      }
      const moved = readHolder(aside)
      if (moved && JSON.stringify(moved) !== JSON.stringify(holder)) {
        // Another run took the lock between the read and the move: it is theirs.
        try {
          linkSync(aside, file)
        } catch {}
        rmSync(aside, { force: true })
        return { ok: false, holder: moved }
      }
      rmSync(aside, { force: true })
      tookOver = holder
    }
    return { ok: false, holder: readHolder(file) ?? { pid: 0, startedAt: `unreadable: ${file}` } }
  } finally {
    rmSync(draft, { force: true })
  }
}

/** Lets the lock go, if this process holds it. */
export function releaseLock(root: string, pid = process.pid) {
  const file = lockPath(root)
  try {
    if ((JSON.parse(readFileSync(file, 'utf8')) as LockHolder).pid === pid) unlinkSync(file)
  } catch {}
}

// ── The record of each app ──────────────────────────────────────────────────

export interface AppRecord {
  name: string
  /** When the test chose the name, before the wizard ran. */
  madeAt: string
  /** Set by `--keep`: the app is left alone by every later run. */
  keptAt?: string
}

function recordPath(root: string, name: string) {
  return join(stateDir(root), `${name}.json`)
}

/** Records the app before the wizard runs, so a run that crashes anywhere after leaves its leftover findable. */
export function writeRecord(root: string, record: AppRecord) {
  if (nameProblem(record.name)) throw new Error(`refusing a record for ${record.name}: ${nameProblem(record.name)}`)
  mkdirSync(stateDir(root), { recursive: true })
  writeFileSync(recordPath(root, record.name), `${JSON.stringify(record, null, 2)}\n`)
}

export function readRecords(root: string): AppRecord[] {
  const dir = stateDir(root)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        const record = JSON.parse(readFileSync(join(dir, f), 'utf8')) as AppRecord
        return record.name === f.slice(0, -'.json'.length) && !nameProblem(record.name) ? [record] : []
      } catch {
        return []
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function markKept(root: string, name: string, at = new Date()) {
  const record = readRecords(root).find((r) => r.name === name)
  if (!record) throw new Error(`no record of ${name}`)
  writeRecord(root, { ...record, keptAt: at.toISOString() })
}

/** The app's folder: directly under the root, and only for a name that passes the rule. */
export function appDir(root: string, name: string) {
  const problem = nameProblem(name)
  if (problem) throw new Error(`refusing ${name}: ${problem}`)
  return join(root, name)
}

/**
 * Removes one app the test made: its Docker projects first, then its folder,
 * then its record — so a run that stops partway leaves the record, and the
 * next run finishes the job. When Docker does not answer, the folder goes,
 * the projects are left and the record is kept (`dockerDown`), for the next
 * run to finish.
 */
export function removeApp(root: string, name: string, run: Docker = docker) {
  const dir = appDir(root, name)
  if (!dockerAnswers(run)) {
    rmSync(dir, { recursive: true, force: true })
    return { name, projects: [] as ReturnType<typeof removeProject>[], dockerDown: true }
  }
  const projects = appProjects(name, composeProjects(run)).map((p) => removeProject(p, run))
  rmSync(dir, { recursive: true, force: true })
  rmSync(recordPath(root, name), { force: true })
  return { name, projects, dockerDown: false }
}

/** What is left of an app after it was removed: its folder, and any project named after it. */
export function remainsOf(root: string, name: string, run: Docker = docker) {
  return {
    folder: existsSync(appDir(root, name)),
    projects: dockerAnswers(run) ? appProjects(name, composeProjects(run)) : [],
  }
}

/**
 * At the start of a run, under the lock: every recorded app that was not kept
 * is a crashed run's leftover, and is removed. Kept apps are left alone and
 * returned; a kept app removed by hand — folder and projects — loses its record. Folders under
 * the root with no record were not made by this test and are left alone.
 */
export function sweepLeftovers(root: string, run: Docker = docker) {
  const removed: ReturnType<typeof removeApp>[] = []
  const kept: AppRecord[] = []
  for (const record of readRecords(root)) {
    if (record.keptAt) {
      // Removed by hand: the record goes once nothing of the app is left, so
      // no project of it is ever left without a record that names it.
      const left = remainsOf(root, record.name, run)
      if (!dockerAnswers(run) || left.folder || left.projects.length) kept.push(record)
      else rmSync(recordPath(root, record.name), { force: true })
      continue
    }
    removed.push(removeApp(root, record.name, run))
  }
  const recorded = new Set(readRecords(root).map((r) => r.name))
  const unknown = existsSync(root)
    ? readdirSync(root).filter((f) => f !== STATE_DIR && !recorded.has(f) && statSync(join(root, f)).isDirectory())
    : []
  return { removed, kept, unknown }
}

// ── The wizard ──────────────────────────────────────────────────────────────

export interface WizardResult { exit: number | null, output: string }

/** A `jsuite stub new` the test started: its pid, and its result once it has exited and its output has closed. */
export interface Wizard {
  pid: number
  /** Whether the wizard process itself is still running. What it started is `stopWizard`'s to find. */
  running: () => boolean
  done: Promise<WizardResult>
}

/**
 * Starts the wizard — or any later step of the run, the sweep included — its
 * output into `log` (added to it with `append`) and to `echo` as it comes.
 */
export function startWizard(
  command: string,
  args: string[],
  { cwd, log, echo = () => {}, append = false }: { cwd: string, log: string, echo?: (text: string) => void, append?: boolean },
): Wizard {
  const file = createWriteStream(log, { flags: append ? 'a' : 'w' })
  let output = ''
  let exited = false
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  child.on('exit', () => { exited = true })
  const done = new Promise<WizardResult>((resolve) => {
    let settled = false
    const settle = (exit: number | null) => {
      exited = true
      if (settled) return
      settled = true
      file.end(() => resolve({ exit, output }))
    }
    const take = (chunk: Buffer) => {
      const text = chunk.toString()
      output += text
      file.write(text)
      echo(text)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    child.on('error', (error) => {
      output += `\n${error.message}`
      settle(null)
    })
    child.on('close', (exit) => settle(exit))
  })
  return { pid: child.pid ?? 0, running: () => !exited && !!child.pid, done }
}

/** The pids under `root` in a `ps -A -o pid=,ppid=` table: its children, theirs, and so on. */
export function descendants(root: number, table: string): number[] {
  const children = new Map<number, number[]>()
  for (const line of table.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!pid || ppid === undefined || Number.isNaN(ppid)) continue
    children.set(ppid, [...(children.get(ppid) ?? []), pid])
  }
  const found: number[] = []
  const queue = [root]
  while (queue.length) {
    for (const pid of children.get(queue.shift()!) ?? []) {
      if (pid === root || found.includes(pid)) continue
      found.push(pid)
      queue.push(pid)
    }
  }
  return found
}

function psTable(): string {
  return spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? ''
}

function signal(pids: number[], name: NodeJS.Signals) {
  for (const pid of pids) {
    // Never 0 or a negative: those name a whole process group, this one's included.
    if (pid <= 0) continue
    try {
      process.kill(pid, name)
    } catch {}
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Waits for `promise`, at most `ms`: whether it settled in time. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), ms) })
  try {
    return await Promise.race([promise.then(() => true), late])
  } finally {
    clearTimeout(timer)
  }
}

/** Which of `pids` are still running: a zombie — exited, not yet reaped — is not. */
function running(pids: number[]): number[] {
  const out = spawnSync('ps', ['-o', 'pid=,stat=', '-p', pids.join(',')], { encoding: 'utf8' }).stdout ?? ''
  const live = new Set(out.split('\n').map((l) => l.trim().split(/\s+/)).filter(([, stat]) => stat && !stat.startsWith('Z')).map(([pid]) => Number(pid)))
  return pids.filter((pid) => live.has(pid))
}

async function goneWithin(pids: number[], ms: number): Promise<number[]> {
  const deadline = Date.now() + ms
  for (;;) {
    const left = running(pids)
    if (!left.length || Date.now() >= deadline) return left
    await sleep(50)
  }
}

/**
 * Stops a wizard that is still running, and the processes under it — the
 * install, `docker compose up` — which a signal to the wizard alone would leave
 * running. The tree is frozen first (SIGSTOP), so nothing in it can start
 * another process while it is read; then each process is sent SIGTERM and let
 * go, and whatever is left after `graceMs` is sent SIGKILL (`killed`), and
 * anything still running after that is named (`survived`). The tree is read by
 * parent pid, so a process that left it before the freeze — reparented to
 * launchd, a daemon — is not in it. Waits for the wizard's output to close,
 * at most `graceMs`; a wizard that has exited is only waited for, as long.
 */
export async function stopWizard(wizard: Wizard, { graceMs = 10_000 }: { graceMs?: number } = {}) {
  if (!wizard.running()) {
    await within(wizard.done, graceMs)
    return { stopped: false, tree: [] as number[], killed: [] as number[], survived: [] as number[] }
  }
  const tree = [wizard.pid]
  signal(tree, 'SIGSTOP')
  for (;;) {
    const more = descendants(wizard.pid, psTable()).filter((pid) => !tree.includes(pid))
    if (!more.length) break
    signal(more, 'SIGSTOP')
    tree.push(...more)
  }
  signal(tree, 'SIGTERM')
  signal(tree, 'SIGCONT')
  const killed = await goneWithin(tree, graceMs)
  signal(killed, 'SIGKILL')
  const survived = killed.length ? await goneWithin(killed, graceMs) : []
  await within(wizard.done, graceMs)
  return { stopped: true, tree, killed, survived }
}

// ── The end of a run ────────────────────────────────────────────────────────

/**
 * What a run has made, kept where `afterAll` can read it however `beforeAll`
 * ended: the name is set before the wizard starts and the wizard as it starts,
 * so a `beforeAll` cut short by its hook timeout still leaves both.
 */
export interface StubRun {
  name: string | null
  /** The process the run has going: the wizard, then each step after it, the sweep last. */
  wizard: Wizard | null
}

/** How many times a cut-short run's app is removed and looked for again before it counts as left behind. */
const REMOVAL_ROUNDS = 3

/**
 * Ends a run, in this order: the wizard is stopped if it is still running
 * (with the processes under it), then the app is removed by its name — its
 * Docker projects, their volumes, its folder, its record — and only then is
 * the lock let go, so no other run can take it while anything of this one is
 * still being made. A wizard cut short may have left Docker creating what its
 * compose asked for: the app is looked for again `settleMs` after each
 * removal, and removed again, up to three rounds. With `keep`, an app whose
 * wizard finished by itself is marked kept instead; one cut short is removed
 * all the same. Throws when the app was not removed whole, or a process of
 * the wizard's outlived SIGKILL — the lock let go regardless.
 */
export async function endRun(
  root: string,
  stub: StubRun,
  { keep = false, docker: run = docker, graceMs, settleMs = 3_000 }: { keep?: boolean, docker?: Docker, graceMs?: number, settleMs?: number } = {},
) {
  try {
    const wizard = stub.wizard ? await stopWizard(stub.wizard, { graceMs }) : null
    const cutShort = !!wizard?.stopped
    const name = stub.name
    const end = { name, cutShort, wizard, kept: false, removed: null as ReturnType<typeof removeApp> | null }
    if (!name) return end
    if (keep && wizard && !cutShort && readRecords(root).some((r) => r.name === name)) {
      markKept(root, name)
      return { ...end, kept: true }
    }
    let removed = removeApp(root, name, run)
    let left = remainsOf(root, name, run)
    for (let round = 1; cutShort && !removed.dockerDown && round < REMOVAL_ROUNDS; round++) {
      await sleep(settleMs)
      left = remainsOf(root, name, run)
      if (!left.folder && !left.projects.length) break
      const again = removeApp(root, name, run)
      removed = { ...again, projects: [...removed.projects, ...again.projects] }
      left = remainsOf(root, name, run)
    }
    if (left.folder || left.projects.length || removed.dockerDown || wizard?.survived.length)
      throw new Error(`${name} was not removed whole: ${JSON.stringify({ ...left, dockerDown: removed.dockerDown, survived: wizard?.survived ?? [] })}`)
    return { ...end, removed }
  } finally {
    releaseLock(root)
  }
}

// ── The name ────────────────────────────────────────────────────────────────

/**
 * The app names of the codebases jTicket has registered (each one's `app.json`
 * name), or null when jTicket does not answer. One GET; nothing is written.
 */
export async function registeredAppNames(jticketUrl: string, get: typeof fetch = fetch): Promise<Set<string> | null> {
  let body: { repos?: { path?: unknown }[] }
  try {
    const res = await get(`${jticketUrl.replace(/\/$/, '')}/api/repos`, { method: 'GET', signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    body = await res.json()
  } catch {
    return null
  }
  const names = new Set<string>()
  for (const repo of body.repos ?? []) {
    if (typeof repo.path !== 'string') continue
    try {
      const { name } = JSON.parse(readFileSync(join(repo.path, 'app.json'), 'utf8'))
      if (typeof name === 'string') names.add(name)
    } catch {}
  }
  return names
}

/** Why `name` is not unique on the machine, or null: a folder or record under the root, a Docker project, a registered app. */
export function nameTaken(name: string, seen: { root: string, projects: Iterable<string>, registered: Iterable<string> }): string | null {
  if (existsSync(join(seen.root, name)) || existsSync(recordPath(seen.root, name))) return `${join(seen.root, name)} is there`
  const projects = appProjects(name, seen.projects)
  if (projects.length) return `Docker has ${projects.join(', ')}`
  if ([...seen.registered].includes(name)) return 'a codebase jTicket knows is named so'
  return null
}

/** A name that passes the rule and is unique on the machine. */
export function pickName(seen: Parameters<typeof nameTaken>[1], next: () => string = candidateName): string {
  for (let i = 0; i < 50; i++) {
    const name = next()
    if (!nameProblem(name) && !nameTaken(name, seen)) return name
  }
  throw new Error('no free app name after 50 tries')
}

// ── The placeholder ─────────────────────────────────────────────────────────

/** What a scan skips, anywhere: the repo and the dependencies. */
const NOT_THE_APP = new Set(['.git', 'node_modules'])
/** And at the app's root: what pnpm and the app make at run time, none of it the wizard wrote. */
const BUILT_AT_ROOT = new Set(['.pnpm-store', '.nuxt', '.output', '.nitro', '.cache', '.data'])

/**
 * Every place any form of the placeholder is left in the app at `dir`: a path
 * whose name holds it, and `path:line` for a file whose contents do.
 */
export function placeholderHits(dir: string): string[] {
  const hits: string[] = []
  const walk = (rel: string) => {
    for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (NOT_THE_APP.has(entry.name) || (!rel && BUILT_AT_ROOT.has(entry.name))) continue
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (PLACEHOLDER.test(entry.name)) hits.push(`${path} (its name)`)
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(join(dir, path))
        if (PLACEHOLDER.test(target)) hits.push(`${path} -> ${target} (its link)`)
      } else if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        readFileSync(join(dir, path), 'latin1').split('\n').forEach((line, i) => {
          if (PLACEHOLDER.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`)
        })
      }
    }
  }
  walk('')
  return hits
}
