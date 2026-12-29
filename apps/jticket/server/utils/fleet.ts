// Fleet, server side: reading a codebase's environments, running actions on
// them, and keeping one shared reader per codebase for every open page.
//
// The contract and all the pure logic are in app/utils/fleet.ts. This file is
// the part that touches the machine:
//
//   record     repo.fleet — validated, its sources hashed like the worktree
//              guide's, so a changed script marks it stale
//   state      the record's `state` argv, run in the repo root; with no record
//              (or a failing one) jTicket looks for itself: `git worktree
//              list` plus docker's compose labels — read-only, no actions
//   jobs       one action at a time per root environment, run detached under
//              a tiny sh wrapper that writes `[exit N]` to the job log — so a
//              job outlives a jTicket restart and its result is read back from
//              the log, never from memory
//   watching   one poller per codebase while anyone is subscribed
//   locks      the record's optional `locks` command, read with the state and
//              placed in it — the command, its cache and the history it feeds
//              are fleetLocks.ts
//
// Job logs live in .data/jfleet/<repo>/. Log following is fleetLogs.ts.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { appDataDir } from '@jsuite/data'
import {
  checkFleetParams,
  checkFleetRecord,
  cleanFleetState,
  commandLine,
  exitFromLog,
  findFleetEnv,
  FLEET_STATE_TIMEOUT_MS,
  fleetRunArgv,
  joinFleet,
  liveLinks,
  parseFleetOutput,
  statusFromServices,
  type FleetEnvironment,
  type FleetJob,
  type FleetLogSource,
  type FleetRecord,
  type FleetRecordInput,
  type FleetRecordState,
  type FleetService,
  type FleetSnapshot,
} from '../../app/utils/fleet'
import { joinFleetLocks } from '../../app/utils/fleetLocks'
import { currentLocks } from './fleetLocks'
import { changedSources, hashSource, normalizeSourcePath, parseWorktreeList } from './worktrees'
import type { Store } from './store'

const POLL_MS = 3_000
const SOURCES_CAP = 50

function run(cmd: string, args: string[], cwd: string, timeout = 10_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err ? err.message : '') })
    })
  })
}

// ── The record ──────────────────────────────────────────────────────────────
export function fleetRecordState(repoPath: string, record: FleetRecord | null): { state: FleetRecordState; changed: string[] } {
  if (!record) return { state: 'missing', changed: [] }
  const changed = changedSources(repoPath, record.sources)
  return { state: changed.length ? 'stale' : 'ready', changed }
}

/** The record a setup session PUTs, validated and stamped — sources normalized and hashed now. */
export function buildFleetRecord(repoPath: string, input: FleetRecordInput, at: string): { ok: true; record: FleetRecord } | { ok: false; error: string } {
  const checked = checkFleetRecord(input)
  if (!checked.ok) return checked
  const seen = new Set<string>()
  const sources: FleetRecord['sources'] = []
  for (const raw of Array.isArray(input.sources) ? input.sources : []) {
    const p = typeof raw === 'string' ? raw : typeof (raw as any)?.path === 'string' ? (raw as any).path : ''
    const rel = normalizeSourcePath(repoPath, p)
    if (!rel) return { ok: false, error: `source is not a file inside the repo: ${p}` }
    if (seen.has(rel)) continue
    seen.add(rel)
    sources.push({ path: rel, hash: hashSource(repoPath, rel) })
  }
  if (sources.length > SOURCES_CAP) return { ok: false, error: `at most ${SOURCES_CAP} sources` }
  return { ok: true, record: { ...checked.record, sources, updatedAt: at } }
}

// ── Reading the state ───────────────────────────────────────────────────────
/** Run a record's `state` command and check what it printed against the contract. */
export async function readContractState(repoPath: string, record: FleetRecord): Promise<{ ok: true; environments: FleetEnvironment[] } | { ok: false; error: string }> {
  const [cmd, ...args] = record.state
  const res = await run(cmd!, args, repoPath, FLEET_STATE_TIMEOUT_MS)
  if (!res.ok) return { ok: false, error: `\`${commandLine(record.state)}\` failed: ${res.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400) || 'no output'}` }
  try {
    return cleanFleetState(parseFleetOutput(res.stdout))
  } catch (err) {
    return { ok: false, error: `\`${commandLine(record.state)}\`: ${err instanceof Error ? err.message : String(err)}` }
  }
}

