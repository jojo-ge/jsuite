// Fleet — a codebase's local dev environments, as jTicket shows and drives them.
//
// Every codebase runs its environments its own way (compose stacks, a `slot`
// script, a dev server on the host, slim worktrees inside full ones), so
// jTicket knows none of it by name. A codebase answers a small contract
// instead — its **fleet record** (repo.fleet, written by the 'fleet:setup'
// session and PUT to /api/fleet/record):
//
//   state  an argv that prints the environments as JSON (FLEET_CONTRACT below)
//   run    an argv template that performs one action on one environment
//   locks  optional: an argv that prints the codebase's verification locks —
//          who holds each, who waits (app/utils/fleetLocks.ts)
//
// jTicket runs those — never a shell, never an LLM — and is otherwise a
// generic page: environments with their children, services, actions as
// buttons, logs as streams. What it adds is the join to its own records:
// which project's integration branch an environment holds, which ticket a
// child worktree belongs to, and which of them are leftovers.
//
// A codebase with no record still gets a read-only fleet, introspected from
// `git worktree list` and docker's compose labels (server/utils/fleet.ts).
//
// Everything here is pure — shared by the page and the server, and tested in
// tests/fleet.test.ts.
import type { FleetLockView } from './fleetLocks'

// ── The record ──────────────────────────────────────────────────────────────
export interface FleetSource {
  /** Repo-relative path of a file the record rests on. */
  path: string
  /** Content hash at save time; '' = the file didn't exist then. */
  hash: string
}

export interface FleetRecord {
  /** argv, run in the repo root, whose stdout is the fleet state as JSON. */
  state: string[]
  /** argv template for one action — `{env}`, `{action}` and `{params}` (JSON) are filled in. [] = a read-only fleet. */
  run: string[]
  /** argv, run in the repo root, whose stdout is the codebase's locks as JSON (FLEET_LOCKS_CONTRACT). [] = none watched. */
  locks: string[]
  /** Markdown, for people and agents: what this codebase's environments are. */
  notes: string
  sources: FleetSource[]
  /** The setup session ran `state` for real and checked it against the contract. */
  verified: boolean
  author: string
  updatedAt: string
}

export type FleetRecordState = 'missing' | 'ready' | 'stale'

export const FLEET_ARGV_CAP = 24
export const FLEET_ARG_CAP = 400
export const FLEET_NOTES_CAP = 8_000

function cleanArgv(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null
  const argv = input.map((a) => (typeof a === 'string' ? a : ''))
  if (argv.some((a) => !a || a.length > FLEET_ARG_CAP || /[\0\r\n]/.test(a))) return null
  return argv.length <= FLEET_ARGV_CAP ? argv : null
}

/** What a store file may hold, coerced; null when it isn't a usable record. */
export function cleanFleetRecord(input: unknown): FleetRecord | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  const state = cleanArgv(r.state)
  if (!state?.length) return null
  return {
    state,
    run: cleanArgv(r.run) ?? [],
    locks: cleanArgv(r.locks) ?? [],
    notes: typeof r.notes === 'string' ? r.notes.slice(0, FLEET_NOTES_CAP) : '',
    sources: Array.isArray(r.sources)
      ? r.sources
          .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
          .map((s) => ({ path: String(s.path ?? ''), hash: String(s.hash ?? '') }))
          .filter((s) => s.path)
      : [],
    verified: r.verified === true,
    author: typeof r.author === 'string' ? r.author : '',
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : '',
  }
}

export type FleetRecordInput = { state?: unknown; run?: unknown; locks?: unknown; notes?: unknown; sources?: unknown; verified?: unknown; author?: unknown }

/**
 * The record a setup session PUTs, validated — everything but the sources,
 * which the server normalizes and hashes (they need the filesystem). Returns
 * an error string so the handler owns the status code.
 */
