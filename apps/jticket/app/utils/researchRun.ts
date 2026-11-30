// Run research — a research project's one button. Pressing it takes every
// ticket open at that moment and works through them on the /jresearch
// hand-off: at most RESEARCH_SESSIONS_MAX sessions at once, the rest queued in
// key order and started as sessions free.
//
// It is not an engine of its own. The run is auto mode with `research` set
// (project.auto, app/utils/autoLoop.ts): the same tick, the same queue
// (soloQueue), the same watchdog (a session stopped with its ticket open is
// checked in with; only a session that is gone has its ticket closed and the
// rest carried over). What is different is here and in researchStep:
//
//   the set is frozen   `auto.tickets` is fixed when the run starts. A ticket
//                       filed during the run — an agent's follow-up, a
//                       carryover, the operator's own — is never picked up by
//                       it: it waits, the operator prunes, and the next press
//                       runs what is left
//   nothing follows it  the run ends when every one of its tickets is
//                       finished: no merge, no review, no outcome session, no
//                       push
//   Stop                starts no further ticket and leaves the sessions in
//                       flight alone; the run ends once they finish
//
// A run that ended with tickets filed during it keeps the project on the
// Running page, flagged as waiting on the operator, until the next run
// starts, those tickets are gone, or the flag is dismissed (lastResearchRun).
//
// Pure and import-light: the server's start/stop (server/utils/researchRun.ts),
// the project page's strip (<ResearchRunStrip>) and the Running page's card
// read it alike. See tests/researchRun.test.ts.
import { byTicketKey as byKey, isTicketFinished, researchInFlight, soloQueue, type AutoLoop, type AutoPause, type AutoWorldTicket, type RunEndReason } from './autoLoop'
import { STEP_SESSIONS_MAX } from './runPlan'

/** A research run's sessions at once — the implement step's own ceiling. */
export const RESEARCH_SESSIONS_MAX = STEP_SESSIONS_MAX

/** A ticket as the run's start reads it. */
export interface ResearchPickTicket {
  key: string
  status: string
  /** Ours to run on this machine — not the peer's half of a shared project, not mid-transfer. */
  ours: boolean
}

/**
 * The set a run starts over: every open ticket that is this machine's to run,
 * in key order. HITL, paused, blocked and already-claimed tickets are in it —
 * the run waits for them the way a run plan's implement step does (a HITL one
 * is the operator's to launch, a blocked one starts once it is free) — so
 * "every ticket open at that moment" is exactly what the run ends on.
 */
export function researchRunPick(tickets: readonly ResearchPickTicket[]): string[] {
  return tickets.filter((t) => !isTicketFinished(t) && t.ours).map((t) => t.key).sort(byKey)
}

type BlockerProject = { key: string; mode?: string; repo?: string; auto?: Pick<AutoLoop, 'enabled'> | null; share?: { side?: string } | null }

/**
 * Why Run research can't start on `project` — null when it can. `open` is how
 * many open tickets the project has, `picked` how many of them the run would
 * take (researchRunPick). Every refusal is a 409.
 */
export function researchRunBlocker(project: BlockerProject, typeNoun: string, open: number, picked: number): string | null {
  if (project.mode !== 'research') return `Run research runs a research project's tickets — ${project.key} is a ${typeNoun} project`
  if (project.auto?.enabled) return `a research run is already on for ${project.key} — let it finish, or Stop it first`
  if (!project.repo?.trim()) return `${project.key} has no repo — a research session runs in its codebase's checkout`
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — only its creator's side can run its research`
  if (!open) return `${project.key} has no open ticket — there is nothing to research`
  if (!picked) return `none of ${project.key}'s ${open} open ticket${open === 1 ? ' is' : 's are'} this machine's to run — they belong to the other side of the share`
  return null
}

// ── The run, as the strip and the Running card show it ──────────────────────

/** A ticket as the run's readers see it — the engine's own world ticket, plus when it was filed. */
export interface ResearchRunTicket {
  key: string
  status: AutoWorldTicket['status']
  /** HITL or paused: waited on, never dispatched. */
  hitl: boolean
  /** todo, unclaimed, unblocked, ours — a queued ticket goes out only once it is. */
  frontier: boolean
  createdAt?: string
}

/** A session the run started and is still waiting on. */
export interface ResearchRunSession {
  key: string
  /** When the run handed it to herdr. */
  since: string
  /** Its session was seen stopped with the ticket open — the run checks in with it. */
  stopped: boolean
  stoppedSince: string
  /** When the run last checked in with it ('' = not yet). */
  nudgedAt: string
}