function real(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

interface ComposeProject {
  project: string
  dir: string
  services: FleetService[]
}

/** Every compose project docker knows, with the directory it was started from. */
async function composeProjects(cwd: string): Promise<ComposeProject[]> {
  const res = await run(
    'docker',
    ['ps', '-a', '--filter', 'label=com.docker.compose.project', '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Status}}\t{{.Label "com.docker.compose.project.working_dir"}}'],
    cwd,
    5_000,
  )
  if (!res.ok) return []
  const byProject = new Map<string, ComposeProject>()
  for (const line of res.stdout.trim().split('\n')) {
    const [project, service, state, status, dir] = line.split('\t')
    if (!project || !service) continue
    if (!byProject.has(project)) byProject.set(project, { project, dir: real(dir ?? ''), services: [] })
    byProject.get(project)!.services.push({ name: service, state: state ?? '', detail: status ?? '' })
  }
  for (const p of byProject.values()) p.services.sort((a, b) => a.name.localeCompare(b.name))
  return [...byProject.values()]
}

function composeLogs(p: ComposeProject): FleetLogSource[] {
  // A project name compose itself would refuse can't be followed.
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(p.project)) return []
  return [
    { id: 'containers', label: 'all containers', kind: 'compose', project: p.project, service: '' },
    ...p.services.map((s): FleetLogSource => ({ id: `svc:${s.name}`, label: s.name, kind: 'compose', project: p.project, service: s.name })),
  ]
}

/**
 * The fleet as jTicket can see it with no help from the codebase: its git
 * worktrees — one inside another becomes that one's child — and the compose
 * project started from each. Read-only: it knows no action.
 */
export async function introspectFleet(repoPath: string): Promise<FleetEnvironment[]> {
  const list = await run('git', ['-C', repoPath, 'worktree', 'list', '--porcelain'], repoPath)
  const entries = list.ok ? parseWorktreeList(list.stdout) : []
  if (!entries.length) return []
  const projects = await composeProjects(repoPath)
  const mainPath = real(entries[0]!.path)

  const envs = await Promise.all(
    entries.map(async (entry, i): Promise<FleetEnvironment & { parent: string }> => {
      const dir = real(entry.path)
      const status = await run('git', ['--no-optional-locks', '-C', dir, 'status', '--porcelain'], dir, 5_000)
      const compose = projects.find((p) => p.dir === dir)
      const services = compose?.services ?? []
      // The nearest worktree this one sits inside — the main checkout doesn't
      // count, since by convention every worktree may sit under it.
      const parent = entries
        .map((e) => real(e.path))
        .filter((p) => p !== dir && p !== mainPath && dir.startsWith(`${p}/`))
        .sort((a, b) => b.length - a.length)[0] ?? ''
      const up = services.filter((s) => s.state === 'running').length
      return {
        id: i === 0 ? 'main' : `wt:${dir.startsWith(`${mainPath}/`) ? dir.slice(mainPath.length + 1) : dir.replace(/^\/+/, '')}`.replace(/[^A-Za-z0-9._:/@+-]/g, '-').slice(0, 120),
        name: i === 0 ? 'main checkout' : basename(dir),
        kind: i === 0 ? 'main' : 'worktree',
        exists: true,
        dir,
        branch: entry.branch || 'detached',
        dirty: status.ok ? status.stdout.split('\n').filter(Boolean).length : null,
        status: statusFromServices(services),
        summary: services.length ? `${up} of ${services.length} container${services.length === 1 ? '' : 's'} up` : '',
        url: '',
        facts: [],
        services,
        logs: compose ? composeLogs(compose) : [],
        actions: [],
        children: [],
        parent,
      }
    }),
  )

  // A worktree inside a worktree inside a root hangs off the root: one level.
  const byDir = new Map(envs.map((e) => [e.dir, e]))
  const rootOf = (e: { parent: string }): string => {
    let top = e.parent
    while (top && byDir.get(top)?.parent) top = byDir.get(top)!.parent
    return top
  }
  const roots = new Map<string, FleetEnvironment>()
  for (const { parent, ...env } of envs) if (!parent) roots.set(env.dir, env)
  for (const e of envs) {
    if (!e.parent) continue
    const { parent: _parent, ...env } = e
    roots.get(rootOf(e))?.children.push(env)
  }
  return [...roots.values()]
}