export function checkFleetRecord(input: FleetRecordInput): { ok: true; record: Omit<FleetRecord, 'sources' | 'updatedAt'> } | { ok: false; error: string } {
  const state = cleanArgv(input.state)
  if (!state?.length) return { ok: false, error: 'state is required — an argv (array of strings) that prints the fleet state as JSON' }
  const run = input.run === undefined || input.run === null ? [] : cleanArgv(input.run)
  if (!run) return { ok: false, error: 'run must be an argv (array of strings) — or left out for a read-only fleet' }
  if (run.length) {
    const joined = run.join(' ')
    if (!joined.includes('{env}') || !joined.includes('{action}')) return { ok: false, error: 'run must carry {env} and {action} — and {params} when any action takes parameters' }
  }
  const locks = input.locks === undefined || input.locks === null ? [] : cleanArgv(input.locks)
  if (!locks) return { ok: false, error: 'locks must be an argv (array of strings) — or left out when there are no locks to watch' }
  const notes = typeof input.notes === 'string' ? input.notes.trim() : ''
  if (notes.length > FLEET_NOTES_CAP) return { ok: false, error: `notes is over ${FLEET_NOTES_CAP} characters` }
  return {
    ok: true,
    record: { state, run, locks, notes, verified: input.verified === true, author: typeof input.author === 'string' ? input.author.trim().slice(0, 80) : '' },
  }
}

// ── The state a codebase reports ────────────────────────────────────────────
/** How an environment stands: all of it up, some of it, none, a free place nothing is in, or unsaid. */
export type FleetStatus = 'up' | 'partial' | 'down' | 'free' | 'unknown'
export const FLEET_STATUSES: FleetStatus[] = ['up', 'partial', 'down', 'free', 'unknown']

export interface FleetService {
  name: string
  /** docker's word, usually: running, exited, paused… */
  state: string
  detail: string
}

export type FleetLogSource =
  | { id: string; label: string; kind: 'file'; path: string }
  | { id: string; label: string; kind: 'compose'; project: string; service: string }
  | { id: string; label: string; kind: 'command'; argv: string[] }

export type FleetParamType = 'text' | 'branch' | 'boolean' | 'choice'
export interface FleetParam {
  name: string
  label: string
  type: FleetParamType
  required: boolean
  options: string[]
  default: string | boolean
  help: string
}

export interface FleetAction {
  id: string
  label: string
  /** Destroys something: shown apart, always confirmed. */
  danger: boolean
  /** What to ask before running it; '' = no question (unless it is `danger`). */
  confirm: string
  params: FleetParam[]
}

export interface FleetFact {
  label: string
  value: string
}

export interface FleetEnvironment {
  /** Unique across the whole fleet, children included. */
  id: string
  name: string
  /** The codebase's own word for it — "main", "slot", "sandbox"… */
  kind: string
  /** false = a place the codebase has room for and nothing is in yet. */
  exists: boolean
  dir: string
  branch: string
  /** Uncommitted files; null = unsaid. */
  dirty: number | null
  status: FleetStatus
  summary: string
  url: string
  facts: FleetFact[]
  services: FleetService[]
  logs: FleetLogSource[]
  actions: FleetAction[]
  children: FleetEnvironment[]
}

/** The log source every environment has without declaring it: the output of the last action run on it. */
export const JOB_LOG_SOURCE = 'job'

export const FLEET_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const CAPS = { environments: 40, children: 200, services: 60, logs: 40, actions: 40, params: 12, facts: 12, options: 60 }

const str = (v: unknown, cap = 400): string => (typeof v === 'string' ? v.replace(/[\0\r]/g, '').trim().slice(0, cap) : typeof v === 'number' ? String(v) : '')