export interface ResearchRunView {
  /** How many sessions the run holds itself to. */
  max: number
  /** Stop was pressed: no further ticket starts; the run ends once `inFlight` is empty. */
  stopping: boolean
  startedAt: string
  /** The run's frozen set, in queue order. */
  tickets: string[]
  finished: string[]
  inFlight: ResearchRunSession[]
  /** Waiting for a session, in the order they start. */
  queued: string[]
  /** Blocked, or claimed by a session the run didn't start: dispatched once free. */
  held: string[]
  /** HITL or paused — the operator's; the run waits on them. */
  waiting: string[]
  /** Tickets the watchdog closed because their session was gone. */
  forced: string[]
  /**
   * Tickets whose session was gone but whose findings fail the sources check:
   * left open for the operator (fix the findings, mark done) — never closed.
   */
  gated: string[]
  /**
   * The held tickets, when nothing can move them: no session is in flight, none
   * is queued, nobody is working one of them — each waits on a blocker this run
   * doesn't run (a ticket outside its set, a carryover). The run stands still
   * until the operator stops it; the next run takes what is left.
   */
  standingStill: string[]
  /** A failed dispatch holds the run until Retry. */
  paused: AutoPause | null
  /** The run can't go on without the operator: paused, or nothing left but tickets that wait on them. */
  needsYou: boolean
}

/**
 * The research run on right now, counted — null when none is on. A ticket of
 * the set that no longer exists counts as finished, as it does for the engine.
 */
export function researchRunView(auto: AutoLoop | null | undefined, tickets: readonly ResearchRunTicket[]): ResearchRunView | null {
  if (!auto?.enabled || !auto.research) return null
  const by = new Map(tickets.map((t) => [t.key, t]))
  const done = (k: string) => isTicketFinished(by.get(k))
  const pending = auto.tickets.filter((k) => !done(k))
  // A ticket held at the findings gate has no session: it is not in flight.
  const { gated, flying } = researchInFlight(auto, pending)
  const mine = pending.filter((k) => !auto.dispatched[k])
  const waiting = mine.filter((k) => by.get(k)!.hitl)
  const solo = pending.filter((k) => auto.dispatched[k] || !by.get(k)!.hitl)
  // The engine's own queue: the ones it would hand out now head the line.
  const queue = soloQueue(auto, { tickets: tickets.map((t) => ({ key: t.key, status: t.status, frontier: t.frontier, hitl: t.hitl, claimed: false })) }, solo)
  const queued = [...queue.ready, ...queue.queued]
  const held = mine.filter((k) => !waiting.includes(k) && !queued.includes(k))
  const idle = !flying.length && !queued.length
  const standingStill = idle && !waiting.length && held.every((k) => by.get(k)!.status === 'todo') ? held : []
  return {
    max: RESEARCH_SESSIONS_MAX,
    stopping: auto.stopRequested,
    startedAt: auto.loopStartedAt,
    tickets: [...auto.tickets],
    finished: auto.tickets.filter(done),
    inFlight: flying.map((key) => {
      const w = auto.watch[key]
      return { key, since: auto.dispatched[key] ?? '', stopped: !!w?.stoppedSince, stoppedSince: w?.stoppedSince ?? '', nudgedAt: w?.nudgedAt ?? '' }
    }),
    queued,
    held,
    waiting,
    forced: [...auto.forced],
    gated,
    standingStill,
    paused: auto.paused,
    needsYou: !!auto.paused || (idle && waiting.length > 0) || standingStill.length > 0 || gated.length > 0,
  }
}

/**
 * One line for the run, the strip and the Running card alike.
 *
 *   'strip' (the default)  '2 of 6 finished · 4 in flight · 0 queued'
 *   'card'                 '4 sessions in flight (1 stopped), 0 queued' — the
 *                          card shows "x of y finished" on a line of its own,
 *                          and flags the sessions it checks in with
 */
export function researchRunSummary(v: ResearchRunView, variant: 'strip' | 'card' = 'strip'): string {
  const card = variant === 'card'
  const stopped = v.inFlight.filter((f) => f.stopped).length
  const notStarted = v.queued.length + v.held.length
  return [
    card ? '' : `${v.finished.length} of ${v.tickets.length} finished`,
    card
      ? `${v.inFlight.length} ${v.inFlight.length === 1 ? 'session' : 'sessions'} in flight${stopped ? ` (${stopped} stopped)` : ''}`
      : `${v.inFlight.length} in flight`,
    v.stopping ? (notStarted ? `${notStarted} not started` : '') : `${v.queued.length} queued`,
    !v.stopping && v.held.length ? `${v.held.length} blocked or claimed` : '',
    v.waiting.length ? `${v.waiting.length} waiting on you` : '',
    v.gated.length ? `${v.gated.length} held at the sources check` : '',
  ].filter(Boolean).join(card ? ', ' : ' · ')
}

/** Why a run that stands still does, and the way on — for the strip and the Running card alike. */
export function researchStandingStillText(v: Pick<ResearchRunView, 'standingStill'>): string {
  const keys = v.standingStill
  return (
    `${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} blocked by a ticket this run doesn't run — one filed after it started, or outside its set — so nothing more can start. ` +
    `Stop the run: the next Run research takes what is left, blockers first.`
  )
}

// ── The run that ended ──────────────────────────────────────────────────────