/**
 * The codebase's worktree links that still hold, asked of git: the store keeps
 * every link ever recorded, and a slot switched to another branch since is not
 * its old project's any more. None when git can't say — the join then goes by
 * branch alone.
 */
async function currentLinks<T extends { branch: string; path: string }>(repoPath: string, links: readonly T[]): Promise<T[]> {
  if (!links.length) return []
  const list = await run('git', ['-C', repoPath, 'worktree', 'list', '--porcelain'], repoPath)
  return list.ok ? liveLinks(links, parseWorktreeList(list.stdout)) : []
}

/** A codebase's fleet now: its record's state when that works, jTicket's own look otherwise — joined to its projects and tickets. */
export async function readFleet(store: Store, repoPath: string): Promise<FleetSnapshot> {
  const repo = findKnownRepo(store, repoPath)
  const record = repo?.fleet ?? null
  let source: FleetSnapshot['source'] = 'introspected'
  let error = ''
  let environments: FleetEnvironment[] = []
  // The locks are read beside the state, not after it: one doesn't wait on the other.
  const locksRead = currentLocks(repoPath, record)
  if (record) {
    const res = await readContractState(repoPath, record)
    if (res.ok) {
      environments = res.environments
      source = 'contract'
    } else {
      error = res.error
    }
  }
  if (source === 'introspected') environments = await introspectFleet(repoPath)
  const locks = await locksRead

  const projects = store.projects.filter((p) => projectRepoPath(p) === repoPath)
  const keyById = new Map(projects.map((p) => [p.id, p.key]))
  const tickets = store.tickets.filter((t) => keyById.has(t.projectId ?? ''))
  const joined = joinFleet(environments, {
    projects: projects.map((p) => ({
      key: p.key,
      title: p.title,
      integrationBranch: p.integrationBranch,
      done: !!p.doneAt,
    })),
    tickets: tickets.map((t) => ({ key: t.key, title: t.title, status: t.status, branch: t.branch, projectKey: keyById.get(t.projectId ?? '') ?? '' })),
    links: await currentLinks(repoPath, repo?.worktreeLinks ?? []),
    reserved: repo?.reservedSlots ?? [],
  })
  return {
    repo: repoPath,
    source,
    record,
    ...fleetRecordState(repoPath, record),
    error,
    environments: joined,
    jobs: listFleetJobs(repoPath),
    locks: locks.ok ? joinFleetLocks(locks.locks, joined) : [],
    locksError: locks.ok ? '' : locks.error,
    readAt: new Date().toISOString(),
  }
}

// ── One reader per codebase ─────────────────────────────────────────────────
interface Watcher {
  subs: Set<(snapshot: FleetSnapshot) => void>
  timer: ReturnType<typeof setTimeout> | null
  last: FleetSnapshot | null
  lastAt: number
  reading: Promise<FleetSnapshot> | null
  shape: string
}
const watchers = new Map<string, Watcher>()

function watcherFor(repoPath: string): Watcher {
  if (!watchers.has(repoPath)) watchers.set(repoPath, { subs: new Set(), timer: null, last: null, lastAt: 0, reading: null, shape: '' })
  return watchers.get(repoPath)!
}

/** The codebase's fleet, read at most once at a time — and reused when the last read is fresh enough. */
export function getFleet(repoPath: string, maxAgeMs = 1_500): Promise<FleetSnapshot> {
  const w = watcherFor(repoPath)
  if (w.last && Date.now() - w.lastAt <= maxAgeMs) return Promise.resolve(w.last)
  if (w.reading) return w.reading
  w.reading = readFleet(loadStore(), repoPath)
    .then((snapshot) => {
      w.last = snapshot
      w.lastAt = Date.now()
      const shape = JSON.stringify({ ...snapshot, readAt: '' })
      if (shape !== w.shape) {
        w.shape = shape
        for (const cb of w.subs) {
          try {
            cb(snapshot)
          } catch { /* one closed stream never stops the others */ }
        }
      }
      return snapshot
    })
    .finally(() => {
      w.reading = null
    })
  return w.reading
}