function cleanParam(input: unknown): FleetParam | string {
  if (!input || typeof input !== 'object') return 'a param must be an object'
  const p = input as Record<string, unknown>
  const name = str(p.name, 40)
  if (!NAME.test(name)) return `param name "${name}" must be letters, digits, _ or -`
  const type = (['text', 'branch', 'boolean', 'choice'] as const).find((t) => t === p.type) ?? 'text'
  const options = Array.isArray(p.options) ? p.options.map((o) => str(o, 200)).filter(Boolean).slice(0, CAPS.options) : []
  if (type === 'choice' && !options.length) return `param "${name}" is a choice with no options`
  return {
    name,
    label: str(p.label, 80) || name,
    type,
    required: p.required === true,
    options,
    default: type === 'boolean' ? p.default === true : str(p.default, 200),
    help: str(p.help, 300),
  }
}

function cleanAction(input: unknown): FleetAction | string {
  if (!input || typeof input !== 'object') return 'an action must be an object'
  const a = input as Record<string, unknown>
  const id = str(a.id, 60)
  if (!NAME.test(id)) return `action id "${id}" must be letters, digits, _ or -`
  const params: FleetParam[] = []
  for (const raw of Array.isArray(a.params) ? a.params.slice(0, CAPS.params) : []) {
    const param = cleanParam(raw)
    if (typeof param === 'string') return `action "${id}": ${param}`
    if (params.some((p) => p.name === param.name)) return `action "${id}" names param "${param.name}" twice`
    params.push(param)
  }
  return { id, label: str(a.label, 80) || id, danger: a.danger === true, confirm: str(a.confirm, 400), params }
}

function cleanLog(input: unknown): FleetLogSource | string {
  if (!input || typeof input !== 'object') return 'a log source must be an object'
  const l = input as Record<string, unknown>
  const id = str(l.id, 80)
  if (!FLEET_ID.test(id)) return `log source id "${id}" is not a valid id`
  if (id === JOB_LOG_SOURCE) return `log source id "${JOB_LOG_SOURCE}" is jTicket's own — the output of the last action`
  const label = str(l.label, 80) || id
  if (l.kind === 'file') {
    const path = str(l.path, 1000)
    return path ? { id, label, kind: 'file', path } : `log source "${id}" is a file with no path`
  }
  if (l.kind === 'compose') {
    const project = str(l.project, 200)
    const service = str(l.service, 200)
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) return `log source "${id}" needs a compose project name`
    if (service && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(service)) return `log source "${id}" has a service name compose would not accept`
    return { id, label, kind: 'compose', project, service }
  }
  if (l.kind === 'command') {
    const argv = cleanArgv(l.argv)
    return argv?.length ? { id, label, kind: 'command', argv } : `log source "${id}" is a command with no argv`
  }
  return `log source "${id}" has kind "${str(l.kind)}" — file, compose or command`
}