export interface ResearchRunEnded {
  /** The project's nth run. */
  n: number
  startedAt: string
  endedAt: string
  /** Why it ended ('' when the record is older than the last ending). */
  reason: RunEndReason | ''
  tickets: string[]
  finished: string[]
  /** Its tickets still open — never started, or left by a session after Stop / a turn-off. */
  unfinished: string[]
  forced: string[]
  /**
   * Tickets filed on the project while the run was on and still open: an
   * agent's follow-ups, a carryover, anything the operator added. The run
   * never picked them up — the next press runs what the operator leaves.
   */
  followUps: string[]
  /** The operator dismissed the follow-ups flag for this run. */
  dismissed: boolean
  /** Follow-ups stand and nobody dismissed them: the project is waiting on the operator. */
  needsYou: boolean
}

/**
 * The project's last research run, once it has ended — null while one is on,
 * or when it never ran one.
 */
export function lastResearchRun(auto: AutoLoop | null | undefined, tickets: readonly ResearchRunTicket[]): ResearchRunEnded | null {
  if (!auto || auto.enabled) return null
  const rec = auto.history.at(-1)
  if (!rec?.research) return null
  const by = new Map(tickets.map((t) => [t.key, t]))
  const done = (k: string) => isTicketFinished(by.get(k))
  const ran = new Set(rec.tickets)
  const followUps = tickets
    .filter((t) => !ran.has(t.key) && !isTicketFinished(t) && !!t.createdAt && t.createdAt >= rec.startedAt && t.createdAt <= rec.endedAt)
    .map((t) => t.key)
    .sort(byKey)
  const dismissed = !!rec.followUpsSeenAt
  return {
    n: rec.loop,
    startedAt: rec.startedAt,
    endedAt: rec.endedAt,
    reason: auto.ended && auto.ended.at === rec.endedAt ? auto.ended.reason : '',
    tickets: [...rec.tickets],
    finished: rec.tickets.filter(done),
    unfinished: rec.tickets.filter((k) => !done(k)),
    forced: [...(rec.forced ?? [])],
    followUps,
    dismissed,
    needsYou: followUps.length > 0 && !dismissed,
  }
}

/** How the last run ended, in a few words. */
export function researchRunEndText(e: ResearchRunEnded): string {
  const of = `${e.finished.length} of ${e.tickets.length} finished`
  if (e.reason === 'stopped') return `Stopped where you asked — ${of}`
  if (e.reason === 'turned-off') return `Turned off — ${of}`
  return e.unfinished.length ? `Ended — ${of}` : `Finished — all ${e.tickets.length} ticket${e.tickets.length === 1 ? '' : 's'}`
}

/** `auto` with the last research run's follow-ups flag dismissed at `at` — unchanged when there is no such run. */
export function dismissResearchFollowUps(auto: AutoLoop, at: string): AutoLoop {
  const rec = auto.history.at(-1)
  if (!rec?.research || rec.followUpsSeenAt) return auto
  return { ...auto, history: [...auto.history.slice(0, -1), { ...rec, followUpsSeenAt: at }] }
}

/**
 * What is wrong with a research-run POST body, or null. No body (or `{}`)
 * starts a run; `{stop: boolean}`, `{retry: true}` and `{dismiss: true}` are
 * the other calls. Anything else is refused rather than read as a start — a
 * mistyped Stop must never dispatch sessions.
 */
export function researchRunBodyProblem(body: unknown): string | null {
  if (body == null || body === '') return null
  if (typeof body !== 'object' || Array.isArray(body)) return 'the body must be a JSON object: {} to start, {stop: true|false}, {retry: true} or {dismiss: true}'
  const b = body as Record<string, unknown>
  const keys = Object.keys(b)
  const unknown = keys.filter((k) => !['stop', 'retry', 'dismiss'].includes(k))
  if (unknown.length) return `unknown field${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')} — send {} to start, {stop: true|false}, {retry: true} or {dismiss: true}`
  if (keys.length > 1) return `send one of stop, retry and dismiss at a time (got ${keys.join(', ')})`
  if ('stop' in b && typeof b.stop !== 'boolean') return 'stop must be true or false'
  if ('retry' in b && b.retry !== true) return 'retry must be true'
  if ('dismiss' in b && b.dismiss !== true) return 'dismiss must be true'
  return null
}

/** The confirm line the Run research button shows before it starts. */
export function researchRunConfirm(projectKey: string, picked: number): string {
  const at = Math.min(picked, RESEARCH_SESSIONS_MAX)
  return (
    `Run research on ${projectKey} over its ${picked} open ticket${picked === 1 ? '' : 's'}?\n\n` +
    `Each ticket gets its own /jresearch session, ${at} at once` +
    `${picked > at ? `, the other ${picked - at} queued in key order` : ''}. ` +
    `HITL and paused tickets are waited on, never started. A ticket filed while it runs waits for the next run. Nothing follows the run — no merge, no review, no outcome.`
  )
}