/** Follow a codebase's fleet: `cb` gets the snapshot whenever it changes. Polls only while someone is subscribed. */
export function subscribeFleet(repoPath: string, cb: (snapshot: FleetSnapshot) => void): () => void {
  const w = watcherFor(repoPath)
  w.subs.add(cb)
  const tick = () => {
    w.timer = null
    if (!w.subs.size) return
    getFleet(repoPath, 0)
      .catch(() => {})
      .finally(() => {
        if (w.subs.size && !w.timer) w.timer = setTimeout(tick, POLL_MS)
      })
  }
  if (!w.timer && w.subs.size === 1) w.timer = setTimeout(tick, w.last ? POLL_MS : 0)
  return () => {
    w.subs.delete(cb)
    if (!w.subs.size && w.timer) {
      clearTimeout(w.timer)
      w.timer = null
    }
  }
}

// ── Jobs ────────────────────────────────────────────────────────────────────
/** A codebase's own directory under .data/jfleet/ — its job logs and lock history. */
export function fleetDir(repoPath: string): string {
  const slug = `${basename(repoPath).replace(/[^A-Za-z0-9._-]/g, '-') || 'repo'}-${createHash('sha256').update(repoPath).digest('hex').slice(0, 8)}`
  const dir = join(appDataDir('jfleet'), slug)
  mkdirSync(dir, { recursive: true })
  return dir
}
const safeEnv = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, '_')