function cleanEnvironment(input: unknown, seen: Set<string>, child: boolean): FleetEnvironment | string {
  if (!input || typeof input !== 'object') return 'an environment must be an object'
  const e = input as Record<string, unknown>
  const id = str(e.id, 120)
  if (!FLEET_ID.test(id)) return `environment id "${id}" is not a valid id (letters, digits and . _ : / @ + -, starting with a letter or digit)`
  if (seen.has(id)) return `environment id "${id}" is used twice — ids are unique across the fleet, children included`
  seen.add(id)

  const services: FleetService[] = (Array.isArray(e.services) ? e.services.slice(0, CAPS.services) : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({ name: str(s.name, 120), state: str(s.state, 40), detail: str(s.detail, 200) }))
    .filter((s) => s.name)

  const logs: FleetLogSource[] = []
  for (const raw of Array.isArray(e.logs) ? e.logs.slice(0, CAPS.logs) : []) {
    const log = cleanLog(raw)
    if (typeof log === 'string') return `environment "${id}": ${log}`
    if (logs.some((l) => l.id === log.id)) return `environment "${id}" names log source "${log.id}" twice`
    logs.push(log)
  }

  const actions: FleetAction[] = []
  for (const raw of Array.isArray(e.actions) ? e.actions.slice(0, CAPS.actions) : []) {
    const action = cleanAction(raw)
    if (typeof action === 'string') return `environment "${id}": ${action}`
    if (actions.some((a) => a.id === action.id)) return `environment "${id}" names action "${action.id}" twice`
    actions.push(action)
  }

  const rawChildren = Array.isArray(e.children) ? e.children : []
  if (child && rawChildren.length) return `environment "${id}" is a child with children — the fleet nests one level`
  const children: FleetEnvironment[] = []
  for (const raw of rawChildren.slice(0, CAPS.children)) {
    const c = cleanEnvironment(raw, seen, true)
    if (typeof c === 'string') return c
    children.push(c)
  }

  const exists = e.exists !== false
  const status = FLEET_STATUSES.find((s) => s === e.status) ?? (exists ? 'unknown' : 'free')
  return {
    id,
    name: str(e.name, 120) || id,
    kind: str(e.kind, 40),
    exists,
    dir: str(e.dir, 1000),
    branch: str(e.branch, 300),
    dirty: typeof e.dirty === 'number' && Number.isFinite(e.dirty) && e.dirty >= 0 ? Math.floor(e.dirty) : null,
    status,
    summary: str(e.summary, 300),
    url: /^https?:\/\//.test(str(e.url, 500)) ? str(e.url, 500) : '',
    facts: (Array.isArray(e.facts) ? e.facts.slice(0, CAPS.facts) : [])
      .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
      .map((f) => ({ label: str(f.label, 60), value: str(f.value, 200) }))
      .filter((f) => f.label && f.value),
    services,
    logs,
    actions,
    children,
  }
}

/**
 * How long the server gives a record's `state` command (server/utils/fleet.ts):
 * one that runs longer is killed and the read fails. Here, with the contract,
 * so that anything that runs the command as jTicket does waits as long.
 */
export const FLEET_STATE_TIMEOUT_MS = 20_000

/** What a `state` command printed, checked against the contract — the first problem, in words, when it doesn't hold. */
export function cleanFleetState(input: unknown): { ok: true; environments: FleetEnvironment[] } | { ok: false; error: string } {
  const list = Array.isArray(input) ? input : input && typeof input === 'object' ? (input as Record<string, unknown>).environments : null
  if (!Array.isArray(list)) return { ok: false, error: 'the state is not {"environments": [...]}' }
  if (list.length > CAPS.environments) return { ok: false, error: `more than ${CAPS.environments} environments` }
  const seen = new Set<string>()
  const environments: FleetEnvironment[] = []
  for (const raw of list) {
    const env = cleanEnvironment(raw, seen, false)
    if (typeof env === 'string') return { ok: false, error: env }
    environments.push(env)
  }
  return { ok: true, environments }
}

/** JSON out of a command's stdout — tolerating a banner before it or a warning after. */
export function parseFleetOutput(stdout: string): unknown {
  const text = stdout.trim()
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('the state command printed no JSON object')
    return JSON.parse(text.slice(start, end + 1))
  }
}

/** One environment by id, with the root it sits under (itself, for a root). */
export function findFleetEnv<T extends { id: string; children: T[] }>(environments: T[], id: string): { env: T; root: T } | null {
  for (const root of environments) {
    if (root.id === id) return { env: root, root }
    const child = root.children.find((c) => c.id === id)
    if (child) return { env: child, root }
  }
  return null
}

// ── Running an action ───────────────────────────────────────────────────────
export type FleetParamValues = Record<string, string | boolean>

/**
 * An action's parameters as the page (or an agent) sent them, checked against
 * what the action declared. A value can never be read as a flag: nothing may
 * start with `-`, and nothing carries a control character.
 */
