// How a codebase's gates have been running — the figures beside Gate health's
// issue list, and the derived issues they open when they cross a line.
//
// The runs come from the verification runs jTicket already reads off session
// transcripts for Analytics (server/utils/verification.ts), ticket sessions
// and sweeps alike, classified by the codebase's own verification rules; the
// server (server/utils/gateFigures.ts) gathers them into GateRuns and hands
// them here. Lock times come from the fleet's lock history (fleetLocks.ts),
// matched to the runs that held the lock by directory and overlapping time
// (matchLockRuns). Late catches come from the merge sweeps' reports in the
// run journal.
//
// Pure — tested in tests/gateFigures.test.ts.
import type { CallSpan } from './analyticsTypes'
import type { GateCause, GateCauseKind } from './gateCauses'
import { durationStats } from './fleetLocks'
import { GATES, gateFingerprint, noteEvent, type DerivedKind, type Gate, type GateIssue } from './gateIssues'

/** One gate run, as Gate health reads it. */
export interface GateRun {
  /** `<session id>/<tool use id>`, with `#n` for one of several gates a call ran — unique. */
  id: string
  sessionId: string
  at: string
  endAt: string
  wallMs: number | null
  /** The nth of the gates one call ran, with the call's measured start and span: the run's own `at`, `endAt` and `wallMs` are an even share of it (with the wait loops on this gate), not a measurement. */
  call?: CallSpan
  gate: Gate
  scope: 'whole' | 'filtered' | 'unknown'
  command: string
  passed: boolean | null
  failed: number | null
  timedOut: boolean
  /** Who ran it: a ticket session (its own, an orchestrator's subagent, a batch), a merge sweep, or another job. */
  who: 'ticket' | 'sweep' | 'other'
  /** The ledger role of the session. */
  role: string
  ticketKey: string
  projectKey: string
  /** The session's starting directory — where a lock run is looked for. */
  cwd: string
  /** The auto loop's iteration the session belonged to; 0 = dispatched by hand. */
  loop: number
  editsBefore: number | null
  /** The codebase asks for this command whole before every PR (`requiredInAuto`, Codebase settings). */
  required?: boolean
  causes: GateCause[]
}

/** The window a page asks for. */
export const GATE_WINDOWS = [7, 14, 30] as const
export const DEFAULT_GATE_WINDOW = 14

// ── Wasted runs ─────────────────────────────────────────────────────────────

export type WasteReason = 'rerun-after-pass' | 'whole-in-auto'
export const WASTE_META: Record<WasteReason, { label: string; hint: string }> = {
  'rerun-after-pass': { label: 'Rerun after a pass', hint: 'The same command run again in the same session after it passed, with no file edited in between.' },
  'whole-in-auto': { label: 'Whole suite in an auto run', hint: "A whole-suite run by a ticket session of an auto run, whose hand-off told it to run only what its own change needs — the full gate runs on the integration branch later in the run, before it ships. A command the codebase marks as required (Codebase settings → Verification rules) is left out." },
}
/** The gates a whole run of counts as wasted in an auto run's ticket session: the test suites. Lint, typecheck and the codebase's check (guards) are what the hand-off asks for. */
const SUITE_GATES: ReadonlySet<Gate> = new Set<Gate>(['test', 'e2e'])

const normCommand = (c: string) => c.replace(/\s+/g, ' ').trim()

/**
 * Why a run was wasted, or null. A rerun after a failure is never wasted —
 * that is the retry rule working — and neither is a whole run the codebase
 * requires, unless it only repeats one that passed. `prev` is the same session's previous run
 * of the same gate.
 */
export function wasteOf(run: GateRun, prev: GateRun | null): WasteReason | null {
  if (prev && prev.passed === true && normCommand(prev.command) === normCommand(run.command) && run.editsBefore !== null && prev.editsBefore === run.editsBefore) return 'rerun-after-pass'
  if (prev && prev.passed === false) return null
  if (run.who === 'ticket' && run.loop > 0 && run.scope === 'whole' && !run.required && SUITE_GATES.has(run.gate)) return 'whole-in-auto'
  return null
}

