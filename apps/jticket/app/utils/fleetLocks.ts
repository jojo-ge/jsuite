// Fleet locks — what a codebase's verification locks are doing, and how long
// the runs behind them take.
//
// Some codebases keep the machine from running out of memory with locks: one
// whole test suite at a time on the machine, one `check` at a time per
// checkout. jTicket knows no lock by name. A fleet record may carry a third
// command, `locks` (FLEET_LOCKS_CONTRACT below), whose stdout lists each lock
// with the run holding it and the runs waiting for it. The Fleet page shows
// that live, and a sampler (server/utils/fleetLocks.ts) turns what it sees
// over time into **lock runs** — one per run per lock: when it asked, when it
// got the lock, when it let go, and the steps it went through meanwhile —
// kept so suites can be made faster and steadier.
//
// Everything here is pure — shared by the page and the server, and tested in
// tests/fleetLocks.test.ts.
import { findFleetEnv, flatFleet, type FleetEnvView, type FleetProjectRef, type FleetTicketRef } from './fleet'

// ── What the `locks` command prints ─────────────────────────────────────────
/** A run that wants a lock. */
export interface FleetLockRequest {
  pid: number
  /** The command as a person reads it — `verification-sweep --all`. */
  command: string
  /** The checkout it runs in; '' = unsaid. */
  dir: string
  /** When it asked for the lock (ISO). */
  queuedAt: string
}

/** The run that has the lock. */
export interface FleetLockHolder extends FleetLockRequest {
  acquiredAt: string
  /** What it is doing now — a suite of a sweep, say; '' = unsaid. */
  step: string
  stepStartedAt: string
}

export interface FleetLock {
  id: string
  name: string
  /** One line: what the lock keeps apart. */
  about: string
  /** `fifo` = the oldest waiter goes next; `any` = whichever the lock wakes (flock(1)). */
  order: 'fifo' | 'any'
  holder: FleetLockHolder | null
  /** In the order they asked. */
  waiting: FleetLockRequest[]
}

const CAPS = { locks: 20, waiting: 50 }
const LOCK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,59}$/
const str = (v: unknown, cap = 300): string => (typeof v === 'string' ? v.replace(/[\0\r\n]/g, ' ').trim().slice(0, cap) : '')

/** A time as the command may give it — ISO text or epoch ms — as ISO; '' when it is neither. */
function time(v: unknown): string {
  const ms = typeof v === 'number' ? v : typeof v === 'string' && v ? Date.parse(v) : Number.NaN
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : ''
}

function cleanRequest(input: unknown): FleetLockRequest | string {
  if (!input || typeof input !== 'object') return 'a run must be an object'
  const r = input as Record<string, unknown>
  const pid = typeof r.pid === 'number' && Number.isInteger(r.pid) && r.pid > 0 ? r.pid : 0
  if (!pid) return 'a run needs its pid'
  const queuedAt = time(r.queuedAt)
  if (!queuedAt) return `run ${pid} has no queuedAt`
  return { pid, command: str(r.command, 200) || `pid ${pid}`, dir: str(r.dir, 1000), queuedAt }
}

/** How long the server gives a record's `locks` command (server/utils/fleetLocks.ts) before it kills it and the read fails. */
export const FLEET_LOCKS_TIMEOUT_MS = 10_000