export function checkFleetParams(action: FleetAction, input: unknown): { ok: true; values: FleetParamValues } | { ok: false; error: string } {
  const given = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {}
  const unknown = Object.keys(given).find((k) => !action.params.some((p) => p.name === k))
  if (unknown) return { ok: false, error: `"${action.id}" takes no parameter named "${unknown}"` }
  const values: FleetParamValues = {}
  for (const p of action.params) {
    const raw = given[p.name]
    if (p.type === 'boolean') {
      values[p.name] = raw === undefined ? p.default === true : raw === true || raw === 'true'
      continue
    }
    const value = typeof raw === 'string' ? raw.trim() : raw === undefined || raw === null ? '' : String(raw)
    if (!value) {
      if (p.required) return { ok: false, error: `${p.label} is required` }
      continue
    }
    if (value.length > 200) return { ok: false, error: `${p.label} is over 200 characters` }
    if (value.startsWith('-') || /[\x00-\x1F\x7F]/.test(value)) return { ok: false, error: `${p.label} can't start with "-" or carry control characters` }
    if (p.type === 'choice' && !p.options.includes(value)) return { ok: false, error: `${p.label} must be one of: ${p.options.join(', ')}` }
    values[p.name] = value
  }
  return { ok: true, values }
}

/** The command an action runs: the record's template with its three placeholders filled in. */
export function fleetRunArgv(template: string[], input: { env: string; action: string; params: FleetParamValues }): string[] {
  const params = JSON.stringify(input.params)
  return template.map((arg) => arg.replaceAll('{env}', input.env).replaceAll('{action}', input.action).replaceAll('{params}', params))
}

