// Grill Figure-outs — a plan project's one button. Pressing it takes the
// plan's open Figure-out tickets (isPlanFigureOut) and works through them in
// key order, each as a grilling session on the plan's /jplan hand-off. A
// grilling needs the human, so they go out ONE at a time: the next starts
// once the one in flight is done, and the run waits on the human meanwhile.
// Named so it can't be read as a build's run plan (Start plan).
//
// It is not an engine of its own. The run is auto mode with `figureOut` set
// (project.auto, app/utils/autoLoop.ts → figureOutStep): the same tick, the
// same watchdog. What is different:
//
//   the set is frozen   `auto.tickets` is fixed when the run starts, as a
//                       research run's is
//   one at a time       nothing of the set in flight — a session of the run's,
//                       or one of its tickets launched by hand — before the
//                       next starts
//   a stopped session   is a grilling asking the human: the run is flagged as
//                       waiting on them, and never checks in with it
//   a gone session      leaves its ticket open and held for the human
//                       (`auto.gated`, with its Launch button); the queue
//                       moves on
//   nothing follows it  no merge, no review, no push
//   Stop                starts no further Figure-out; the run ends once the
//                       grilling in flight is finished
//
// Pure: the server's start/stop (server/utils/figureOutRun.ts), the plan
// page's button and strip, and the Running page's card read it alike. See
// tests/figureOutRun.test.ts.
import { byTicketKey as byKey, figureOutNext, isTicketFinished, researchInFlight, type AutoLoop, type AutoPause, type AutoWorldTicket } from './autoLoop'

/** The button's name — never "plan" or "run": a build's run plan is Start plan. */
export const FIGURE_OUT_RUN_LABEL = 'Grill Figure-outs'
/** What the Running page and the strip call the run. */
export const FIGURE_OUT_RUN_KIND = 'Figure-out queue'

/** A ticket as the run's start reads it. */
export interface FigureOutPickTicket {
  key: string
  status: string
  /** A Figure-out of this plan (isPlanFigureOut): not a draft, not ruled out of scope. */
  figureOut: boolean
  /** Paused by hand — left out until the label comes off. */
  paused: boolean
  /** Ours to run on this machine — not the peer's half of a shared project, not mid-transfer. */
  ours: boolean
}

/**
 * The set a run starts over: every open Figure-out of the plan that is this
 * machine's to run and not paused, in key order. Blocked and claimed ones are
 * in it — the queue passes over them until they are free.
 */
export function figureOutRunPick(tickets: readonly FigureOutPickTicket[]): string[] {
  return tickets.filter((t) => t.figureOut && t.ours && !t.paused && !isTicketFinished(t)).map((t) => t.key).sort(byKey)
}

type BlockerProject = { key: string; mode?: string; repo?: string; auto?: Pick<AutoLoop, 'enabled' | 'figureOut'> | null; share?: { side?: string } | null }

/**
 * Why Grill Figure-outs can't start on `project` — null when it can. `picked`
 * is how many tickets the run would take (figureOutRunPick). Every refusal is
 * a 409.
 */
export function figureOutRunBlocker(project: BlockerProject, typeNoun: string, picked: number): string | null {
  if (project.mode !== 'plan') return `${FIGURE_OUT_RUN_LABEL} works a plan's Figure-out tickets — ${project.key} is a ${typeNoun} project`
  if (project.auto?.enabled) return `a Figure-out queue is already on for ${project.key} — let it finish, or Stop it first`
  if (!project.repo?.trim()) return `${project.key} has no repo — a grilling runs in its codebase's checkout`
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — only its creator's side can run its Figure-outs`
  if (!picked) return `${project.key} has no open Figure-out ticket this machine can run — nothing to grill`
  return null
}

/**
 * Only an empty body starts a run: a mistyped stop must never start a
 * grilling. Null when the body is fine; the 400's text otherwise.
 */
export function figureOutRunBodyProblem(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'object' || Array.isArray(raw)) return 'the body is a JSON object: {} to start, {stop: true|false}, or {retry: true}'
  const body = raw as Record<string, unknown>
  const keys = Object.keys(body)
  const known = ['stop', 'retry']
  const stray = keys.filter((k) => !known.includes(k))
  if (stray.length) return `unknown field${stray.length === 1 ? '' : 's'} ${stray.join(', ')} — send {} to start, {stop: true|false}, or {retry: true}`
  if (keys.length > 1) return 'send one of stop or retry, not both'
  if ('stop' in body && typeof body.stop !== 'boolean') return 'stop is true or false'
  if ('retry' in body && body.retry !== true) return 'retry is true'
  return null
}

// ── The run, as the strip and the Running card show it ──────────────────────

/** A ticket as the run's readers see it — the engine's own world ticket. */
export type FigureOutRunTicket = Pick<AutoWorldTicket, 'key' | 'status' | 'frontier' | 'paused'>