/** What a `locks` command printed, checked — the first problem, in words, when it doesn't hold. */
export function cleanFleetLocks(input: unknown): { ok: true; locks: FleetLock[] } | { ok: false; error: string } {
  const list = Array.isArray(input) ? input : input && typeof input === 'object' ? (input as Record<string, unknown>).locks : null
  if (!Array.isArray(list)) return { ok: false, error: 'the locks are not {"locks": [...]}' }
  if (list.length > CAPS.locks) return { ok: false, error: `more than ${CAPS.locks} locks` }
  const locks: FleetLock[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'a lock must be an object' }
    const l = raw as Record<string, unknown>
    const id = str(l.id, 60)
    if (!LOCK_ID.test(id)) return { ok: false, error: `lock id "${id}" is not a valid id (letters, digits and . _ : -)` }
    if (locks.some((x) => x.id === id)) return { ok: false, error: `lock id "${id}" is used twice` }

    let holder: FleetLockHolder | null = null
    if (l.holder) {
      const req = cleanRequest(l.holder)
      if (typeof req === 'string') return { ok: false, error: `lock "${id}" holder: ${req}` }
      const h = l.holder as Record<string, unknown>
      const step = str(h.step, 80)
      holder = { ...req, acquiredAt: time(h.acquiredAt) || req.queuedAt, step, stepStartedAt: step ? time(h.stepStartedAt) : '' }
    }
    const waiting: FleetLockRequest[] = []
    for (const w of Array.isArray(l.waiting) ? l.waiting.slice(0, CAPS.waiting) : []) {
      const req = cleanRequest(w)
      if (typeof req === 'string') return { ok: false, error: `lock "${id}" waiting: ${req}` }
      if (req.pid === holder?.pid || waiting.some((x) => x.pid === req.pid)) continue
      waiting.push(req)
    }
    waiting.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt))
    locks.push({ id, name: str(l.name, 80) || id, about: str(l.about, 400), order: l.order === 'fifo' ? 'fifo' : 'any', holder, waiting })
  }
  return { ok: true, locks }
}

// ── Joined to the fleet ─────────────────────────────────────────────────────
/** Where a run is: the environment its checkout is (or sits inside), and the project or ticket that one belongs to. */
export interface FleetLockPlace {
  env: string
  envName: string
  /** The root environment a child (a sandbox) sits in — '' when the run is in a root itself. */
  rootName: string
  project: FleetProjectRef | null
  ticket: FleetTicketRef | null
}
export type FleetLockRequestView = FleetLockRequest & { place: FleetLockPlace | null }
export type FleetLockHolderView = FleetLockHolder & { place: FleetLockPlace | null }
export interface FleetLockView extends Omit<FleetLock, 'holder' | 'waiting'> {
  holder: FleetLockHolderView | null
  waiting: FleetLockRequestView[]
}

const trim = (p: string) => p.replace(/\/+$/, '')

/** The environment a directory is — or, failing that, the deepest one it sits inside. */
export function placeOfDir(environments: FleetEnvView[], dir: string): FleetLockPlace | null {
  if (!dir) return null
  const d = trim(dir)
  const env = flatFleet(environments)
    .filter((e) => e.exists && e.dir && (trim(e.dir) === d || d.startsWith(`${trim(e.dir)}/`)))
    .sort((a, b) => b.dir.length - a.dir.length)[0]
  if (!env) return null
  // Only the environment's own branch says whose work it is: a sandbox inside a checkout need not be
  // that checkout's project's (the main checkout's sandboxes come from anywhere). The root is named instead.
  const root = findFleetEnv(environments, env.id)?.root ?? env
  return { env: env.id, envName: env.name, rootName: root.id === env.id ? '' : root.name, project: env.project, ticket: env.ticket }
}

export function joinFleetLocks(locks: FleetLock[], environments: FleetEnvView[]): FleetLockView[] {
  return locks.map((l) => ({
    ...l,
    holder: l.holder ? { ...l.holder, place: placeOfDir(environments, l.holder.dir) } : null,
    waiting: l.waiting.map((w) => ({ ...w, place: placeOfDir(environments, w.dir) })),
  }))
}

// ── Runs, as the sampler keeps them ─────────────────────────────────────────
export interface FleetLockStep {
  name: string
  startedAt: string
  /** '' while it is the step in progress. */
  endedAt: string
}

/** A run the sampler is still watching. Keyed `<lock>:<pid>`. */
export interface OpenLockRun {
  lock: string
  lockName: string
  pid: number
  command: string
  dir: string
  /** Keys, '' when the run belongs to none. Fixed when the run is first seen. */
  env: string
  project: string
  ticket: string
  queuedAt: string
  acquiredAt: string | null
  steps: FleetLockStep[]
  lastSeen: string
}

