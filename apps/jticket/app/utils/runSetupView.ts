// What the Run setup tab draws (RunSetup.vue): the plan as a list of steps on
// the left and one step in full on the right. This file turns the plan, the
// run (`project.auto`) and the tickets into that — per step its state, what
// it is in a few words, its tickets with who runs each, what the plan's
// builder predicted and what it took; per plan how far it is and how much
// ticket work is left; and after the last step, the engine's final review of
// the finished build, which no step places.
//
// Pure: no Nuxt, no I/O — tests/runSetupView.test.ts. The tab owns the draft,
// the modals and every button; nothing here changes anything.
import { FINAL_REVIEW, FINAL_REVIEWERS, planHasFinalReview, resumeHasWork, resumePlanRun, type AutoLoop, type HumanWait, type PlanResumeStart, type PlanStepRecord, type SweepLevel, type TakenInRecord } from './autoLoop'
import { heldAtResume } from './asideRules'
import {
  MERGE_VERIFY_LABELS,
  mergeVerifyFloor,
  mergeVerifyFloorNote,
  mergeVerifyOf,
  planProblems,
  runnerLabel,
  runnerOf,
  soloTickets,
  stepGroupEntries,
  stepShape,
  stepShapeLabel,
  stepSoloSlots,
  type MergeVerify,
  type VerifyCeiling,
  type PlanDispatch,
  type PlanProblem,
  type PlanStep,
  type PlanStepKind,
  type PlanTicket,
  type RunPlan,
  type Runner,
  type TicketPrediction,
} from './runPlan'
import type { HoldTicket } from './hitlHold'
import { reviewRanges } from './runPlanGraph'
import type { AsideView } from './setAside'

// ── Where the run is in the plan ────────────────────────────────────────────

export interface PlanRunState {
  /** Auto mode is on and walking a plan. */
  planRunning: boolean
  /** Auto mode is on as the jButton's plain loop. */
  loopRunning: boolean
  /** A stopped run, matched against the plan as it is now (resumePlanRun); null when there is none. */
  resumeStart: PlanResumeStart | null
  /** Continue has something to do: a stopped run, and a step left after where it got to — or, past its last step, tickets it set aside. */
  canResume: boolean
  /** The run — walking, or stopped with something to continue — is past the plan's last step: what is left is the work it set aside. */
  pastLast: boolean
  /** The step in progress (running), the step it would continue at (stopped), else -1. */
  cursor: number
  /** How many leading steps are settled: the run has started them, or Continue would skip them. */
  frozen: number
}

export function planRunState(auto: AutoLoop | null | undefined, plan: RunPlan): PlanRunState {
  const planRunning = !!auto?.enabled && !!auto.plan
  const loopRunning = !!auto?.enabled && !auto.plan
  const resume = (!auto?.enabled && auto?.resume) || null
  const resumeStart = resume ? resumePlanRun(resume, plan) : null
  const n = plan.steps.length
  const canResume = !!resumeStart && resumeHasWork(resumeStart, plan)
  const cursor = planRunning ? auto!.cursor : canResume ? resumeStart!.cursor : -1
  const frozen = Math.min(n, planRunning ? auto!.cursor + (auto!.phase === 'idle' ? 0 : 1) : canResume ? resumeStart!.cursor : 0)
  return { planRunning, loopRunning, resumeStart, canResume, pastLast: (planRunning || canResume) && cursor >= n, cursor, frozen }
}

/**
 * What stops the plan from running as the tab's main button would run it, by
 * the rules the server checks it by (runPlanProblems): the steps the run is
 * past are settled, and with a stopped run to continue, the work it holds
 * blocks nothing (heldAtResume) — nor do the tickets its steps took in, which
 * the engine put there itself. `ruleTickets`: the project's tickets as the
 * HITL rule reads them (holdTickets).
 */
