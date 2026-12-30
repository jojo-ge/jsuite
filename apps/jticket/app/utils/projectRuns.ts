// A project read as a RUN: is something running in it right now, how far has
// it got, what is in flight, and does it need the human. The Running page
// (/running) puts every run in view at once, one card each (<ProjectRunCard>);
// each type's page (Builds, Plans, Predeploy, Research) lists its projects,
// with what it would take to start each one (projectReadiness).
//
// What counts as running — one rule, runSource, read in this order:
//   auto mode on (the jButton's loop or a run plan, at a gate and paused
//     included, since the run is still on) — a build's, a plan's, or a PR
//     review's jButton fixing its findings; a research project's Run
//     research; a plan's Figure-out queue (Grill Figure-outs), flagged as
//     waiting on you while its grilling asks
//   a research run that ended with tickets filed during it (an agent's
//     follow-ups, a carryover): nothing is running, but the project waits on
//     the operator — prune, then Run research again, or dismiss
//   a review still out — PR review projects, and a plan's review of its own
//     spec and ticket plan (a retired plan review project's too)
//   a session of jTicket's own out: building the run plan, drafting the
//     ticket plan, collecting the retro, producing a research project's
//     outcome (read before a research run's follow-ups: pressing Produce
//     outcome is the operator's answer to them)
//   tickets in progress launched by hand, on a project nobody marked done
// The monitor and the TODO list are never a run, whatever they say (a
// monitor's runs live on the Monitors page; a todo being grilled is not a
// project in flight).
//
// Pure: a project, its tickets and the PRs in — a reading out. Nothing here
// advances a run. See tests/projectRuns.test.ts.
import { decidingNow, decisionsDue, type ContractSummary } from './contractPage'
import { bucketOf, isFinished, isFrontier, type LocalPr, type Project, type Ticket } from './tracker'
import { AUTO_PHASES, FINAL_REVIEW_PHASES, autoPending, humanWait, pauseClearsItself, pauseNeedsYou, pauseTitle, type AutoLoop, type AutoPhase } from './autoLoop'
import { holdTickets } from './hitlHold'
import { heldFromAgents } from './prompts'
import { PLAN_STEP_LABELS } from './runPlan'
import { sortByOrder } from './projectOrder'
import { coercePrReview } from './prReview'
import { coercePlanReview } from './planReview'
import { asideView, pastLastStepText } from './setAside'
import { FIGURE_OUT_RUN_KIND, figureOutHeldText, figureOutRunSummary, figureOutRunView, figureOutStandingStillText } from './figureOutRun'
import { lastResearchRun, researchRunEndText, researchRunSummary, researchRunView, researchStandingStillText, type ResearchRunEnded } from './researchRun'

export const RUN_PHASE_LABEL: Record<AutoPhase, string> = {
  idle: 'Between steps',
  implementing: 'Implementing',
  merging: 'Merging',
  reviewing: 'Reviewing',
  fixing: 'Fixing findings',
  'merging-fixes': 'Merging fixes',
  gate: 'Gate',
  reporting: 'Outcome report',
  'arch-reviewing': 'Architecture review',
  'arch-fixing': 'Fixing architecture findings',
  'arch-merging': 'Merging architecture fixes',
  'slice-reporting': 'Slice report',
}

/** What drives the run: a run plan, the jButton's loop, a research project's Run research, a plan's Figure-out queue, a one-off session of jTicket's own, a review out, or sessions launched by hand. */
export type RunKind = 'contract' | 'plan' | 'loop' | 'research' | 'figure-out' | 'job' | 'review' | 'sessions'

export interface RunTrackStep {
  label: string
  state: 'done' | 'current' | 'todo'
}

/** A ticket of the phase in progress, as the run sees it. */
export interface RunTicket {
  ticket: Ticket
  /** `stopped` = its session was seen stopped with the ticket open; the loop checks in with it. */
  state: 'working' | 'stopped' | 'queued' | 'waiting'
  /** When it was dispatched or picked up ('' for one not started). */
  since: string
  /** The watchdog's view of a stopped session ('' = not stopped / not yet checked in with). */
  stoppedSince: string
  nudgedAt: string
  /** Stopped to wait for a background task of its own: not checked in with until that ends. */
  background?: boolean
}