/** A run that is over: it let go of the lock, or left the queue without getting it. */
export interface FleetLockRun extends Omit<OpenLockRun, 'lastSeen'> {
  endedAt: string
  waitMs: number
  /** null for a run that never got the lock. */
  heldMs: number | null
  ended: 'released' | 'left-queue'
}

/** Past this gap since a run was last seen, jTicket was not looking: the run ended when it was last seen, not now. */
export const LOCK_SAMPLE_GAP_MS = 30_000

const ms = (iso: string) => Date.parse(iso)
const runKey = (lock: string, pid: number) => `${lock}:${pid}`

/**
 * One sample's worth of change: the locks as they are at `at`, against the
 * runs being watched. Returns the runs still open and those that ended. A run
 * gone since the last sample ended at `at` — or when it was last seen, when
 * the sampler was away longer than LOCK_SAMPLE_GAP_MS.
 */
export function advanceLockRuns(
  open: Record<string, OpenLockRun>,
  locks: FleetLockView[],
  at: string,
): { open: Record<string, OpenLockRun>; finished: FleetLockRun[] } {
  const next: Record<string, OpenLockRun> = {}
  const finished: FleetLockRun[] = []
  const endOf = (run: OpenLockRun) => (ms(at) - ms(run.lastSeen) > LOCK_SAMPLE_GAP_MS ? run.lastSeen : at)
  for (const lock of locks) {
    const entries: Array<{ req: FleetLockRequestView; holder: FleetLockHolderView | null }> = [
      ...(lock.holder ? [{ req: lock.holder as FleetLockRequestView, holder: lock.holder }] : []),
      ...lock.waiting.map((req) => ({ req, holder: null })),
    ]
    for (const { req, holder } of entries) {
      const key = runKey(lock.id, req.pid)
      const was = open[key]
      // A pid the system has handed to a new run is a new run.
      const same = was && Math.abs(ms(was.queuedAt) - ms(req.queuedAt)) < 5_000
      // …and the run that had it is over.
      if (was && !same) finished.push(closeRun(was, endOf(was)))
      const run: OpenLockRun = same
        ? { ...was, steps: was.steps.map((s) => ({ ...s })), lastSeen: at }
        : {
            lock: lock.id,
            lockName: lock.name,
            pid: req.pid,
            command: req.command,
            dir: req.dir,
            env: req.place?.env ?? '',
            project: req.place?.project?.key ?? '',
            ticket: req.place?.ticket?.key ?? '',
            queuedAt: req.queuedAt,
            acquiredAt: null,
            steps: [],
            lastSeen: at,
          }
      if (holder) {
        run.acquiredAt ??= holder.acquiredAt
        const last = run.steps.at(-1)
        const current = last && !last.endedAt ? last : null
        if (holder.step) {
          if (current?.name !== holder.step) {
            const startedAt = holder.stepStartedAt || at
            if (current) current.endedAt = startedAt
            run.steps.push({ name: holder.step, startedAt, endedAt: '' })
          }
        } else if (current) {
          current.endedAt = at
        }
      }
      next[key] = run
    }
  }

  for (const [key, run] of Object.entries(open)) if (!next[key]) finished.push(closeRun(run, endOf(run)))
  return { open: next, finished }
}

function closeRun({ lastSeen: _lastSeen, ...run }: OpenLockRun, endedAt: string): FleetLockRun {
  const acquired = run.acquiredAt ? ms(run.acquiredAt) : null
  return {
    ...run,
    steps: run.steps.map((s) => (s.endedAt ? s : { ...s, endedAt })),
    endedAt,
    waitMs: Math.max(0, (acquired ?? ms(endedAt)) - ms(run.queuedAt)),
    heldMs: acquired === null ? null : Math.max(0, ms(endedAt) - acquired),
    ended: acquired === null ? 'left-queue' : 'released',
  }
}