/** Every wasted run, each with its reason. */
export function wastedRuns(runs: readonly GateRun[]): Array<{ run: GateRun; reason: WasteReason }> {
  const out: Array<{ run: GateRun; reason: WasteReason }> = []
  const last = new Map<string, GateRun>()
  for (const r of [...runs].sort((a, b) => a.at.localeCompare(b.at))) {
    const k = `${r.sessionId}\0${r.gate}`
    const reason = wasteOf(r, last.get(k) ?? null)
    if (reason) out.push({ run: r, reason })
    last.set(k, r)
  }
  return out
}

// ── Late catches ────────────────────────────────────────────────────────────

/** A merge sweep's tip check, as the run journal's `merge-reported` event carries it. */
export interface SweepCheck {
  at: string
  projectKey: string
  runId: string
  status: 'green' | 'red' | 'skipped'
  /** The suites or checks it named failing, by the codebase's own names. */
  failed: string[]
  /** The fix tickets it filed. */
  tickets: string[]
  /** PRs landed without a full gate before it — the ones a failure may come from too. */
  prs: string[]
  summary: string
}

/** The gate a suite's name (as a sweep names it) belongs to — '' when the name says nothing. */
export function gateOfSuite(name: string): Gate | '' {
  const n = name.toLowerCase()
  if (/e2e|playwright|cypress|end.to.end/.test(n)) return 'e2e'
  if (/lint|eslint|biome|ruff|prettier|format/.test(n)) return 'lint'
  if (/type|tsc|mypy|pyright/.test(n)) return 'typecheck'
  if (/build|bundle|compile/.test(n)) return 'build'
  if (/check|guard|verification/.test(n)) return 'guards'
  if (/test|spec|unit|backend|frontend|suite|vitest|jest|pytest|fe\b|be\b|api/.test(n)) return 'test'
  return ''
}

export interface LateCatch {
  at: string
  projectKey: string
  runId: string
  suites: string[]
  tickets: string[]
  prs: string[]
}

/** Per gate: the sweeps that ran (with a tip check) and the red ones naming it. */
export function lateCatches(sweeps: readonly SweepCheck[]): { sweeps: number; byGate: Record<Gate, LateCatch[]> } {
  const byGate = Object.fromEntries(GATES.map((g) => [g, [] as LateCatch[]])) as Record<Gate, LateCatch[]>
  const ran = sweeps.filter((s) => s.status !== 'skipped')
  for (const s of ran) {
    if (s.status !== 'red') continue
    const gates = new Map<Gate, string[]>()
    for (const suite of s.failed) {
      const g = gateOfSuite(suite)
      if (g) gates.set(g, [...(gates.get(g) ?? []), suite])
    }
    for (const [g, suites] of gates) byGate[g].push({ at: s.at, projectKey: s.projectKey, runId: s.runId, suites, tickets: s.tickets, prs: s.prs })
  }
  return { sweeps: ran.length, byGate }
}

// ── Causes ──────────────────────────────────────────────────────────────────

export interface CauseStat {
  kind: GateCauseKind
  id: string
  /** Failed runs that named it. */
  failures: number
  /** Distinct sessions. */
  sessions: number
  files: string[]
  example: string
  lastSeen: string
}

/** A gate's failed runs' causes, the most sessions first. */
export function causeStats(runs: readonly GateRun[], limit = 10): CauseStat[] {
  const by = new Map<string, { s: CauseStat; sessions: Set<string>; files: Map<string, number> }>()
  for (const r of runs) {
    if (r.passed !== false) continue
    const once = new Set<string>()
    for (const c of r.causes) {
      const k = `${c.kind}:${c.id}`
      const row = by.get(k) ?? { s: { kind: c.kind, id: c.id, failures: 0, sessions: 0, files: [], example: c.excerpt, lastSeen: '' }, sessions: new Set<string>(), files: new Map<string, number>() }
      if (!once.has(k)) row.s.failures++
      once.add(k)
      row.sessions.add(r.sessionId)
      if (c.file) row.files.set(c.file, (row.files.get(c.file) ?? 0) + 1)
      if (r.at >= row.s.lastSeen) {
        row.s.lastSeen = r.at
        row.s.example = c.excerpt || row.s.example
      }
      by.set(k, row)
    }
  }
  return [...by.values()]
    .map(({ s, sessions, files }) => ({ ...s, sessions: sessions.size, files: [...files].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([f]) => f) }))
    .sort((a, b) => b.sessions - a.sessions || b.failures - a.failures || b.lastSeen.localeCompare(a.lastSeen))
    .slice(0, limit)
}