/** Where the output of the last action on a root environment is kept. */
export function fleetJobLog(repoPath: string, root: string): string {
  return join(fleetDir(repoPath), `${safeEnv(root)}.job.log`)
}
function jobMetaFile(repoPath: string, root: string): string {
  return join(fleetDir(repoPath), `${safeEnv(root)}.job.json`)
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function tailOf(file: string, bytes = 4_096): string {
  try {
    const size = statSync(file).size
    const fd = openSync(file, 'r')
    try {
      const len = Math.min(size, bytes)
      const buf = Buffer.alloc(len)
      readSync(fd, buf, 0, len, size - len)
      return buf.toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return ''
  }
}

interface JobMeta {
  id: string
  env: string
  root: string
  action: string
  label: string
  command: string
  pid: number
  startedAt: string
}

function readJob(repoPath: string, metaFile: string): (FleetJob & { pid: number }) | null {
  let meta: JobMeta
  try {
    meta = JSON.parse(readFileSync(metaFile, 'utf8'))
  } catch {
    return null
  }
  if (!meta?.root || !meta.id) return null
  const exitCode = exitFromLog(tailOf(fleetJobLog(repoPath, meta.root)))
  return {
    id: meta.id,
    env: meta.env,
    root: meta.root,
    action: meta.action,
    label: meta.label,
    command: meta.command,
    startedAt: meta.startedAt,
    running: exitCode === null && alive(meta.pid),
    exitCode,
    pid: meta.pid,
  }
}

/** The last job of every root environment that has had one. */
export function listFleetJobs(repoPath: string): FleetJob[] {
  const dir = fleetDir(repoPath)
  return readdirSync(dir)
    .filter((f) => f.endsWith('.job.json'))
    .map((f) => readJob(repoPath, join(dir, f)))
    .filter((j): j is FleetJob & { pid: number } => !!j)
    .map(({ pid: _pid, ...job }) => job)
}

// `"$@"` is the command, word for word — sh interpolates nothing. The exit
// line is what readJob trusts, so a job's result survives a jTicket restart.
const WRAPPER = '"$@"; code=$?; printf \'\\n[exit %s]\\n\' "$code"; exit "$code"'

/**
 * Run one action on one environment. The environment and the action must be
 * in the fleet as the codebase reports it right now; parameters are checked
 * against what the action declared. Throws h3 errors: 404 unknown, 409 busy,
 * 400 bad parameters.
 */
export async function startFleetJob(repoPath: string, input: { env: string; action: string; params?: unknown }): Promise<FleetJob> {
  assertFleetRunAllowed(repoPath)
  const snapshot = await getFleet(repoPath, 0)
  const record = snapshot.record
  if (snapshot.source !== 'contract' || !record?.run.length) {
    throw createError({ statusCode: 409, statusMessage: snapshot.error || 'this codebase has no fleet record with a run command — its fleet is read-only' })
  }
  const found = findFleetEnv(snapshot.environments, input.env)
  if (!found) throw createError({ statusCode: 404, statusMessage: `no environment "${input.env}" in this fleet` })
  const action = found.env.actions.find((a) => a.id === input.action)
  if (!action) throw createError({ statusCode: 404, statusMessage: `"${found.env.name}" offers no action "${input.action}" right now` })
  const params = checkFleetParams(action, input.params)
  if (!params.ok) throw createError({ statusCode: 400, statusMessage: params.error })
  for (const p of action.params) {
    const value = params.values[p.name]
    if (p.type !== 'branch' || typeof value !== 'string') continue
    const ok = await run('git', ['check-ref-format', '--allow-onelevel', value], repoPath, 5_000)
    if (!ok.ok) throw createError({ statusCode: 400, statusMessage: `${p.label}: "${value}" is not a name git accepts` })
  }

  const root = found.root.id
  const metaFile = jobMetaFile(repoPath, root)
  const current = existsSync(metaFile) ? readJob(repoPath, metaFile) : null
  if (current?.running) throw createError({ statusCode: 409, statusMessage: `${found.root.name} is busy with "${current.label}"` })

  const argv = fleetRunArgv(record.run, { env: found.env.id, action: action.id, params: params.values })
  const command = commandLine(argv)
  const out = openSync(fleetJobLog(repoPath, root), 'w')
  let pid: number
  try {
    writeSync(out, `$ ${command}\n`)
    const child = spawn('/bin/sh', ['-c', WRAPPER, 'jfleet', ...argv], {
      cwd: repoPath,
      detached: true,
      stdio: ['ignore', out, out],
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    })
    child.on('error', () => {})
    child.unref()
    if (!child.pid) throw createError({ statusCode: 500, statusMessage: `could not start ${command}` })
    pid = child.pid
  } finally {
    closeSync(out)
  }
  const meta: JobMeta = { id: newId('job'), env: found.env.id, root, action: action.id, label: action.label, command, pid, startedAt: new Date().toISOString() }
  writeFileSync(metaFile, JSON.stringify(meta, null, 2))
  // Every open page hears that it started, without waiting for the next poll.
  void getFleet(repoPath, 0).catch(() => {})
  return { id: meta.id, env: meta.env, root, action: meta.action, label: meta.label, command, startedAt: meta.startedAt, running: true, exitCode: null }
}

/** Stop the action running on an environment's root, if one is (SIGTERM to its process group). */
export async function stopFleetJob(repoPath: string, envId: string): Promise<{ stopped: boolean }> {
  assertFleetRunAllowed(repoPath)
  const snapshot = await getFleet(repoPath)
  const root = findFleetEnv(snapshot.environments, envId)?.root.id ?? envId
  const metaFile = jobMetaFile(repoPath, root)
  const job = existsSync(metaFile) ? readJob(repoPath, metaFile) : null
  if (!job?.running) return { stopped: false }
  try {
    process.kill(-job.pid, 'SIGTERM')
  } catch {
    return { stopped: false }
  }
  // The wrapper dies with the group, so it writes no exit line: say why here.
  try {
    appendFileSync(fleetJobLog(repoPath, root), '\n[stopped from jTicket]\n')
  } catch { /* the log is a convenience */ }
  void getFleet(repoPath, 0).catch(() => {})
  return { stopped: true }
}

/** The repo's local branches, most recently committed first — what a `branch` parameter offers. */
export async function fleetBranches(repoPath: string): Promise<string[]> {
  const res = await run('git', ['-C', repoPath, 'for-each-ref', '--sort=-committerdate', '--count=200', '--format=%(refname:short)', 'refs/heads'], repoPath)
  return res.ok ? res.stdout.trim().split('\n').filter(Boolean) : []
}

/** `?repo=` resolved to a codebase jTicket knows — 400 without one, 404 for a stranger. */
export function fleetRepoParam(store: Store, raw: unknown): string {
  const path = resolveRepoParam(store, raw)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  if (!findKnownRepo(store, path)) throw createError({ statusCode: 404, statusMessage: `not a known codebase: ${path}` })
  return path
}
