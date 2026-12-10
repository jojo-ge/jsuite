// Closing the herdr panes jTicket is finished with — the pure rules. The
// sweeper (server/utils/sessionSweep.ts) runs them every minute over the herdr
// bridge's join of pane ⇄ ledger session, and is the one thing that closes a
// ticket's or a job's pane once its work is over. See tests/sessionSweep.test.ts.
//
// A pane is closed only when ALL of these hold:
//
//   1. jTicket dispatched the session in it (a ledger row, `source: dispatch`)
//      — never one adopted from a hand-started pane, never one the human
//      reopened (Reopen is theirs to close).
//   2. herdr itself names that session in the pane, running — a pane id
//      jTicket merely remembers proves nothing (herdr reuses ids).
//   3. the session's TASK is finished, read from jTicket's own records
//      (`taskState`): the ticket is done or merged, or the job's report has
//      landed. A session that is merely stopped — waiting on a test run or a
//      background task with its ticket still open — is never closed: being
//      idle is not being finished.
//   4. the pane is neither working nor blocked (asking a question), and has
//      been quiet — and its task finished — for the wait: SWEEP_GRACE_MS, or
//      SWEEP_HUMAN_IDLE_MS for a pane the human works in (a HITL ticket, a
//      grilling, a session that asks in its pane).
//
// A session whose kind leaves no record of finishing (a merge started by
// hand, a worktree kickoff, a review's sessions — those are the review
// watcher's) is `unknown` and left alone. Level-triggered: every pass asks
// again, so a pane still finishing its last reply when its task closed is
// simply taken on a later pass.
import type { ProjectMode } from '../composables/useTracker'
import { waitsOnHuman } from './prompts'

/** How long a finished session's pane stays open, quiet, before it is closed. */
export const SWEEP_GRACE_MS = 10 * 60_000
/** The same for a pane the human works in. */
export const SWEEP_HUMAN_IDLE_MS = 30 * 60_000
/** How often the sweeper looks. */
export const SWEEP_TICK_MS = 60_000

/** A ledger row, as much of it as the rules read. */
export interface SweepRow {
  id: string
  role: string
  ticketKey: string
  tickets: string[]
  projectKey: string
  dispatchedAt: string
  agent: string
  source: string
  loop: number
  stepKind: string
}

export interface SweepTicket {
  key: string
  status: string
  completedAt?: string | null
  updatedAt?: string
  labels?: readonly string[]
  title?: string
}

type Mark = { agent?: string; paneId?: string; sessionId?: string } | null | undefined

/** A project, as much of it as says whether one of its sessions is still out. */
export interface SweepProject {
  key: string
  mode: ProjectMode
  auto?: {
    enabled?: boolean
    orchestrators?: ReadonlyArray<{ agent?: string; paneId?: string }>
    tipGate?: { at?: string; sweepOut?: string } | null
    sliceDispatchedAt?: string
    slicedAt?: string
    reportDispatchedAt?: string
    reportedAt?: string
  } | null
  runPlanBuild?: Mark
  ticketPlanBuild?: Mark
  ticketPlanReady?: { session?: Mark; finishedAt?: string | null } | null
  retro?: { running?: Mark; reportedAt?: string | null } | null
  researchOutcomes?: { running?: Mark } | null
  monitorRun?: { status?: string; session?: Mark; reportedAt?: string | null } | null
}

/** Everything `taskState` reads that isn't the row. */
export interface SweepWorld {
  tickets: ReadonlyMap<string, SweepTicket>
  projects: ReadonlyMap<string, SweepProject>
  /** Session ids a monitor's setup mark still names. */
  monitorSetups: ReadonlySet<string>
  /** herdr agent names of the Diff-tab tours still out. */
  tourAgents: ReadonlySet<string>
  /** project key → when its integration branch was last linked to a worktree ('' = never). */
  connectedAt: ReadonlyMap<string, string>
}

export type TaskState =
  /** `at` = when it finished ('' = not recorded); `human` = the human works in this pane. */
  | { state: 'finished'; at: string; human: boolean; what: string }
  | { state: 'active'; why: string }
  | { state: 'unknown'; why: string }

const finishedStatus = (status: string) => status === 'done' || status === 'merged'
const finished = (what: string, at: string | null | undefined = '', human = false): TaskState => ({ state: 'finished', at: at ?? '', human, what })
const active = (why: string): TaskState => ({ state: 'active', why })
const unknown = (why: string): TaskState => ({ state: 'unknown', why })

/** Whether the human sits in a ticket's pane: its work is theirs, or its project's hand-off is a conversation (a plan's /jplan, a todo's grilling). */
export function humanPane(mode: ProjectMode | null | undefined, ticket: Pick<SweepTicket, 'labels' | 'title'>): boolean {
  return mode === 'plan' || mode === 'todo' || waitsOnHuman(mode, ticket)
}