export function setupProblems(plan: RunPlan, run: Pick<PlanRunState, 'frozen' | 'canResume' | 'resumeStart'>, tickets: PlanTicket[], ruleTickets: readonly HoldTicket[]): PlanProblem[] {
  return planProblems(plan, tickets, { frozen: run.frozen, held: run.canResume ? [...heldAtResume(run.resumeStart!.aside, ruleTickets), ...Object.keys(run.resumeStart!.takenIn)] : [] })
}

/** What the run's steps took in (AutoLoop.takenIn) — the run walking the plan, or the stopped one Continue plan would pick up. */
export function runTakenIn(auto: AutoLoop | null | undefined, run: Pick<PlanRunState, 'planRunning' | 'canResume' | 'resumeStart'>): TakenInRecord {
  return run.planRunning ? auto!.takenIn : run.canResume ? run.resumeStart!.takenIn : {}
}

/** Every ticket a step of the run took in: the ones it still carries, and the ones its finished steps' records name — the tickets the tab needs beside the plan's own. */
export function takenInKeys(auto: AutoLoop | null | undefined, run: Pick<PlanRunState, 'planRunning' | 'canResume' | 'resumeStart'>): string[] {
  const log = run.planRunning ? auto!.planLog : run.canResume ? run.resumeStart!.planLog : []
  return [...new Set([...Object.keys(runTakenIn(auto, run)), ...log.flatMap((r) => r.takenIn ?? [])])]
}

/** The open work the run holds — walking the plan, or stopped with something to continue: a ticket it blocks waits behind it wherever the plan has it, so the graph draws no wrong order there. */
export function runHolds(auto: AutoLoop | null | undefined, run: Pick<PlanRunState, 'planRunning' | 'canResume' | 'resumeStart'>, ruleTickets: readonly HoldTicket[]): string[] {
  const aside = run.planRunning ? auto!.aside : run.canResume ? run.resumeStart!.aside : null
  // …and what a step took in: the engine runs and lands it before the ticket it blocks.
  return aside ? [...new Set([...heldAtResume(aside, ruleTickets), ...Object.keys(runTakenIn(auto, run))])] : []
}

// ── The view ────────────────────────────────────────────────────────────────

export type RunSetupStepState = 'done' | 'skipped' | 'running' | 'paused' | 'you' | 'next' | 'resume' | 'todo'
export type RunSetupTicketState = 'done' | 'running' | 'stalled' | 'queued' | 'you' | 'aside' | 'todo'

/** What the view needs to know about a ticket the plan names. */
export interface RunSetupTicketInput {
  key: string
  title: string
  status: 'todo' | 'in_progress' | 'done' | 'merged'
  /** HITL, or paused by hand: never dispatched. A HITL one holds the run only while AFK work is blocked by it (hitlHold.ts); a paused one holds its step. */
  hitl: boolean
  pickedUpAt: string | null
  completedAt: string | null
  /** Its open blockers, by key. */
  blockers: string[]
}

export interface RunSetupTicket {
  key: string
  title: string
  /** False for a key the plan names that no ticket has (deleted since). */
  known: boolean
  runner: Runner
  runnerText: string
  /** 0 = its own agent; n = orchestrator n's subagent. */
  group: number
  /** 1-based place in its own-agent queue, or in its orchestrator's list. */
  place: number
  /** An own agent past the step's free sessions: it starts when one frees. */
  waits: boolean
  hitl: boolean
  /** The plan does not name it: the engine took it into the step, because tickets of the step (`blocks`) waited behind it. */
  takenIn: boolean
  blocks: string[]
  state: RunSetupTicketState
  prediction: TicketPrediction | null
  /** Minutes: predicted; taken, once finished; running for, while its step runs. */
  est: number | null
  actual: number | null
  elapsed: number | null
  blockers: string[]
  problems: string[]
}