/** A line of the history file, coerced; null when it isn't a run. */
export function cleanLockRun(input: unknown): FleetLockRun | null {
  if (!input || typeof input !== 'object') return null
  const r = input as Record<string, unknown>
  if (typeof r.lock !== 'string' || typeof r.pid !== 'number' || typeof r.queuedAt !== 'string' || typeof r.endedAt !== 'string') return null
  return {
    lock: r.lock,
    lockName: str(r.lockName, 80) || r.lock,
    pid: r.pid,
    command: str(r.command, 200),
    dir: str(r.dir, 1000),
    env: str(r.env, 120),
    project: str(r.project, 40),
    ticket: str(r.ticket, 40),
    queuedAt: r.queuedAt,
    acquiredAt: typeof r.acquiredAt === 'string' ? r.acquiredAt : null,
    steps: Array.isArray(r.steps)
      ? r.steps
          .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
          .map((s) => ({ name: str(s.name, 80), startedAt: String(s.startedAt ?? ''), endedAt: String(s.endedAt ?? '') }))
          .filter((s) => s.name && s.startedAt)
      : [],
    endedAt: r.endedAt,
    waitMs: typeof r.waitMs === 'number' ? r.waitMs : 0,
    heldMs: typeof r.heldMs === 'number' ? r.heldMs : null,
    ended: r.ended === 'left-queue' ? 'left-queue' : 'released',
  }
}

// ── What the history says ───────────────────────────────────────────────────
export interface DurationStats {
  count: number
  median: number
  p90: number
  min: number
  max: number
}

/** Nearest-rank quantile of sorted numbers. */
function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!
}

export function durationStats(values: number[]): DurationStats | null {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  return { count: s.length, median: quantile(s, 0.5), p90: quantile(s, 0.9), min: s[0]!, max: s.at(-1)! }
}

/** How much slower a slow run is than a typical one (p90 ÷ median) — 1 is perfectly steady. null with too few runs to say. */
export function spreadOf(stats: DurationStats | null): number | null {
  return stats && stats.count >= 3 && stats.median > 0 ? stats.p90 / stats.median : null
}

/** Past this spread a command's runs are called uneven. */
export const UNEVEN_SPREAD = 1.5

export interface LockStepStats extends DurationStats {
  name: string
  spread: number | null
}

export interface LockCommandStats {
  command: string
  /** Every run of it in the window, those that left the queue included. */
  runs: number
  held: DurationStats | null
  wait: DurationStats | null
  spread: number | null
  /** Its steps in the order they usually run. Commands come longest-held (in all) first. */
  steps: LockStepStats[]
}

export interface LockStats {
  lock: string
  lockName: string
  runs: number
  /** Runs that gave up (or were killed) while still waiting. */
  leftQueue: number
  wait: DurationStats | null
  /** The share of the window the lock was held, 0–1. */
  busy: number
  commands: LockCommandStats[]
}

/** The ended runs whose lock-time overlaps the window, summed up per lock and per command. Locks in the order of `order`, then by name. */
export function lockStats(runs: FleetLockRun[], from: string, to: string, order: string[] = []): LockStats[] {
  const lo = ms(from)
  const hi = ms(to)
  const inWindow = runs.filter((r) => ms(r.endedAt) >= lo && ms(r.queuedAt) <= hi)
  const byLock = new Map<string, FleetLockRun[]>()
  for (const r of inWindow) byLock.set(r.lock, [...(byLock.get(r.lock) ?? []), r])

  const out: LockStats[] = []
  for (const [lock, list] of byLock) {
    let heldInWindow = 0
    for (const r of list) {
      if (!r.acquiredAt) continue
      heldInWindow += Math.max(0, Math.min(hi, ms(r.endedAt)) - Math.max(lo, ms(r.acquiredAt)))
    }
    const byCommand = new Map<string, FleetLockRun[]>()
    for (const r of list) byCommand.set(r.command, [...(byCommand.get(r.command) ?? []), r])
    const heldTotal = new Map([...byCommand].map(([c, rs]) => [c, rs.reduce((n, r) => n + (r.heldMs ?? 0), 0)]))
    const commands: LockCommandStats[] = [...byCommand].map(([command, rs]) => {
      const held = durationStats(rs.filter((r) => r.heldMs !== null).map((r) => r.heldMs!))
      return {
        command,
        runs: rs.length,
        held,
        wait: durationStats(rs.map((r) => r.waitMs)),
        spread: spreadOf(held),
        steps: stepStats(rs.filter((r) => r.ended === 'released')),
      }
    })
    // The command that keeps the lock longest in all comes first: it is where time is won.
    commands.sort((a, b) => heldTotal.get(b.command)! - heldTotal.get(a.command)! || a.command.localeCompare(b.command))
    out.push({
      lock,
      lockName: list.at(-1)!.lockName,
      runs: list.length,
      leftQueue: list.filter((r) => r.ended === 'left-queue').length,
      wait: durationStats(list.map((r) => r.waitMs)),
      busy: hi > lo ? Math.min(1, heldInWindow / (hi - lo)) : 0,
      commands,
    })
  }
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  return out.sort((a, b) => rank(a.lock) - rank(b.lock) || a.lockName.localeCompare(b.lockName))
}