// ── A row per gate ──────────────────────────────────────────────────────────

export interface GateStats {
  gate: Gate
  runs: number
  passed: number
  failed: number
  unknown: number
  /** failed ÷ (passed + failed); null with no run that said. */
  redRate: number | null
  /** Typical and slow, over the runs timed on their own: a share of a several-gate call's time says nothing of how long the gate takes. */
  medianMs: number | null
  p90Ms: number | null
  whole: number
  filtered: number
  totalMinutes: number
  /** Distinct tickets whose sessions ran it. */
  tickets: number
  minutesPerTicket: number | null
  wasted: { count: number; minutes: number; byReason: Record<WasteReason, { count: number; minutes: number }>; runs: Array<{ id: string; at: string; reason: WasteReason; sessionId: string; ticketKey: string; projectKey: string; command: string; minutes: number }> }
  lateCatches: { red: number; sweeps: number; items: LateCatch[] }
  causes: CauseStat[]
}

const minutesOf = (ms: number | null) => Math.round(((ms ?? 0) / 60_000) * 10) / 10

/** Per gate, over the window's runs and sweeps. A gate with no run says so: `runs: 0`. */
export function gateStats(runs: readonly GateRun[], sweeps: readonly SweepCheck[] = []): GateStats[] {
  const wasted = wastedRuns(runs)
  const late = lateCatches(sweeps)
  return GATES.map((gate) => {
    const mine = runs.filter((r) => r.gate === gate)
    const passed = mine.filter((r) => r.passed === true).length
    const failed = mine.filter((r) => r.passed === false).length
    const durations = durationStats(mine.filter((r) => !r.call).map((r) => r.wallMs).filter((x): x is number => x !== null && x >= 0))
    const total = mine.reduce((n, r) => n + (r.wallMs ?? 0), 0)
    const tickets = new Set(mine.map((r) => r.ticketKey).filter(Boolean)).size
    const w = wasted.filter((x) => x.run.gate === gate)
    const byReason = {
      'rerun-after-pass': { count: 0, minutes: 0 },
      'whole-in-auto': { count: 0, minutes: 0 },
    } as Record<WasteReason, { count: number; minutes: number }>
    for (const x of w) {
      byReason[x.reason].count++
      byReason[x.reason].minutes += minutesOf(x.run.wallMs)
    }
    const items = late.byGate[gate]
    return {
      gate,
      runs: mine.length,
      passed,
      failed,
      unknown: mine.length - passed - failed,
      redRate: passed + failed ? failed / (passed + failed) : null,
      medianMs: durations?.median ?? null,
      p90Ms: durations?.p90 ?? null,
      whole: mine.filter((r) => r.scope === 'whole').length,
      filtered: mine.filter((r) => r.scope === 'filtered').length,
      totalMinutes: minutesOf(total),
      tickets,
      minutesPerTicket: tickets ? Math.round((total / 60_000 / tickets) * 10) / 10 : null,
      wasted: {
        count: w.length,
        minutes: Math.round(w.reduce((n, x) => n + minutesOf(x.run.wallMs), 0) * 10) / 10,
        byReason,
        runs: w.map((x) => ({ id: x.run.id, at: x.run.at, reason: x.reason, sessionId: x.run.sessionId, ticketKey: x.run.ticketKey, projectKey: x.run.projectKey, command: x.run.command, minutes: minutesOf(x.run.wallMs) })).reverse().slice(0, 50),
      },
      lateCatches: { red: items.length, sweeps: late.sweeps, items: [...items].reverse() },
      causes: causeStats(mine),
    }
  })
}

// ── Recent runs, joined to the lock history ─────────────────────────────────