export interface RunSetupStep {
  index: number
  id: string
  kind: PlanStepKind
  step: PlanStep
  state: RunSetupStepState
  /** '' for a step the run hasn't reached. */
  stateLabel: string
  /** "Implement · 2 tickets", "Merge · light check", "Review · 2 reviewers", "Gate". */
  title: string
  /** One plain line under it. */
  line: string
  tickets: RunSetupTicket[]
  solo: RunSetupTicket[]
  groups: Array<{ n: number; runnerText: string; budget: number; tickets: RunSetupTicket[] }>
  /** Own agents that run at once. */
  soloSlots: number
  /** Sessions it holds at once: implement — agents + orchestrators; merge 1; review — its reviewers; gate 0. */
  sessions: number
  /** implement: predicted wall-clock minutes, when every ticket carries a prediction. */
  est: number | null
  /** Minutes it took (finished) or has been running. */
  took: number | null
  readsSlice: boolean
  sliceDoc: string
  merge: { level: MergeVerify; asked: MergeVerify; floorNote: string; why: string; tip: { scope: SweepLevel; status: 'green' | 'red' | 'skipped' } | null; lands: string[] } | null
  review: { reviewers: number; runnerText: string; archText: string; range: string; fromStep: number; reviewKey: string | null; archReviewKey: string | null; fixTickets: string[] } | null
  note: string
  record: PlanStepRecord | null
  problems: string[]
}

/**
 * The engine's own whole-branch review after the plan's last step — not a step
 * of the plan: a build that finishes (no AFK ticket left open) is reviewed
 * whole, architectural pass first, before its push. Null for a plan with no
 * implement step, which builds nothing to review.
 */
export interface RunSetupFinal {
  /** 'running' while the engine's final review of this plan's build is out. */
  state: 'running' | 'todo'
  /** '' until it runs. */
  stateLabel: string
  title: string
  line: string
  reviewers: number
  runnerText: string
  archText: string
}

/**
 * The work the run set aside behind a HITL ticket — not a step of the plan:
 * the run goes past it, and takes it up after the last step once the answer
 * is in (lastStretch). Null when nothing is set aside or held.
 */
export interface RunSetupAside {
  /** `steps` — the plan still has steps to go; `waiting` on the HITL tickets; `running` a round of it; `next`; `stopped` — a stopped run Continue plan would finish it for. */
  state: AsideView['state']
  stateLabel: string
  title: string
  /** The HITL tickets and what waits behind them, in words (AsideView.text). */
  line: string
  /** The set-aside tickets still open. */
  tickets: string[]
}

export interface RunSetupView {
  steps: RunSetupStep[]
  /** After the last step, before the final review: the work set aside behind a HITL ticket. */
  aside: RunSetupAside | null
  /** After the last step: the final review the engine runs. */
  final: RunSetupFinal | null
  /** As PlanRunState.cursor. */
  cursor: number
  totals: {
    tickets: number
    done: number
    /** Predicted wall-clock minutes of the implement steps — null unless every ticket is predicted. */
    est: number | null
    /** The same, over the tickets still open in steps the run hasn't finished. */
    estLeft: number | null
    unpredicted: number
  }
  /** One sentence: where the plan is. */
  status: string
}

export interface RunSetupInput {
  plan: RunPlan
  auto: AutoLoop | null | undefined
  /** Every ticket the plan can name. */
  tickets: RunSetupTicketInput[]
  problems: PlanProblem[]
  /** What the running phase is waiting on the human for (humanWait). */
  wait: HumanWait | null
  /** The run's dispatch, for a step without its own. */
  runDefault: PlanDispatch
  now: number
  /** The project's codebase's verifyCeiling — 'light' makes every merge light. Left out = 'full'. */
  ceiling?: VerifyCeiling
  /** The plan run's set-aside work — running, or stopped with Continue plan to finish it — as every page says it (asideView). Left out = none. */
  aside?: AsideView | null
}

/** A running step's state, by the phase the run is in. */
export const RUN_PHASE_WORDS: Record<string, string> = {
  implementing: 'implementing',
  'slice-reporting': 'writing the slice report',
  merging: 'merging',
  reviewing: 'reviewing',
  fixing: 'fixing findings',
  'merging-fixes': 'merging fixes',
  'arch-reviewing': 'architectural review',
  'arch-fixing': 'fixing architectural findings',
  'arch-merging': 'merging architectural fixes',
  gate: 'at the gate',
  idle: 'between steps',
}