/** Each step's durations across runs, in the order steps usually come (their mean position). */
function stepStats(runs: FleetLockRun[]): LockStepStats[] {
  const durations = new Map<string, number[]>()
  const positions = new Map<string, number[]>()
  for (const r of runs) {
    r.steps.forEach((s, i) => {
      if (!s.endedAt) return
      durations.set(s.name, [...(durations.get(s.name) ?? []), Math.max(0, ms(s.endedAt) - ms(s.startedAt))])
      positions.set(s.name, [...(positions.get(s.name) ?? []), i])
    })
  }
  const meanPos = (name: string) => {
    const p = positions.get(name)!
    return p.reduce((a, b) => a + b, 0) / p.length
  }
  return [...durations]
    .map(([name, d]) => {
      const stats = durationStats(d)!
      return { name, ...stats, spread: spreadOf(stats) }
    })
    .sort((a, b) => meanPos(a.name) - meanPos(b.name))
}

// ── Words ───────────────────────────────────────────────────────────────────
/** 42s, 13m 37s, 1h 05m. */
export function formatDuration(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

// ── The contract's lock section ─────────────────────────────────────────────
export const FLEET_LOCKS_CONTRACT = `## Locks (optional)

A codebase that keeps its verification runs apart with locks (one whole test
suite at a time on the machine, one lint+typecheck per checkout…) can let
jTicket watch them. Add a third command to the record:

\`\`\`
"locks": ["node", "./bin/fleet-locks.mjs"]
\`\`\`

jTicket runs it every few seconds, all the time — not only while the Fleet
page is open — and keeps what it sees as a history of runs (how long each
waited, how long it held the lock, the steps it went through), so it must be
**fast** (well under a second: plain \`node\` rather than a TypeScript
loader), read-only, and must never take the lock itself. Its stdout:

\`\`\`json
{
  "locks": [
    {
      "id": "machine",
      "name": "Machine suite lock",
      "about": "one whole test suite at a time on this machine",
      "order": "any",
      "holder": {
        "pid": 4242,
        "command": "verification-sweep --all",
        "dir": "/abs/path/of/the/checkout/it/runs/in",
        "queuedAt": "2026-12-03T07:05:03Z",
        "acquiredAt": "2026-12-03T07:18:40Z",
        "step": "test-be",
        "stepStartedAt": "2026-12-03T07:20:25Z"
      },
      "waiting": [
        { "pid": 4343, "command": "test-fe", "dir": "/abs/…", "queuedAt": "2026-12-03T07:06:50Z" }
      ]
    }
  ]
}
\`\`\`

- List every lock, held or not (\`holder: null\`, \`waiting: []\`).
- **pid** names a run: the same run keeps the same pid from asking to letting
  go, and a run holding two locks appears under both.
- Times are ISO (or epoch ms) and must be the **same on every read** — the
  process's start time, not "now minus elapsed".
- **dir** is the checkout the run is in; jTicket matches it to the fleet's
  environments (the deepest one it sits inside) for the project or ticket.
- **step** — what the holder is doing now (one suite of a sweep, say), with
  when it began; jTicket times each step from it. Leave it out if there is
  no such thing.
- **order** — \`fifo\` when the oldest waiter always goes next, \`any\` when
  the lock wakes whichever waiter it likes (flock(1) does).
`