/** The grilling the run has out. */
export interface FigureOutSession {
  key: string
  /** The herdr agent its session runs under ('' until the dispatch recorded it) — the Go to grilling button focuses it. */
  agent: string
  /** When the run handed it to herdr. */
  since: string
  /** Its session was seen stopped with the ticket open: the grilling is asking the human. */
  asking: boolean
  askingSince: string
}

export interface FigureOutRunView {
  /** Stop was pressed: nothing further starts; the run ends once `current` is finished. */
  stopping: boolean
  /** A dispatch failed: the queue holds until Retry. */
  paused: AutoPause | null
  startedAt: string
  /** The run's frozen set, in queue order. */
  tickets: string[]
  finished: string[]
  /** The grilling out right now — null between them. */
  current: FigureOutSession | null
  /** Tickets of the set in progress with no session of the run's — launched by hand. The queue waits for them too. */
  byHand: string[]
  /** Not started yet, in the order they start (a paused one waits until the label comes off). */
  queued: string[]
  /** Held for the human: their session was gone with the ticket open. */
  held: string[]
  /** Nothing in flight, and nothing left the queue can start (the rest blocked or claimed). */
  standingStill: boolean
  /** The run stands still for the human: a grilling is asking, or it can only wait on held tickets. */
  needsYou: boolean
}

/** The Figure-out queue on right now, read for the page — null when none is on. */
export function figureOutRunView(auto: AutoLoop | null | undefined, tickets: readonly FigureOutRunTicket[]): FigureOutRunView | null {
  if (!auto?.enabled || !auto.figureOut) return null
  const world = { tickets: [...tickets] as AutoWorldTicket[] }
  const byKeyMap = new Map(tickets.map((t) => [t.key, t]))
  const done = (k: string) => isTicketFinished(byKeyMap.get(k))
  const pending = auto.tickets.filter((k) => !done(k))
  const { gated, flying } = researchInFlight(auto, pending)
  const key = flying[0]
  const watch = key ? auto.watch[key] : undefined
  const current: FigureOutSession | null = key
    ? { key, agent: auto.agents[key] ?? '', since: auto.dispatched[key] ?? '', asking: !!watch?.stoppedSince, askingSince: watch?.stoppedSince ?? '' }
    : null
  const byHand = pending.filter((k) => !flying.includes(k) && !gated.includes(k) && byKeyMap.get(k)?.status === 'in_progress')
  const queued = pending.filter((k) => !auto.dispatched[k] && !gated.includes(k) && !byHand.includes(k))
  const standingStill = !current && !byHand.length && !auto.stopRequested && !auto.paused && queued.length > 0 && !figureOutNext(auto, world, pending)
  return {
    stopping: auto.stopRequested,
    paused: auto.paused,
    startedAt: auto.loopStartedAt,
    tickets: [...auto.tickets],
    finished: auto.tickets.filter(done),
    current,
    byHand,
    queued,
    held: gated,
    standingStill,
    needsYou: !!current?.asking || (!current && !byHand.length && gated.length > 0 && !figureOutNext(auto, world, pending)),
  }
}

/** One line: how far the run has got. */
export function figureOutRunSummary(view: FigureOutRunView): string {
  const parts = [
    `${view.finished.length} of ${view.tickets.length} grilled`,
    view.current ? `${view.current.key} ${view.current.asking ? 'asking you' : 'in progress'}` : '',
    view.byHand.length ? `${view.byHand.join(', ')} launched by hand` : '',
    view.queued.length ? `${view.queued.length} queued` : '',
    view.held.length ? `${view.held.join(', ')} held for you` : '',
  ]
  return parts.filter(Boolean).join(' · ')
}

/** Why the run stands still: what is left is blocked or claimed. */
export function figureOutStandingStillText(view: FigureOutRunView): string {
  return `Nothing left it can start: ${view.queued.join(', ')} ${view.queued.length === 1 ? 'is' : 'are'} blocked or claimed. Stop the run, or free them.`
}

/** What the held tickets wait on you for: their grilling session went with the ticket open. */
export function figureOutHeldText(view: FigureOutRunView): string {
  const one = view.held.length === 1
  return `${view.held.join(', ')} ${one ? 'was' : 'were'} left open when ${one ? 'its' : 'their'} grilling session went — launch ${one ? 'it' : 'them'} again, or finish ${one ? 'it' : 'them'} with a decision doc.`
}

/** The confirm text before a press starts the run. */
export function figureOutRunConfirm(projectKey: string, picked: readonly string[]): string {
  return (
    `Grill ${projectKey}'s ${picked.length} open Figure-out ticket${picked.length === 1 ? '' : 's'} (${picked.join(', ')}), one at a time in key order? ` +
    `Each opens a grilling session in herdr that asks you questions; the next starts once it is done.`
  )
}