/** `at` when it is no earlier than the session's dispatch — a record from before it says nothing of it. */
const since = (row: SweepRow, at: string | null | undefined) => (at && at >= row.dispatchedAt ? at : '')

function ticketsState(row: SweepRow, keys: string[], world: SweepWorld): TaskState {
  if (!keys.length) return unknown('its ledger row names no ticket')
  const mode = world.projects.get(row.projectKey)?.mode
  let at = ''
  let human = false
  for (const key of keys) {
    const t = world.tickets.get(key)
    if (!t) return unknown(`${key} is no longer in jTicket`)
    if (!finishedStatus(t.status)) return active(`${key} is still open`)
    const done = t.completedAt || t.updatedAt || ''
    if (done > at) at = done
    human ||= humanPane(mode, t)
  }
  return finished(keys.length === 1 ? `${keys[0]} is finished` : `${keys.join(', ')} are finished`, at, human)
}

/**
 * Whether the task a session was dispatched for is over, by jTicket's own
 * records — never by how the pane looks. `paneId` is the pane it runs in.
 */
export function taskState(row: SweepRow, paneId: string, world: SweepWorld): TaskState {
  const project = world.projects.get(row.projectKey)
  const auto = project?.auto ?? null
  const named = (mark: Mark) => !!mark && ((!!mark.sessionId && mark.sessionId === row.id) || (!!mark.paneId && mark.paneId === paneId) || (!!mark.agent && mark.agent === row.agent))

  switch (row.role) {
    case 'implement':
    case 'research':
      return ticketsState(row, [row.ticketKey || row.tickets[0] || ''].filter(Boolean), world)
    case 'batch':
      return ticketsState(row, row.tickets, world)

    case 'orchestrate':
      if (auto?.enabled && (auto.orchestrators ?? []).some(named)) return active('it is one of the run\'s orchestrators')
      return finished('its phase is over')

    case 'merge': {
      const gate = auto?.tipGate ?? null
      if (gate?.sweepOut && row.dispatchedAt >= gate.sweepOut) return active('its merge report has not landed')
      // A sweep the loop sent that is no longer the one out has reported, or was replaced.
      if (row.loop > 0 || row.stepKind) return finished('its merge report is in', since(row, gate?.at))
      if (since(row, gate?.at)) return finished('its merge report is in', gate!.at)
      return unknown('a merge started by hand leaves no record of finishing')
    }

    case 'slice-report':
      if (auto?.enabled && auto.sliceDispatchedAt && !auto.slicedAt && row.dispatchedAt >= auto.sliceDispatchedAt) return active('its slice report has not landed')
      return finished('its slice report is in', since(row, auto?.slicedAt))
    case 'outcome-report':
      if (auto?.enabled && auto.reportDispatchedAt && !auto.reportedAt && row.dispatchedAt >= auto.reportDispatchedAt) return active('its outcome report has not landed')
      return finished('its outcome report is in', since(row, auto?.reportedAt))

    // The sessions that ask in their pane — a split, the risky changes, a slot.
    case 'runplan-build':
      return named(project?.runPlanBuild) ? active('the run plan is still being built') : finished('the run plan build reported back', '', true)
    case 'ticketplan-build':
      return named(project?.ticketPlanBuild) ? active('the ticket plan is still being drafted') : finished('the ticket plan draft reported back', '', true)
    case 'plan-ready':
      return named(project?.ticketPlanReady?.session) ? active('the builds are still being readied') : finished('the readying reported back', since(row, project?.ticketPlanReady?.finishedAt), true)

    case 'retro':
      return named(project?.retro?.running) ? active('the retro has not reported') : finished('the retro reported back', since(row, project?.retro?.reportedAt))
    case 'research-outcome':
      return named(project?.researchOutcomes?.running) ? active('the outcome session has not reported') : finished('the outcome session reported back')

    case 'monitor-run': {
      const run = project?.monitorRun
      if (!run) return unknown('its monitor run is no longer in jTicket')
      if (run.status === 'running' && named(run.session)) return active('the monitor run has not reported')
      return finished('the monitor run reported', since(row, run.reportedAt))
    }
    case 'monitor-setup':
      // A discovery leaves no mark: nothing in jTicket says when it is over.
      if (/^monitor-discover/.test(row.agent)) return unknown('a monitor discovery leaves no record of finishing')
      return world.monitorSetups.has(row.id) ? active('the monitor is still being set up') : finished('the monitor setup wrote its recipe', '', true)

    case 'tour':
      return world.tourAgents.has(row.agent) ? active('the tour has not been posted') : finished('the tour was posted')

    case 'worktree': {
      // Connect posts the link; a kickoff or a fleet setup belongs to no project and records no end.
      if (!row.projectKey) return unknown('a codebase setup session leaves no record of finishing')
      const linked = since(row, world.connectedAt.get(row.projectKey))
      return linked ? finished('the worktree is connected', linked) : unknown('no worktree link was posted since it started')
    }

    // A review's panes are the review watcher's to close (server/plugins/reviewWatcher.ts).
    case 'review':
    case 'arch-review':
    case 'review-triage':
    case 'review-consensus':
      return unknown('a review\'s panes are the review watcher\'s')
    default:
      return unknown(`nothing records when a ${row.role || 'session'} is finished`)
  }
}