/**
 * A set-aside ticket, as its line in the step says it. The HITL ticket is set
 * aside with the work it holds, but the run never runs it: it waits on the human for it.
 * `pausedOnly`: AFK work paused by hand since (`hitl` too, on this view) — Unpause is its way on.
 */
export function asideTicketText(t: Pick<RunSetupTicket, 'hitl'>, pausedOnly = false): string {
  if (t.hitl && pausedOnly) return 'set aside — paused by hand: once unpaused and free, it runs after the last step'
  return t.hitl
    ? 'set aside — yours to work: after its last step the run waits on it while AFK work is blocked by it'
    : 'set aside — runs after the last step, once what it waits behind is done'
}

/** The set-aside row's state, in a word or two. */
export const ASIDE_STATE_WORDS: Record<Exclude<AsideView['state'], 'stopped'>, string> = {
  steps: 'after the last step',
  waiting: 'waiting on you',
  running: 'taken up again',
  next: 'next',
}

const finished = (status: RunSetupTicketInput['status'] | undefined) => status === 'done' || status === 'merged'

/** Whole minutes from `a` to `b`, at least 1; null when either is missing or they are out of order. */
export function minutesBetween(a?: string | null, b?: string | null): number | null {
  if (!a || !b) return null
  const ms = new Date(b).getTime() - new Date(a).getTime()
  return Number.isFinite(ms) && ms >= 0 ? Math.max(1, Math.round(ms / 60_000)) : null
}

/** "45m", "1h 5m", "2h" — "—" for nothing. */
export function minutesText(n: number | null | undefined): string {
  if (n == null) return '—'
  const total = Math.round(n)
  if (total < 60) return `${total}m`
  const m = total % 60
  return m ? `${Math.floor(total / 60)}h ${m}m` : `${Math.floor(total / 60)}h`
}

/**
 * How long `durations` take worked in order by `lanes` sessions, each going to
 * the session that frees first — the way a step's queue starts its tickets.
 */
export function queueMinutes(durations: number[], lanes: number): number {
  const free = Array.from({ length: Math.max(1, lanes) }, () => 0)
  for (const d of durations) {
    let lane = 0
    for (let i = 1; i < free.length; i++) if (free[i]! < free[lane]!) lane = i
    free[lane] = free[lane]! + d
  }
  return Math.max(0, ...free)
}

/**
 * A step's predicted wall-clock minutes over `tickets` (all of them, or the
 * ones still open): own agents share the step's free sessions, each
 * orchestrator works its group `budget` at a time, and they all run side by
 * side. A HITL ticket is the human's and runs beside the rest. Null when a
 * ticket has no prediction.
 */
function wallMinutes(tickets: RunSetupTicket[], soloSlots: number, budget: number): number | null {
  if (tickets.some((t) => t.est == null)) return null
  const agents = tickets.filter((t) => t.group === 0 && !t.hitl)
  const groups = new Map<number, RunSetupTicket[]>()
  for (const t of tickets) if (t.group > 0) groups.set(t.group, [...(groups.get(t.group) ?? []), t])
  return Math.max(
    0,
    queueMinutes(agents.map((t) => t.est!), Math.max(1, soloSlots)),
    ...[...groups.values()].map((g) => queueMinutes(g.map((t) => t.est!), budget)),
    ...tickets.filter((t) => t.group === 0 && t.hitl).map((t) => t.est!),
  )
}

/** What the engine's final review is, in one line — the steps list says it under the row. */
export const FINAL_REVIEW_LINE =
  "run by the engine, not the plan: once the build is finished it reads the whole branch against its base — architectural pass first — and its agreed findings are fixed and merged before the push"

/** Per step: the tickets it took in, in the order the step lists them — what the Graph view draws beside the plan's own (layoutRunPlan). */
export function stepsTakenIn(view: Pick<RunSetupView, 'steps'>): string[][] {
  return view.steps.map((s) => s.tickets.filter((t) => t.takenIn).map((t) => t.key))
}