/** Why the run wants the human. */
export interface RunAttention {
  /** `contract` → settle its decisions on the Contract tab; `gate` → Continue; `hitl` → launch its tickets; `paused` → Retry step, unless it clears itself; `follow-ups` → a research run ended with tickets filed during it: Run research again, or dismiss; `standing-still` → a research run or Figure-out queue with nothing left it can start: Stop it; `asking` → a Figure-out queue's grilling is asking you in its herdr pane. */
  kind: 'contract' | 'gate' | 'hitl' | 'paused' | 'follow-ups' | 'standing-still' | 'asking'
  title: string
  detail: string
  since: string
  /** The run stands still until the human acts. */
  blocking: boolean
  /** paused: Retry step is the way out (a 'waiting-human' pause clears itself; a 'waiting-slot' one does too, and its Retry is Start anyway — the slot check skipped). */
  retryable: boolean
}

export interface ProjectRun {
  project: Project
  kind: RunKind
  /** 'Run plan' · 'jButton' · 'Building run plan' · 'By hand' */
  kindLabel: string
  /** 'Step 2 of 7' · 'Loop 3' · '' when the run has no steps. */
  where: string
  /** null for a job or hand-launched sessions. */
  phase: AutoPhase | null
  phaseLabel: string
  /** One line: what it is doing right now. */
  doing: string
  /** When the phase in progress started ('' = unknown). */
  since: string
  /** The run's steps — a plan's, or the loop's five phases ([] for a job or sessions). */
  track: RunTrackStep[]
  attention: RunAttention | null
  /** Standing still until the human acts — these sort first. */
  needsYou: boolean
  inFlight: RunTicket[]
  queued: RunTicket[]
  /** What it waits on the human for (humanWait): the HITL tickets that hold it, in the phase or between loops, and the phase's paused ones. */
  waiting: RunTicket[]
  /** The PRs the merge sweep in progress is landing. */
  prs: LocalPr[]
  /** Orchestrated mode: how many of the phase's orchestrators were seen stopped. */
  orchestratorsStopped: number
  stopRequested: boolean
  /** A review run's review (its room is /reviews/<key>); '' for every other kind. */
  reviewKey: string
  /** attention `follow-ups`: the tickets filed during the research run that ended ([] otherwise). */
  followUps: string[]
  /** A run plan's set-aside work: the HITL tickets and what waits behind them, in words (asideView). Left out = none. */
  aside?: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const runTicket = (ticket: Ticket, state: RunTicket['state'], since = '', stoppedSince = '', nudgedAt = '', background = false): RunTicket => ({ ticket, state, since, stoppedSince, nudgedAt, ...(background ? { background } : {}) })

/** jTicket's own one-off sessions on a project — each is a run of its own kind while it is out. */
function jobOf(project: Project): { label: string; doing: string; since: string } | null {
  if (project.runPlanBuild) return { label: 'Building run plan', doing: 'A session is reading the project and building its run plan.', since: project.runPlanBuild.startedAt }
  if (project.ticketPlanBuild) return { label: 'Drafting ticket plan', doing: 'A session is writing the spec and drafting the build tickets.', since: project.ticketPlanBuild.startedAt }
  if (project.ticketPlanReady?.session) return { label: 'Readying builds', doing: 'A session is writing the ADRs onto the builds that start now and amending the build tickets the plan was copied up from.', since: project.ticketPlanReady.session.startedAt }
  if (project.retro?.running) return { label: 'Retro', doing: 'A session is reading how the project\'s sessions went.', since: project.retro.running.startedAt }
  return null
}

/** A research project's Produce outcome session, while it is out. */
function outcomeJob(project: Project): { label: string; doing: string; since: string } | null {
  const out = project.mode === 'research' ? project.researchOutcomes?.running : null
  return out ? { label: 'Producing outcome', doing: 'A session is reading the findings and producing what the outcome instruction asks for.', since: out.startedAt } : null
}

/** A review still out — a PR review project's, or a plan's review of itself — its last run, while it is running. */
function reviewOut(project: Project): ReviewOut | null {
  const subject = project.mode === 'prreview' ? 'pr' : project.mode === 'plan' || project.mode === 'planreview' ? 'plan' : null
  if (!subject) return null
  const runs = subject === 'pr' ? coercePrReview(project.prReview)?.runs : coercePlanReview(project.planReview)?.runs
  const last = runs?.at(-1)
  return last?.status === 'running' ? { subject, reviewKey: last.reviewKey, n: last.n, since: last.startedAt } : null
}

/** A review out: what it reads, its review, the project's nth, since when. */
export interface ReviewOut {
  subject: 'pr' | 'plan'
  reviewKey: string
  n: number
  since: string
}

/** Launched by hand: in-progress tickets on a project nobody marked done (a done project's leftover is a stale status, not a session). */
const inProgressByHand = (project: Project, tickets: Ticket[]) => (project.doneAt ? [] : tickets.filter((t) => t.status === 'in_progress'))
const working = (t: Ticket) => runTicket(t, 'working', t.pickedUpAt ?? t.updatedAt)

/** Why a project counts as a run right now. */
export type RunSource =
  | { kind: 'contract'; summary: ContractSummary | null }
  | { kind: 'auto'; auto: AutoLoop }
  | { kind: 'research-ended'; last: ResearchRunEnded }
  | ({ kind: 'review' } & ReviewOut)
  | { kind: 'job'; label: string; doing: string; since: string }
  | { kind: 'sessions'; tickets: Ticket[] }

/**
 * THE rule for what counts as a run, for every project type (see the header)
 * — null when nothing is running in it. `tickets` are the project's own.
 */
export function runSource(project: Project, tickets: Ticket[]): RunSource | null {
  if (project.mode === 'todo' || project.mode === 'monitor' || project.mode === 'backlog') return null
  // A contract still to be decided: its run, when one is on, starts nothing before that, and an agent may be on it with none.
  if (project.mode === 'standard' && decisionsDue(tickets) && (project.auto?.enabled || (project.contract && (project.contract.session || project.contract.preparedAt || project.contract.problem)))) {
    return { kind: 'contract', summary: project.contract ?? null }
  }
  // A review out and the jButton never overlap (each is 409 while the other
  // runs); the jButton reads first should a record ever say both.
  if (project.auto?.enabled) return { kind: 'auto', auto: project.auto }
  // A research project's outcome session out — read before a finished run's
  // follow-ups: pressing Produce outcome is the operator's answer to them.
  const outcome = outcomeJob(project)
  if (outcome) return { kind: 'job', ...outcome }
  // A research run that ended with tickets filed during it still wants the
  // operator — unless they marked the project done, which answers it.
  if (project.mode === 'research' && !project.doneAt) {
    const last = lastResearchRun(project.auto, tickets.map((t) => ({ key: t.key, status: t.status, hitl: false, frontier: false, createdAt: t.createdAt })))
    if (last?.needsYou) return { kind: 'research-ended', last }
  }
  const review = reviewOut(project)
  if (review) return { kind: 'review', ...review }
  const job = jobOf(project)
  if (job) return { kind: 'job', ...job }
  const manual = inProgressByHand(project, tickets)
  return manual.length ? { kind: 'sessions', tickets: manual } : null
}

/**
 * `project` read as a run — null when nothing is running in it. `tickets` are
 * the project's own (a plan's ticket-plan drafts left out, as everywhere).
 */
export function projectRun(project: Project, tickets: Ticket[], prs: LocalPr[], all: readonly Ticket[] = tickets): ProjectRun | null {
  const source = runSource(project, tickets)
  if (!source) return null
  const open = tickets.filter((t) => !isFinished(t.status))
  const idle = { track: [], attention: null, needsYou: false, queued: [], waiting: [], prs: [], orchestratorsStopped: 0, stopRequested: false, reviewKey: '', followUps: [] as string[] }
  // Tickets in progress beside a job or a review, launched by hand.
  const byHand = () => inProgressByHand(project, tickets).map(working)

  if (source.kind === 'contract') {
    const s = source.summary
    const { text, needsYou } = decidingNow(s)
    const doing = `${text[0]!.toUpperCase()}${text.slice(1)}.`
    const since = (needsYou && !s?.problem ? s?.preparedAt : s?.toldAt) || project.auto?.phaseStartedAt || ''
    return {
      project,
      kind: 'contract',
      kindLabel: 'Contract',
      where: s?.preparedAt ? `${s.settled} of ${s.total} decided` : '',
      phase: null,
      phaseLabel: needsYou && !s?.problem ? 'Your decisions' : 'Preparing the decisions',
      doing,
      since,
      inFlight: byHand(),
      ...idle,
      ...(needsYou ? { needsYou, attention: { kind: 'contract' as const, title: s?.problem ? 'Needs you' : 'Your contract is ready', detail: doing, since, blocking: true, retryable: false } } : {}),
    }
  }
  if (source.kind === 'job') {
    return { project, kind: 'job', kindLabel: source.label, where: '', phase: null, phaseLabel: source.label, doing: source.doing, since: source.since, inFlight: byHand(), ...idle }
  }
  if (source.kind === 'review') {
    return {
      project,
      kind: 'review',
      kindLabel: 'Review',
      where: source.n > 1 ? `Review ${source.n}` : '',
      phase: null,
      phaseLabel: 'Reviewing',
      doing: source.subject === 'plan'
        ? 'Reviewers are reading the plan — its spec, decisions and ticket plan; what they all raise comes back as findings.'
        : 'Reviewers are reading the PR\'s diff; what they all raise comes back as finding tickets.',
      since: source.since,
      inFlight: byHand(),
      ...idle,
      reviewKey: source.reviewKey,
    }
  }
  if (source.kind === 'research-ended') {
    const { last } = source
    const n = last.followUps.length
    return {
      project,
      kind: 'research',
      kindLabel: 'Research run',
      where: '',
      phase: null,
      phaseLabel: 'Run ended',
      doing: researchRunEndText(last),
      since: last.endedAt,
      inFlight: byHand(),
      ...idle,
      attention: {
        kind: 'follow-ups',
        title: `${plural(n, 'ticket')} filed during the run`,
        detail: `${researchRunEndText(last)}. The run never picks up a ticket filed while it is on (${last.followUps.join(', ')}): prune what you don't want, then press Run research — or dismiss this.`,
        since: last.endedAt,
        blocking: true,
        retryable: false,
      },
      needsYou: true,
      followUps: last.followUps,
    }
  }
  if (source.kind === 'sessions') {
    const inFlight = source.tickets.map(working)
    return {
      project,
      kind: 'sessions',
      kindLabel: 'By hand',
      where: '',
      phase: null,
      phaseLabel: plural(inFlight.length, 'session'),
      doing: `${plural(inFlight.length, 'ticket')} in progress, launched by hand — no loop is driving this project.`,
      since: inFlight.reduce((min, r) => (!min || (r.since && r.since < min) ? r.since : min), ''),
      inFlight,
      ...idle,
    }
  }

  const auto = source.auto
  // ── Auto mode: the jButton's loop, or a run plan ──
  // (The outcome report is the project's one last phase, shown without the plan's steps.)
  const plan = auto.phase === 'reporting' ? null : auto.plan
  const step = plan?.steps[auto.cursor] ?? null
  const pending = autoPending(auto)
  const byKey = new Map(tickets.map((t) => [t.key, t]))

  // What it waits on the human for: the HITL tickets that hold it.
  const held = holdTickets(project.mode, tickets, all, project.share)
  const wait = humanWait(auto, held)
  // A run plan's set-aside work — and, past its last step, the round that takes it up or the wait for its answer.
  const aside = asideView(auto, held)
  const pastLastStep = !!plan && auto.cursor >= plan.steps.length
  const inFlight: RunTicket[] = []
  const queued: RunTicket[] = []
  const waiting: RunTicket[] = []
  for (const key of new Set([...pending.tickets, ...(wait?.tickets ?? [])])) {
    const t = byKey.get(key)
    if (!t || isFinished(t.status)) continue
    // `dispatched` holds a ticket's own session and an orchestrator's claim alike.
    const since = auto.dispatched[key] ?? ''
    const watch = auto.watch[key]
    if (wait?.tickets.includes(key)) waiting.push(runTicket(t, 'waiting'))
    // HITL, and nothing behind it: the run goes past it, so it is on no list of the run's until someone works it.
    else if (heldFromAgents(project.mode, t) && t.status !== 'in_progress') continue
    else if (since || t.status === 'in_progress') inFlight.push(runTicket(t, watch?.stoppedSince ? 'stopped' : 'working', since || (t.pickedUpAt ?? ''), watch?.stoppedSince ?? '', watch?.nudgedAt ?? '', watch?.background))
    else queued.push(runTicket(t, 'queued'))
  }
  // Anything else in progress on the project — launched by hand beside the run.
  const phaseKeys = new Set([...pending.tickets, ...(wait?.tickets ?? [])])
  for (const t of open) {
    if (t.status === 'in_progress' && !phaseKeys.has(t.key)) inFlight.push(working(t))
  }

  let attention: RunAttention | null = null
  if (auto.paused?.reason === 'waiting-human' && wait) {
    // Between loops, the AFK work left behind HITL tickets: the pause says which, and each has its Launch button.
    attention = { kind: 'hitl', title: pauseTitle(auto.paused.reason), detail: auto.paused.detail, since: auto.paused.at, blocking: true, retryable: false }
  } else if (auto.paused) {
    const self = pauseClearsItself(auto.paused.reason)
    attention = { kind: 'paused', title: pauseTitle(auto.paused.reason), detail: auto.paused.detail, since: auto.paused.at, blocking: pauseNeedsYou(auto), retryable: !self || auto.paused.reason === 'waiting-slot' }
  } else if (auto.phase === 'gate' && !auto.gatePassed) {
    attention = { kind: 'gate', title: 'Gate — waiting for Continue', detail: step?.note ?? '', since: auto.phaseStartedAt, blocking: true, retryable: false }
  } else if (wait) {
    attention = {
      kind: 'hitl',
      title: wait.only ? 'Waiting on you' : 'Needs you',
      detail: wait.only
        ? `The run never starts a HITL ticket itself: nothing else in this ${plan ? 'step' : 'phase'} can move, so it stands still until ${wait.tickets.length === 1 ? 'it is' : 'they are'} done.`
        : 'The run never starts a HITL ticket itself. The others are still running; it moves on once these are done too.',
      since: auto.phaseStartedAt,
      blocking: wait.only,
      retryable: false,
    }
  }

  const track: RunTrackStep[] = auto.phase === 'reporting'
    ? [{ label: RUN_PHASE_LABEL.reporting, state: 'current' }]
    : plan
      ? plan.steps.map((s, i) => ({ label: PLAN_STEP_LABELS[s.kind], state: i < auto.cursor ? 'done' : i === auto.cursor ? 'current' : 'todo' }))
      : phaseTrack(auto.final ? FINAL_REVIEW_PHASES : AUTO_PHASES, auto.phase)

  // ── A research run: one phase over a frozen set, and nothing after it ──
  if (auto.queue === 'research') {
    // Counted the way the strip counts it (researchRunView) — blockers read
    // among the project's own tickets, which is all this page holds.
    const view = researchRunView(auto, tickets.map((t) => ({ key: t.key, status: t.status, hitl: heldFromAgents(project.mode, t), frontier: isFrontier(t, tickets, project), createdAt: t.createdAt })))!
    const of = (keys: string[], state: RunTicket['state']) => keys.flatMap((k) => (byKey.get(k) ? [runTicket(byKey.get(k)!, state)] : []))
    const sessions = view.inFlight.flatMap((f) => (byKey.get(f.key) ? [runTicket(byKey.get(f.key)!, f.stopped ? 'stopped' : 'working', f.since, f.stoppedSince, f.nudgedAt, f.background)] : []))
    const flying = new Set(view.inFlight.map((f) => f.key))
    // In progress with no session of the run's: launched by hand, in its set or beside it.
    const byHandNow = open.filter((t) => t.status === 'in_progress' && !flying.has(t.key)).map(working)
    const summary = researchRunSummary(view, 'card')
    const still: RunAttention | null = view.standingStill.length && !auto.paused
      ? { kind: 'standing-still', title: 'Standing still', detail: researchStandingStillText(view), since: auto.phaseStartedAt, blocking: true, retryable: false }
      : null
    // A HITL ticket holds the run once nothing else can move, whatever else is still open behind it.
    const researchAttention = still ?? (attention?.kind === 'hitl' ? { ...attention, blocking: view.needsYou } : attention)
    return {
      project,
      kind: 'research',
      kindLabel: 'Research run',
      where: `${view.finished.length} of ${view.tickets.length} finished`,
      phase: null,
      phaseLabel: auto.stopRequested ? 'Stopping' : 'Researching',
      doing: auto.paused
        ? auto.paused.detail
        : auto.stopRequested
          ? `${summary} — no further ticket starts; the run ends once the sessions in flight finish.`
          : `${summary}. A ticket filed while it runs waits for the next run.`,
      since: auto.loopStartedAt,
      track: [],
      attention: researchAttention,
      needsYou: !!researchAttention?.blocking,
      inFlight: [...sessions, ...byHandNow],
      queued: of(view.queued, 'queued'),
      waiting: of(view.waiting, 'waiting'),
      prs: [],
      orchestratorsStopped: 0,
      stopRequested: auto.stopRequested,
      reviewKey: '',
      followUps: [],
    }
  }

  // ── A plan's Figure-out queue: one grilling at a time, the human answering ──
  if (auto.queue === 'figure-out') {
    const view = figureOutRunView(auto, tickets.map((t) => ({ key: t.key, status: t.status, frontier: isFrontier(t, tickets, project), paused: t.labels.includes('paused') })))!
    const of = (keys: string[], state: RunTicket['state']) => keys.flatMap((k) => (byKey.get(k) ? [runTicket(byKey.get(k)!, state)] : []))
    const current = view.current && byKey.get(view.current.key)
      ? [runTicket(byKey.get(view.current.key)!, view.current.asking ? 'stopped' : 'working', view.current.since, view.current.askingSince)]
      : []
    const inSet = new Set(view.current ? [view.current.key] : [])
    // In progress with no session of the run's: launched by hand, in its set or beside it.
    const byHandNow = open.filter((t) => t.status === 'in_progress' && !inSet.has(t.key)).map(working)
    const summary = figureOutRunSummary(view)
    const figureOutAttention: RunAttention | null = auto.paused
      ? attention
      : view.current?.asking
        ? {
            kind: 'asking',
            title: 'Grilling — waiting on you',
            detail: `${view.current.key}'s grilling is asking you a question in its herdr pane. The next Figure-out starts once it is done.`,
            since: view.current.askingSince,
            blocking: true,
            retryable: false,
          }
        : view.standingStill
          ? { kind: 'standing-still', title: 'Standing still', detail: figureOutStandingStillText(view), since: auto.phaseStartedAt, blocking: true, retryable: false }
          : attention?.kind === 'hitl'
            ? { ...attention, title: view.needsYou ? 'Waiting on you' : 'Needs you', detail: figureOutHeldText(view), blocking: view.needsYou }
            : null
    return {
      project,
      kind: 'figure-out',
      kindLabel: FIGURE_OUT_RUN_KIND,
      where: `${view.finished.length} of ${view.tickets.length} grilled`,
      phase: null,
      phaseLabel: auto.stopRequested ? 'Stopping' : view.current?.asking ? 'Asking you' : 'Grilling',
      doing: auto.paused
        ? auto.paused.detail
        : auto.stopRequested
          ? `${summary} — no further Figure-out starts; the run ends once the grilling in flight is finished.`
          : `${summary}. One grilling at a time, in key order.`,
      since: view.current?.asking ? view.current.askingSince : auto.phaseStartedAt,
      track: view.tickets.map((k) => ({ label: k, state: view.finished.includes(k) ? 'done' : k === view.current?.key ? 'current' : 'todo' })),
      attention: figureOutAttention,
      needsYou: !!figureOutAttention?.blocking,
      inFlight: [...current, ...byHandNow],
      queued: of(view.queued, 'queued'),
      waiting: of(view.held, 'waiting'),
      prs: [],
      orchestratorsStopped: 0,
      stopRequested: auto.stopRequested,
      reviewKey: '',
      followUps: [],
    }
  }

  // Only those with a session: a slot whose tickets all wait for the human has none yet.
  const orchestrators = auto.orchestrators.filter((o) => o.dispatchedAt).length
  const orchestratorsStopped = auto.orchestrators.filter((o) => o.watch.stoppedSince).length
  const sweep = auto.phase === 'merging' ? 'PR' : 'fix PR'
  const doing = (() => {
    if (auto.paused) return auto.paused.detail
    // Past the last step, a round over what the plan set aside: the sentence names it.
    if (aside?.state === 'running' && auto.phase === 'fixing') return aside.text
    switch (auto.phase) {
      case 'gate':
        return step?.note || 'Waiting for you to press Continue.'
      case 'implementing':
      case 'fixing':
      case 'arch-fixing': {
        const what = plural(pending.tickets.length, auto.phase === 'implementing' ? 'ticket' : 'finding')
        if (!inFlight.length && !queued.length && !waiting.length) return `Every one of its ${what} is finished — looking for the PRs to merge.`
        const parts = [`${inFlight.length} running`, queued.length ? `${queued.length} queued` : '', waiting.length ? `${waiting.length} waiting on you` : ''].filter(Boolean)
        return `${parts.join(', ')} of ${what}${orchestrators ? `, through ${plural(orchestrators, 'orchestrator')}` : ''}.`
      }
      case 'merging':
      case 'merging-fixes':
      case 'arch-merging':
        if (auto.gateSweep) return `Gate sweep: nothing to merge, the full gate on the tip${auto.mergeDispatchedAt ? ' is running' : ' is about to run'}.`
        return auto.mergeDispatchedAt
          ? `Merge sweep landing ${plural(auto.prs.length, sweep)}, then ${auto.mergeVerify === 'light' ? 'a light check of' : auto.mergeVerify === 'failed' ? 'the suites that failed on' : 'the full gate on'} the tip.`
          : `Starting the merge sweep for ${plural(auto.prs.length, sweep)}.`
      case 'reviewing':
      case 'arch-reviewing':
        if (auto.final) return auto.reviewKey ? 'The build is finished: reviewers are reading its whole branch against its base. What they find is fixed and merged, then the branch is pushed.' : 'The build is finished — starting its final review.'
        return auto.reviewKey ? 'Reviewers are reading the diff; what they agree on comes back as tickets.' : 'Starting the review.'
      case 'slice-reporting':
        return 'Writing the slice report the next step\'s sessions read first.'
      case 'reporting':
        return auto.reportedAt ? `Outcome report ${auto.reportDoc} is in — finishing up.` : 'Every ticket is finished — writing the project\'s outcome report.'
      default:
        return pastLastStep ? pastLastStepText(aside) : plan ? 'Between steps — starting the next one.' : 'Between loops — picking up the next frontier.'
    }
  })()

  // A plan's final review runs past its last step, the plan itself already in history: still the plan's run.
  const ofPlan = !!auto.plan || auto.final?.after === 'plan'
  return {
    project,
    kind: ofPlan ? 'plan' : 'loop',
    kindLabel: ofPlan ? 'Run plan' : 'jButton',
    where: auto.final ? 'Final review' : pastLastStep ? 'After the last step' : plan ? `Step ${auto.cursor + 1} of ${plan.steps.length}` : auto.plan ? '' : `Loop ${auto.loop}`,
    phase: auto.phase,
    // Past a plan's last step there is no step to be between: it waits for the answer, or works what it set aside.
    phaseLabel: pastLastStep && auto.phase === 'idle' ? (auto.paused?.reason === 'waiting-human' ? 'Waiting for the answer' : 'Finishing up') : aside?.state === 'running' && auto.phase === 'fixing' ? 'Set-aside work' : (RUN_PHASE_LABEL[auto.phase] ?? auto.phase),
    doing,
    since: auto.phaseStartedAt,
    track,
    attention,
    needsYou: !!attention?.blocking,
    inFlight,
    queued,
    waiting,
    prs: pending.prs.map((k) => prs.find((p) => p.key === k)).filter((p): p is LocalPr => !!p),
    orchestratorsStopped,
    stopRequested: auto.stopRequested,
    reviewKey: '',
    followUps: [],
    // While it waits past the last step the pause says it (attention); a round over it is what the card is doing.
    ...(aside && aside.state !== 'waiting' && aside.text !== doing ? { aside: aside.text } : {}),
  }
}

/** The plain loop's five phases — or the final review's six — with the one in progress marked (none while it is between loops). */
function phaseTrack(phases: typeof AUTO_PHASES, phase: AutoPhase): RunTrackStep[] {
  const at = phases.findIndex((p) => p.phase === phase)
  return phases.map((p, i) => ({ label: p.label, state: at < 0 ? 'todo' : i < at ? 'done' : i === at ? 'current' : 'todo' }))
}

/** The Running page's order: the ones standing still for the human first, then the manual order. */
export function sortRuns(runs: ProjectRun[]): ProjectRun[] {
  const order = new Map(sortByOrder(runs.map((r) => r.project)).map((p, i) => [p.id, i]))
  return [...runs].sort((a, b) => Number(b.needsYou) - Number(a.needsYou) || order.get(a.project.id)! - order.get(b.project.id)!)
}

/**
 * What it would take to start a project that isn't running:
 *   ready     — AFK tickets on the frontier: a loop could start on them now
 *   needs-you — the frontier is only HITL (or paused) tickets: your move first
 *   blocked   — open tickets, every one blocked
 *   idle      — open tickets nothing here can start (claimed, or the peer's)
 *   empty     — no open tickets (none at all, or all finished)
 */
export type ReadinessState = 'ready' | 'needs-you' | 'blocked' | 'idle' | 'empty'
export interface ProjectReadiness {
  state: ReadinessState
  /** AFK tickets on the frontier. */
  ready: number
  /** HITL or paused tickets on the frontier. */
  needsYou: number
  blocked: number
}

export function projectReadiness(project: Project, tickets: Ticket[], all: Ticket[]): ProjectReadiness {
  let ready = 0
  let needsYou = 0
  let blocked = 0
  let open = 0
  for (const t of tickets) {
    const bucket = bucketOf(t, all, project)
    if (bucket === 'done') continue
    open++
    if (bucket === 'blocked') blocked++
    else if (bucket === 'frontier') heldFromAgents(project.mode, t) ? needsYou++ : ready++
  }
  const state: ReadinessState = !open ? 'empty' : ready ? 'ready' : needsYou ? 'needs-you' : blocked ? 'blocked' : 'idle'
  return { state, ready, needsYou, blocked }
}

export function readinessText(r: ProjectReadiness): string {
  switch (r.state) {
    case 'ready': return `${r.ready} ready to run`
    case 'needs-you': return `${r.needsYou} need${r.needsYou === 1 ? 's' : ''} you first`
    case 'blocked': return `${r.blocked} blocked`
    case 'idle': return 'nothing to start'
    default: return ''
  }
}

/** How long since `iso`, to the minute: 'now' · '4m' · '2h 10m' · '19d' ('' when it isn't a date). */
export function elapsed(iso: string | null | undefined, now: number): string {
  if (!iso) return ''
  const ms = now - new Date(iso).getTime()
  if (!Number.isFinite(ms)) return ''
  if (ms < 60_000) return 'now'
  const m = Math.floor(ms / 60_000)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d`
}