// ── Quiet ────────────────────────────────────────────────────────────────────

/** Working, or blocked on a question: never closed, and not quiet. */
export const isBusy = (status: string) => status === 'working' || status === 'blocked'

/** The key a pane's quiet clock is kept under: a new session in the pane starts a new clock. */
export const quietKey = (session: string, paneId: string, sessionId: string) => `${session}/${paneId}/${sessionId}`

/**
 * The quiet clocks after one look at the panes: a pane seen neither working
 * nor blocked keeps the moment it was first seen so; a busy one loses its
 * clock; a pane no longer there is forgotten.
 */
export function advanceQuiet(prev: Readonly<Record<string, number>>, panes: ReadonlyArray<{ key: string; status: string }>, now: number): Record<string, number> {
  const next: Record<string, number> = {}
  for (const p of panes) if (!isBusy(p.status)) next[p.key] = prev[p.key] ?? now
  return next
}

// ── The verdict ──────────────────────────────────────────────────────────────

export interface SweepPane {
  session: string
  paneId: string
  /** The claude session the join says it holds ('' = none). */
  sessionId: string
  status: string
  /** herdr itself reports this session, running, in this pane — not just jTicket's memory of the dispatch. */
  verified: boolean
}

export type SweepVerdict =
  | { action: 'close'; reason: string }
  /** `dueAt` = when it would be closed if nothing changes (a finished, quiet pane still inside its wait). */
  | { action: 'keep'; why: string; dueAt?: number }

export interface SweepInput {
  pane: SweepPane
  row: SweepRow | null
  task: TaskState | null
  /** When the pane was first seen quiet (advanceQuiet); null = busy, or not seen yet. */
  quietSince: number | null
  /** The human reopened this session (Reopen): theirs to close. */
  reopened: boolean
  /** The herdr session jTicket dispatches into — the only one it closes panes in. */
  dispatchSession: string
  now: number
}

const keep = (why: string, dueAt?: number): SweepVerdict => (dueAt === undefined ? { action: 'keep', why } : { action: 'keep', why, dueAt })
const minutes = (ms: number) => `${Math.round(ms / 60_000)} minutes`

/** Close this pane now, or keep it — and why. */
export function sweepVerdict(input: SweepInput): SweepVerdict {
  const { pane, row, task, quietSince, now } = input
  if (pane.session !== input.dispatchSession) return keep('it is not in the herdr session jTicket dispatches into')
  if (!row) return keep('jTicket did not dispatch it')
  if (row.source !== 'dispatch') return keep('it was started by hand and tracked — yours to close')
  if (input.reopened) return keep('you reopened it — yours to close')
  if (!pane.verified) return keep('herdr does not report this session running in the pane')
  if (!task || task.state === 'unknown') return keep(task?.why ?? 'nothing records when it is finished')
  if (task.state === 'active') return keep(task.why)
  if (pane.status === 'working') return keep('it is still working')
  if (pane.status === 'blocked') return keep('it is asking a question')
  if (quietSince === null) return keep('it has only just been seen')

  const wait = task.human ? SWEEP_HUMAN_IDLE_MS : SWEEP_GRACE_MS
  // The wait runs from the latest of: the pane going quiet, the task finishing, the dispatch.
  const from = Math.max(quietSince, Date.parse(task.at) || 0, Date.parse(row.dispatchedAt) || 0)
  const dueAt = from + wait
  if (now < dueAt) return keep(`${task.what}; it closes once it has been quiet for ${minutes(wait)}`, dueAt)
  return { action: 'close', reason: `${task.what} and its session was quiet for ${minutes(wait)}` }
}

// ── What a closed session leaves behind ──────────────────────────────────────

/** One pane the sweeper closed — what Reopen and the Running page read. */
export interface ClosedSession {
  sessionId: string
  paneId: string
  at: string
  reason: string
  role: string
  ticketKey: string
  projectKey: string
}

/** The log keeps this many closes — the oldest go first. */
export const CLOSED_LOG_MAX = 300

/** The log with one more close: one entry per session (a reopened and re-closed one keeps its latest), capped. */
export function withClosed(log: readonly ClosedSession[], entry: ClosedSession): ClosedSession[] {
  return [...log.filter((c) => c.sessionId !== entry.sessionId), entry].slice(-CLOSED_LOG_MAX)
}