export function runSetupView(input: RunSetupInput): RunSetupView {
  const { plan, tickets, problems, wait, runDefault, now } = input
  const auto = input.auto ?? null
  const run = planRunState(auto, plan)
  const { planRunning, canResume, cursor, pastLast } = run
  const byKey = new Map(tickets.map((t) => [t.key, t]))
  // What the run takes up after its last step: its own record while it runs, the stopped run's for Continue plan.
  const setAside = planRunning || canResume ? (input.aside?.left ?? []) : []
  const you = planRunning ? (wait?.tickets ?? []) : []
  const ranges = reviewRanges(plan)
  const iso = new Date(now).toISOString()
  const recordOf = (i: number): PlanStepRecord | null => (planRunning ? auto!.planLog[i] : canResume ? run.resumeStart!.planLog[i] : undefined) ?? null
  // What the run's steps took in: each is drawn in the step that holds a ticket it was taken in for.
  const takenIn = runTakenIn(auto, run)
  const open: RunSetupTicket[][] = []

  const steps: RunSetupStep[] = plan.steps.map((step, i) => {
    const record = recordOf(i)
    const here = planRunning && i === auto!.cursor
    const active = here && auto!.phase !== 'idle'

    let state: RunSetupStepState = 'todo'
    if (planRunning || canResume) {
      if (i < cursor) state = record?.skipped ? 'skipped' : 'done'
      else if (i === cursor && canResume) state = 'resume'
      else if (active) state = auto!.paused ? 'paused' : you.length ? 'you' : 'running'
      // Held before its first dispatch until the slot holds the branch (TICK-1308).
      else if (here && auto!.paused?.reason === 'waiting-slot') state = 'paused'
      else if (here) state = 'next'
    }
    const stateLabel =
      state === 'done'
        ? 'done'
        : state === 'skipped'
          ? `skipped — ${record?.skipped}`
          : state === 'resume'
            ? 'continues here'
            : state === 'paused'
              ? auto!.paused?.reason === 'waiting-slot' ? 'waiting for the slot' : 'paused'
              : state === 'you'
                ? wait?.only
                  ? 'waiting on you'
                  : 'running · needs you'
                : state === 'running'
                  ? (RUN_PHASE_WORDS[auto!.phase] ?? 'running')
                  : state === 'next'
                    ? 'next'
                    : ''

    const shape = stepShape(step)
    // The tickets the engine took into this step run as their own agents, after the step's own in its queue.
    const took = step.kind === 'implement' ? [...new Set([...(record?.takenIn ?? []), ...Object.keys(takenIn).filter((k) => takenIn[k]!.some((b) => step.tickets.includes(b)))])].filter((k) => !step.tickets.includes(k)) : []
    const soloSlots = stepSoloSlots(shape.orchestrators, took.length > 0)
    const budget = (step.dispatch ?? runDefault).budget
    const ticketOf = (key: string, group: number, place: number, runner: Runner, taken = false): RunSetupTicket => {
      const ticket = byKey.get(key)
      const done = finished(ticket?.status)
      const hitl = !!ticket?.hitl
      const prediction = step.predictions[key] ?? null
      let tState: RunSetupTicketState = 'todo'
      if (done) tState = 'done'
      else if (here && you.includes(key)) tState = 'you'
      else if (active && auto!.phase === 'implementing') tState = auto!.watch[key]?.stoppedSince ? 'stalled' : auto!.dispatched[key] || ticket?.status === 'in_progress' ? 'running' : hitl ? 'todo' : 'queued'
      else if (ticket?.status === 'in_progress') tState = 'running'
      else if (setAside.includes(key)) tState = 'aside'
      return {
        key,
        title: ticket?.title ?? '(unknown ticket)',
        known: !!ticket,
        runner,
        runnerText: runnerLabel(runner),
        group,
        place,
        waits: group === 0 && place > soloSlots,
        hitl,
        takenIn: taken,
        blocks: taken ? (takenIn[key] ?? []).filter((k) => step.tickets.includes(k)) : [],
        state: tState,
        prediction,
        est: prediction?.minutes ?? null,
        actual: done ? minutesBetween(ticket?.pickedUpAt, ticket?.completedAt) : null,
        // Only a run in progress has a clock: a ticket a stopped run left in progress has been "running" for days.
        elapsed: active && (tState === 'running' || tState === 'stalled') ? minutesBetween(auto!.dispatched[key] || ticket?.pickedUpAt, iso) : null,
        blockers: ticket?.blockers ?? [],
        problems: problems.filter((p) => p.message.startsWith(`${key} `)).map((p) => p.message),
      }
    }
    const own = soloTickets(step).map((k, n) => ticketOf(k, 0, n + 1, runnerOf(step, k, runDefault)))
    const solo = [...own, ...took.map((k, n) => ticketOf(k, 0, own.length + n + 1, runnerOf(step, k, runDefault), true))]
    const groups = stepGroupEntries(step, runDefault).map((g, gi) => ({ n: gi + 1, runnerText: runnerLabel(g.runner), budget, tickets: g.tickets.map((k, n) => ticketOf(k, gi + 1, n + 1, g.runner)) }))
    const all = [...solo, ...groups.flatMap((g) => g.tickets)]
    open.push(state === 'done' || state === 'skipped' ? [] : all.filter((t) => t.state !== 'done'))

    const implement = step.kind === 'implement'
    const isReview = step.kind === 'review'
    const level = mergeVerifyOf(plan, i, input.ceiling)
    const range = ranges.find((r) => r.stepIndex === i)
    const prevMerge = plan.steps.slice(0, i).map((s) => s.kind).lastIndexOf('merge')
    const lands = step.kind === 'merge' ? plan.steps.slice(prevMerge + 1, i).flatMap((s) => (s.kind === 'implement' ? s.tickets : [])) : []
    const n = step.tickets.length
    const title = implement
      ? `Implement · ${n} ticket${n === 1 ? '' : 's'}${took.length ? ` + ${took.length} taken in` : ''}`
      : step.kind === 'merge'
        ? `Merge · ${MERGE_VERIFY_LABELS[level]}`
        : isReview
          ? `Review · ${step.reviewers} reviewers${step.review.arch ? ' + architectural pass' : ''}`
          : 'Gate'
    const line = implement
      ? stepShapeLabel(step, runDefault)
      : step.kind === 'merge'
        ? `lands ${lands.length ? lands.join(', ') : 'the open PRs'}`
        : isReview
          ? `reads ${range?.label ?? 'the changes so far'}; agreed findings are fixed and merged here`
          : `waits for Continue${step.note ? ` — ${step.note}` : ''}`

    return {
      index: i,
      id: step.id,
      kind: step.kind,
      step,
      state,
      stateLabel,
      title,
      line,
      tickets: all,
      solo,
      groups,
      soloSlots,
      sessions: implement ? shape.sessions : isReview ? step.reviewers : step.kind === 'merge' ? 1 : 0,
      est: implement && all.length ? wallMinutes(all, soloSlots, budget) : null,
      took: record?.startedAt ? minutesBetween(record.startedAt, record.endedAt || iso) : active ? minutesBetween(auto!.stepStartedAt, iso) : null,
      readsSlice: implement && plan.steps.slice(0, i).some((s) => s.kind === 'implement'),
      sliceDoc: record?.sliceDoc || (here ? auto!.lastSliceDoc : '') || '',
      merge: step.kind === 'merge' ? { level, asked: step.verify, floorNote: mergeVerifyFloorNote(mergeVerifyFloor(plan, i, input.ceiling)), why: step.verifyWhy, tip: record?.tip ?? null, lands } : null,
      review: isReview
        ? {
            reviewers: step.reviewers,
            runnerText: runnerLabel({ model: step.review.model, effort: step.review.effort }),
            archText: step.review.arch ? runnerLabel(step.review.arch) : '',
            range: range?.label ?? '',
            fromStep: range?.fromStep ?? -1,
            reviewKey: record?.reviewKey ?? (here ? auto!.reviewKey : null) ?? null,
            archReviewKey: record?.archReviewKey ?? (here ? auto!.archReviewKey : null) ?? null,
            fixTickets: record?.fixTickets ?? (here ? auto!.fixTickets : []),
          }
        : null,
      note: step.note,
      record,
      problems: problems.filter((p) => p.stepId === step.id).map((p) => p.message),
    }
  })

  // ── totals
  const implementSteps = steps.filter((s) => s.kind === 'implement' && s.tickets.length)
  const all = steps.flatMap((s) => s.tickets)
  const predicted = implementSteps.length > 0 && implementSteps.every((s) => s.est != null)
  const totals = {
    tickets: all.length,
    done: all.filter((t) => t.state === 'done').length,
    est: predicted ? implementSteps.reduce((a, s) => a + s.est!, 0) : null,
    estLeft: predicted ? steps.reduce((a, s, i) => a + (open[i]!.length ? (wallMinutes(open[i]!, s.soloSlots, (s.step.dispatch ?? runDefault).budget) ?? 0) : 0), 0) : null,
    unpredicted: all.filter((t) => t.est == null).length,
  }

  // ── the one sentence
  const n = steps.length
  const left = totals.estLeft ? ` · ≈${minutesText(totals.estLeft)} of ticket work left` : ''
  let status: string
  // ── the work set aside behind a HITL ticket: after the last step, before the final review
  let aside: RunSetupAside | null = null
  const a = (planRunning || canResume) && input.aside ? input.aside : null
  if (a) {
    const tix = a.left.length ? a.left : a.held
    const stateLabel = a.state === 'stopped' ? (pastLast ? 'continues here' : 'after the last step') : ASIDE_STATE_WORDS[a.state]
    aside = { state: a.state, stateLabel, title: `${a.left.length ? 'Set aside' : 'Behind a HITL ticket'} · ${tix.length} ticket${tix.length === 1 ? '' : 's'}`, line: a.text, tickets: tix }
  }

  if (planRunning && pastLast) {
    const label = aside && aside.state !== 'steps' ? aside.stateLabel : auto!.phase === 'idle' ? 'finishing up' : (RUN_PHASE_WORDS[auto!.phase] ?? 'running')
    status = `Running · after the last step · ${label}`
  } else if (planRunning) {
    const label = steps[cursor]?.stateLabel
    status = `Running · step ${cursor + 1} of ${n}${label ? ` · ${label}` : ''}${left}`
  } else if (canResume && pastLast) status = `Stopped · every step is done — Continue plan finishes what was set aside`
  else if (canResume) status = `Stopped · continues at step ${cursor + 1} of ${n}${left}`
  else if (!n) status = 'No plan yet'
  else {
    const work = totals.estLeft ? ` · ≈${minutesText(totals.estLeft)} of ticket work${totals.done ? ' left' : ''}` : totals.estLeft === 0 ? ' · nothing left to run' : ''
    status = `Draft · ${n} step${n === 1 ? '' : 's'} · ${totals.tickets} ticket${totals.tickets === 1 ? '' : 's'}${totals.done ? ` (${totals.done} done)` : ''}${work}`
  }

  // ── the engine's final review, after the last step
  const finalRunning = !!auto?.enabled && auto.final?.after === 'plan'
  const final: RunSetupFinal | null = planHasFinalReview(plan)
    ? {
        state: finalRunning ? 'running' : 'todo',
        stateLabel: finalRunning ? (RUN_PHASE_WORDS[auto!.phase] ?? 'running') : '',
        title: 'Final review · whole branch',
        line: FINAL_REVIEW_LINE,
        reviewers: FINAL_REVIEWERS,
        runnerText: runnerLabel({ model: FINAL_REVIEW.model, effort: FINAL_REVIEW.effort }),
        archText: runnerLabel(FINAL_REVIEW.arch),
      }
    : null
  if (finalRunning) status = `Running · final review${final?.stateLabel ? ` · ${final.stateLabel}` : ''}`

  return { steps, aside, final, cursor, totals, status }
}