/** A command as a person would read it in a log header. */
export function commandLine(argv: string[]): string {
  return argv.map((a) => (/^[\w./:@=+-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`)).join(' ')
}

export interface FleetJob {
  id: string
  /** The environment the action was run on, and the root whose lock it holds. */
  env: string
  root: string
  action: string
  label: string
  command: string
  startedAt: string
  running: boolean
  /** null while running — and when it ended without saying how (its process is gone, no exit line). */
  exitCode: number | null
}

/** How a finished job's log ends — the wrapper writes it, so the exit survives a jTicket restart. */
export function exitFromLog(tail: string): number | null {
  const m = /\n\[exit (\d+)\]\s*$/.exec(tail)
  return m ? Number(m[1]) : null
}

// ── The join to jTicket's own records ───────────────────────────────────────
export interface FleetProjectRef {
  key: string
  title: string
  done: boolean
}
export interface FleetTicketRef {
  key: string
  title: string
  status: string
  finished: boolean
  projectKey: string
}
export interface FleetEnvView extends Omit<FleetEnvironment, 'children'> {
  /** The project whose integration branch this environment holds. */
  project: FleetProjectRef | null
  /** The ticket whose branch it holds. */
  ticket: FleetTicketRef | null
  /** What deserves a look — a leftover whose ticket is finished, say. Only ever a warning. */
  flags: string[]
  /** Marked on the Fleet page as never to be taken for a build (KnownRepo.reservedSlots). Root environments only. */
  reserved?: { why: string } | null
  children: FleetEnvView[]
}

/** An environment the operator keeps for themselves: no run, graph or picker ever takes it. */
export interface ReservedSlot {
  /** The environment's id in the fleet. */
  env: string
  why: string
  at: string
}

export function cleanReservedSlots(raw: unknown): ReservedSlot[] {
  if (!Array.isArray(raw)) return []
  const out: ReservedSlot[] = []
  for (const r of raw as Array<Record<string, unknown> | null>) {
    const env = str(r?.env, 120)
    if (!FLEET_ID.test(env) || out.some((o) => o.env === env)) continue
    out.push({ env, why: str(r?.why, 200), at: str(r?.at, 40) })
  }
  return out
}

export interface FleetJoinInput {
  projects: Array<{ key: string; title: string; integrationBranch: string; done: boolean }>
  tickets: Array<{ key: string; title: string; status: string; branch: string; projectKey: string }>
  /** The codebase's worktree links git still agrees with (`liveLinks`): which directory a connected branch lives in. */
  links: Array<{ branch: string; path: string }>
  /** The environments the operator reserved. */
  reserved?: ReadonlyArray<Pick<ReservedSlot, 'env' | 'why'>>
}

const finished = (status: string) => status === 'done' || status === 'merged'
/** Do two paths name the same directory, trailing slashes aside? An empty `a` names none. */
export const samePath = (a: string, b: string) => !!a && a.replace(/\/+$/, '') === b.replace(/\/+$/, '')

/**
 * The worktree links git still agrees with. A link is written when a branch is
 * connected to a directory and is never taken back, so a slot that has moved
 * on still has every earlier project's link naming it. Only a link whose
 * branch is checked out in its directory right now says who lives there.
 */
export function liveLinks<T extends { branch: string; path: string }>(
  links: readonly T[],
  worktrees: ReadonlyArray<{ path: string; branch: string }>,
): T[] {
  return links.filter((l) => !!l.branch && worktrees.some((w) => w.branch === l.branch && samePath(w.path, l.path)))
}

/**
 * Attach jTicket's records to the environments, by branch: a project's
 * integration branch (or the worktree link that names this directory), a
 * ticket's work branch (or its key written into the branch name). `links` are
 * the live ones only (`liveLinks`) — a link git no longer agrees with would
 * name a project that left the directory long ago.
 */
export function joinFleet(environments: FleetEnvironment[], input: FleetJoinInput): FleetEnvView[] {
  const projectByBranch = new Map(input.projects.filter((p) => p.integrationBranch).map((p) => [p.integrationBranch, p]))
  const ticketByBranch = new Map(input.tickets.filter((t) => t.branch).map((t) => [t.branch, t]))
  const ticketByKey = new Map(input.tickets.map((t) => [t.key.toUpperCase(), t]))

  const view = (env: FleetEnvironment): FleetEnvView => {
    const linked = input.links.find((l) => samePath(l.path, env.dir))?.branch ?? ''
    const p = (env.branch && projectByBranch.get(env.branch)) || (linked && projectByBranch.get(linked)) || null
    let t = (env.branch && ticketByBranch.get(env.branch)) || null
    if (!t && !p && env.branch) {
      for (const m of env.branch.matchAll(/[A-Za-z]+-\d+/g)) {
        t = ticketByKey.get(m[0].toUpperCase()) ?? null
        if (t) break
      }
    }
    const what = env.kind || 'environment'
    const flags: string[] = []
    if (env.exists && t && finished(t.status)) flags.push(`${t.key} is ${t.status} — this ${what} is a leftover`)
    if (env.exists && p?.done) flags.push(`${p.key} is done — this ${what} still holds its branch`)
    return {
      ...env,
      project: p ? { key: p.key, title: p.title, done: p.done } : null,
      ticket: t ? { key: t.key, title: t.title, status: t.status, finished: finished(t.status), projectKey: t.projectKey } : null,
      flags,
      children: env.children.map(view),
    }
  }
  return environments.map((env) => {
    const mark = input.reserved?.find((r) => r.env === env.id)
    return { ...view(env), reserved: mark ? { why: mark.why } : null }
  })
}

export interface FleetSnapshot {
  repo: string
  /** Where the environments came from: the codebase's record, or jTicket's own look at git and docker. */
  source: 'contract' | 'introspected'
  record: FleetRecord | null
  state: FleetRecordState
  /** The record's sources that changed since it was written. */
  changed: string[]
  /** Why the record's state command could not be used — '' when it could (or there is none). */
  error: string
  environments: FleetEnvView[]
  jobs: FleetJob[]
  /** The codebase's verification locks as its `locks` command reported them, each run placed in the fleet. [] with no such command. */
  locks: FleetLockView[]
  /** Why the `locks` command could not be used — '' when it could (or there is none). */
  locksError: string
  readAt: string
}

/** Every environment and child, flat. */
export function flatFleet<T extends { children: T[] }>(environments: T[]): T[] {
  return environments.flatMap((e) => [e, ...e.children])
}

/** The environment that holds a project's integration branch, if any. */
export function fleetEnvOfProject(environments: FleetEnvView[], projectKey: string): FleetEnvView | null {
  return flatFleet(environments).find((e) => e.exists && e.project?.key === projectKey) ?? null
}

/** A status when the codebase didn't give one, from its services. */
export function statusFromServices(services: FleetService[]): FleetStatus {
  if (!services.length) return 'unknown'
  const up = services.filter((s) => s.state === 'running').length
  return up === services.length ? 'up' : up ? 'partial' : 'down'
}

export const FLEET_STATUS_META: Record<FleetStatus, { label: string; dot: string; color: 'success' | 'warning' | 'neutral' | 'info' }> = {
  up: { label: 'up', dot: 'bg-success', color: 'success' },
  partial: { label: 'partly up', dot: 'bg-warning', color: 'warning' },
  down: { label: 'down', dot: 'bg-neutral-400 dark:bg-neutral-500', color: 'neutral' },
  free: { label: 'free', dot: 'bg-info', color: 'info' },
  unknown: { label: '', dot: 'bg-neutral-300 dark:bg-neutral-600', color: 'neutral' },
}

// ── Compose logs on one timeline ────────────────────────────────────────────
// `docker compose logs --timestamps` prints one service's lines, then the
// next's — not one timeline. Each line carries docker's own timestamp, so a
// batch sorts on that and shows it as a short local time.
const COMPOSE_LINE = /^(?:(\S+?)(?:-\d+)?\s+\| )?(\d{4}-\d\d-\d\dT[\d:.]+Z) ?(.*)$/
const ANSI = /\x1B\[[0-9;?]*[A-Za-z]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '')
}

export interface ComposeLine {
  /** docker's RFC 3339 timestamp; '' when the line carried none. */
  ts: string
  text: string
}

export function parseComposeLine(line: string): ComposeLine {
  const m = COMPOSE_LINE.exec(line)
  if (!m) return { ts: '', text: line }
  const d = new Date(m[2]!)
  const time = Number.isNaN(d.getTime()) ? m[2]! : d.toLocaleTimeString('en-GB', { hour12: false })
  return { ts: m[2]!, text: `${time}  ${m[1] ? `${m[1].padEnd(13)} | ` : ''}${m[3]}` }
}

/** A batch of compose lines in time order. A line without a timestamp stays with the line before it. */
export function sortComposeLines(lines: ComposeLine[]): ComposeLine[] {
  const rows = lines.map((l, i) => ({ ...l, i }))
  for (let i = 1; i < rows.length; i++) if (!rows[i]!.ts) rows[i]!.ts = rows[i - 1]!.ts
  rows.sort((a, b) => a.ts.localeCompare(b.ts) || a.i - b.i)
  return rows.map(({ ts, text }) => ({ ts, text }))
}

// ── The contract, as the setup session reads it ─────────────────────────────
/** GET /api/fleet/contract — what a codebase's `state` and `run` commands must do. */
export const FLEET_CONTRACT = `# jTicket fleet contract

A codebase's **fleet record** tells jTicket how to see and drive its local dev
environments. jTicket runs the two commands below itself, with \`execFile\` in
the repo root — never a shell, never an LLM — so they must be plain,
non-interactive commands that already work from a terminal.

\`\`\`
PUT http://localhost:43000/api/fleet/record?repo=<path>
{
  "state":   ["./bin/fleet", "state"],
  "run":     ["./bin/fleet", "run", "{env}", "{action}", "{params}"],
  "locks":   ["node", "./bin/fleet-locks.mjs"],
  "notes":   "<markdown: what the environments are, in a few lines>",
  "sources": ["<repo-relative files these commands rest on>"],
  "verified": true,
  "author":  "claude"
}
\`\`\`

- \`state\` — required. An argv whose stdout is the JSON below. It is polled
  every few seconds while the Fleet page is open, so it must be fast (well
  under a second if it can be), read-only, and take no git lock
  (\`git --no-optional-locks status\`).
- \`run\` — optional (left out, the fleet is read-only). An argv template; in
  every element \`{env}\` becomes the environment id, \`{action}\` the action id,
  and \`{params}\` a JSON object of the action's parameters (\`{}\` when it has
  none). It must not prompt: jTicket has already asked the human. Its output is
  the environment's job log; its exit code is the result.
- \`locks\` — optional. An argv that prints the codebase's verification locks;
  see **Locks** at the end.
- \`sources\` are hashed at save. When one changes, the record reads as stale.

## What \`state\` prints

\`\`\`json
{
  "environments": [
    {
      "id": "slot-1",
      "name": "slot 1",
      "kind": "slot",
      "exists": true,
      "dir": "/abs/path/of/the/checkout",
      "branch": "proj/PROJ-12-something",
      "dirty": 0,
      "status": "up",
      "summary": "5 containers up · dev ready",
      "url": "https://wt1.example.local",
      "facts": [{ "label": "app port", "value": "3100" }],
      "services": [{ "name": "db", "state": "running", "detail": "Up 3 hours" }],
      "logs": [
        { "id": "dev", "label": "dev server", "kind": "file", "path": "/abs/or/repo-relative/dev.log" },
        { "id": "containers", "label": "all containers", "kind": "compose", "project": "app-slot-1" },
        { "id": "db", "label": "db", "kind": "compose", "project": "app-slot-1", "service": "db" },
        { "id": "worker", "label": "worker", "kind": "command", "argv": ["./bin/worker-logs", "--follow"] }
      ],
      "actions": [
        { "id": "dev-restart", "label": "Restart dev server" },
        { "id": "switch", "label": "Switch branch", "confirm": "Switch slot 1 to another branch?",
          "params": [{ "name": "branch", "label": "Branch", "type": "branch", "required": true }] },
        { "id": "destroy", "label": "Destroy", "danger": true, "confirm": "Destroy slot 1 and its data?",
          "params": [{ "name": "force", "label": "Even with uncommitted work", "type": "boolean" }] }
      ],
      "children": [ { "id": "slot-1/tick-42", "name": "tick-42", "kind": "sandbox", "...": "the same shape, no children" } ]
    }
  ]
}
\`\`\`

- **id** — unique across the whole fleet, children included; letters, digits
  and \`. _ : / @ + -\`. It is what \`run\` receives as \`{env}\`. Keep it stable.
- **exists: false** — a place the codebase has room for and nothing is in yet
  (a free slot). List it, with the action that fills it; its status is \`free\`.
- **branch** — what the checkout is on. jTicket uses it to show which project
  (integration branch) or ticket (work branch) the environment belongs to, so
  report it for every checkout, children included.
- **status** — \`up\`, \`partial\`, \`down\`, \`free\` or \`unknown\`. **summary** is
  one free line beside it.
- **children** — environments made inside another (slim test worktrees inside
  a full one). One level only.
- **logs** — \`file\` (jTicket tails and follows it), \`compose\` (jTicket runs
  \`docker compose -p <project> logs --follow\`, every service on one timeline,
  or one \`service\`), or \`command\` (an argv that prints and keeps following).
  The id \`job\` is taken: every environment has it, the last action's output.
- **actions** — only the ones valid right now (a free slot offers \`create\`, a
  stopped one \`up\` but not \`down\`). \`danger: true\` marks what destroys
  something; \`confirm\` is the question jTicket asks first.
- **params** — \`type\`: \`text\`, \`branch\` (jTicket offers the repo's branches
  and checks the name with \`git check-ref-format\`), \`boolean\`, or \`choice\`
  (with \`options\`). jTicket refuses values that start with \`-\`. Validate them
  again yourself.

One action runs at a time per root environment (an action on a child holds its
parent's lock). \`GET http://localhost:43000/api/fleet?repo=<path>\` shows the
state as jTicket read it, with the first contract problem in \`error\`.
`