/** A lock run as the history keeps it (fleetLocks.ts FleetLockRun), the fields matching reads. */
export interface LockRunLike {
  lock: string
  lockName: string
  pid: number
  command: string
  dir: string
  project: string
  ticket: string
  queuedAt: string
  acquiredAt: string | null
  endedAt: string
  waitMs: number
  heldMs: number | null
}

const trim = (p: string) => p.replace(/\/+$/, '')
/** Same tree: one directory is the other, or sits inside it. Unknown on either side → no say (true). */
function sameTree(a: string, b: string): boolean {
  if (!a || !b) return true
  const x = trim(a)
  const y = trim(b)
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 <= b1 && b0 <= a1
/**
 * How late a lock run may start after the agent's run seems to end and still
 * be its: a run sent to the background reads as a moment, and the sampler
 * sees a lock taken up to a few seconds after it was.
 */
export const LOCK_MATCH_SLACK_MS = 30_000

/**
 * One process holding several locks at once (tnt's machine lock and its
 * slot's) is one run: its lock runs, by pid and overlapping time, become one —
 * asked for when the first was, holding all from when the last was granted,
 * the lock names joined.
 */
export function collapseLockRuns<L extends LockRunLike>(locks: readonly L[]): L[] {
  const out: L[] = []
  const sorted = [...locks].sort((a, b) => a.pid - b.pid || a.queuedAt.localeCompare(b.queuedAt))
  for (const l of sorted) {
    const last = out[out.length - 1]
    if (last && last.pid === l.pid && l.pid > 0 && l.queuedAt <= last.endedAt && last.queuedAt <= l.endedAt) {
      const acquired = [last.acquiredAt, l.acquiredAt].filter((x): x is string => !!x).sort().pop() ?? null
      const endedAt = last.endedAt > l.endedAt ? last.endedAt : l.endedAt
      const queuedAt = last.queuedAt < l.queuedAt ? last.queuedAt : l.queuedAt
      out[out.length - 1] = {
        ...last,
        lockName: last.lockName.split(' + ').includes(l.lockName) ? last.lockName : `${last.lockName} + ${l.lockName}`,
        queuedAt,
        acquiredAt: acquired,
        endedAt,
        project: last.project || l.project,
        ticket: last.ticket || l.ticket,
        waitMs: acquired ? Math.max(0, Date.parse(acquired) - Date.parse(queuedAt)) : Math.max(last.waitMs, l.waitMs),
        heldMs: acquired ? Math.max(0, Date.parse(endedAt) - Date.parse(acquired)) : null,
      }
    } else out.push({ ...l })
  }
  return out
}

/** Does a gate's command run the script a lock run names? `./tnt check --scoped` runs `check`. */
const namesScript = (command: string, lockCommand: string) => {
  const script = (lockCommand.trim().split(/\s+/)[0] ?? '').replace(/^.*\//, '').replace(/\.[cm]?[jt]s$/, '')
  return !!script && command.split(/[\s/]+/).some((w) => w.replace(/\.[cm]?[jt]s$/, '') === script)
}

/**
 * Which lock run each agent run held: the lock runs in the same directory tree
 * whose time (asked → let go) overlaps the run's, the nearest start winning;
 * each lock run is matched once, the closest pairs first. Which of the gates
 * of one call held a lock its share of the time can't say: any that the lock's
 * command names, at any time in the call. Returns run id → lock run.
 */
export function matchLockRuns<R extends Pick<GateRun, 'id' | 'at' | 'endAt' | 'cwd'> & Partial<Pick<GateRun, 'call' | 'command'>>, L extends LockRunLike>(runs: readonly R[], locks: readonly L[]): Map<string, L> {
  const pairs: Array<{ run: R; lock: L; gap: number }> = []
  for (const run of runs) {
    const a0 = Date.parse(run.call?.at ?? run.at)
    const a1 = run.call ? a0 + (run.call.wallMs ?? 0) : Date.parse(run.endAt || run.at)
    if (!Number.isFinite(a0)) continue
    for (const lock of locks) {
      const b0 = Date.parse(lock.queuedAt)
      const b1 = Date.parse(lock.endedAt)
      if (!Number.isFinite(b0) || !Number.isFinite(b1)) continue
      if (!sameTree(run.cwd, lock.dir) || !overlaps(a0, a1 + LOCK_MATCH_SLACK_MS, b0, b1)) continue
      if (run.call && !namesScript(run.command ?? '', lock.command)) continue
      pairs.push({ run, lock, gap: Math.abs(b0 - a0) })
    }
  }
  pairs.sort((a, b) => a.gap - b.gap)
  const out = new Map<string, L>()
  const taken = new Set<L>()
  for (const p of pairs) {
    if (out.has(p.run.id) || taken.has(p.lock)) continue
    out.set(p.run.id, p.lock)
    taken.add(p.lock)
  }
  return out
}

export interface RecentGateRun {
  /** An agent's run, or a lock run no agent session accounts for (a suite run by hand). */
  source: 'agent' | 'lock'
  id: string
  at: string
  gate: Gate | ''
  scope: GateRun['scope'] | ''
  command: string
  who: GateRun['who'] | ''
  ticketKey: string
  projectKey: string
  outcome: 'passed' | 'failed' | 'unknown'
  failed: number | null
  wallMs: number | null
  /** `wallMs` is an even share of a call that ran several gates. */
  shared: boolean
  lock: { name: string; waitMs: number; heldMs: number | null } | null
  /** Why a lock run has no outcome. */
  note: string
}

export const RECENT_RUNS = 50

/** The latest gate runs, newest first: the agents' runs with the lock time they held, and the lock runs no agent accounts for. */
export function recentGateRuns(runs: readonly GateRun[], allLocks: readonly LockRunLike[], limit = RECENT_RUNS): RecentGateRun[] {
  const locks = collapseLockRuns(allLocks)
  const matched = matchLockRuns(runs, locks)
  const used = new Set(matched.values())
  const agent: RecentGateRun[] = runs.map((r) => {
    const l = matched.get(r.id)
    return {
      source: 'agent',
      id: r.id,
      at: r.at,
      gate: r.gate,
      scope: r.scope,
      command: r.command,
      who: r.who,
      ticketKey: r.ticketKey,
      projectKey: r.projectKey,
      outcome: r.passed === true ? 'passed' : r.passed === false ? 'failed' : 'unknown',
      failed: r.failed,
      wallMs: r.wallMs,
      shared: !!r.call,
      lock: l ? { name: l.lockName, waitMs: l.waitMs, heldMs: l.heldMs } : null,
      note: '',
    }
  })
  const byHand: RecentGateRun[] = locks
    .filter((l) => !used.has(l))
    .map((l) => ({
      source: 'lock',
      id: `lock:${l.lock}:${l.pid}:${l.queuedAt}`,
      at: l.acquiredAt ?? l.queuedAt,
      gate: '',
      scope: '',
      command: l.command,
      who: '',
      ticketKey: l.ticket,
      projectKey: l.project,
      outcome: 'unknown',
      failed: null,
      wallMs: l.heldMs,
      shared: false,
      lock: { name: l.lockName, waitMs: l.waitMs, heldMs: l.heldMs },
      note: 'Not an agent’s run that jTicket could read — no gate run of its sessions matches it in time and directory (a suite run by hand, or a command this codebase’s verification rules don’t classify), so there is no outcome to read.',
    }))
  return [...agent, ...byHand].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
}

// ── Derived issues ──────────────────────────────────────────────────────────

/** The lines the gate figures are judged against — shown on the page beside the issues they open. */
export const DERIVED_THRESHOLDS = {
  /** The window every derived figure is read over, in days. */
  windowDays: 14,
  /** A gate with at least this many whole runs in the window, none green, is never green. */
  neverGreenWholeRuns: 5,
  /** A lint rule or type error failing in at least this many sessions is a recurring cause. */
  recurringCauseSessions: 4,
  /** A gate red at at least this many merge sweeps is caught late. */
  caughtLateSweeps: 3,
} as const

export interface DerivedCandidate {
  kind: DerivedKind
  gate: Gate
  cause: string
  fingerprint: string
  figure: number
  threshold: number
  over: boolean
  detail: string
}

/** Every derived figure the window's runs and sweeps give — those over their line and those under it (which close an open issue). */
export function derivedCandidates(stats: readonly GateStats[], runs: readonly GateRun[], days: number = DERIVED_THRESHOLDS.windowDays): DerivedCandidate[] {
  const out: DerivedCandidate[] = []
  const T = DERIVED_THRESHOLDS
  for (const s of stats) {
    const whole = runs.filter((r) => r.gate === s.gate && r.scope === 'whole' && r.passed !== null)
    const green = whole.filter((r) => r.passed === true).length
    const figure = green ? 0 : whole.length
    out.push({
      kind: 'never-green',
      gate: s.gate,
      cause: '',
      fingerprint: gateFingerprint({ family: 'derived', kind: 'never-green', gate: s.gate }),
      figure,
      threshold: T.neverGreenWholeRuns,
      over: figure >= T.neverGreenWholeRuns,
      detail: `${green} green of ${whole.length} whole run${whole.length === 1 ? '' : 's'} in ${days} days`,
    })
    for (const c of s.causes) {
      if (c.kind === 'test-file') continue
      out.push({
        kind: 'recurring-cause',
        gate: s.gate,
        cause: c.id,
        fingerprint: gateFingerprint({ family: 'derived', kind: 'recurring-cause', gate: s.gate, cause: c.id }),
        figure: c.sessions,
        threshold: T.recurringCauseSessions,
        over: c.sessions >= T.recurringCauseSessions,
        detail: `${c.id} failed ${c.failures} run${c.failures === 1 ? '' : 's'} in ${c.sessions} session${c.sessions === 1 ? '' : 's'} in ${days} days${c.files.length ? ` (${c.files.slice(0, 3).join(', ')})` : ''}`,
      })
    }
    out.push({
      kind: 'caught-late',
      gate: s.gate,
      cause: '',
      fingerprint: gateFingerprint({ family: 'derived', kind: 'caught-late', gate: s.gate }),
      figure: s.lateCatches.red,
      threshold: T.caughtLateSweeps,
      over: s.lateCatches.red >= T.caughtLateSweeps,
      detail: `red at ${s.lateCatches.red} of ${s.lateCatches.sweeps} merge sweep${s.lateCatches.sweeps === 1 ? '' : 's'} in ${days} days`,
    })
  }
  return out
}

/**
 * Move a derived entry to where its figure stands now (mutates it): over the
 * line → open (noted as crossed, `again` when it had recovered before);
 * back under → closed by itself (recovered), and a dismissal lapses with it —
 * a dismissed issue stays dismissed only while its figure is still over, so
 * crossing again later opens it afresh. A candidate the window no longer
 * gives at all reads as figure 0. Returns what happened; 'held' with
 * `changed` false means nothing worth a save moved (only `evaluatedAt`).
 */
export function advanceDerived(e: GateIssue, c: Omit<DerivedCandidate, 'fingerprint'> | null, now: string): { event: 'crossed' | 'recovered' | 'held'; changed: boolean } {
  const d = e.derived!
  const wasOver = d.over
  const over = c ? c.over : false
  const before = `${d.figure}\0${d.threshold}\0${d.detail}`
  d.figure = c ? c.figure : 0
  if (c) {
    d.threshold = c.threshold
    d.detail = c.detail
  }
  d.over = over
  d.evaluatedAt = now
  if (over && !wasOver) {
    const again = !!d.recoveredAt
    d.crossedAt = now
    e.lastSeenAt = now
    noteEvent(e, { at: now, event: 'crossed', detail: `${again ? 'again: ' : ''}${d.detail} — the line is ${d.threshold}` })
    e.updatedAt = now
    return { event: 'crossed', changed: true }
  }
  if (!over && wasOver) {
    d.recoveredAt = now
    if (e.dismissedAt) e.dismissedAt = null
    noteEvent(e, { at: now, event: 'recovered', detail: `${d.detail} — back under ${d.threshold}` })
    e.updatedAt = now
    return { event: 'recovered', changed: true }
  }
  return { event: 'held', changed: before !== `${d.figure}\0${d.threshold}\0${d.detail}` }
}
