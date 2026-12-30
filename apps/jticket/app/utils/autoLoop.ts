// Auto mode — the loop the jButton turns on. Shared by the server (which
// drives it: server/utils/autoLoop.ts + plugins/autoLoop.ts) and the project
// page (which shows it). Pure: no Nuxt, no I/O — tests/autoLoop.test.ts.
//
// One loop:
//
//   implementing   the AFK frontier, snapshotted at loop start, each ticket
//                  in a session of its own (Opus 5.6 high) — at most
//                  STEP_SESSIONS_MAX at once, the rest queued in key order and
//                  started as sessions free; waits until all are finished.
//                  Finished with no PR in sight, it looks again twice, 20s
//                  apart, before deciding there is nothing to merge — an agent
//                  may still be opening one
//   merging        the merge sweep over those tickets' local PRs (Sonnet 5.6 high);
//                  waits for the sweep to report back (POST …/auto/merge-report),
//                  then moves on if every PR landed, or pauses if any didn't
//   reviewing      a 2-reviewer consensus review (Opus 5.6 high) over this
//                  loop's diff (baseSha...integration tip); its consensus
//                  session files the findings BOTH reviewers raised as
//                  tickets here
//   fixing         those tickets dispatched (Opus); waits until finished
//   merging-fixes  the merge sweep over the fix PRs
//
// then the next loop starts from 'idle' — unless a stop was requested, in which
// case auto mode turns itself off. A one-loop run (the board's "Run as loop")
// is auto mode started with `once`: the loop it starts asks to stop at its own
// end, and `only` narrows that loop to the tickets the human picked. Every step with nothing to do is skipped
// (no PRs → no merge; no new commits → no review; no agreed findings → no fix).
//
// When 'idle' finds no open ticket left, the project is finished — even on a
// loop asked to stop — and one last phase runs before auto mode turns off:
//
//   reporting      an outcome report session (Opus) writes what the project
//                  built and how it works (≤500 words) as the project's
//                  'outcome'-labelled doc, then reports back
//                  (POST …/auto/outcome-report); the Graphs page shows it
//
// An open HITL ticket holds a run only while an open AFK ticket is blocked by
// it, directly or through others (hitlHoldsRun, hitlHold.ts — the one rule).
// One that holds nothing is passed by: the loop, or a plan's step, ends with it
// still open. One that holds AFK work is waited on last: 'idle' starts every
// ticket that can start first, then pauses on the human (`waiting-human`, with
// its Launch button), and starts what waited behind it after the answer. Work
// filed so late that the answer came before the run's end, and that something
// else still blocks, is waited for there too (heldAtEnd). A run that came from
// a plan (`afterPlan`) waits there for held work alone: a ticket the plan left
// out — paused by hand, say — is passed by, as the plan passed it (holdsLoop).
//
// The final review: a build whose run is about to end with nothing left to do
// — the jButton or a run plan past its last step, with no open AFK ticket —
// is reviewed whole first (finalReviewDue). One review of the
// integration branch against its base (`world.base`: where the branch's own
// work starts, the slice base for a stacked build), the kind a run plan's
// review step runs with the architecture pass on (FINAL_REVIEW): arch-reviewing
// → arch-fixing → arch-merging → reviewing → fixing → merging-fixes, with
// `final` set for as long as it runs. Its AFK findings are fixed and merged; a
// HITL finding stays open and holds nothing. Then the run ends the way it was
// going to — the outcome report if no ticket was open, and the push — and what
// it reviewed is kept as `finalReview`. A one-loop run and a run asked to stop
// are not a finished build: they end without it. Nothing landed since the
// last one (`finalReview.tip`) → it is not run again.
//
// A PR review project runs the same loop over its findings (world.
// reviewProject): the fixes are local PRs merged into its mirror of the PR
// head, which nothing pushes. Its HITL tickets are findings left for the
// human to read, not work the loop waits for — so when no AFK ticket is left
// on the frontier auto mode turns off instead of pausing, and there is no
// outcome report (the project built nothing of its own).
//
// The watchdog (implementing / fixing): a ticket the loop dispatched must not
// hang unnoticed. Each tick reads its herdr agent. Stopped (idle, done,
// blocked) with the ticket still open for STALL_NUDGE_MS → the loop checks in
// with the session and leaves the choice to it: keep waiting for a gate or
// subagent that is still running, or close the ticket out. It asks again
// every STALL_NUDGE_MS the session stays stopped, and never closes a ticket
// whose session is still there — a session waiting on its own background run
// is not a stalled one, and while its transcript shows such a run it is not
// asked at all. Working, but with nothing written to its transcript for
// WORK_SILENT_MS → it hangs on a request, and is sent esc and "continue".
// Only a session gone for AGENT_GONE_MS (pane closed,
// claude exited) has its ticket closed by the loop (done, with a comment) and
// the rest filed as a carryover ticket, so nothing is lost and the loop moves
// on. Hand-dispatched tickets are never watched — only the loop's own. The
// phases that wait on one session instead
// (a merge sweep, a review, a slice or outcome report) have jobStep: the
// session seen dead for AGENT_GONE_MS with nothing reported → its pane is
// closed and it is dispatched again, once; dead a second time → the loop
// pauses ('phase-stalled'). Dead is gone, or — for the two short reports —
// stopped too: a stopped sweep or reviewer often waits on its own background
// run. Behind it stands phaseStall, on the clock alone: silent past
// JOB_STALL_MS / MERGE_STALL_MS / REVIEW_STALL_MS → the same pause. A merge,
// slice or outcome report that lands during that pause clears it and is applied as if it came on
// time; with none, Retry step runs the job again — a sweep even when every PR
// has landed, since the tip check is what it never reported (`resweep`).
//
// The tip check: tickets run only the checks their own change needs; the
// codebase's full gate runs on the merged integration tip, once a later merge
// won't cover it again (below), by the merge sweep's own session, which reports it with the merge report
// (`mergeReport.verify`). Green or skipped → on as before. Red → the sweep
// has filed a fix ticket per failure (TIP_RED_LABEL) and the run fixes them
// before it builds on the tip: a plain loop's own merge carries them into
// its review's fix phase (`tipTickets`); every other sweep goes back into
// its fix phase (fixing → merging-fixes, arch-fixing → arch-merging) and
// sweeps again. TIP_FIX_ROUNDS_MAX rounds a step or loop, then the run
// pauses ('tip-red') rather than chase a tip that won't go green.
//
// The tip's last merge report outlives its phase (`tipGate`), and the push
// that ends a run reads it: a tip whose last report is not green — red,
// skipped, or with no check — is not pushed (shipBlocker). The run still
// ends; the strip and the journal ('ship-refused') say why, and the Pull
// requests tab's roll-up PR button ships it anyway.
//
// How much the check runs is the sweep's level (sweepVerify): 'full' — the
// whole gate — for a review's last fix merge, and a plan's merge steps unless
// one says 'light' (lint, typecheck, the merged PRs' own tests;
// app/utils/runPlan.ts has the floor: the merge a review reads and the plan's
// last merge are light). Every merge a later full sweep covers again is light:
// an architectural pass's fix merge (the regular review follows), a fix round
// that leaves held same-file fixes for another, a plan's strays round, and
// the plain loop's own merge (its review follows). A merge of a red tip's fix
// tickets, in a run plan or a final review, runs 'failed' — only the suites
// that failed, plus the codebase's check — while a full sweep is still to
// come (fullSweepAhead). A light or failed
// sweep defers the gate: the PRs it lands are kept in `ungated` and handed to
// the next full sweep, which clears them. A plain loop that would end with
// PRs still owed the gate — its review filed nothing to merge — runs one gate
// sweep first (loopOwesGate). A review step that files no fix
// tickets after the plan's last merge, with PRs still owed the gate, runs one
// full sweep on the reviewed tip (`gateSweep`, owesGateSweep); so does a run
// that ends between steps (a stop, or past its last step) on a tip still
// owed the gate — once, from idle, without moving the cursor (`endSweep`) —
// so every tip a plan ships had one full sweep, and the push reads that
// (shipBlocker). The debt is the branch's: a run turned off before its full
// sweep leaves it to the next one, whatever the tip has moved to since
// (`tipGate.owed`). When the review is the plan's last step, its gate waits for
// the run's end (gateWaitsForRunEnd): the final review starts first and
// carries it, so its fix merge is the one full sweep — or, merging nothing, it
// runs the gate sweep at its own end (loopOwesGate). A red light check is
// fixed the same way as a red gate.
//
// Strays: a session may file work into the project as it goes — a follow-up
// "found while fixing TICK-n" — which no review filed and no frontier
// snapshot took. Such an AFK ticket, on the frontier, filed since the run
// started (`runStartedAt`) and held by none of its lists, is a stray
// (strayTickets). It is picked up as fixing work (pickUpStrays, `strays`) at
// the end of every fixing round, before a loop or the final review ends, and
// before a run plan ends — there in a strays round of its own (`strayRound`)
// that, like the end-of-run gate sweep, returns between steps with the cursor
// unmoved. So a run never ships with one still todo. One whose finished
// blocker still has a PR to land (blockersToLand) waits for it: the round
// lands that PR first (straysToLand), and the stray goes out in a later one.
//
// Set aside (run plans): a plan does not stand at the step whose work waits
// behind an open HITL ticket — it does everything else first and waits last.
// `aside` is the record: ticket → what it waited behind ([] for the HITL
// ticket itself): the HITL tickets, the tickets set aside before it, or the
// finished blockers whose PRs were still to land. A ticket is set aside
// (setAsideOf) when it is AFK, nobody is working it, and it waits behind an open HITL ticket by the one
// rule, chains included (holdersOf) — or behind a ticket of its step that is
// set aside (one set aside before that is free again, the answer in early, is
// taken into the step it blocks: below) —
// or behind a finished ticket whose PR has not landed (blockersToLand): its
// branch would be cut from a tip without that code.
// An implement step whose open tickets are all such ends there (nextPlanStep
// with `aside`; one ticket that can still start, is in work, is paused, or also
// waits behind a ticket out of the run's reach (blockerKind, hitlHold.ts: paused,
// another project's, the other side of a share's) holds the step); a step with nothing
// left to start is skipped with a reason naming the HITL ticket; and between
// steps, held work no step still to come holds — a ticket the plan left out,
// one filed before the run, one whose HITL ticket was answered inside the step it
// was filed in and that something else still blocks (answeredHolders) — is recorded too (heldWork, 'setAside'), so it is
// never a stray; so is held work whose own step comes too late for a ticket it
// blocks: an early answer lets it run in that step, and the ticket it blocks
// waits for it to land. Merges, reviews and the operator's gates go on over
// what landed. Past the last step (lastStretch): an answered HITL ticket's own PR,
// and a taken-up ticket's, land first; set-aside tickets on the frontier go
// out in a round of their own (takeUp: 'fixing' with `strayRound`, back
// between steps with the cursor unmoved, `takenUp` naming them) — a round per
// layer of a chain, each merged before the next starts; with none ready and a
// HITL ticket still holding AFK work, the run pauses 'waiting-human' with its
// Launch button. Set-aside work still open is never left behind: once its
// answer is in, a blocker in progress or claimed is waited for, and one the
// run can't start — paused by hand, another project's — is named in the same
// pause (otherHolds). Then the build ends as ever: the final review, one green
// full sweep of the tip, the push. A run asked to stop neither waits nor
// takes work up: it turns off, and its resume point keeps `aside`, so
// Continue plan finishes it (planResumePoint past the last step).
//
// Taken in (run plans; DOC-415 Decision 6, DOC-419 Decision 3): a step's
// ticket that waits behind an open ticket outside the step never waits in
// silence (outsideBlockers). Either the blocker is an open AFK ticket of the
// project the run can start — the whole chain behind it too: the step takes
// each in ('takeIn': it joins `tickets`, and `takenIn` records ticket → the
// step's tickets it was taken in for; the plan copy is not rewritten, so
// Continue plan still matches its steps), runs it as its own agent, and, once
// it is finished with a PR open and nothing else of the step is in work or
// able to start, lands that PR inside the step ('landTakenIn': phase
// 'merging' with `landing`, a light sweep whose PRs go into `ungated`, the
// step's idle orchestrators closed for it; then 'resumeStep', back to
// 'implementing' in the same step, or past it when nothing of it is left: landedStep) before the blocked ticket starts — a chain
// one PR at a time, and a finished blocker's open PR that a taken-in ticket
// waits for too (landsInStep). Or the run can't start it — outside the step
// and paused by hand, another project's, not this side's: once nothing of the
// step can move (and it is not waiting on you for a HITL ticket of its own)
// the run pauses 'blocked-outside', naming the blocker and what it blocks,
// and Retry step goes on once it is finished, or unpaused. A chain that reaches an open HITL
// ticket of the project is neither: its tickets are set aside, above.
// A step's HITL ticket gets the first result only (TICK-2150): the AFK tickets
// it waits behind that the run can bring to their end (runsToItsEnd) are taken
// in, run and landed — also by a step with nothing else left, which is entered
// for them — and the step then goes past it, or sets it aside when AFK work
// waits behind it, as ever. It never pauses the run: what a HITL ticket waits
// behind that the run can't start is the operator's to see on it, and a ticket
// taken in for it alone that gains such a blocker is let go (letGo). Nobody is
// asked for the HITL ticket before that code has landed (askedFor).
// `takenIn` is kept for the whole run and in the resume point: the validator
// accepts those blockers at Continue plan (runPlanProblems), and only there.
//
// Orchestration: how implementing / fixing hand their tickets to herdr.
// 'sessions' (the default) is the above — one session per ticket,
// STEP_SESSIONS_MAX at once. 'orchestrated' trades wall clock for load: Fable orchestrator
// sessions (/jorchestrate) — one, or `orchestrators` side by side, the phase's
// AFK tickets shared out between them round-robin (`splitShares`) — work
// their tickets through subagents inside their own claude process, deciding
// themselves which to run side by side and which one after another. The
// server holds the cap: a ticket runs only once its orchestrator claims it
// (POST …/auto/claim), and a claim past `budget` tickets in flight FOR THAT
// ORCHESTRATOR is refused. Each subagent's work is spec-checked by the
// orchestrator before the ticket is marked done; the loop's review at the end
// stays as it is. The watchdog then watches each orchestrator instead of
// each ticket: stopped with its tickets open → checked in with, the same way,
// every STALL_NUDGE_MS; gone → replaced by a fresh one with the same share
// (its in-flight tickets are un-claimed and put back to todo so the next one
// picks them up from their branches), at most ORCHESTRATOR_MAX_RUNS times a
// phase before the loop pauses.
//
// The run's setting (mode, model, budget) is what the jButton or Start plan
// picked; a run plan's implement step may carry its own (`dispatch`), and
// `effectiveOrchestration` is what every reader asks — never the field.
//
// Run plans (app/utils/runPlan.ts): auto mode with a script. Started with
// `plan`, the run copies the project's Run setup plan into `plan` and walks it
// step by step instead of looping — `cursor` is the step in progress. Each step
// is one of the phases above with the human's parameters: implement is
// 'implementing' over the step's tickets (HITL ones are never dispatched, and
// AFK ones behind them are set aside, above; one not on the frontier yet
// waits) under the step's concurrency rule — the step's ticket list is a queue, and own-agent tickets go out in
// that order only while fewer than `stepSoloSlots` of them are running
// (`soloQueue`); the plain loop holds its implementing phase to the same
// STEP_SESSIONS_MAX and its fixing phase to FIX_SESSIONS_MAX — merge is 'merging' over the
// plan's open PRs, review is 'reviewing' from the step's checkpoint and always
// runs on through 'fixing' and 'merging-fixes', and gate is 'gate' until the
// human presses Continue. Where the loop would move to its next phase, a plan
// moves to its next step, recording the integration tip as that step's
// checkpoint (reviews name a checkpoint as their base). A step with nothing to
// do is skipped. After the last step the plan is done: the outcome report runs
// if no open ticket is left, and auto mode turns off. A plan run that ends
// early (Unlock & stop, Stop after this step) leaves `resume` — where it got
// to — so Continue plan picks the saved plan up from that step with the same
// checkpoints, instead of starting from the top (resumePlanRun).
//
// Queue runs: auto mode with `queue` set — one 'implementing' phase over a
// frozen set, and nothing after it. What differs by kind is one table,
// QUEUE_POLICY (sessions at once, branchless, ships, check-ins, what a gone
// session leaves, who owns the AFK tickets, what it waits on the human for,
// its step); the server's hand-off text and runner pins are QUEUE_SESSIONS in
// server/utils/autoLoop.ts. Two kinds:
//
// Research runs (a research project's Run research button — app/utils/
// researchRun.ts): `queue: 'research'`, on the same tick, queue and
// watchdog. It is one 'implementing' phase and nothing else: the run starts
// already in it, over every ticket open at that moment (`tickets`, frozen —
// one filed later is never this run's), each on the /jresearch hand-off, at
// most STEP_SESSIONS_MAX sessions at once and the rest queued in key order
// (`soloQueue`). A stopped session is checked in with and a gone one's ticket
// closed, as above. When every one of its tickets is finished the run is
// over: no merge, no review, no outcome report, no push (`researchStep`). A
// stop asked for starts no further ticket and ends the run once the sessions
// in flight have finished.
//
// Figure-out queues (a plan project's Grill Figure-outs button — app/utils/
// figureOutRun.ts): `queue: 'figure-out'`, on the same tick and
// watchdog. Like a research run it is one 'implementing' phase over a frozen
// set — the plan's Figure-out tickets open when it started, in key order — and
// nothing follows it. Unlike one, its tickets are the human's: each is a
// grilling on the plan's /jplan hand-off, so they go out ONE at a time, and a
// session seen stopped is asking the human, never checked in with. A session
// gone with its ticket open leaves the ticket open for the human — held, like
// a research ticket at the findings gate — and the queue moves on
// (`figureOutStep`).
//
// Cleanup: after every step that ends a phase, the loop closes the herdr
// panes it's finished with (panesToClean) so they don't stack up.
//
// The state lives on the project (project.auto in jticket.json), so the loop
// survives a restart and every change reaches the page over /api/stream.

import type { ProjectMode } from '../composables/useTracker'
import { behindHolders, blockerKind, hitlHoldsRun, holdersNow, holdersOf, holdTickets, isOutOfReach, otherHolds, type HeldBy, type HoldTicket, type OutOfReach } from './hitlHold'
import { normalizeFindingPath } from './reviewFindings'
import { coerceSlotGate, type SlotGateState } from './slotGate'
import {
  ARCH_DEFAULT,
  DEFAULT_DISPATCH,
  GROUP_MIN,
  PLAN_BUDGET_MAX,
  PLAN_ORCHESTRATORS_MAX,
  PLAN_REVIEWERS_DEFAULT,
  MERGE_VERIFY_LABELS,
  REVIEW_DEFAULT,
  STEP_SESSIONS_MAX,
  coerceDispatch,
  coerceMergeVerify,
  coerceRunPlan,
  groupRunnerOf,
  groupShares,
  liveGroups,
  mergeBetween,
  mergeVerifyOf,
  reviewBaseSha,
  VERIFY_CEILING_DEFAULT,
  runnerOf,
  stepGroups,
  stepSoloSlots,
  ticketSteps,
  type DispatchMode,
  type MergeVerify,
  type PlanDispatch,
  type VerifyCeiling,
  type PlanModel,
  type PlanStep,
  type PlanStepKind,
  type ReviewSetting,
  type RunPlan,
  type Runner,
} from './runPlan'

export type AutoPhase =
  | 'idle'
  | 'implementing'
  | 'merging'
  | 'reviewing'
  | 'fixing'
  | 'merging-fixes'
  | 'gate'
  | 'reporting'
  /** A run plan's review step with an architectural pass: its review, fixes and merge come before the consensus review. */
  | 'arch-reviewing'
  | 'arch-fixing'
  | 'arch-merging'
  /** A run plan between steps: the slice report the next implement step reads. */
  | 'slice-reporting'

/** The label that marks a slice report among a project's docs. */
export const SLICE_LABEL = 'slice'
/** A slice report's cap — facts only, for the next session to read first. */
export const SLICE_WORD_LIMIT = 300

export const AUTO_PHASES: ReadonlyArray<{ phase: Exclude<AutoPhase, 'idle'>; label: string }> = [
  { phase: 'implementing', label: 'Implement' },
  { phase: 'merging', label: 'Merge' },
  { phase: 'reviewing', label: 'Review' },
  { phase: 'fixing', label: 'Fix' },
  { phase: 'merging-fixes', label: 'Merge fixes' },
]

/** The once-per-project last phase — shown in place of the loop stepper while it runs. */
export const REPORT_PHASE = { phase: 'reporting', label: 'Outcome report' } as const

/**
 * The final review's reviewers: a run plan's review step as it comes, with
 * the architectural & technical reviewer on.
 */
export const FINAL_REVIEW: ReviewSetting & { arch: Runner } = { ...REVIEW_DEFAULT, arch: { ...ARCH_DEFAULT } }
export const FINAL_REVIEWERS = PLAN_REVIEWERS_DEFAULT

/** A run plan the engine closes with its final review once it finishes: one that implements anything. The Run setup tab draws it after the last step. */
export const planHasFinalReview = (plan: { steps: ReadonlyArray<{ kind: string }> }): boolean => plan.steps.some((s) => s.kind === 'implement')

/** The final review's phases, in order — the stepper shown while `final` is set. */
export const FINAL_REVIEW_PHASES: ReadonlyArray<{ phase: Exclude<AutoPhase, 'idle'>; label: string }> = [
  { phase: 'arch-reviewing', label: 'Architecture review' },
  { phase: 'arch-fixing', label: 'Fix' },
  { phase: 'arch-merging', label: 'Merge' },
  { phase: 'reviewing', label: 'Review' },
  { phase: 'fixing', label: 'Fix' },
  { phase: 'merging-fixes', label: 'Merge fixes' },
]

/** The label that marks a project's outcome report among its docs. */
export const OUTCOME_LABEL = 'outcome'

/** Upper bound on the outcome report's length — the report prompt holds the session to it. */
export const OUTCOME_WORD_LIMIT = 500

export type AutoPauseReason =
  /** Nothing AFK on the frontier, but open work remains (HITL or blocked) — clears itself. */
  | 'waiting-human'
  /** A herdr dispatch failed — Retry step. */
  | 'dispatch-failed'
  /** jReview couldn't start the review, or lost it — Retry step. */
  | 'review-failed'
  /** The merge sweep reported back with PRs still unmerged — Retry step sweeps them again. */
  | 'merge-incomplete'
  /** The project lost its repo or integration branch. */
  | 'no-branch'
  /** ORCHESTRATOR_MAX_RUNS orchestrators in a row went away with tickets open — Retry step starts a fresh one. */
  | 'orchestrator-failed'
  /** A merge sweep, review, slice or outcome report went silent past its stall limit (phaseStall), or its session died twice (jobStep) — its report or verdict landing late clears it; Retry step runs the job again. */
  | 'phase-stalled'
  /** The merge sweep found the integration tip red and the run's fix rounds are spent (or it filed no fix ticket) — Retry step carries on from the tip as it is. */
  | 'tip-red'
  /** The run hasn't started: the slot its slot variable names doesn't hold the integration branch yet (app/utils/slotGate.ts) — clears itself once the connect session records the link. */
  | 'waiting-slot'
  /** A run plan's step can start nothing: one of its tickets waits behind a ticket the run can't start — paused by hand, another project's, or the other side of a share's (outsideBlockers). The pause names both — Retry step goes on once that ticket is finished. */
  | 'blocked-outside'

/** A pause the engine clears by itself — no Retry step: the human's tickets, or the slot being connected. */
export const pauseClearsItself = (reason: AutoPauseReason | string): boolean => reason === 'waiting-human' || reason === 'waiting-slot'

/** Is the run paused on something that needs the operator? A wait for a slot does only once it is stuck: until then it ends by itself. */
export const pauseNeedsYou = (auto: Pick<AutoLoop, 'paused' | 'slotGate'>): boolean => !!auto.paused && (auto.paused.reason !== 'waiting-slot' || !!auto.slotGate?.stuck)

/** A pause's title, on the strip and on Running. */
export function pauseTitle(reason: AutoPauseReason | string): string {
  return reason === 'waiting-human' ? 'Waiting on you' : reason === 'waiting-slot' ? 'Waiting for the slot' : 'Paused'
}

/** How much of a pause's detail is kept. */
export const PAUSE_DETAIL_MAX = 500

export interface AutoPause {
  reason: AutoPauseReason
  detail: string
  at: string
}

/** How implementing / fixing hand tickets to herdr — see the header. */
export type AutoMode = DispatchMode

/**
 * The run's dispatch setting — a PlanDispatch by another name (the jButton
 * predates run plans): mode, the model and effort the sessions (or,
 * orchestrated, the subagents — the orchestrator itself is always Fable 5.2)
 * run on, the per-orchestrator budget, and how many orchestrators.
 */
export type AutoOrchestration = PlanDispatch

export const ORCHESTRATION_BUDGET_MAX = PLAN_BUDGET_MAX
export const DEFAULT_ORCHESTRATION: AutoOrchestration = { ...DEFAULT_DISPATCH }

/** What the orchestration readers below take: the run's setting and where the loop is — and, when known, the phase's tickets. */
type OrchestrationView = Pick<AutoLoop, 'orchestration' | 'plan' | 'cursor' | 'phase'> & Partial<Pick<AutoLoop, 'tickets' | 'fixTickets'>>

/**
 * The run plan's implement step being implemented, if that's where the loop
 * is — with its groups as they stand for this run of the step: once the
 * phase's tickets are known (`tickets`, fixed when the step was entered), a
 * group is cut down to the ones still to run, and a group left with fewer
 * than GROUP_MIN of them is dissolved into own-agent tickets (liveGroups) —
 * an orchestrator with nothing to run side by side costs more than the work.
 */
function implementStep(state: Pick<AutoLoop, 'plan' | 'cursor' | 'phase'> & Partial<Pick<AutoLoop, 'tickets'>>): PlanStep | null {
  const step = state.plan?.steps[state.cursor]
  if (state.phase !== 'implementing' || step?.kind !== 'implement') return null
  return state.tickets?.length ? { ...step, groups: liveGroups(step.groups, state.tickets) } : step
}

/**
 * How the phase in progress dispatches: a run plan's implement step while
 * it's being implemented — its own dispatch (model, effort, budget) or the
 * run's, with the mode following its groups: any orchestrated ticket →
 * orchestrated, as many orchestrators as groups with a ticket; none → every
 * ticket its own agent. Else the run's setting. The one place the choice is
 * made — the engine, the server and the strip all read this, never
 * `orchestration` itself.
 */
export function effectiveOrchestration(state: OrchestrationView): AutoOrchestration {
  const step = implementStep(state)
  if (!step) return plainOrchestration(state)
  const base = step.dispatch ?? state.orchestration
  const grouped = Math.min(PLAN_ORCHESTRATORS_MAX, stepGroups(step).length)
  return { ...base, mode: grouped ? 'orchestrated' : 'sessions', orchestrators: Math.max(1, grouped) }
}

/**
 * The plain loop's setting, held to the same rule as a plan step's groups:
 * an orchestrated phase with fewer than GROUP_MIN tickets runs them as their
 * own agents, and never more orchestrators than GROUP_MIN-ticket shares.
 * Only a phase with tickets is judged — between phases the setting stands.
 */
function plainOrchestration(state: OrchestrationView): AutoOrchestration {
  const o = state.orchestration
  if (o.mode !== 'orchestrated') return o
  const n = state.phase === 'implementing' ? (state.tickets?.length ?? 0) : state.phase === 'fixing' || state.phase === 'arch-fixing' ? (state.fixTickets?.length ?? 0) : 0
  if (!n) return o
  if (n < GROUP_MIN) return { ...o, mode: 'sessions', orchestrators: 1 }
  return { ...o, orchestrators: Math.max(1, Math.min(o.orchestrators, Math.floor(n / GROUP_MIN))) }
}

/**
 * Of the phase's `keys`, the ones an orchestrator runs: a plan step's grouped
 * tickets; otherwise every key when the run is orchestrated, none when not.
 * The rest run as their own agent.
 */
export function orchestratedKeys(state: OrchestrationView, keys: string[]): string[] {
  const step = implementStep(state)
  if (step) return keys.filter((k) => step.groups.some((g) => g.includes(k)))
  return effectiveOrchestration(state).mode === 'orchestrated' ? keys : []
}

/** What a solo ticket's session runs as — its own runner on the plan step, else the phase's model and effort. */
export function runnerFor(state: OrchestrationView, key: string): Runner {
  const step = implementStep(state)
  const eff = effectiveOrchestration(state)
  if (step) return runnerOf(step, key, eff)
  // Past the plan's last step, a ticket set aside from its step and taken up again runs as that step said.
  const past = !!state.plan && state.cursor >= state.plan.steps.length && state.phase === 'fixing'
  const home = past ? state.plan!.steps.find((s) => s.kind === 'implement' && s.tickets.includes(key)) : undefined
  if (home) return home.groups.some((g) => g.includes(key)) ? groupRunnerOf(home, key, eff) : runnerOf(home, key, eff)
  return { model: eff.model, effort: eff.effort }
}

/**
 * What orchestrator slot `index` runs its subagents as: on a plan step, its
 * group's own runner (a slot's share is one group, so any of its tickets
 * names the group), else the phase's model and effort.
 */
export function slotRunner(state: OrchestrationView & Pick<AutoLoop, 'orchestrators'>, index: number): Runner {
  const step = implementStep(state)
  const eff = effectiveOrchestration(state)
  const key = state.orchestrators[index]?.tickets[0]
  return step && key ? groupRunnerOf(step, key, eff) : { model: eff.model, effort: eff.effort }
}

/**
 * How a fresh orchestrated phase shares its orchestrated tickets out: the way
 * the human grouped the step's tickets in Run setup, else round-robin over
 * the setting's count (the plain loop).
 */
export function phaseShares(state: AutoLoop, pending: string[]): string[][] {
  const step = implementStep(state)
  if (step && step.groups.some((g) => g.length)) return groupShares(step.groups, pending)
  return splitShares(pending, effectiveOrchestration(state).orchestrators)
}

/** One of the phase's orchestrator sessions (orchestrated mode) — its slot survives a replacement. */
export interface AutoOrchestrator {
  /** Its share of the phase's tickets — fixed when the phase's orchestrators are first dispatched. */
  tickets: string[]
  /** When it was handed to herdr ('' = not yet, or replaced). Claimed before the dispatch. */
  dispatchedAt: string
  /** Its herdr agent name ('' until the dispatch returns). */
  agent: string
  paneId: string
  /** Orchestrators this phase has started — a replacement counts. */
  runs: number
  watch: AutoWatch
}

/** A phase that has started this many orchestrators, all of which stopped short, pauses. */
export const ORCHESTRATOR_MAX_RUNS = 3

/** What one step of a run plan did — kept on the run while it goes, then in its history record. */
export interface PlanStepRecord {
  stepId: string
  kind: PlanStepKind
  tickets: string[]
  /** A review step's findings, and a red tip's fix tickets — never a stray. */
  fixTickets: string[]
  /** The run's strays fixed within this step (strayTickets). Left out = none. */
  strays?: string[]
  prs: string[]
  reviewKey: string | null
  forced?: string[]
  /** An implement step's tickets the run set aside as it ended or skipped it — each waits behind an open HITL ticket, or for a finished blocker's PR to land (setAsideOf). Left out = none. */
  aside?: string[]
  /** An implement step's tickets the engine took in: open AFK tickets outside the step that its own tickets waited behind (outsideBlockers). Named in `tickets` too. Left out = none. */
  takenIn?: string[]
  /** How an implement step that ran dispatched its tickets. */
  dispatch?: PlanDispatch
  /** The slice report an implement step's sessions read first (DOC-n), when there was one. */
  sliceDoc?: string
  /** A review step's architectural pass, when it had one. */
  archReviewKey?: string | null
  /** A merge step's tip check: what its last sweep ran and how it went. */
  tip?: { scope: SweepLevel; status: TipVerify['status'] }
  /** Why it was skipped ('' = it ran). */
  skipped: string
  startedAt: string
  endedAt: string
}

/**
 * A plan run that ended early (stopped, turned off), as far as it got: the
 * plan it walked, the step it was in or about to start, and what Continue
 * plan carries over — the finished steps' records, the checkpoints (so a
 * later review still reads from the right sha) and the latest slice report.
 */
export interface PlanResume {
  plan: RunPlan
  cursor: number
  planLog: PlanStepRecord[]
  checkpoints: Record<string, string>
  lastSliceDoc: string
  /** The PRs light merges had landed with no full gate yet when it stopped. */
  ungated: string[]
  /** The tickets it had set aside (`AutoLoop.aside`): still the continued run's to finish. */
  aside: AsideRecord
  /** The tickets its steps had taken in (`AutoLoop.takenIn`): the continued run still lands them first, and the plan's check takes them as blockers no step has to hold. Left out (a run stored before) = none. */
  takenIn?: TakenInRecord
  stoppedAt: string
}

export interface AutoLoopRecord {
  loop: number
  tickets: string[]
  /** What a review (or a red tip) filed and the loop fixed — never a stray. */
  fixTickets: string[]
  /** The run's strays it fixed in this loop (strayTickets) — a session's follow-ups, not findings. Left out = none. */
  strays?: string[]
  /** Tickets the watchdog had to close itself. */
  forced?: string[]
  /** Set when the loop ran orchestrated. */
  orchestrated?: boolean
  /** Set when this was a run plan, not a loop: what each of its steps did. */
  plan?: PlanStepRecord[]
  /** A run plan: the tickets it took up again after its last step — set-aside work, and an answered ticket whose PR it landed first. A loop or a final review: the finished tickets whose PRs it landed for a stray (pickUpStrays). Left out = none. (What each step set aside is on its own record, `plan[].aside`.) */
  takenUp?: string[]
  /** A run plan: the tickets its steps took in (`AutoLoop.takenIn`). Left out = none. */
  takenIn?: string[]
  /** Set when this was a queue run — Run research, or a plan's Grill Figure-outs: `tickets` is the set it was started over. */
  queue?: QueueKind
  /** A research run: when the operator dismissed the tickets filed during it (researchFollowUps). */
  followUpsSeenAt?: string
  /** Set when this was a finished build's final review, not a loop: `fixTickets` are its findings, `reviewKey` its consensus review. */
  final?: boolean
  /** A final review's architectural pass. */
  archReviewKey?: string | null
  reviewKey: string | null
  startedAt: string
  endedAt: string
}

/** A finished build's final review, while it runs. */
export interface FinalReviewRun {
  /** The commit it reads from: where the integration branch's own work starts (the slice base for a stacked build). */
  base: string
  /** What the run was when its build finished — a plan with a ticket left open ends 'plan-finished', as it would have. */
  after: 'plan' | 'loop'
  /** No ticket was open when it started: the outcome report follows it. */
  report: boolean
  startedAt: string
}

/** The last final review that ran to its end — the whole build, reviewed. */
export interface FinalReviewRecord {
  base: string
  /** The integration tip when it ended, its fixes merged. Nothing landed since → the next run's end does not review again. */
  tip: string
  /** The commit its regular reviewers read — the review record's head ('' = not known; records before this field). */
  head: string
  /** The consensus review (null when the architectural pass left nothing to read). */
  reviewKey: string | null
  archReviewKey: string | null
  /** The findings it filed as fix tickets — both passes', and a red tip's. */
  fixTickets: string[]
  startedAt: string
  endedAt: string
}

export interface AutoLoop {
  enabled: boolean
  /** "Stop at the end of next loop" — the loop in progress finishes, then auto turns off. */
  stopRequested: boolean
  /** A one-loop run: the next loop to start turns this into stopRequested. */
  once: boolean
  /** Ticket keys the next loop is limited to ([] = the whole AFK frontier); cleared once it starts. */
  only: string[]
  /**
   * A queue run — one 'implementing' phase over `tickets`, frozen when it
   * started, and nothing after it — and which: 'research' (Run research on a
   * research project, researchStep) or 'figure-out' (a plan's Grill
   * Figure-outs, one grilling at a time, figureOutStep). null for every other
   * run. How the kinds differ is QUEUE_POLICY.
   */
  queue: QueueKind | null
  /** How implementing / fixing dispatch — kept from run to run, set when the jButton starts it. */
  orchestration: AutoOrchestration
  /** 1-based; the loop in progress (or about to start, while idle). */
  loop: number
  phase: AutoPhase
  phaseStartedAt: string
  loopStartedAt: string
  paused: AutoPause | null
  /** The integration branch tip when this loop started — the review's base. */
  baseSha: string
  /** The loop's implementation tickets (the AFK frontier at loop start). */
  tickets: string[]
  /** Tickets the consensus review filed. */
  fixTickets: string[]
  /** ticketKey → when this loop handed it to herdr. Claimed before the dispatch, so a restart never dispatches twice. */
  dispatched: Record<string, string>
  /** ticketKey → the herdr agent name its session runs under (the watchdog reads it). */
  agents: Record<string, string>
  /** ticketKey → the watchdog's view of a dispatched ticket's session. */
  watch: Record<string, AutoWatch>
  /** Tickets the watchdog closed itself this loop. */
  forced: string[]
  /**
   * A research run's tickets whose session was gone but whose findings don't
   * pass the sources check (findingsGate): the watchdog leaves them open for
   * the operator instead of closing them, and stops looking at them. A
   * Figure-out queue's tickets whose grilling session was gone with the
   * ticket open are held here the same way.
   */
  gated: string[]
  /** Orchestrated mode: the current phase's orchestrators, one slot each ([] until first dispatched). */
  orchestrators: AutoOrchestrator[]
  /** The PRs the current merge sweep is landing. */
  prs: string[]
  /** How many times this phase's tickets were all finished with no PR to merge — see NO_PR_RETRIES. */
  prChecks: number
  /** When the last of those looks happened ('' = none yet). */
  prCheckAt: string
  /** When the current sweep was handed to herdr ('' = not yet). Also its id, which its report echoes (`sweep`). */
  mergeDispatchedAt: string
  /**
   * The herdr agent and pane of the sweep last sent out in this phase ('' =
   * none, or not recorded). Kept through Retry step, so the re-sweep can see
   * whether the silent one it replaces is still running (replacedSweepAction).
   */
  mergeAgent: string
  mergePane: string
  /** What the sweep out was asked to check on the merged tip (sweepVerify, fixed when it was dispatched); '' = from before sweeps had a level. */
  mergeVerify: SweepLevel | ''
  /** When the sweep reported back that it's finished ('' = not yet) — the merge phase waits on it. */
  mergeReportedAt: string
  /** What the sweep said it couldn't land, and why — and how its tip check went. */
  mergeReport: AutoMergeReport | null
  /** A plain loop: the red-tip fix tickets its merge sweep filed, carried into the review's fix phase. */
  tipTickets: string[]
  /** How many times this step (or loop) has gone back to fix a red tip — see TIP_FIX_ROUNDS_MAX. */
  tipRounds: number
  /**
   * The fixing round in progress — and the merge that follows it — fixes a
   * red tip and nothing else: what lets that merge run only the suites that
   * failed (sweepVerify). Set by a tip round's enterFix; cleared by any other
   * round (held same-file fixes, a review's findings) and by strays joining
   * it, whose PRs are no tip fix. Unlike tipRounds, it says what this sweep
   * merges, not what the step went through before.
   */
  tipRound: boolean
  /**
   * Retry step after the sweep out went silent with no report: the sweep runs
   * again even when every PR has landed, for the tip check it never reported.
   * Cleared by the next report, or a new phase.
   */
  resweep: boolean
  /**
   * Run plan: a review step that filed no fix tickets after the plan's last
   * merge, with PRs still owed the full gate (owesGateSweep): a sweep with
   * nothing to merge goes out to run it on the reviewed tip. Cleared by the
   * next phase. Also the gate sweep's at a run's or a plain loop's end (endSweep).
   */
  gateSweep: boolean
  /**
   * Run plan: the run is ending between steps — a stop, or past its last
   * step — on a tip that owed the full gate, and its one gate sweep went out
   * from there. Every "next step" after it (the sweep, or a red tip's fixes)
   * goes back between steps without moving the cursor (`gateSwept`), where
   * the run ends; owesGateSweep is false from then on, so it never goes out
   * twice — even when its check could not run. Cleared within
   * a plan's run only when the stop is taken back (gateSwept).
   * A plain loop or a final review ending on an owed tip sets it the same way
   * (loopOwesGate); it outlives the loop (finishLoop), so idle doesn't send
   * the sweep again, until a loop starts new work ('startLoop') or a final
   * review begins: each may land work, and runs the gate it owes at its own
   * end — on an unmoved tip too, so a gate that can't run is tried once by the
   * loop and once more by the final review.
   */
  endSweep: boolean
  /** The integration tip's last merge report — what the push at the run's end reads (shipBlocker). The branch's, not the run's: every later run carries it. */
  tipGate: TipGate | null
  /** When this run started — what tells a ticket filed during it (strayTickets). Carried loop to loop and through the final review; a fresh start stamps its own. */
  runStartedAt: string
  /**
   * The run's strays: AFK tickets filed into the project while it ran, outside
   * every list it was working (strayTickets), that it picked up as fixing
   * work before moving on. Run-long, like runStartedAt; the journal's
   * `strays-picked-up` is read off it.
   */
  strays: string[]
  /**
   * Run plan: the strays round the run went into between steps, as it was
   * about to end (a stop, or past its last step). Like the end-of-run gate
   * sweep it belongs to no step: its merge goes back between steps without
   * moving the cursor (gateSwept), where the run ends.
   */
  strayRound: boolean
  /**
   * Run plan: the tickets set aside (DOC-420, Decision 1) — work that waits
   * behind an open HITL ticket, which the run goes past and takes up again
   * after its last step, once the answer is in. ticketKey → what it waited
   * behind when it was set aside: the HITL tickets that held it, the
   * set-aside tickets that block it, or the finished blockers whose PRs were
   * still to land ([] for the HITL ticket itself). A step's
   * tickets land here as the step ends or is skipped (setAsideOf); a ticket no
   * step still to come holds, or holds too late for one it blocks, as soon as
   * the run is between steps and sees it held (heldWork). The plan run's:
   * carried step to step and into its resume point, gone when the plan ends.
   * The journal's `tickets-set-aside` is read off it.
   */
  aside: AsideRecord
  /**
   * Run plan: what the run took up again past its last step (takeUp) — the
   * set-aside tickets it ran, and an answered HITL ticket whose PR it landed
   * first. Any run: a finished ticket whose PR it landed before a stray that
   * waited for it (pickUpStrays). The journal's `tickets-taken-up` is read off it.
   */
  takenUp: string[]
  /**
   * Run plan: the tickets its implement steps took in (DOC-415, Decision 6) —
   * open AFK tickets of the project, outside the step, that a ticket of the
   * step waited behind (outsideBlockers). ticketKey → the step's tickets it
   * was taken in for. Added to the step's `tickets` and run there; its pull
   * request is landed inside the step (`landing`) before a ticket it blocks
   * starts. The plan run's, like `aside`: carried step to step and into its
   * resume point. The journal's `tickets-taken-in` is read off it.
   */
  takenIn: TakenInRecord
  /**
   * Set once a run plan's steps are over and `plan` is dropped (its final
   * review, its outcome report), null for a run that never had one. Sent back
   * between loops after that (heldAtEnd), the run is still a plan's in what it
   * waits for: only work a HITL ticket held (DOC-415, Decision 1), never what
   * the plan left out. That work, recorded as soon as it is seen held
   * (heldAfterPlan): ticketKey → the HITL tickets that held it — so it is
   * known as the run's when it is paused, or its answer is in.
   */
  afterPlan: AsideRecord | null
  /**
   * Run plan, inside an implement step: the merge sweep in progress lands the
   * pull requests of tickets the step took in (landTakenIn) — a light check —
   * and goes back to 'implementing' in the same step (resumeStep), where the
   * tickets they blocked start from the merged tip — or ends the step, when
   * nothing of it is left to do (landedStep). A red tip is fixed on the
   * way, as after any sweep.
   */
  landing: boolean
  /** The PRs light and failed-suites sweeps landed since the last full gate — the next full sweep is told about them (ungatedAfter). */
  ungated: string[]
  /** When jReview was asked for this loop's review ('' = not yet). */
  reviewRequestedAt: string
  reviewKey: string | null
  /** Run plan, review step with an architectural pass: that pass's review and the fix tickets it filed. */
  archReviewKey: string | null
  archTickets: string[]
  /** Run plan: the slice report in progress — the tip it covers from, when its session was dispatched, when it reported back, and the doc. */
  sliceFrom: string
  /** (Also the job's id, which its report echoes as `job` — like the sweep's.) */
  sliceDispatchedAt: string
  /** The herdr agent and pane it runs in ('' = none, or not recorded). Kept through a retry, so the dispatch that replaces it closes the pane first. */
  sliceAgent: string
  slicePane: string
  slicedAt: string
  sliceDoc: string
  /** Run plan: the latest slice report (DOC-n) — what the next implement step's sessions read first. */
  lastSliceDoc: string
  /** When the outcome report session was handed to herdr ('' = not yet). Also the job's id, which its report echoes (`job`). */
  reportDispatchedAt: string
  /** The herdr agent and pane it runs in — kept through a retry, like sliceAgent. */
  reportAgent: string
  reportPane: string
  /** When it reported back with its doc ('' = not yet) — the reporting phase waits on it. */
  reportedAt: string
  /** The outcome report doc it wrote (DOC-n), once reported. */
  reportDoc: string
  /** The run plan being walked (null = the plain loop). Steps after the cursor may still be edited. */
  plan: RunPlan | null
  /** Run plan: the index of the step in progress — or, while 'idle', about to start. */
  cursor: number
  /** Run plan: when the step in progress started. */
  stepStartedAt: string
  /** Run plan: the steps already finished (or skipped). */
  planLog: PlanStepRecord[]
  /** Run plan: stepId (or 'start') → the integration tip when it finished — a review's base. */
  checkpoints: Record<string, string>
  /** Run plan: the human pressed Continue on the gate in progress. */
  gatePassed: boolean
  /** Where the last plan run stopped early — what Continue plan picks up from (null = nothing to continue). */
  resume: PlanResume | null
  /** The final review in progress (null = none): the review, fix and merge phases are its own while it is set. */
  final: FinalReviewRun | null
  /** The build's last finished final review — outlives the run that ran it. */
  finalReview: FinalReviewRecord | null
  history: AutoLoopRecord[]
  /** Why auto mode last turned itself off. */
  ended: null | {
    reason: RunEndReason
    at: string
    /** The HITL tickets open as it ended, by key — the run went past them; a review's advisory notes are not named (openHitlTickets, stillToWalk.ts). Left out by runs from before it was kept. */
    hitl?: string[]
  }
  /**
   * What the run's end did with the integration branch (server/utils/rollupPr.ts):
   * pushed, and the roll-up PR opened or found. null = nothing was tried (the
   * run is still going, was turned off by hand, or the project has no roll-up
   * PR — a review project). Reset when the next run starts.
   */
  shipped: RunShipped | null
  /**
   * A slot was set on the build by hand since its run shipped (placeInSlot):
   * its variable is where the next run goes, not a slot that was let go of. Used up
   * when that run starts, and gone with the variable.
   */
  slotByHand?: boolean
  /**
   * The run standing still on the human (hitlStandstill): the HITL tickets
   * that are all it is waiting on — nothing else of the step can move — and
   * since when. null = it isn't. Recomputed by the engine every tick; the run
   * journal's `hitl-waiting` event and the "waiting only on you" notice are
   * read off it.
   */
  hitlWait: HitlWait | null
  /**
   * A run still to pass its slot check before its first dispatch (TICK-1308,
   * app/utils/slotGate.ts): set when a run starts, null once the slot holds
   * the integration branch (or there is nothing to check) — never checked
   * again within the run.
   */
  slotGate: SlotGateState | null
  /** The watchdog's view of the one session a merge, review or report phase waits on (jobStep); null = never seen dead. */
  jobWatch: JobWatch | null
}

/** What jobStep has seen of the session the phase in progress waits on. Read through jobWatchOf. */
export interface JobWatch {
  /** The `phaseStartedAt` it belongs to: a new phase, or Retry step, starts from nothing. */
  phaseAt: string
  /** Since when the session has been seen dead with nothing reported ('' = alive). */
  deadSince: string
  /** When the loop dispatched it again by itself ('' = not yet) — it does so once. */
  retriedAt: string
  /** What the retry was for — the journal's `job-retried` names it. */
  why: string
}

export interface HitlWait {
  tickets: string[]
  since: string
}

export type RunEndReason = 'stopped' | 'complete' | 'turned-off' | 'plan-finished'

/** The push that ends a run, as it went. */
export interface RunShipped {
  at: string
  /** The branch is on origin and its roll-up PR is open. */
  ok: boolean
  branch: string
  /** The roll-up PR's base ('' when the push never got that far). */
  base: string
  /** The roll-up PR ('' = none: the push failed, or there was nothing to open one for). */
  url: string
  /** This push opened the PR; false = it was open already, and only the branch moved. */
  created: boolean
  /** Why not, when `ok` is false — shown on the strip beside the way to retry. */
  why: string
  /** The push was never tried: the tip's last merge report is not green (shipBlocker); `why` says so. Left out = it was tried. */
  refused?: boolean
  /** Pushed, but the PR's Still to walk section couldn't be written: why. Left out = written, or already right. */
  sectionError?: string
}

/**
 * Every run that ends itself ends by pushing the integration branch and
 * opening its roll-up PR — the loop that ran out of work, the plan that
 * finished, the loop or step a stop was asked to finish. A run the human
 * turned off mid-flight ('turned-off') is an abort: nothing is pushed.
 */
export const shipsOnEnd = (reason: RunEndReason): boolean => reason !== 'turned-off'

export function coerceShipped(raw: any): RunShipped | null {
  if (!raw || typeof raw !== 'object' || typeof raw.at !== 'string') return null
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  return { at: raw.at, ok: raw.ok === true, branch: s(raw.branch), base: s(raw.base), url: s(raw.url), created: raw.created === true, why: s(raw.why), ...(raw.refused === true ? { refused: true } : {}), ...(s(raw.sectionError) ? { sectionError: s(raw.sectionError) } : {}) }
}

/** The integration tip's last merge report, kept past its phase (`tipGate`) — and whether a sweep is out since. */
export interface TipGate {
  /** The integration tip when the report came in ('' = it could not be read, or no sweep has reported yet). */
  tip: string
  /** 'none' = the report carried no tip check (or there is no report yet). */
  status: TipVerify['status'] | 'none'
  scope: SweepLevel
  summary: string
  /** Red: the suites or checks that failed — what a 'failed' sweep after the fix runs again. */
  failed: string[]
  /**
   * PRs landed on the branch under a light or failed-suites check, or none, and
   * no full sweep has run since. The branch's debt, not this tip's: it stands when the
   * tip moves outside a sweep (a sync, a commit or merge by hand) and from run
   * to run, until a full sweep runs — what the next run reads once the one that
   * landed them, and its `ungated`, is gone.
   */
  owed: boolean
  at: string
  /**
   * When a merge sweep went out that has not reported back ('' = none): it may
   * have moved the tip under the report above, so the tip is unchecked until it
   * reports — however the run got past it (Retry, Unlock & stop, turned off).
   * Also the sweep's id: its hand-off echoes it in the report (`sweep`), so a
   * replaced sweep's report is never taken for the one out now.
   */
  sweepOut: string
  /**
   * The integration tip when that sweep went out ('' = unread, or none out).
   * A tip still there when the run ends was not moved by it: the report above
   * stands for it (shipBlocker), so a sweep left out by an earlier run that
   * merged nothing doesn't hold every later run's push.
   */
  sweepOutTip: string
  /** What that sweep was asked to check (sweepVerify) — what its report is stamped with if it lands after its run is off. */
  sweepOutLevel: SweepLevel | ''
}

export function coerceTipGate(raw: any): TipGate | null {
  if (!raw || typeof raw !== 'object' || typeof raw.at !== 'string') return null
  const status = raw.status === 'green' || raw.status === 'red' || raw.status === 'skipped' ? raw.status : 'none'
  const out = str(raw.sweepOut)
  const level = out && (raw.sweepOutLevel === 'light' || raw.sweepOutLevel === 'full' || raw.sweepOutLevel === 'failed') ? raw.sweepOutLevel : ''
  const scope = coerceSweepLevel(raw.scope)
  // Stored before the debt was: a check narrower than full left one.
  const owed = typeof raw.owed === 'boolean' ? raw.owed : scope !== 'full'
  return { tip: str(raw.tip), status, scope, summary: str(raw.summary), failed: strs(raw.failed), owed, at: raw.at, sweepOut: out, sweepOutTip: out ? str(raw.sweepOutTip) : '', sweepOutLevel: level }
}

/**
 * A merge sweep went out at `at`, from the integration tip `tip` ('' = it
 * could not be read), asked to check at `level`: the tip's gate stands as it
 * was, marked unchecked until the sweep reports. One that never reported and
 * moved the tip is forgotten here, but not what it landed: that is owed.
 */
export function sweepOutGate(prev: TipGate | null, at: string, tip = '', level: SweepLevel | '' = ''): TipGate {
  const owed = !!prev?.owed || (!!prev?.sweepOut && !sweepOutUnmoved(prev, tip))
  return { ...(prev ?? { tip: '', status: 'none', scope: 'full', summary: '', failed: [], at }), owed, sweepOut: at, sweepOutTip: tip, sweepOutLevel: level }
}

/** The sweep out is still on the tip it went out from: it has moved nothing. Unread, either way, is not known to be. */
const sweepOutUnmoved = (gate: TipGate, tip: string | null) => !!gate.sweepOutTip && !!tip && gate.sweepOutTip === tip

/** No sweep out: what a report leaves on the tip's gate. */
const SWEEP_IN = { sweepOut: '', sweepOutTip: '', sweepOutLevel: '' } as const

/**
 * The tip's gate once a sweep has reported: what it said of the tip it was
 * made on. A sweep that ran no check (skipped, or none) on a tip already seen
 * green leaves it green — nothing landed since for it to check — and a green
 * narrower check on a tip a full sweep already passed leaves that full pass.
 * `level` is what the sweep was asked to run, and settles what the branch owes
 * (`owed`): a narrower one leaves it owing the full gate, a full one that ran
 * (green or red) clears that, and a full one that could not run leaves it as it
 * was, or owing when it moved the tip — what it landed had no gate at all. A
 * codebase capped at light checks owes none: its readers say so (tipOwesGate,
 * shipBlocker), not this.
 */
export function tipGateAfter(prev: TipGate | null, report: AutoMergeReport, tip: string | null, at: string, level: SweepLevel): TipGate {
  const v = report.verify
  const unchecked = !v || v.status === 'skipped'
  const landed = !!prev?.sweepOutTip && !!tip && prev.sweepOutTip !== tip
  const owed = level !== 'full' || (unchecked && (!!prev?.owed || landed))
  const next: TipGate = { tip: tip ?? '', status: v?.status ?? 'none', scope: v?.scope ?? 'full', summary: v?.summary ?? '', failed: v?.failed ?? [], owed, at, ...SWEEP_IN }
  const sameTip = !!next.tip && prev?.tip === next.tip && prev.status === 'green'
  const narrower = next.status === 'green' && next.scope !== 'full' && prev?.scope === 'full'
  return sameTip && (unchecked || narrower) ? { ...prev!, ...SWEEP_IN } : next
}

/**
 * Why the push that ends a run must not happen: a merge sweep went out and
 * never reported, or the tip it would push has a last merge report that is
 * not a green full sweep — red, skipped, with no tip check, or green on a
 * light or failed-suites check only — so the roll-up PR would carry a tip
 * nobody saw pass the whole gate. null = push. A sweep that never reported
 * holds only a tip it may have moved: on the tip it went out from, the report
 * before it is read as usual (`sweepOutTip`). No sweep ever holds nothing. A
 * report made on another commit (the tip moved since by hand, or a sync) says
 * nothing of this tip, so it holds only for the full gate the branch still
 * owes (`owed`): the PRs landed under a light check are in the moved tip too.
 */
export function shipBlocker(gate: TipGate | null, tip: string | null, ceiling: VerifyCeiling = VERIFY_CEILING_DEFAULT): string | null {
  if (!gate) return null
  // A sweep still on the tip it went out from moved nothing: the report above stands for that tip.
  if (gate.sweepOut && !sweepOutUnmoved(gate, tip)) {
    return `a merge sweep went out at ${gate.sweepOut} and never reported its tip check, and the tip has moved since — the next merge sweep's report clears this, or the Pull requests tab pushes it anyway`
  }
  // A codebase capped at light checks has no fuller gate: green on any check it ran is its gate.
  if (gate.status === 'green' && (gate.scope === 'full' || ceiling === 'light')) return null
  if (gate.tip && tip && gate.tip !== tip) {
    return gate.owed && ceiling !== 'light' ? 'the integration branch holds PRs merged with no full gate run on it since (the tip has moved since its last merge check)' : null
  }
  const said = gate.summary ? ` (${gate.summary})` : ''
  const what =
    gate.status === 'green'
      ? `green on ${SWEEP_LEVEL_LABELS[gate.scope]} only — no full gate ran on it`
      : gate.status === 'red'
        ? 'red'
        : gate.status === 'skipped'
          ? 'skipped — no gate ran'
          : 'missing — the sweep reported no tip check'
  return `the integration tip's last merge check is ${what}${said}`
}

export interface AutoWatch {
  /** Since when its agent has been seen stopped with the ticket open ('' = working). */
  stoppedSince: string
  /** When the loop last checked in with it ('' = not yet) — it asks again every STALL_NUDGE_MS it stays stopped. */
  nudgedAt: string
  // Ticket sessions only (watchStep), each absent until it first applies.
  /** Check-ins since it last made progress: worked on past its answer to one (CHECK_IN_ANSWER_MS), or moved its branch. */
  checkIns?: number
  /** The ticket branch's tip those check-ins are counted from; absent = not known. */
  tip?: string
  /** Stopped with a background task of its own still running: never checked in with, and its stop clock restarts when the task ends. */
  background?: boolean
  /** When the loop last sent it esc and "continue" for a turn that had gone silent. */
  unstuckAt?: string
}

/** What a session's transcript says of it (server/utils/transcriptPulse.ts). */
export interface SessionPulse {
  /** Background tasks it started that are still running. */
  background: number
  /** When it, or a subagent of its, last wrote an entry. */
  lastEntryAt: string
  /** Its last turn has ended: it waits on nothing but its own background tasks. */
  turnOver: boolean
}

/** The sweep's one check of the merged integration tip, at its level (`scope`): the codebase's full gate, or less. */
export interface TipVerify {
  /** 'skipped' = it could not be run (no gate the sweep could find, nothing merged). */
  status: 'green' | 'red' | 'skipped'
  /** What the sweep was asked to run (sweepVerify) — stamped by the server, never the session's word. */
  scope: SweepLevel
  /** What ran and how it went — a failing check's name and first error when red. */
  summary: string
  /** Red: the fix tickets the sweep filed, one per distinct failure. */
  tickets: string[]
  /** Red: the suites or checks that failed, by the name the codebase's gate gives them — what the fix merge's 'failed' sweep runs again. */
  failed: string[]
  /** How many flakes the sweep listed (`verify.flakes`) that Gate health recorded — stamped by the server; a green tip with flakes is still green. */
  flakes?: number
}

/**
 * How much a merge sweep checks on the merged tip: a plan step's level
 * (MergeVerify), or 'failed' — a merge of a red tip's fix tickets, which runs
 * only the suites that failed plus the codebase's check (lint, typecheck),
 * while a full sweep is still to come (sweepVerify).
 */
export type SweepLevel = MergeVerify | 'failed'
export const SWEEP_LEVEL_LABELS: Record<SweepLevel, string> = { ...MERGE_VERIFY_LABELS, failed: 'failed suites + check' }
export function coerceSweepLevel(raw: unknown): SweepLevel {
  return raw === 'failed' ? 'failed' : coerceMergeVerify(raw)
}

export interface AutoMergeReport {
  unmerged: Array<{ pr: string; reason: string }>
  /** null (or absent) = the sweep reported no tip check (a sweep from before there was one). */
  verify?: TipVerify | null
}

/** Marks a fix ticket a merge sweep filed for a red integration tip. */
export const TIP_RED_LABEL = 'auto-loop:tip-red'
/** How many times a step (or a plain loop) goes back to fix a red tip before the run pauses. */
export const TIP_FIX_ROUNDS_MAX = 2
/** A 'tip-red' pause's way on, as the strip shows it. */
const TIP_RED_WAY_ON = "fix it, or Retry step carries on from the tip as it is (the run's end won't push a red tip)"

export const AUTO_HISTORY_CAP = 20

/**
 * Every ticket finished but no PR to merge: an agent may still be opening one
 * (it marks the ticket done and opens the PR moments apart). Look again this
 * many times, NO_PR_RECHECK_MS apart, before skipping the merge.
 */
export const NO_PR_RETRIES = 2
export const NO_PR_RECHECK_MS = 20_000

/**
 * Stopped this long with its ticket still open → the loop checks in with the
 * session (it chooses: keep waiting, or close out), and again every this long
 * it stays stopped. A stopped session is never closed for — only a gone one.
 */
export const STALL_NUDGE_MS = 10 * 60_000
/**
 * A session working this long after a check-in is working, not answering it:
 * the check-in count starts again. Without it every answer would reset the count.
 */
export const CHECK_IN_ANSWER_MS = 2 * 60_000
/**
 * A session working with nothing written to its transcript for this long is
 * hung on a request that won't answer: the loop interrupts it and tells it to
 * continue, at most once every this long. A foreground command may run 10
 * minutes in silence, so it is never lower.
 */
export const WORK_SILENT_MS = 20 * 60_000
/** Its session gone (pane closed, claude exited) this long → the loop closes the ticket — or, a job's session, dispatches it again (jobStep). */
export const AGENT_GONE_MS = 60_000

/** A fixing phase's own-agent sessions at once — a review's fixes go out in waves of this many. */
export const FIX_SESSIONS_MAX = 3
/** A slice report or outcome report silent this long after its dispatch → the loop pauses (phaseStall). The slowest seen took 3 minutes; a dead one is retried long before this (jobStep). */
export const JOB_STALL_MS = 10 * 60_000
/** A merge sweep silent this long → the loop pauses: longer than the other jobs, since it can end with the codebase's full gate on the tip. */
export const MERGE_STALL_MS = 90 * 60_000
/** A review with no verdict this long after it was asked for → the loop pauses (phaseStall). */
export const REVIEW_STALL_MS = 90 * 60_000

/** Marks the ticket the watchdog files for work a closed ticket left behind. */
export const CARRYOVER_LABEL = 'auto-loop:carryover'

/** The state one merge sweep keeps — what a new phase starts afresh (mergeReset). */
export type MergeState = Pick<AutoLoop, 'prs' | 'prChecks' | 'prCheckAt' | 'mergeDispatchedAt' | 'mergeAgent' | 'mergePane' | 'mergeReportedAt' | 'mergeReport' | 'resweep' | 'gateSweep'>

/**
 * A merge sweep's state, reset for a new phase: `prs` the sweep will land,
 * `gateSweep` whether it is a gate sweep (nothing to merge, the full gate on
 * the tip). Every phase change that leaves a sweep's record behind spreads
 * this, so a new merge field is reset in one place.
 */
export function mergeReset(prs: string[] = [], gateSweep = false): MergeState {
  return {
    prs,
    prChecks: 0,
    prCheckAt: '',
    mergeDispatchedAt: '',
    mergeAgent: '',
    mergePane: '',
    mergeReportedAt: '',
    mergeReport: null,
    resweep: false,
    gateSweep,
  }
}

/**
 * Retry step (or jobStep) re-sends a sweep that went silent (`resweep`), and the one it
 * replaces may still be alive — usually its full gate is still queued. Two
 * gates on one branch at once is what this keeps from happening unnoticed:
 * the old sweep's session stopped (idle, done, blocked) or gone → its pane, if
 * it is still there, is closed; still working, or stopped with a `background`
 * task of its own running (a sweep starts its gate in the background and ends
 * its turn) → it is left alone and the new sweep is told it is there, so it
 * doesn't start a second gate beside it;
 * herdr can't be asked (null) → nothing to do. Its report can't be taken for the new sweep's
 * either way: each report echoes its sweep's id (recordMergeReport).
 */
export function replacedSweepAction(status: string | undefined | null, background = 0): 'close' | 'warn' | 'none' {
  if (status === 'working') return 'warn'
  if (status === 'idle' || status === 'done' || status === 'blocked') return background ? 'warn' : 'close'
  return status === 'gone' ? 'close' : 'none'
}

export function newAutoLoop(at: string, prev?: AutoLoop | null): AutoLoop {
  return {
    enabled: false,
    stopRequested: false,
    once: false,
    only: [],
    queue: null,
    orchestration: prev?.orchestration ?? { ...DEFAULT_ORCHESTRATION },
    loop: (prev?.history.at(-1)?.loop ?? 0) + 1,
    phase: 'idle',
    phaseStartedAt: at,
    loopStartedAt: at,
    paused: null,
    baseSha: '',
    tickets: [],
    fixTickets: [],
    dispatched: {},
    agents: {},
    watch: {},
    forced: [],
    gated: [],
    orchestrators: [],
    prs: [],
    prChecks: 0,
    prCheckAt: '',
    mergeDispatchedAt: '',
    mergeAgent: '',
    mergePane: '',
    mergeVerify: '',
    mergeReportedAt: '',
    mergeReport: null,
    tipTickets: [],
    tipRounds: 0,
    tipRound: false,
    resweep: false,
    gateSweep: false,
    endSweep: false,
    // The branch's: every later run carries it, like finalReview.
    tipGate: prev?.tipGate ?? null,
    // The run's: carried while it is on (loop to loop, into its final review and its end), a fresh start stamps its own.
    runStartedAt: prev?.enabled && prev.runStartedAt ? prev.runStartedAt : at,
    strays: prev?.enabled ? prev.strays : [],
    strayRound: false,
    // The plan run's: carried step to step (advancePlan spreads the state) and by its resume point, never past the plan's end. (A plain loop's `takenUp` is that loop's.)
    aside: {},
    takenUp: [],
    takenIn: {},
    // The run's, like `strays`: carried while it is on.
    afterPlan: prev?.enabled ? prev.afterPlan : null,
    landing: false,
    // Carried step to step like lastSliceDoc (not one of stepFields), never run to run: that the gate is owed at all is the branch's (tipGate.owed).
    ungated: [],
    reviewRequestedAt: '',
    reviewKey: null,
    archReviewKey: null,
    archTickets: [],
    sliceFrom: '',
    sliceDispatchedAt: '',
    sliceAgent: '',
    slicePane: '',
    slicedAt: '',
    sliceDoc: '',
    // Carried step to step by advancePlan (which spreads the state), never run to run.
    lastSliceDoc: '',
    reportDispatchedAt: '',
    reportAgent: '',
    reportPane: '',
    reportedAt: '',
    reportDoc: '',
    plan: null,
    cursor: 0,
    stepStartedAt: '',
    planLog: [],
    checkpoints: {},
    gatePassed: false,
    // Outlives the run that left it: a plain loop in between doesn't lose it.
    resume: prev?.resume ?? null,
    final: null,
    // The build's, not the run's: every later run carries it.
    finalReview: prev?.finalReview ?? null,
    history: prev?.history ?? [],
    ended: prev?.ended ?? null,
    // Belongs to the run that ended: the callers that end a run carry it over, a fresh start doesn't.
    shipped: null,
    hitlWait: null,
    slotGate: null,
    jobWatch: null,
  }
}

/** An orchestrator slot before anything was dispatched — `runs` carries a count over, `tickets` its share. */
export function newOrchestrator(runs = 0, tickets: string[] = []): AutoOrchestrator {
  return { tickets: [...tickets], dispatchedAt: '', agent: '', paneId: '', runs, watch: { stoppedSince: '', nudgedAt: '' } }
}

/** `keys` shared out round-robin, in key order, over `n` orchestrators (never more than there are keys; at least one). */
export function splitShares(keys: string[], n: number): string[][] {
  const sorted = [...keys].sort(byKey)
  const count = Math.max(1, Math.min(n, sorted.length || 1))
  const shares: string[][] = Array.from({ length: count }, () => [])
  sorted.forEach((k, i) => shares[i % count]!.push(k))
  return shares
}

/** Which orchestrator slot `key` belongs to — a ticket in no share is the first slot's. */
export function slotOf(state: Pick<AutoLoop, 'orchestrators'>, key: string): number {
  const i = state.orchestrators.findIndex((o) => o.tickets.includes(key))
  return i < 0 ? 0 : i
}

/** The phase's `keys` that slot `index` is responsible for (see slotOf). */
export function slotTickets(state: Pick<AutoLoop, 'orchestrators'>, index: number, keys: string[]): string[] {
  return keys.filter((k) => slotOf(state, k) === index)
}

/** An orchestration setting off the wire or the disk — null when there's nothing usable. */
export function coerceOrchestration(raw: any): AutoOrchestration | null {
  return coerceDispatch(raw)
}

function coerceOrchestrator(raw: any): AutoOrchestrator {
  if (!raw || typeof raw !== 'object') return newOrchestrator()
  return {
    tickets: strs(raw.tickets),
    dispatchedAt: str(raw.dispatchedAt),
    agent: str(raw.agent),
    paneId: str(raw.paneId),
    runs: Number.isInteger(raw.runs) && raw.runs > 0 ? raw.runs : 0,
    watch: { stoppedSince: str(raw.watch?.stoppedSince), nudgedAt: str(raw.watch?.nudgedAt) },
  }
}

const PHASES: AutoPhase[] = ['idle', 'implementing', 'merging', 'reviewing', 'fixing', 'merging-fixes', 'gate', 'reporting', 'arch-reviewing', 'arch-fixing', 'arch-merging', 'slice-reporting']

/**
 * The phases whose one waited-on session is a merge sweep: the loop's own
 * merge, the merge after a review's fixes, and the merge after an arch
 * review's fixes. The sweep is dispatched the same way in all three, so its
 * report (POST …/auto/merge-report) must be accepted in all three, and Retry
 * step resets the same clocks — anything that reads the phase to decide
 * "is a sweep out?" goes through here so the three never drift apart.
 */
export const MERGE_PHASES: readonly AutoPhase[] = ['merging', 'merging-fixes', 'arch-merging']
export function isMergePhase(phase: AutoPhase): boolean {
  return MERGE_PHASES.includes(phase)
}
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function coerceHitlWait(raw: any): HitlWait | null {
  const tickets = strs(raw?.tickets)
  return tickets.length ? { tickets, since: str(raw.since) } : null
}

function coercePlanLog(raw: unknown): PlanStepRecord[] {
  return Array.isArray(raw) ? raw.filter((r: any) => r && typeof r === 'object' && typeof r.stepId === 'string') : []
}
/**
 * What a run plan set aside: ticket key → what it waited behind when it was
 * set aside (setAsideOf): the HITL tickets that held it, or, with their answer
 * in, the AFK tickets set aside before it ([] for a HITL ticket itself). Only
 * tickets still open, or finished with a PR still to land — the run drops the
 * rest as it goes (`settled`).
 */
export type AsideRecord = Record<string, string[]>

/** What a run plan's steps took in: ticket key → the step's tickets it was taken in for (outsideBlockers). */
export type TakenInRecord = Record<string, string[]>

/** `aside` off disk: ticketKey → the keys it waited behind. (`takenIn` has the same shape.) */
export function coerceAside(raw: unknown): AsideRecord {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, strs(v)])) : {}
}
function coerceCheckpoints(raw: unknown): Record<string, string> {
  return raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}
}
export function coercePlanResume(raw: any): PlanResume | null {
  if (!raw || typeof raw !== 'object') return null
  const plan = coerceRunPlan(raw.plan)
  if (!plan) return null
  return {
    plan,
    cursor: Number.isInteger(raw.cursor) && raw.cursor > 0 ? raw.cursor : 0,
    planLog: coercePlanLog(raw.planLog),
    checkpoints: coerceCheckpoints(raw.checkpoints),
    lastSliceDoc: str(raw.lastSliceDoc),
    ungated: strs(raw.ungated),
    aside: coerceAside(raw.aside),
    takenIn: coerceAside(raw.takenIn),
    stoppedAt: str(raw.stoppedAt),
  }
}

function coerceFinalRun(raw: any): FinalReviewRun | null {
  if (!raw || typeof raw !== 'object' || !str(raw.base)) return null
  return { base: str(raw.base), after: raw.after === 'plan' ? 'plan' : 'loop', report: raw.report === true, startedAt: str(raw.startedAt) }
}
export function coerceFinalRecord(raw: any): FinalReviewRecord | null {
  if (!raw || typeof raw !== 'object' || !str(raw.endedAt)) return null
  return {
    base: str(raw.base),
    tip: str(raw.tip),
    head: str(raw.head),
    reviewKey: str(raw.reviewKey) || null,
    archReviewKey: str(raw.archReviewKey) || null,
    fixTickets: strs(raw.fixTickets),
    startedAt: str(raw.startedAt),
    endedAt: str(raw.endedAt),
  }
}

/** Whatever is on disk, made safe to drive — null when there's nothing usable. */
export function coerceAutoLoop(raw: any): AutoLoop | null {
  if (!raw || typeof raw !== 'object') return null
  const base = newAutoLoop(str(raw.phaseStartedAt) || new Date(0).toISOString())
  return {
    ...base,
    enabled: raw.enabled === true,
    stopRequested: raw.stopRequested === true,
    once: raw.once === true,
    only: strs(raw.only),
    queue: coerceQueueKind(raw),
    orchestration: coerceOrchestration(raw.orchestration) ?? { ...DEFAULT_ORCHESTRATION },
    loop: Number.isInteger(raw.loop) && raw.loop > 0 ? raw.loop : 1,
    phase: PHASES.includes(raw.phase) ? raw.phase : 'idle',
    loopStartedAt: str(raw.loopStartedAt) || base.loopStartedAt,
    paused: raw.paused && typeof raw.paused === 'object' ? { reason: raw.paused.reason, detail: str(raw.paused.detail), at: str(raw.paused.at) } : null,
    baseSha: str(raw.baseSha),
    tickets: strs(raw.tickets),
    fixTickets: strs(raw.fixTickets),
    dispatched: raw.dispatched && typeof raw.dispatched === 'object' ? { ...raw.dispatched } : {},
    agents: raw.agents && typeof raw.agents === 'object' ? { ...raw.agents } : {},
    watch: coerceWatch(raw.watch),
    forced: strs(raw.forced),
    gated: strs(raw.gated),
    // Before orchestrators ran side by side there was one `orchestrator`; a
    // run caught mid-upgrade keeps it as the one slot, with the whole phase.
    orchestrators: Array.isArray(raw.orchestrators)
      ? raw.orchestrators.map(coerceOrchestrator)
      : raw.orchestrator?.dispatchedAt
        ? [{ ...coerceOrchestrator(raw.orchestrator), tickets: raw.phase === 'fixing' ? strs(raw.fixTickets) : strs(raw.tickets) }]
        : [],
    prs: strs(raw.prs),
    prChecks: Number.isInteger(raw.prChecks) && raw.prChecks > 0 ? raw.prChecks : 0,
    prCheckAt: str(raw.prCheckAt),
    mergeDispatchedAt: str(raw.mergeDispatchedAt),
    mergeAgent: str(raw.mergeAgent),
    mergePane: str(raw.mergePane),
    // '' = a sweep from before levels, or a word that isn't one — never guessed at.
    mergeVerify: raw.mergeVerify === 'light' || raw.mergeVerify === 'full' || raw.mergeVerify === 'failed' ? raw.mergeVerify : '',
    mergeReportedAt: str(raw.mergeReportedAt),
    mergeReport: coerceMergeReport(raw.mergeReport),
    tipTickets: strs(raw.tipTickets),
    tipRounds: Number.isInteger(raw.tipRounds) && raw.tipRounds > 0 ? raw.tipRounds : 0,
    tipRound: raw.tipRound === true,
    resweep: raw.resweep === true,
    gateSweep: raw.gateSweep === true,
    endSweep: raw.endSweep === true,
    tipGate: coerceTipGate(raw.tipGate),
    // A run stored before runs were stamped: its loop's start (a plan's is the run's) is the nearest it has.
    runStartedAt: str(raw.runStartedAt) || str(raw.loopStartedAt) || base.runStartedAt,
    strays: strs(raw.strays),
    strayRound: raw.strayRound === true,
    aside: coerceAside(raw.aside),
    takenUp: strs(raw.takenUp),
    takenIn: coerceAside(raw.takenIn),
    // A plan's final review stored before this field: still a plan's run.
    afterPlan: raw.afterPlan && typeof raw.afterPlan === 'object' ? coerceAside(raw.afterPlan) : raw.final?.after === 'plan' ? {} : null,
    landing: raw.landing === true,
    ungated: strs(raw.ungated),
    reviewRequestedAt: str(raw.reviewRequestedAt),
    reviewKey: str(raw.reviewKey) || null,
    archReviewKey: str(raw.archReviewKey) || null,
    archTickets: strs(raw.archTickets),
    sliceFrom: str(raw.sliceFrom),
    sliceDispatchedAt: str(raw.sliceDispatchedAt),
    sliceAgent: str(raw.sliceAgent),
    slicePane: str(raw.slicePane),
    slicedAt: str(raw.slicedAt),
    sliceDoc: str(raw.sliceDoc),
    lastSliceDoc: str(raw.lastSliceDoc),
    reportDispatchedAt: str(raw.reportDispatchedAt),
    reportAgent: str(raw.reportAgent),
    reportPane: str(raw.reportPane),
    reportedAt: str(raw.reportedAt),
    reportDoc: str(raw.reportDoc),
    plan: coerceRunPlan(raw.plan),
    cursor: Number.isInteger(raw.cursor) && raw.cursor > 0 ? raw.cursor : 0,
    stepStartedAt: str(raw.stepStartedAt),
    planLog: coercePlanLog(raw.planLog),
    checkpoints: coerceCheckpoints(raw.checkpoints),
    gatePassed: raw.gatePassed === true,
    resume: coercePlanResume(raw.resume),
    final: coerceFinalRun(raw.final),
    finalReview: coerceFinalRecord(raw.finalReview),
    history: Array.isArray(raw.history) ? raw.history.filter((r: unknown) => !!r && typeof r === 'object').slice(-AUTO_HISTORY_CAP).map(coerceHistoryRecord) : [],
    ended: raw.ended && typeof raw.ended === 'object' ? raw.ended : null,
    shipped: coerceShipped(raw.shipped),
    ...(raw.slotByHand === true ? { slotByHand: true } : {}),
    hitlWait: coerceHitlWait(raw.hitlWait),
    slotGate: coerceSlotGate(raw.slotGate),
    jobWatch: coerceJobWatch(raw.jobWatch),
  }
}

/**
 * A run's queue kind, from `queue` — or from the booleans runs were stored
 * with before it (`research`, `figureOut`), so an old run or history record
 * loads as the same kind. One field: two kinds can never both be set.
 */
export function coerceQueueKind(raw: any): QueueKind | null {
  if (QUEUE_KINDS.includes(raw?.queue)) return raw.queue
  if (raw?.research === true) return 'research'
  if (raw?.figureOut === true) return 'figure-out'
  return null
}

/** A history record as stored, its queue kind read the same way (coerceQueueKind); the old booleans go. */
function coerceHistoryRecord(raw: Record<string, any>): AutoLoopRecord {
  const { research: _research, figureOut: _figureOut, queue: _queue, ...rest } = raw
  const queue = coerceQueueKind(raw)
  return { ...rest, ...(queue ? { queue } : {}) } as AutoLoopRecord
}

function coerceJobWatch(raw: any): JobWatch | null {
  if (!raw || typeof raw !== 'object' || !str(raw.phaseAt)) return null
  return { phaseAt: str(raw.phaseAt), deadSince: str(raw.deadSince), retriedAt: str(raw.retriedAt), why: str(raw.why) }
}

function coerceWatch(raw: any): Record<string, AutoWatch> {
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    Object.entries(raw).map(([k, w]: [string, any]) => [
      k,
      {
        stoppedSince: str(w?.stoppedSince),
        nudgedAt: str(w?.nudgedAt),
        ...(w?.checkIns > 0 ? { checkIns: Number(w.checkIns) } : {}),
        ...(str(w?.tip) ? { tip: str(w.tip) } : {}),
        ...(w?.background === true ? { background: true } : {}),
        ...(str(w?.unstuckAt) ? { unstuckAt: str(w.unstuckAt) } : {}),
      },
    ]),
  )
}

/** A merge report off the wire or the disk — null when there's nothing usable. */
export function coerceMergeReport(raw: any): AutoMergeReport | null {
  if (!raw || typeof raw !== 'object') return null
  const unmerged = Array.isArray(raw.unmerged)
    ? raw.unmerged
        .map((u: any) => (typeof u === 'string' ? { pr: u, reason: '' } : { pr: str(u?.pr).trim(), reason: str(u?.reason).trim().slice(0, 300) }))
        .filter((u: { pr: string }) => u.pr)
    : []
  return { unmerged, verify: coerceTipVerify(raw.verify) }
}

/** A tip check off the wire or the disk — null when the sweep reported none. A red word of any spelling is red. */
export function coerceTipVerify(raw: any): TipVerify | null {
  if (!raw || typeof raw !== 'object') return null
  const word = str(raw.status).trim().toLowerCase()
  const status = word === 'green' || word === 'ok' || word === 'pass' || word === 'passed' ? 'green' : word === 'red' || word === 'fail' || word === 'failed' ? 'red' : word === 'skipped' ? 'skipped' : null
  if (!status) return null
  const names = (v: unknown) => [...new Set(strs(v).map((k) => k.trim()).filter(Boolean))]
  return {
    status,
    scope: coerceSweepLevel(raw.scope),
    summary: str(raw.summary).trim().slice(0, 600),
    tickets: status === 'red' ? names(raw.tickets) : [],
    failed: status === 'red' ? names(raw.failed).map((k) => k.slice(0, 80)).slice(0, 20) : [],
    ...(typeof raw.flakes === 'number' && Number.isInteger(raw.flakes) && raw.flakes > 0 ? { flakes: raw.flakes } : {}),
  }
}

/**
 * How much the sweep now out (or about to go out) checks on the merged tip.
 * Narrower than full only where a full sweep still covers the tip before the
 * run ships.
 *
 * The plain loop: its own merge is light — its review comes next, and that
 * review's fix merge is full, or, with nothing to merge, the loop's end runs a
 * gate sweep (loopOwesGate). A stop asked for (a one-loop run is one) changes
 * nothing there: the loop still ends past its review, on that full sweep. Its
 * fix merges are always full, held same-file tickets or not.
 *
 * A run plan or a final review, whose end runs an owed gate (fullSweepAhead;
 * asked to stop, in a gate sweep, or past its last one, it is full): a red
 * tip's fix tickets run only the failed suites plus check; the architectural
 * pass's fix merge (the regular review follows), a strays round at the plan's
 * end, and a round that leaves held fixes for another (`tickets`, the
 * project's: fixesLeft) are light; a merge step runs at its level
 * (mergeVerifyOf); a review's last fix merge is full.
 */
export function sweepVerify(
  state: Pick<AutoLoop, 'plan' | 'final' | 'cursor' | 'stopRequested' | 'phase' | 'tipRound' | 'tipGate' | 'gateSweep' | 'endSweep' | 'strayRound' | 'fixTickets' | 'dispatched'> & Partial<Pick<AutoLoop, 'landing'>>,
  world: { tickets: ReadonlyArray<Pick<AutoWorldTicket, 'key' | 'status' | 'hitl'>> } & Pick<AutoWorld, 'verifyCeiling'>,
): SweepLevel {
  if (world.verifyCeiling === 'light') return lightSweepLevel(state)
  if (!state.plan && !state.final) return state.phase === 'merging' ? 'light' : 'full'
  // The merge that lands a taken-in ticket inside an implement step is light, a stop asked for or not: the step goes on
  // after it, and its PRs stay owed the gate (`ungated`) until the step's own merge, or the run's end, has run it.
  if (state.landing && state.phase === 'merging') return 'light'
  if (!fullSweepAhead(state)) return 'full'
  if (mergesNamedRedFixes(state)) return 'failed'
  // …and so is the merge of a red tip's fixes that sweep left (no suites named), inside the same step.
  if (state.phase === 'arch-merging' || state.strayRound || state.landing) return 'light'
  if (state.phase === 'merging-fixes' && fixesLeft(state, world).length) return 'light'
  return state.plan ? mergeVerifyOf(state.plan, state.cursor) : 'full'
}

/**
 * Whether the merge lands a round of a red tip's fixes and nothing else, with
 * the suites that failed named — what a 'failed' sweep needs. A review's own
 * fixes (held same-file ones included) and strays are none, whatever tip
 * rounds the step went through before them.
 */
function mergesNamedRedFixes(state: Pick<AutoLoop, 'phase' | 'tipRound' | 'tipGate'>): boolean {
  return state.phase !== 'merging' && isMergePhase(state.phase) && state.tipRound && state.tipGate?.status === 'red' && state.tipGate.failed.length > 0
}

/**
 * A codebase capped at light checks (`verifyCeiling`): every sweep is light,
 * plain loop and run plan alike, except a round of a red tip's fixes with the
 * failures named, which runs those again plus check — what failed is the
 * check those fixes must pass.
 */
function lightSweepLevel(state: Pick<AutoLoop, 'phase' | 'tipRound' | 'tipGate'>): SweepLevel {
  return mergesNamedRedFixes(state) ? 'failed' : 'light'
}

/**
 * Whether a full sweep still comes after the one going out now, so this one
 * may defer the gate. The run's end is that sweep for every run plan and
 * final review, wherever the cursor is: PRs still owed the gate there
 * (`ungated`) go into the final review's fix merge, or get one gate sweep
 * before the push (owesGateSweep, loopOwesGate). Not when the run was asked to
 * stop (it may end on this tip, so each of its sweeps is full), when this is the gate sweep itself, or once the
 * run's last one has gone out (`endSweep`: it never goes out twice).
 */
export function fullSweepAhead(state: Pick<AutoLoop, 'plan' | 'final' | 'stopRequested' | 'gateSweep' | 'endSweep'>): boolean {
  return (!!state.plan || !!state.final) && !state.stopRequested && !state.gateSweep && !state.endSweep
}

/** What the owed-gate rules read of the world: the tip as it is, and the codebase's cap. */
type GateWorld = Pick<Partial<AutoWorld>, 'tip' | 'verifyCeiling'>

/**
 * Whether the integration tip is still owed the full gate: PRs landed under a
 * light or failed-suites check with no full sweep since — the run's own
 * (`ungated`), or an earlier run's (`tipGate.owed`). The second is what a run
 * turned off after its light merge leaves the next one, wherever the tip has
 * moved meanwhile: `ungated` is the run's, the tip's gate is the branch's, and
 * shipBlocker refuses the push for it. Never a tip a full sweep already passed, nor
 * in a codebase capped at light checks, which has no fuller gate to owe.
 */
function tipOwesGate(state: Pick<AutoLoop, 'ungated' | 'tipGate'>, { tip, verifyCeiling }: GateWorld): boolean {
  if (verifyCeiling === 'light') return false
  const gate = state.tipGate
  const passed = !!tip && gate?.tip === tip && gate.status === 'green' && gate.scope === 'full'
  return !passed && (state.ungated.length > 0 || !!gate?.owed)
}

/**
 * Does the tip owe the full gate before the step at the cursor ends? Yes when
 * it is owed one (tipOwesGate) and nothing later will run it before the run ships: no merge
 * step follows, or the run was asked to stop after this step. Read where a
 * review step ends with nothing to merge (no fix tickets, only HITL ones, or
 * fixes that closed with no PR), where a stopping run's merge step ends, and
 * between steps where the run ends — a stop, or past the last step (planIdleStep).
 * Never once the run's end-of-run gate sweep has gone out (`endSweep`).
 */
export function owesGateSweep(state: Pick<AutoLoop, 'plan' | 'cursor' | 'ungated' | 'tipGate' | 'stopRequested' | 'endSweep'>, world: GateWorld = {}): boolean {
  if (!state.plan || state.endSweep || !tipOwesGate(state, world)) return false
  return state.stopRequested || !state.plan.steps.slice(state.cursor + 1).some((s) => s.kind === 'merge')
}

/**
 * The plan's last step owes the gate (owesGateSweep) and the run is not
 * stopping: its gate sweep waits for the run's end rather than go out now.
 * There the whole-build final review usually starts (finalReviewDue) and its
 * fixes' merge runs the full gate anyway — a gate sweep before it would be a
 * second full sweep for nothing (TICK-1331). So the gate is carried into the
 * final review (enterFinalReview keeps `ungated`), which runs it once at its
 * end when it merged nothing that ran it (loopOwesGate); with no final review,
 * the end-of-run gate sweep runs it between steps as before (planIdleStep).
 */
export function gateWaitsForRunEnd(state: Pick<AutoLoop, 'plan' | 'cursor' | 'stopRequested'>): boolean {
  return !!state.plan && !state.stopRequested && state.cursor >= state.plan.steps.length - 1
}

/**
 * A plain loop or a final review is ending on a tip still owed the full gate
 * (tipOwesGate): the loop's own light merge's PRs, a plan's the final review
 * carried, the architectural fixes', or an earlier run's. No later merge ran one (the review filed nothing,
 * its fixes left nothing to merge, or the sweep could not run). One gate sweep
 * goes out before the loop ends, or before the final review's outcome report
 * and push — once (`endSweep`) — so shipBlocker reads a green full sweep, not
 * a light one. (A run plan's own steps: owesGateSweep.)
 */
export function loopOwesGate(state: Pick<AutoLoop, 'plan' | 'ungated' | 'tipGate' | 'endSweep'>, world: GateWorld = {}): boolean {
  return !state.plan && !state.endSweep && tipOwesGate(state, world)
}

/**
 * `ungated` once a sweep at `level` has reported: a light or failed-suites
 * sweep adds the PRs it landed, a full one that ran (green or red — a red
 * one's fix tickets name them) clears the list, and a full one that could not
 * run leaves it.
 */
export function ungatedAfter(state: Pick<AutoLoop, 'ungated' | 'prs'>, level: SweepLevel, report: AutoMergeReport, ceiling: VerifyCeiling = VERIFY_CEILING_DEFAULT): string[] {
  // Capped at light, a sweep that ran is the codebase's gate: nothing is left owed.
  if (ceiling === 'light') return report.verify && report.verify.status !== 'skipped' ? [] : state.ungated
  if (level !== 'full') {
    const stuck = new Set(report.unmerged.map((u) => u.pr))
    return [...new Set([...state.ungated, ...state.prs.filter((k) => !stuck.has(k))])]
  }
  return report.verify && report.verify.status !== 'skipped' ? [] : state.ungated
}

// ── The world, as one tick sees it ──────────────────────────────────────────

export interface AutoWorldTicket {
  key: string
  status: 'todo' | 'in_progress' | 'done' | 'merged'
  /** ticketIsFrontier — todo, unclaimed, unblocked, ours. */
  frontier: boolean
  /** Every open ticket it waits behind, by key: its blockers and theirs, of any project — what the HITL rule reads (hitlHoldsRun). */
  blockers: readonly string[]
  /** What it is directly blocked by in this project, finished tickets too: an answered HITL one's PR lands before it starts. Left out = none. */
  blockedBy?: readonly string[]
  hitl: boolean
  /** Assigned — an agent claimed it. */
  claimed: boolean
  /** Paused by hand — a Figure-out queue starts it only once the label comes off (left out = not paused). */
  paused?: boolean
  /** An agent's ticket, `hitl` only because it is paused by hand: AFK work still to do, so the jButton's loop doesn't end past it. */
  pausedAfk?: boolean
  /** When it was filed — a ticket filed since the run started may be a stray (strayTickets). Left out = never one. */
  createdAt?: string
  /** When it was finished, null while it is open — a HITL ticket answered after a ticket it blocks was filed held that one (answeredHolders). Left out = not known. */
  completedAt?: string | null
  /** A review finding's file (`finding.file`) — fix tickets on one file run one after another (fileHolds). Left out = none. */
  file?: string
  /** The other files its fix changes (`finding.otherFiles`): any path two fix tickets share holds the later one. */
  otherFiles?: string[]
}

export interface AutoWorldPr {
  key: string
  ticketKey: string
  status: 'open' | 'conflicted' | 'merged' | 'closed'
}

export interface AutoWorld {
  /** The project's tickets. */
  tickets: AutoWorldTicket[]
  /** The project's local PRs. */
  prs: AutoWorldPr[]
  /** The integration branch tip; null when it doesn't resolve. */
  tip: string | null
  /**
   * The commit the integration branch's own work starts from — where it meets
   * its base, the slice base for a stacked build. Only read as a finished
   * build's run is about to end (finalReviewDue), so only gathered then. Left
   * out = not gathered: the tick that finds it due waits for the next one,
   * which gathers it. null = it does not resolve, and the final review is
   * skipped.
   */
  base?: string | null
  /**
   * This loop's review: null when there is none to look at (no key yet),
   * 'missing' when the review store no longer has it. The engine runs in
   * jTicket's own server, so it is never unreachable.
   */
  review: null | 'missing' | { status: string; ticketKeys: string[] }
  /** The tick's clock (ms since epoch) — paces the no-PR re-checks and the watchdog. */
  now: number
  /** When the machine last woke from sleep (ms; 0 or left out = it hasn't slept): no session wrote anything while it slept. */
  wokeAt?: number
  /**
   * herdr's view of each open dispatched ticket's session: 'working', 'stopped'
   * (idle / done / blocked — its turn is over), or 'gone'. A ticket missing
   * here is unknown (herdr down, agent never recorded) and is left alone.
   */
  agents?: Record<string, AutoAgentSeen>
  /** What each of those sessions' transcripts say. One missing here can't be read, and is watched by herdr's word alone. */
  pulses?: Record<string, SessionPulse>
  /** The tip of each stopped one's ticket branch, when it resolves. */
  ticketTips?: Record<string, string>
  /** Orchestrated mode: herdr's view of each dispatched orchestrator, by slot — a slot missing = unknown, left alone. */
  orchestrators?: Record<number, AutoAgentSeen>
  /**
   * herdr's view of the one session the phase waits on (awaitedJob) — a
   * review's is 'gone' when any session it still needs is. Left out = unknown
   * (herdr down, never recorded), left alone.
   */
  job?: AutoAgentSeen
  /**
   * A PR review project: the loop fixes its findings on the local mirror of
   * the PR head. With nothing AFK left on the frontier it is finished (its
   * HITL tickets are findings for the human to read, not work to wait for),
   * and it writes no outcome report.
   */
  reviewProject?: boolean
  /** The codebase's verifyCeiling — 'light': no check it asks for runs a whole suite, so no gate sweep is ever owed. Left out = 'full'. */
  verifyCeiling?: VerifyCeiling
}

export type AutoAgentSeen = 'working' | 'stopped' | 'gone'

export type AutoStep =
  /** `clearsPause`: the run was paused on the human, who has nothing left to do for it — the pause comes off, and the run waits on. */
  | { kind: 'wait'; pending: string[]; note?: string; clearsPause?: true }
  | { kind: 'pause'; reason: AutoPauseReason; detail: string }
  | { kind: 'complete' }
  | { kind: 'turnOff' }
  | { kind: 'startLoop'; tickets: string[]; baseSha: string }
  | { kind: 'dispatchTickets'; keys: string[] }
  | { kind: 'recheckPrs' }
  | { kind: 'enterMerge'; prs: string[] }
  | { kind: 'dispatchMerge'; prs: string[] }
  | { kind: 'enterReview' }
  | { kind: 'startReview' }
  /**
   * A step ends with nothing to merge — a plan's review that filed no fix
   * tickets, or a stopping run's merge step after a narrower sweep — and its
   * tip owes the full gate (owesGateSweep): one sweep with nothing to merge
   * runs it. `end`: the run
   * is ending between steps (a stop, or past its last step), or a plain loop
   * or final review is ending (loopOwesGate) — the sweep is its last (endSweep).
   */
  | { kind: 'gateSweep'; end?: true }
  /** The end-of-run gate sweep is over (and any red tip it found fixed): back between steps, cursor unmoved, where the run ends. */
  | { kind: 'gateSwept' }
  /**
   * `tip`: these are (or include) a red tip's fix tickets — the round counts
   * against TIP_FIX_ROUNDS_MAX. `withHeld`: held same-file fixes go out in the
   * same round, so its merge lands more than the tip's fixes (`tipRound`).
   */
  | { kind: 'enterFix'; tickets: string[]; tip?: boolean; withHeld?: boolean }
  /**
   * AFK tickets filed into the project during the run, outside its lists (strayTickets): one more fixing round over them
   * (pickUpStrays). `landing`: finished tickets whose PRs the round's merge lands, for the strays that wait for them (straysToLand).
   */
  | { kind: 'pickUpStrays'; tickets: string[]; landing?: string[] }
  | { kind: 'finishLoop' }
  /** A finished build: review the whole branch (base…tip) before the run ends. `report`: the outcome report follows it. */
  | { kind: 'enterFinalReview'; base: string; report: boolean }
  /** The final review is over — its fixes merged, or nothing to fix: on to the outcome report, the run's end, or (`loop`) the AFK work a HITL ticket holds, or held until its answer came (heldAtEnd). */
  | { kind: 'finishFinalReview'; tip: string; then: AfterFinalReview }
  | { kind: 'enterReport' }
  | { kind: 'dispatchReport' }
  /** What the watchdog now knows of a ticket's session: `set` is written over its watch. */
  | { kind: 'watch'; key: string; stoppedSince: string; set?: Pick<AutoWatch, 'checkIns' | 'tip' | 'background'> }
  /** `tip`: the ticket branch's tip as it was checked in with. */
  | { kind: 'nudge'; key: string; tip?: string }
  /** Working, and silent for WORK_SILENT_MS: interrupt it and tell it to continue. */
  | { kind: 'unstick'; key: string; silentSince: string }
  | { kind: 'forceClose'; key: string; reason: string }
  /** A fresh phase: make its orchestrator slots, one per share, and dispatch each — but the slots in `later`, whose tickets can't be claimed yet (dispatchOrchestrator, once one can). */
  | { kind: 'dispatchOrchestrators'; shares: string[][]; later?: number[] }
  /** A replaced slot gets a fresh session with the same share — or one made without a session gets its first. */
  | { kind: 'dispatchOrchestrator'; index: number }
  | { kind: 'watchOrchestrator'; index: number; stoppedSince: string }
  | { kind: 'nudgeOrchestrator'; index: number }
  | { kind: 'restartOrchestrator'; index: number; reason: string }
  /** The session a merge, review or report phase waits on was seen dead — or ('') alive again. */
  | { kind: 'watchJob'; deadSince: string }
  /** Paused over a silent job whose report or verdict is in after all (jobLanded): the pause clears, and the next tick applies it. */
  | { kind: 'resumeStalled' }
  /** It stayed dead with nothing reported: close its pane and dispatch it again (retryJob), once per phase. */
  | { kind: 'retryJob'; why: string }
  | { kind: 'enterPlanStep'; phase: 'implementing' | 'merging' | 'reviewing' | 'arch-reviewing' | 'gate'; tickets: string[]; prs: string[]; baseSha: string; tip: string }
  /** `aside`: the step is skipped because all it has left waits behind an open HITL ticket, or for a finished blocker's PR — those tickets are set aside (setAsideOf). */
  | { kind: 'skipPlanStep'; reason: string; tip: string; aside?: AsideRecord }
  /**
   * Run plan, between steps: work no step still to come holds (or one too late for what it blocks) waits behind an open HITL ticket — recorded as set aside
   * (heldWork), nothing else moves. `settled`: set-aside tickets that are finished with nothing left to land, dropped from the record.
   */
  | { kind: 'setAside'; tickets: AsideRecord; settled?: string[] }
  /** The same once a run plan's steps are over, in any phase (heldAfterPlan): recorded in `afterPlan`, nothing else moves. */
  | { kind: 'holdAfterPlan'; tickets: AsideRecord }
  /** Run plan, past its last step: a round of its own over `tickets` — set-aside work its answer freed, or an answered ticket whose PR lands first (takeUp). */
  | { kind: 'takeUp'; tickets: string[] }
  /**
   * Run plan, in an implement step: these open AFK tickets of the project, outside the step, block tickets of it — added to the step and
   * run there (takeIn). ticket → the step's tickets that wait behind it.
   */
  | { kind: 'takeIn'; tickets: TakenInRecord }
  /** Run plan, in an implement step with nothing in flight: a merge sweep lands the PRs of finished taken-in tickets (light), before the tickets they block start. */
  | { kind: 'landTakenIn'; prs: string[] }
  /** That merge is over (and any red tip it found fixed): back to 'implementing' in the same step. */
  | { kind: 'resumeStep' }
  /** Run plan: write the slice report (from…tip) before the implement step at the cursor. */
  | { kind: 'enterSlice'; from: string; tip: string }
  | { kind: 'dispatchSlice' }
  /** The slice report is in: checkpoint the tip it covered and go on to the step. */
  | { kind: 'sliceDone'; tip: string }
  /** `aside`: the implement step ends with these tickets still open — each waits behind an open HITL ticket, and is set aside. */
  | { kind: 'nextPlanStep'; tip: string; aside?: AsideRecord }
  | { kind: 'finishPlan'; report: boolean }

const finished = (t: { status: string } | undefined) => !t || t.status === 'done' || t.status === 'merged'
const landed = (p: AutoWorldPr | undefined) => !p || p.status === 'merged' || p.status === 'closed'
const byKey = (a: string, b: string) => {
  const n = (k: string) => Number(k.split('-').pop())
  return n(a) - n(b) || a.localeCompare(b)
}

/** Finished: done or merged — a ticket that no longer exists counts as finished. */
export { finished as isTicketFinished }
/** Ticket keys in key order, by number (TICK-9 before TICK-10). */
export { byKey as byTicketKey }

/**
 * The one decision a tick makes: given the loop's state and the world, what
 * happens next. Exactly one step per tick — the applier persists it, and the
 * next tick (seconds later) sees the result.
 */
export function planStep(state: AutoLoop, world: AutoWorld): AutoStep {
  // A pause the human has to clear (Retry step) holds everything; waiting on
  // the human's own tickets re-checks itself below.
  // A queue run is one implementing phase with its own ending — and its own reading of a pause.
  if (state.queue) return QUEUE_POLICY[state.queue].step(state, world)
  // …but the pause over a silent job clears itself once what it waited for is in after all.
  const landedLate = jobLanded(state, world)
  if (state.paused && state.paused.reason !== 'waiting-human') {
    return state.paused.reason === 'phase-stalled' && landedLate ? { kind: 'resumeStalled' } : { kind: 'wait', pending: [], note: state.paused.detail }
  }
  // A phase that is waiting on one session (sweep, review, report) runs it
  // again, once, when that session is dead…
  const job = landedLate ? null : jobStep(state, world)
  if (job) return job
  // …and pauses when it has heard nothing for too long, so a lost session costs minutes, not a night.
  const stalled = landedLate ? null : phaseStall(state, world)
  if (stalled) return stalled

  const ticket = (k: string) => world.tickets.find((t) => t.key === k)
  // A plan's steps are over: work a HITL ticket holds is the run's from the moment it is seen, whatever phase it is in.
  const heldSince = heldAfterPlan(state, world)
  if (Object.keys(heldSince).length) return { kind: 'holdAfterPlan', tickets: heldSince }
  // Where the loop would move on to its next phase, a run plan moves on to its next step.
  const plan = !!state.plan
  // …except after the end-of-run gate sweep or strays round, which belong to no step: back between steps, where the run ends.
  // …and the merge that lands a taken-in ticket inside an implement step: back into that step (resumeStep), or past it when it has nothing left (landedStep).
  const nextStep: AutoStep = state.landing ? landedStep(state, world) : state.endSweep || state.strayRound ? { kind: 'gateSwept' } : { kind: 'nextPlanStep', tip: world.tip ?? '' }
  // AFK work filed into the project while the run went on, held by none of its lists (a fix session's follow-up): fixed before the round, loop or run ends.
  const strays = strayStep(state, world)
  // Where a loop would end and the next begin, the final review ends — and the run with it. Strays first.
  // Strays picked up after the outcome report was in: their merge is the run's last word, and it ends (and ships) there.
  // The tip never had the full gate — only light sweeps landed on it: one gate sweep first (loopOwesGate).
  // A session of that last stretch may have filed AFK work behind a HITL ticket, answered since or not: the run isn't over, 'idle' waits on it.
  const held = heldAtEnd(state, world)
  const endLoop: AutoStep = strays
    ? strays
    : loopOwesGate(state, world)
      ? { kind: 'gateSweep', end: true }
      : state.final
        ? { kind: 'finishFinalReview', tip: world.tip ?? '', then: held ? 'loop' : afterFinalReview(state.final) }
        : state.reportedAt && !held
          ? { kind: 'complete' }
          : { kind: 'finishLoop' }

  switch (state.phase) {
    case 'idle': {
      if (plan) return planIdleStep(state, world)
      const open = world.tickets.filter((t) => !finished(t))
      // A HITL ticket was answered with code: its PR lands, as a loop of its
      // own, before the work that waited behind it starts (answeredWithCode).
      // So does the PR of a ticket one had held after a plan, finished by hand (lastStretch does the same).
      const byHand = Object.keys(state.afterPlan ?? {}).filter((k) => prOwed(world, k))
      const answered = state.once || state.stopRequested || world.reviewProject ? [] : [...new Set([...answeredWithCode(world), ...byHand])].sort(byKey)
      if (answered.length && world.tip) return { kind: 'startLoop', tickets: answered, baseSha: world.tip }
      // No open ticket left: the project is finished — write its outcome
      // report, whether or not a stop was asked for (an empty project has
      // nothing to report). Only the human's tickets left, with no AFK ticket
      // behind them: they hold nothing, so the run ends the same way — without
      // the report, which is written once every ticket is finished.
      // …once the build as a whole has been reviewed (finalReviewStep).
      // …and a tip an earlier run left with only a light check has had its full gate (a review project never pushes).
      const owed: AutoStep | null = !world.reviewProject && loopOwesGate(state, world) ? { kind: 'gateSweep', end: true } : null
      const over: AutoStep = state.afterPlan ? { kind: 'finishPlan', report: false } : { kind: 'complete' }
      if (!open.length || finalReviewDue(state, world)) {
        return finalReviewStep(state, world) ?? owed ?? (world.tickets.length && !open.length && !world.reviewProject ? { kind: 'enterReport' } : over)
      }
      // Between loops: nothing is in flight, so a stop takes effect now — on a tip that has had its full gate, as a plan's does (planIdleStep).
      if (state.stopRequested) return owed ?? { kind: 'turnOff' }
      if (!world.tip) return { kind: 'pause', reason: 'no-branch', detail: 'the integration branch does not resolve in the repo' }
      const picked = (t: AutoWorldTicket) => !state.only.length || state.only.includes(t.key)
      const afk = world.tickets.filter((t) => t.frontier && !t.hitl && picked(t)).map((t) => t.key).sort(byKey)
      if (afk.length) return { kind: 'startLoop', tickets: afk, baseSha: world.tip }
      // A review project's remaining tickets are findings nobody is asked to
      // work: with nothing left for an agent, the run is over.
      if (world.reviewProject) return { kind: 'complete' }
      // Nothing to wait for, after a run plan: no HITL ticket held what is left — the plan left it out, or it waits behind one the plan left out. The run ends past it, as the plan would have.
      const waitsFor = open.filter((t) => holdsLoop(state, t))
      if (!waitsFor.length) return owed ?? over
      const detail = idleWaitDetail(state, world, waitsFor)
      // The pause re-checks itself; it is written again only when what it waits on changed (the first of two HITL tickets answered).
      if (state.paused?.reason === 'waiting-human' && state.paused.detail === detail) return { kind: 'wait', pending: open.map((t) => t.key), note: detail }
      return { kind: 'pause', reason: 'waiting-human', detail }
    }

    case 'implementing':
    case 'fixing':
    case 'arch-fixing': {
      const keys = phaseTickets(state)
      // …less one the step took in for a HITL ticket alone and can no longer bring to its end (letGo): it holds nothing.
      const pending = keys.filter((k) => !finished(ticket(k)) && !(plan && state.phase === 'implementing' && letGo(state, k, world.tickets)))
      // A fix ticket that shares a file with an earlier one waits for that one to
      // merge: this round neither runs nor waits on it, and the merge sweep
      // sends it out in the next (fileHolds).
      const holds = fileHolds(state, world)
      // HITL tickets are the human's: never dispatched, and waited on only while they hold the run (waitedOn).
      const afk = pending.filter((k) => !ticket(k)?.hitl && !holds.has(k))
      // Who runs what: the orchestrators' tickets, and everyone else's own agent — side by side.
      const orch = orchestratedKeys(state, afk)
      const solo = afk.filter((k) => !orch.includes(k))
      // A run plan's ticket goes out once it's on the frontier — one still
      // blocked, or claimed by hand, waits its turn — and only while the
      // step has a session free for it (the plain loop runs them all at once).
      // …nor one whose finished blocker still has a PR to land: its branch would be cut without that code (unlandedInStep).
      const unlanded = afk.filter((k) => !state.dispatched[k] && unlandedInStep(state, world, k).length)
      const { ready: toDispatch, queued } = soloQueue(state, world, solo.filter((k) => !unlanded.includes(k)))
      if (toDispatch.length) return { kind: 'dispatchTickets', keys: toDispatch }
      // A run plan's step whose ticket waits behind an open AFK ticket of the
      // project outside the step takes that ticket in and runs it — a chain
      // whole (outsideBlockers). Behind a ticket the run can't start it pauses
      // instead, below, once nothing of the step can move.
      const inStep = plan && state.phase === 'implementing'
      // For its HITL tickets too: no other step would run what they wait behind.
      const outside = inStep ? outsideBlockers(state, world, pending) : NO_OUTSIDE
      if (Object.keys(outside.take).length) return { kind: 'takeIn', tickets: outside.take }
      // Busy: an AFK ticket of the step in work — a session of the run's out, or in progress by hand — or able to start:
      // on the frontier with nothing to land first (an own agent queued for a session, an orchestrator's nobody has claimed yet).
      const busy = pending.some((k) => {
        const t = ticket(k)
        return !!t && !t.hitl && (!!state.dispatched[k] || t.status === 'in_progress' || (t.frontier && !t.paused && !unlanded.includes(k)))
      })
      // A taken-in ticket is finished and its PR open: it lands here, inside the
      // step, before the ticket it blocks starts — once the step is not busy,
      // so no session is left unwatched, and no orchestrator mid-claim, while the sweep runs.
      const toLand = inStep && !busy ? takenInToLand(state, world, unlanded) : []
      if (toLand.length) return { kind: 'landTakenIn', prs: toLand }
      // A run plan's step, all it still holds waiting behind an open HITL
      // ticket (or being that ticket): those are set aside and the step ends —
      // the later steps go on, and the run waits for the answer after its last
      // one (setAsideOf). One ticket that can still start, or is in work, and it doesn't.
      const human = waitedOn(pending, world.tickets)
      // …and those the human can be asked for now: not before what the step took in for them has landed.
      const asked = askedFor(state, pending, world.tickets)
      const holding = state.phase === 'implementing' ? pending.filter((k) => !ticket(k)?.hitl || human.includes(k)) : afk
      const aside = plan && state.phase === 'implementing' ? setAsideOf(state, world, holding) : {}
      const allAside = holding.length > 0 && holding.every((k) => k in aside)
      const stepEnd: AutoStep = allAside ? { kind: 'nextPlanStep', tip: world.tip ?? '', aside } : nextStep
      // An orchestrator is started, watched and replaced only for tickets it may claim (claimVerdict refuses an unlanded one).
      const claimable = orch.filter((k) => !unlanded.includes(k))
      // …nor for one that waits behind an open HITL ticket (heldInStep).
      const behindHuman = claimable.filter((k) => heldInStep(state, world, aside, k).length)
      // …nor for one that waits behind a ticket the step took in, or one the run can't start (outsideBlockers).
      const behindOutside = (k: string) => outside.held.some((h) => h.ticket === k) || !!ticket(k)?.blockers.some((b) => b in state.takenIn)
      const startable = claimable.filter((k) => !behindHuman.includes(k) && !behindOutside(k))
      if (startable.length && !allAside) {
        const step = orchestratorStep(state, world, startable, orch)
        if (step) return step
      }
      const watched = watchStep(state, world, pending.filter((k) => !orch.includes(k)))
      if (watched) return watched
      // A review's HITL finding (a decision for the human) never holds the
      // AFK fixes beside it: once those are done they merge and the run moves
      // on, and the decision stays open for the human — a plain loop then
      // waits on it between loops only when AFK work is blocked by it, as an
      // implementing phase does on a HITL ticket of its own (waitedOn): one
      // that holds nothing is left open, and the step ends without it.
      if (holding.length && !allAside) {
        // Nothing of the step can move, and a ticket of it waits behind one the
        // run can't start: the run says so and stops there, rather than stand
        // with no message (DOC-415, Decision 6). Not while the step waits on
        // you for a HITL ticket of its own, which is said already and clears
        // itself with the answer, nor while a ticket someone claimed by hand is theirs to finish.
        const moving = busy || pending.some((k) => !ticket(k)?.hitl && !!ticket(k)?.claimed)
        if (outside.held.length && !moving && !asked.length) return { kind: 'pause', reason: 'blocked-outside', detail: blockedOutsideDetail(outside.held) }
        const held = solo.filter((k) => !state.dispatched[k] && !ticket(k)?.frontier && !queued.includes(k))
        const note = [
          asked.length ? `waiting on you for ${asked.join(', ')} (HITL)` : '',
          queued.length ? `${queued.join(', ')} queued — ${queued.length === 1 ? 'starts' : 'start'} as a session frees` : '',
          held.length ? `${held.join(', ')} ${held.length === 1 ? 'is' : 'are'} blocked or claimed — dispatched once free` : '',
          ...unlanded.filter((k) => !held.includes(k)).map((k) => `${k} waits for the pull request of ${unlandedInStep(state, world, k).join(', ')} to land — ${k in aside || !inStep ? 'set aside when the step ends' : 'the run lands it once nothing else of the step is in work'}`),
          ...behindHuman.map((k) => `${k} waits behind ${heldInStep(state, world, aside, k).join(', ')}${k in aside ? ' — set aside when the step ends' : ''}`),
          holds.size ? fileHoldNote(holds) : '',
        ].filter(Boolean).join('; ')
        return { kind: 'wait', pending, ...(note ? { note } : {}) }
      }
      // The end of a fixing round: strays filed meanwhile go out in it before its merge.
      if (state.phase !== 'implementing' && strays) return strays
      const prs = world.prs
        .filter((p) => keys.includes(p.ticketKey) && sweepable(p, world.tickets))
        .map((p) => p.key)
        .sort(byKey)
      // A run plan merges only where the human put a merge step — except a
      // review step's own fixes, which land inside the step.
      if (prs.length) return plan && state.phase === 'implementing' ? stepEnd : { kind: 'enterMerge', prs }
      // Nothing of the step ran — it only set its tickets aside: no PR is on its way.
      if (allAside && !Object.keys(state.dispatched).length) return stepEnd
      // No PR yet. Look again NO_PR_RETRIES times, NO_PR_RECHECK_MS apart,
      // before deciding this phase had nothing to merge.
      // (first look at 0s, retries at 20s and 40s; the 40s one skips).
      const due = state.prCheckAt ? Date.parse(state.prCheckAt) + NO_PR_RECHECK_MS : 0
      if (world.now < due) return { kind: 'wait', pending: [], note: 'every ticket is finished but no PR has shown up yet' }
      if (state.prChecks < NO_PR_RETRIES) return { kind: 'recheckPrs' }
      // The architectural fixes are in (or there were none to merge): on to the regular reviewers.
      if (state.phase === 'arch-fixing') return { kind: 'enterReview' }
      // A review whose findings left nothing to merge (HITL only, or closed with no PR): its tip owes the gate as if it had filed none.
      if (plan && state.phase === 'fixing' && !state.strayRound && currentPlanStep(state)?.kind === 'review' && owesGateSweep(state, world) && !gateWaitsForRunEnd(state)) return { kind: 'gateSweep' }
      if (plan) return state.phase === 'implementing' ? stepEnd : nextStep
      return state.phase === 'implementing' ? { kind: 'enterReview' } : endLoop
    }

    case 'merging':
    case 'merging-fixes':
    case 'arch-merging': {
      const next: AutoStep =
        state.phase === 'arch-merging' ? { kind: 'enterReview' } : plan ? nextStep : state.phase === 'merging' ? { kind: 'enterReview' } : endLoop
      const pending = state.prs.filter((k) => !landed(world.prs.find((p) => p.key === k)))
      if (!state.mergeDispatchedAt) {
        if (pending.length) return { kind: 'dispatchMerge', prs: pending }
        // Retried after its sweep went silent: the PRs may all have landed, but
        // the tip check never reported — the sweep runs again for it. A gate
        // sweep has nothing to merge: it goes out for the tip check alone.
        return state.resweep || state.gateSweep ? { kind: 'dispatchMerge', prs: state.prs } : next
      }
      // The sweep says when it's finished; until then it may still be rebasing.
      if (!state.mergeReportedAt) return { kind: 'wait', pending, note: 'waiting for the merge sweep to report back' }
      if (pending.length) {
        const why = (state.mergeReport?.unmerged ?? [])
          .filter((u) => pending.includes(u.pr) && u.reason)
          .map((u) => `${u.pr}: ${u.reason}`)
        return {
          kind: 'pause',
          reason: 'merge-incomplete',
          detail: `the merge sweep finished but ${pending.join(', ')} did not land${why.length ? ` (${why.join('; ')})` : ''} — Retry step sweeps ${pending.length === 1 ? 'it' : 'them'} again`,
        }
      }
      // The sweep ran the codebase's gate on the merged tip. Red: its fix
      // tickets are worked before anything builds on the tip.
      const verify = state.mergeReport?.verify
      if (verify?.status === 'red') {
        const red = verify.tickets.filter((k) => ticket(k) && !finished(ticket(k))).sort(byKey)
        const said = verify.summary ? `: ${verify.summary}` : ''
        if (!red.length && !verify.tickets.length) {
          return { kind: 'pause', reason: 'tip-red', detail: `the merge sweep found the integration tip red and filed no fix ticket${said} — ${TIP_RED_WAY_ON}` }
        }
        if (red.length) {
          if (state.tipRounds >= TIP_FIX_ROUNDS_MAX) {
            return { kind: 'pause', reason: 'tip-red', detail: `the integration tip is still red after ${state.tipRounds} fix round${state.tipRounds === 1 ? '' : 's'} (${red.join(', ')} open)${said} — ${TIP_RED_WAY_ON}` }
          }
          // A plain loop's review is next and has a fix phase of its own: the
          // tickets ride along with its findings (enterReview keeps them).
          if (!plan && state.phase === 'merging') return next
          // Fixes this round had held for the same file are still in its list, so they go out beside the tip's.
          const held = state.phase === 'merging' ? [] : fixesLeft(state, world).filter((k) => !red.includes(k))
          return { kind: 'enterFix', tickets: red, tip: true, ...(held.length ? { withHeld: true } : {}) }
        }
      }
      // Fix tickets held for an earlier fix on the same file (fileHolds): that
      // one has landed now, so they go out in a new round from this tip.
      const later = state.phase === 'merging' ? [] : fixesLeft(state, world)
      if (later.length) return { kind: 'enterFix', tickets: later }
      // A stop was asked after this sweep went out narrower than full: the run
      // ends on this tip, so it gets the full gate first (once — a gate sweep
      // that could not run doesn't go round again).
      // (Not inside an implement step, where the sweep only landed a taken-in ticket: the step goes on, and the run's end runs the gate.)
      if (plan && state.phase !== 'arch-merging' && !state.gateSweep && !state.landing && state.stopRequested && owesGateSweep(state, world)) return { kind: 'gateSweep' }
      return next
    }

    case 'reviewing':
    case 'arch-reviewing': {
      const arch = state.phase === 'arch-reviewing'
      if (!state.reviewRequestedAt) {
        // Nothing landed this loop (every ticket finished without a PR) — nothing to review.
        if (world.tip && world.tip === state.baseSha) return plan ? nextStep : endLoop
        return { kind: 'startReview' }
      }
      if (!state.reviewKey) {
        return { kind: 'pause', reason: 'review-failed', detail: 'a review was asked for but its key was never recorded — Retry step asks again' }
      }
      if (world.review === 'missing' || !world.review) {
        return { kind: 'pause', reason: 'review-failed', detail: `review ${state.reviewKey} no longer exists — Retry step starts a new one` }
      }
      if (world.review.status !== 'ticketed') return { kind: 'wait', pending: [state.reviewKey] }
      // A red tip's fix tickets from the loop's own merge are fixed alongside the review's findings.
      const tip = state.tipTickets.filter((k) => ticket(k) && !finished(ticket(k)))
      const fixes = [...new Set([...world.review.ticketKeys, ...tip])].sort(byKey)
      if (fixes.length) return { kind: 'enterFix', tickets: fixes, ...(tip.length ? { tip: true } : {}) }
      // The architectural pass found nothing to fix: straight on to the regular reviewers.
      if (arch) return { kind: 'enterReview' }
      // Nothing to fix, so no fix merge runs the full gate: when no merge step
      // follows either, the reviewed tip gets one full sweep before the run
      // ships — at the run's end when this is its last step (gateWaitsForRunEnd).
      if (plan && owesGateSweep(state, world) && !gateWaitsForRunEnd(state)) return { kind: 'gateSweep' }
      return plan ? nextStep : endLoop
    }

    case 'slice-reporting': {
      if (!state.sliceDispatchedAt) return { kind: 'dispatchSlice' }
      if (!state.slicedAt) return { kind: 'wait', pending: [], note: 'waiting for the slice report session to report back' }
      return { kind: 'sliceDone', tip: world.tip ?? state.sliceFrom }
    }

    case 'gate': {
      if (state.gatePassed) return nextStep
      const note = state.plan?.steps[state.cursor]?.note
      return { kind: 'wait', pending: [], note: `gate — press Continue when you're ready${note ? `: ${note}` : ''}` }
    }

    case 'reporting': {
      if (!state.reportDispatchedAt) return { kind: 'dispatchReport' }
      if (!state.reportedAt) return { kind: 'wait', pending: [], note: 'waiting for the outcome report session to report back' }
      // A ticket filed while the report was being written — the last window
      // before the push — is a stray like any other: fixed and merged (a full
      // sweep) before the run ships. The report is in and stays as written;
      // with `reportedAt` kept, the strays round ends the run (endLoop), with
      // no second final review or report.
      if (strays) return strays
      // …and one behind a HITL ticket is waited for between loops, like any other.
      return held ? { kind: 'finishLoop' } : { kind: 'complete' }
    }
  }
}

/** Would a merge sweep take this PR? One still to land — but never an open HITL ticket's: that is work in progress in the human's hands. */
function sweepable(p: AutoWorldPr, tickets: readonly AutoWorldTicket[]): boolean {
  const t = tickets.find((x) => x.key === p.ticketKey)
  return !landed(p) && (!t?.hitl || finished(t))
}

/** The finished HITL tickets with a PR still to land that open work was blocked by — AFK work, or a HITL ticket that holds the run. */
function answeredWithCode(world: Pick<AutoWorld, 'tickets' | 'prs'>): string[] {
  const waiting = world.tickets.filter((t) => !finished(t) && (!t.hitl || hitlHoldsRun(t.key, world.tickets)))
  return world.tickets
    .filter((t) => t.hitl && finished(t) && world.prs.some((p) => p.ticketKey === t.key && !landed(p)) && waiting.some((w) => w.blockedBy?.includes(t.key)))
    .map((t) => t.key)
    .sort(byKey)
}

/** What a one-loop run between loops names as the human's: the HITL tickets on the frontier. It ends where it was told to, so the hold rule isn't asked. */
function hitlOnFrontier(tickets: ReadonlyArray<HoldTicket & Pick<AutoWorldTicket, 'frontier'>>): string[] {
  return tickets.filter((t) => !finished(t) && t.frontier && t.hitl && !t.paused).map((t) => t.key).sort(byKey)
}

/**
 * Of a phase's open tickets, the ones it waits on the human for: a HITL ticket
 * that holds the run (hitlHoldsRun), and one paused by hand, which the phase
 * can't finish without and Unpause sets going.
 */
function waitedOn(open: readonly string[], tickets: readonly HoldTicket[]): string[] {
  return open.filter((k) => {
    const t = tickets.find((x) => x.key === k)
    return !!t?.hitl && (!!t.paused || hitlHoldsRun(k, tickets))
  })
}

/**
 * Of those (waitedOn), the ones the human can be asked for now. Not a HITL
 * ticket the step took a ticket in for that has not merged yet: the run is
 * working on what it waits behind, and its branch would be cut without that
 * code. (Taken in, finished with no PR, it never merges — the step then goes
 * past the HITL ticket as soon as nothing else of it is in work.) What the
 * step's note, the pages (humanWait) and the standstill (hitlStandstill) all read.
 */
function askedFor(state: Pick<AutoLoop, 'takenIn' | 'dispatched'>, open: readonly string[], tickets: readonly HoldTicket[]): string[] {
  const find = (k: string) => tickets.find((t) => t.key === k)
  const worksOn = (key: string) =>
    Object.keys(state.takenIn).some((k) => {
      const t = find(k)
      return !!t && t.status !== 'merged' && (state.takenIn[k]!.includes(key) || find(key)!.blockers.includes(k)) && !letGo(state, k, tickets)
    })
  return waitedOn(open, tickets).filter((k) => !worksOn(k))
}

/**
 * Where a run would end — its final review over, its outcome report in — is
 * there AFK work left behind a HITL ticket? Then it goes on between loops
 * instead: waits for the answer, runs the work, and ends after that. Also when
 * the answer came while that last stretch still ran and something else blocks
 * the work (answeredHolders): idleWait then names what does. After a
 * run plan too: its final review has dropped `state.plan` (enterFinalReview),
 * so the plain loop takes it from there, and a plan still set is one mid-step.
 * Not a run asked to stop, which ends where it was told to, nor a PR review project's.
 */
function heldAtEnd(state: AutoLoop, world: AutoWorld): boolean {
  if (state.plan || state.stopRequested || world.reviewProject) return false
  const holds = world.tickets.some((t) => hitlHoldsRun(t.key, world.tickets))
  // After a plan: work seen held earlier, paused or picked up since.
  const recorded = !!state.afterPlan && world.tickets.some((t) => !finished(t) && holdsLoop(state, t))
  return holds || recorded || world.tickets.some((t) => answeredHolders(t, world.tickets, state.runStartedAt).length > 0)
}

/**
 * After a run plan (`afterPlan`): the open AFK work a HITL ticket holds, or
 * held until its answer came (answeredHolders), not recorded yet — {} for any
 * other run. In progress too: the run waited for its HITL ticket, so it does
 * not end past the work once that is answered.
 */
function heldAfterPlan(state: Pick<AutoLoop, 'afterPlan' | 'runStartedAt'>, world: Pick<AutoWorld, 'tickets'>): AsideRecord {
  const out: AsideRecord = {}
  if (!state.afterPlan) return out
  for (const t of world.tickets) {
    if (finished(t) || t.hitl || t.key in state.afterPlan) continue
    const open = holdersOf(t.key, world.tickets)
    const holders = open.length ? open : answeredHolders(t, world.tickets, state.runStartedAt)
    if (holders.length) out[t.key] = holders.sort(byKey)
  }
  return out
}

/**
 * Is this open ticket one the run waits for between loops, when it can't be
 * started? Any, for the jButton's loop — and only what a HITL ticket held, for
 * a run that came from a plan (`afterPlan`).
 */
function holdsLoop(state: Pick<AutoLoop, 'afterPlan'>, t: AutoWorldTicket): boolean {
  return !state.afterPlan || (t.key in state.afterPlan && (!t.hitl || !!t.pausedAfk))
}

/** Why the plain loop, between loops with nothing it can start, waits on the human. `open`: the tickets it waits for (holdsLoop). */
function idleWaitDetail(state: AutoLoop, world: AutoWorld, open: AutoWorldTicket[]): string {
  // Cut to what a pause keeps: compared whole on the next tick, a longer one would never read as unchanged.
  return idleWait(state, world, open).slice(0, PAUSE_DETAIL_MAX)
}

function idleWait(state: AutoLoop, world: AutoWorld, open: AutoWorldTicket[]): string {
  if (state.only.length) return `none of the picked tickets (${state.only.join(', ')}) is on the AFK frontier any more — turn auto off and pick again`
  const once = state.once ? hitlOnFrontier(world.tickets) : []
  if (once.length) return `only HITL tickets are on the frontier (${once.join(', ')}) — work them and the loop carries on`
  const holders = state.once ? [] : holdersNow(world.tickets)
  if (holders.length) {
    const behind = behindHolders(holders, world.tickets)
    return `nothing else can start: ${behind.join(', ')} ${behind.length === 1 ? 'waits' : 'wait'} behind ${holders.join(', ')} (HITL) — work ${holders.length === 1 ? 'it' : 'them'} and the loop carries on`
  }
  // What the open work waits behind, named: a ticket paused by hand, one this run can never start, one somebody is on.
  const other = otherHolds(open.filter((t) => !t.paused).map((t) => t.key), world.tickets)
  const paused = [...new Set([...open.filter((t) => t.paused && t.frontier).map((t) => t.key), ...other.paused.by])].sort(byKey)
  const waits = [
    paused.length ? `${paused.join(', ')} ${paused.length === 1 ? 'is' : 'are'} paused by hand, and nothing else can start — unpause and the loop carries on` : '',
    other.elsewhere.keys.length ? untilFinished(other.elsewhere, "which this run can't start", 'the loop carries on') : '',
    other.working.keys.length ? untilFinished(other.working, 'in progress or claimed', 'the loop carries on') : '',
  ].filter(Boolean)
  if (waits.length) return waits.join('; ')
  return `no AFK ticket is on the frontier — ${open.length} open ticket${open.length === 1 ? '' : 's'} are claimed or blocked`
}

/**
 * A research run's one decision (Run research): its tickets were fixed when it
 * started, so the world is read only for them — a ticket filed since is not
 * this run's. The queue and the watchdog are the implement step's: own-agent
 * tickets go out in key order while a session is free (soloQueue), a HITL or
 * paused one is waited on and never dispatched, a stopped session is checked
 * in with and a gone one's ticket closed (watchStep). Every ticket finished →
 * the run is over, and nothing follows it. A stop starts no further ticket
 * and ends the run once the sessions it has in flight are finished. A pause (a
 * dispatch that failed) holds only the queue until Retry: the sessions already
 * out are still watched, and the run can still finish or be stopped.
 */
export function researchStep(state: AutoLoop, world: AutoWorld): AutoStep {
  const ticket = (k: string) => world.tickets.find((t) => t.key === k)
  const pending = state.tickets.filter((k) => !finished(ticket(k)))
  if (!pending.length) return { kind: 'complete' }
  // A ticket held at the findings gate has no session left: not in flight, never watched again.
  const { gated, flying } = queueInFlight(state, pending)
  // One made HITL or paused after its session started still holds that session.
  const solo = pending.filter((k) => state.dispatched[k] || !ticket(k)?.hitl)
  const queueOnHold = !!state.paused && state.paused.reason !== 'waiting-human'
  let queued: string[] = []
  if (state.stopRequested) {
    if (!flying.length) return { kind: 'turnOff' }
  } else if (!queueOnHold) {
    const queue = soloQueue(state, world, solo)
    if (queue.ready.length) return { kind: 'dispatchTickets', keys: queue.ready }
    queued = queue.queued
  }
  const watched = watchStep(state, world, flying, { checkIn: QUEUE_POLICY.research.checkIn })
  if (watched) return watched
  if (state.stopRequested) return { kind: 'wait', pending: flying, note: `stopping — no further ticket starts; waiting for ${flying.join(', ')} to finish` }
  if (queueOnHold) return { kind: 'wait', pending, note: state.paused!.detail }
  const human = pending.filter((k) => !solo.includes(k))
  const stuck = solo.filter((k) => !state.dispatched[k] && !queued.includes(k))
  const note = [
    gated.length ? `waiting on you for ${gated.join(', ')}: ${gated.length === 1 ? 'its session is' : 'their sessions are'} gone and the findings fail the sources check — fix the findings document and mark it done` : '',
    human.length ? `waiting on you for ${human.join(', ')} (HITL or paused)` : '',
    queued.length ? `${queued.join(', ')} queued — ${queued.length === 1 ? 'starts' : 'start'} as a session frees` : '',
    stuck.length ? `${stuck.join(', ')} ${stuck.length === 1 ? 'is' : 'are'} blocked or already claimed — dispatched once free` : '',
  ].filter(Boolean).join('; ')
  return { kind: 'wait', pending, ...(note ? { note } : {}) }
}

/**
 * A queue run's open tickets split by what its session left: `gated` — held
 * open for the human because their session was gone (a research ticket whose
 * findings fail the sources check, a Figure-out the human didn't finish) —
 * and `flying`, the dispatched rest.
 */
export function queueInFlight(state: Pick<AutoLoop, 'dispatched' | 'gated'>, pending: string[]): { gated: string[]; flying: string[] } {
  const gated = pending.filter((k) => state.gated.includes(k))
  return { gated, flying: pending.filter((k) => state.dispatched[k] && !gated.includes(k)) }
}

/**
 * A Figure-out queue's tickets in progress with no session of the run's: one
 * launched by hand from the board, or a held one the human launched again
 * before the run took its session on (adoptQueueSession). They hold the queue
 * like a grilling of its own, and a Stop waits for them. The engine and the
 * view read this one rule.
 */
export function queueByHand(state: Pick<AutoLoop, 'dispatched' | 'gated'>, tickets: ReadonlyArray<Pick<AutoWorldTicket, 'key' | 'status'>>, pending: string[]): string[] {
  const { flying } = queueInFlight(state, pending)
  return pending.filter((k) => !flying.includes(k) && tickets.find((t) => t.key === k)?.status === 'in_progress')
}

/**
 * A queue run taking on `agent`, a session of one of its tickets it didn't
 * start — a held Figure-out the human launched again, or one of its set
 * launched by hand: it is no longer held, it is the run's session in flight
 * (Stop waits for it, the watchdog watches it — asking, or gone and held
 * again), with a fresh watch. Mutates `auto`; false when the ticket isn't of
 * the run's set or the session is already the one recorded.
 */
export function adoptQueueSession(auto: AutoLoop, key: string, agent: string, at: string): boolean {
  if (!auto.tickets.includes(key)) return false
  if (auto.dispatched[key] && !auto.gated.includes(key) && auto.agents[key] === agent) return false
  const { [key]: _old, ...watch } = auto.watch
  auto.gated = auto.gated.filter((k) => k !== key)
  auto.dispatched = { ...auto.dispatched, [key]: at }
  auto.agents = { ...auto.agents, [key]: agent }
  auto.watch = watch
  return true
}

/**
 * A plan's Figure-out queue's one decision (Grill Figure-outs). Its tickets
 * were fixed when it started. They go out one at a time, in key order: the
 * next starts only once nothing of the set is in flight — a session of the
 * run's, or a ticket of its set someone launched by hand — and only once it is
 * on the frontier (a blocked or claimed one is passed over until it is free).
 * A session seen stopped is a grilling asking the human: it is recorded
 * (`watch`), never checked in with. A session gone with its ticket open
 * leaves the ticket held for the human (forceClose → held, server side) and
 * the queue moves on past it. A ticket of the set in progress by hand — a
 * held one launched again, or one launched from the board — holds the queue
 * until the server takes its session on as the run's (adoptQueueSession):
 * then it is watched like the run's own, and held again if its session goes.
 * Every ticket finished → the run is over, and nothing follows it. A stop
 * starts nothing further and ends the run once every grilling of the set
 * still going — the run's or launched by hand — is finished. A pause (a dispatch that failed) holds the queue until
 * Retry.
 */
export function figureOutStep(state: AutoLoop, world: AutoWorld): AutoStep {
  const ticket = (k: string) => world.tickets.find((t) => t.key === k)
  const pending = state.tickets.filter((k) => !finished(ticket(k)))
  if (!pending.length) return { kind: 'complete' }
  const { gated, flying } = queueInFlight(state, pending)
  // Anything of the set in progress with no session of the run's holds the queue — launched by
  // hand, or a held ticket the human launched again (holding put it back to todo) before the
  // server took its session on (adoptQueueSession).
  const byHand = queueByHand(state, world.tickets, pending)
  // Held and not launched again: what waits on the human.
  const held = gated.filter((k) => !byHand.includes(k))
  const queueOnHold = !!state.paused && state.paused.reason !== 'waiting-human'
  const next = figureOutNext(state, world, pending)
  // A stop waits for every grilling of the set still going, the run's or launched by hand.
  const stillGrilling = [...flying, ...byHand]
  if (state.stopRequested) {
    if (!stillGrilling.length) return { kind: 'turnOff' }
  } else if (!queueOnHold && flying.length + byHand.length < QUEUE_POLICY['figure-out'].sessions && next) {
    return { kind: 'dispatchTickets', keys: [next] }
  }
  const watched = watchStep(state, world, flying, { checkIn: QUEUE_POLICY['figure-out'].checkIn })
  if (watched) return watched
  if (state.stopRequested) return { kind: 'wait', pending: stillGrilling, note: `stopping — no further Figure-out starts; waiting for ${stillGrilling.join(', ')} to finish` }
  if (queueOnHold) return { kind: 'wait', pending, note: state.paused!.detail }
  const note = [
    flying.length ? `grilling ${flying.join(', ')}` : '',
    byHand.length ? `${byHand.join(', ')} in progress, launched by hand` : '',
    held.length ? `waiting on you for ${held.join(', ')}: ${held.length === 1 ? 'its session is' : 'their sessions are'} gone with the ticket open — launch it again, or finish it with its decision doc` : '',
    !flying.length && !byHand.length && !next && pending.length > held.length ? 'nothing left it can start: the rest are blocked or claimed' : '',
  ].filter(Boolean).join('; ')
  return { kind: 'wait', pending, ...(note ? { note } : {}) }
}

/** The Figure-out queue's next ticket to start: the first of its set not yet started, not held, on the frontier — null when none is. */
export function figureOutNext(state: Pick<AutoLoop, 'dispatched' | 'gated'>, world: Pick<AutoWorld, 'tickets'>, pending: string[]): string | null {
  return pending.find((k) => {
    const t = world.tickets.find((x) => x.key === k)
    return !state.dispatched[k] && !state.gated.includes(k) && !!t?.frontier && !t.paused
  }) ?? null
}

/** A queue run starting: on, already in its one phase, over `tickets` — its queue, in key order. */
export function startQueueRun(queue: QueueKind, prev: AutoLoop | null | undefined, tickets: string[], at: string): AutoLoop {
  return {
    ...newAutoLoop(at, prev),
    enabled: true,
    ended: null,
    queue,
    // One session per ticket, never an orchestrator — whatever an older record says.
    orchestration: { ...DEFAULT_ORCHESTRATION },
    phase: 'implementing',
    tickets: [...tickets].sort(byKey),
  }
}

/** A queue run's history record: its kind, the set it was started over, and when it ran. */
export function queueRunRecord(state: AutoLoop & { queue: QueueKind }, at: string): AutoLoopRecord {
  return {
    loop: state.loop,
    tickets: state.tickets,
    fixTickets: [],
    ...(state.forced.length ? { forced: state.forced } : {}),
    queue: state.queue,
    reviewKey: null,
    startedAt: state.loopStartedAt,
    endedAt: at,
  }
}

/** A queue run ending — finished, stopped or turned off — leaves its record; any other run is returned as it is. */
export function withQueueHistory(state: AutoLoop, at: string): AutoLoop {
  if (!state.queue) return state
  return { ...state, history: [...state.history, queueRunRecord(state as AutoLoop & { queue: QueueKind }, at)].slice(-AUTO_HISTORY_CAP) }
}

// ── Queue kinds ─────────────────────────────────────────────────────────────

/** A queue run's kind (`auto.queue`): Run research, or a plan's Grill Figure-outs. */
export type QueueKind = 'research' | 'figure-out'
export const QUEUE_KINDS: readonly QueueKind[] = ['research', 'figure-out']

/**
 * Everything the engine does differently by queue kind — read here, never by
 * testing the kind at the site. A new kind is a new row (the Record makes it
 * a type error to leave one out), plus its row in the server's QUEUE_SESSIONS
 * (its hand-off text and runner pins).
 */
export interface QueuePolicy {
  /** What the run is called in a refusal or a note ("a research run is on…"). */
  name: string
  /** Sessions it holds at once — the rest of its set waits in key order. */
  sessions: number
  /** Its tickets are worked with no branch cut: no ticket branch, no worktree, no PR. */
  branchless: boolean
  /** Its end pushes the integration branch and opens the roll-up PR (shipRun). */
  ships: boolean
  /** A session seen stopped with its ticket open is checked in with, and one hung mid-turn interrupted — else the pane is the human's: a stop is it asking, only recorded, and nothing is ever typed there. */
  checkIn: boolean
  /**
   * A session gone with its ticket open: 'close' — closed the watchdog's way
   * (forceCloseOrHold: on a research project only through the findings gate,
   * left open and held when it fails); 'hold' — never closed, left open and
   * held for the human.
   */
  gone: 'close' | 'hold'
  /** While it is on, the project's AFK tickets are its own to start — a hand dispatch of one is refused. */
  ownsAfk: boolean
  /** What it waits on the human for (humanWait): 'hitl' — its HITL tickets, never dispatched; 'held' — only tickets held after their session went (it starts its HITL ones itself). */
  waitsOn: 'hitl' | 'held'
  /** Its one decision per tick. */
  step: (state: AutoLoop, world: AutoWorld) => AutoStep
}

export const QUEUE_POLICY: Readonly<Record<QueueKind, QueuePolicy>> = {
  research: {
    name: 'research run',
    sessions: STEP_SESSIONS_MAX,
    branchless: true,
    ships: false,
    checkIn: true,
    gone: 'close',
    ownsAfk: true,
    waitsOn: 'hitl',
    step: researchStep,
  },
  'figure-out': {
    name: 'Figure-out queue',
    sessions: 1,
    branchless: true,
    ships: false,
    checkIn: false,
    gone: 'hold',
    ownsAfk: false,
    waitsOn: 'held',
    step: figureOutStep,
  },
}

/** The policy of the queue run `auto` is — null when it isn't one (or auto is missing). */
export function queuePolicy(auto: Pick<AutoLoop, 'queue'> | null | undefined): QueuePolicy | null {
  return auto?.queue ? QUEUE_POLICY[auto.queue] : null
}

/**
 * Is this run about to end on a finished build? The jButton's loop between
 * loops, or a run plan past its last step, with no open AFK ticket (a HITL
 * one with no AFK ticket behind it is the human's and holds nothing: the run
 * ends past it). An AFK ticket paused by hand is still AFK work: the loop
 * waits for Unpause; a plan, which left it out, ends past it — also once its
 * steps are over, unless a HITL ticket had held that ticket (holdsLoop). Never a one-loop run or a
 * run asked to stop — it ends where it was told to, not because the build is
 * done — nor a PR review project, a research run, or a project with no ticket.
 * The server reads this to know when `world.base` is worth resolving.
 */
export function finalReviewDue(state: AutoLoop, world: Pick<AutoWorld, 'tickets' | 'reviewProject'>): boolean {
  if (!state.enabled || state.phase !== 'idle' || state.queue || world.reviewProject) return false
  if (state.stopRequested || state.once || !world.tickets.length) return false
  if (state.plan && state.cursor < state.plan.steps.length) return false
  return !world.tickets.some((t) => !finished(t) && (!t.hitl || (!state.plan && !!t.pausedAfk && holdsLoop(state, t))))
}

/**
 * The final review's start, when it is due and there is something to read:
 * the branch has commits of its own (base ≠ tip), and something landed since
 * the last final review. Null = the run ends as it always did; a wait = the
 * base was not gathered this tick.
 */
function finalReviewStep(state: AutoLoop, world: AutoWorld): AutoStep | null {
  if (!finalReviewDue(state, world)) return null
  const { tip, base } = world
  if (!tip || state.finalReview?.tip === tip) return null
  // The build finished between this tick's reads (a ticket closed by hand): the next tick brings its base.
  if (base === undefined) return { kind: 'wait', pending: [], note: 'the build is finished — reading where its branch starts, for the final review' }
  if (!base || base === tip) return null
  return { kind: 'enterFinalReview', base, report: world.tickets.every(finished) }
}

/**
 * What follows a final review: the outcome report, the run's end, or 'loop' —
 * back between loops, because AFK work filed while it ran waits behind a HITL
 * ticket, or did until its answer came and something else still blocks it (heldAtEnd). The build is then reviewed again once that work landed
 * and no AFK ticket is open (finalReviewDue).
 */
export type AfterFinalReview = 'report' | 'loop' | Extract<RunEndReason, 'complete' | 'plan-finished'>

/** Where the run goes once its final review is over: the outcome report, or its end — under the reason it would have had. */
export function afterFinalReview(final: FinalReviewRun): Exclude<AfterFinalReview, 'loop'> {
  return final.report ? 'report' : final.after === 'plan' ? 'plan-finished' : 'complete'
}

/**
 * Into the final review: the run's work is over — a plan's record goes into
 * history the way finishPlan leaves it, with nothing left to continue — and a
 * fresh state starts on the architectural pass, reading from the build's base.
 */
export function enterFinalReview(state: AutoLoop, step: Extract<AutoStep, { kind: 'enterFinalReview' }>, at: string): AutoLoop {
  const closed: AutoLoop = state.plan ? { ...withPlanHistory(state, at), resume: null } : state
  return {
    ...newAutoLoop(at, closed),
    enabled: true,
    ended: null,
    phase: 'arch-reviewing',
    // A gate the plan's tip still owes rides along: the review's full fix merge clears it, or it runs at the review's end (loopOwesGate).
    ungated: [...state.ungated],
    baseSha: step.base,
    afterPlan: state.plan ? {} : state.afterPlan,
    final: { base: step.base, after: state.plan || state.afterPlan ? 'plan' : 'loop', report: step.report, startedAt: at },
  }
}

/**
 * The final review is over: it becomes the build's `finalReview` and a history
 * record of its own, and the run goes where it was headed — the outcome
 * report (the state stays on), or its end (the caller pushes first).
 * `head` is the commit its regular reviewers read (the review record's
 * headSha), kept so the record says what was reviewed (finalReview.ts).
 * `next` is the planned step's own word on where it goes ('loop').
 */
export function finishFinalReview(state: AutoLoop, tip: string, at: string, head = '', next?: AfterFinalReview): AutoLoop {
  const final = state.final
  if (!final) return state
  // Its findings — strays fixed alongside them were filed by sessions, not by the review.
  const fixTickets = reviewFixes(state, [...new Set([...state.archTickets, ...state.fixTickets])])
  const record: AutoLoopRecord = {
    loop: state.loop,
    tickets: [],
    fixTickets,
    ...straysOf(strayFixes(state, state.fixTickets)),
    ...(state.takenUp.length ? { takenUp: [...state.takenUp] } : {}),
    ...(state.forced.length ? { forced: state.forced } : {}),
    final: true,
    archReviewKey: state.archReviewKey,
    reviewKey: state.reviewKey,
    startedAt: final.startedAt,
    endedAt: at,
  }
  const over: AutoLoop = {
    ...newAutoLoop(at, { ...state, history: [...state.history, record].slice(-AUTO_HISTORY_CAP) }),
    finalReview: { base: final.base, tip, head, reviewKey: state.reviewKey, archReviewKey: state.archReviewKey, fixTickets, startedAt: final.startedAt, endedAt: at },
  }
  const then = next ?? afterFinalReview(final)
  if (then === 'loop') return { ...over, enabled: true, ended: null }
  return then === 'report' ? { ...over, enabled: true, ended: null, phase: 'reporting', phaseStartedAt: at } : { ...over, enabled: false, ended: { reason: then, at } }
}

/** The jobs a phase waits on one session for, as the pause, the journal and the notes name them. */
export type AwaitedJob = 'merge sweep' | 'review' | 'slice report' | 'outcome report'

/** The job a phase waits on one session for — null for any other phase. */
export function phaseJob(phase: AutoPhase): AwaitedJob | null {
  if (isMergePhase(phase)) return 'merge sweep'
  return phase === 'reviewing' || phase === 'arch-reviewing' ? 'review' : phase === 'slice-reporting' ? 'slice report' : phase === 'reporting' ? 'outcome report' : null
}

/** The one job the phase in progress waits on — null when nothing is out, or its report is in. */
export function awaitedJob(state: AutoLoop): AwaitedJob | null {
  switch (state.phase) {
    case 'merging':
    case 'merging-fixes':
    case 'arch-merging':
      return state.mergeDispatchedAt && !state.mergeReportedAt ? 'merge sweep' : null
    case 'reviewing':
    case 'arch-reviewing':
      return state.reviewRequestedAt && state.reviewKey ? 'review' : null
    case 'slice-reporting':
      return state.sliceDispatchedAt && !state.slicedAt ? 'slice report' : null
    case 'reporting':
      return state.reportDispatchedAt && !state.reportedAt ? 'outcome report' : null
    default:
      return null
  }
}

/**
 * Is what the phase in progress waits for in — the sweep's or the session's
 * report stamped, or the review's verdict in the review store? Then its job is
 * neither dead nor silent, and a pause over it clears by itself (planStep).
 */
export function jobLanded(state: AutoLoop, world: Pick<AutoWorld, 'review'>): boolean {
  switch (state.phase) {
    case 'merging':
    case 'merging-fixes':
    case 'arch-merging':
      return !!state.mergeDispatchedAt && !!state.mergeReportedAt
    case 'reviewing':
    case 'arch-reviewing':
      return !!state.reviewKey && !!world.review && world.review !== 'missing' && world.review.status === 'ticketed'
    case 'slice-reporting':
      return !!state.sliceDispatchedAt && !!state.slicedAt
    case 'reporting':
      return !!state.reportDispatchedAt && !!state.reportedAt
    default:
      return false
  }
}

/** The herdr agent that job runs as ('' = not recorded, or a review, whose sessions are the review store's). */
export function awaitedAgent(state: AutoLoop): string {
  const job = awaitedJob(state)
  return job === 'merge sweep' ? state.mergeAgent : job === 'slice report' ? state.sliceAgent : job === 'outcome report' ? state.reportAgent : ''
}

/** The watch on the job of the phase in progress — blank when the one stored is an earlier phase's. */
export function jobWatchOf(state: Pick<AutoLoop, 'jobWatch' | 'phaseStartedAt'>): JobWatch {
  return state.jobWatch?.phaseAt === state.phaseStartedAt ? state.jobWatch : { phaseAt: state.phaseStartedAt, deadSince: '', retriedAt: '', why: '' }
}

/**
 * The watchdog's step for the session a phase waits on, or null when it is
 * alive, unknown, or there is none. Dead AGENT_GONE_MS with nothing reported →
 * dispatched again, once; the second time → the pause a human clears. Gone is
 * dead for every job. Stopped is dead only for a slice or outcome report,
 * which takes a minute or two and ends by reporting: a stopped sweep or
 * reviewer is often waiting on a run of its own, and has phaseStall's clock.
 */
export function jobStep(state: AutoLoop, world: Pick<AutoWorld, 'job' | 'now'>): AutoStep | null {
  const job = awaitedJob(state)
  if (!job) return null
  const w = jobWatchOf(state)
  // Unknown is not dead: a session seen dead before herdr went quiet is seen afresh after.
  if (!world.job) return w.deadSince ? { kind: 'watchJob', deadSince: '' } : null
  const report = state.phase === 'slice-reporting' || state.phase === 'reporting'
  if (world.job !== 'gone' && !(report && world.job === 'stopped')) return w.deadSince ? { kind: 'watchJob', deadSince: '' } : null
  if (!w.deadSince) return { kind: 'watchJob', deadSince: new Date(world.now).toISOString() }
  const why = world.job === 'gone' ? 'its herdr session is gone (pane closed or claude exited)' : 'its session stopped without reporting back'
  // Held here rather than let the clock pause a run that is about to recover (a Mac back from sleep).
  if (world.now - Date.parse(w.deadSince) < AGENT_GONE_MS) return { kind: 'wait', pending: [], note: `the ${job} has not reported back and ${why}` }
  if (w.retriedAt) return { kind: 'pause', reason: 'phase-stalled', detail: `the ${job} was dispatched again and failed a second time: ${why} — Retry step runs it again` }
  return { kind: 'retryJob', why }
}

/**
 * The job goes out again (jobStep): its dispatch is cleared, so the next tick
 * hands it to a fresh session, and the phase's clock restarts. A review keeps
 * its key — only its dead sessions are replaced, the reports already in stand.
 */
export function retryJob(state: AutoLoop, why: string, at: string): AutoLoop {
  return { ...clearJobDispatch(state), phaseStartedAt: at, jobWatch: { phaseAt: at, deadSince: '', retriedAt: at, why } }
}

/** The phase's sweep or report, as if never sent out — unless a report's is in: it landed, and is kept. Who the old session ran as stays, for the dispatch that replaces it. */
function clearJobDispatch(state: AutoLoop): AutoLoop {
  if (isMergePhase(state.phase)) {
    // A sweep that was out and never reported owes its tip check: it runs again even over PRs that all landed.
    return { ...state, resweep: state.resweep || (!!state.mergeDispatchedAt && !state.mergeReportedAt), mergeDispatchedAt: '', mergeReportedAt: '', mergeReport: null }
  }
  if (state.phase === 'slice-reporting' && !state.slicedAt) return { ...state, sliceDispatchedAt: '', sliceDoc: '' }
  if (state.phase === 'reporting' && !state.reportedAt) return { ...state, reportDispatchedAt: '', reportDoc: '' }
  return state
}

/**
 * The clock behind jobStep, for the phases that wait on a single session rather than on
 * tickets: a merge sweep, slice report or outcome report that was dispatched
 * and hasn't reported back in JOB_STALL_MS (a sweep: MERGE_STALL_MS), or a review asked for
 * REVIEW_STALL_MS ago with no verdict, pauses the loop with the phase named.
 * What it waited for landing after all clears the pause (jobLanded, in planStep);
 * Retry step clears the dispatch and the clock (retryStep) and runs it again.
 * The ticket phases have the ticket watchdog; idle and gate don't wait on anything.
 * The machine's own sleep is no silence (awakeSince).
 */
export function phaseStall(state: AutoLoop, world: Pick<AutoWorld, 'now' | 'wokeAt'>): AutoStep | null {
  const started = Date.parse(state.phaseStartedAt)
  if (!Number.isFinite(started)) return null
  const age = awakeSince(started, world)
  const mins = `${Math.round((world.now - started) / 60_000)} min`
  const pause = (detail: string): AutoStep => ({ kind: 'pause', reason: 'phase-stalled', detail })
  switch (state.phase) {
    case 'merging':
    case 'merging-fixes':
    case 'arch-merging':
      return state.mergeDispatchedAt && !state.mergeReportedAt && age > MERGE_STALL_MS
        ? pause(`the merge sweep was dispatched ${mins} ago and has not reported back — its report still resumes the run if it lands; Retry step sweeps again`)
        : null
    case 'reviewing':
    case 'arch-reviewing':
      return state.reviewRequestedAt && age > REVIEW_STALL_MS
        ? pause(`${state.reviewKey ? `review ${state.reviewKey}` : 'the review'} was asked for ${mins} ago and has no verdict yet — its verdict still resumes the run if it lands; Retry step asks again`)
        : null
    case 'slice-reporting':
      return state.sliceDispatchedAt && !state.slicedAt && age > JOB_STALL_MS
        ? pause(`the slice report session was dispatched ${mins} ago and has not reported back — its report still resumes the run if it lands; Retry step dispatches it again`)
        : null
    case 'reporting':
      return state.reportDispatchedAt && !state.reportedAt && age > JOB_STALL_MS
        ? pause(`the outcome report session was dispatched ${mins} ago and has not reported back — its report still resumes the run if it lands; Retry step dispatches it again`)
        : null
    default:
      return null
  }
}

/**
 * A run plan between steps: start the step at the cursor — or skip it when it
 * has nothing to do — or, past the last step, finish the plan.
 */
function planIdleStep(state: AutoLoop, world: AutoWorld): AutoStep {
  const plan = state.plan!
  const step = plan.steps[state.cursor]
  // The run ends here — past its last step, or a stop between steps. When PRs
  // landed under a light check with no full sweep since, the tip it would
  // push owes the full gate: one gate sweep first (once — endSweep).
  const endRunSweep = (): AutoStep | null => (owesGateSweep(state, world) ? { kind: 'gateSweep', end: true } : null)
  // …and AFK tickets filed into the project while it ran, in no step, are fixed first (a strays round; its light merge leaves the gate to the run's end).
  const strayRound = (): AutoStep | null => strayStep(state, world)
  // Past the last step. A build with no open AFK ticket left is reviewed whole
  // before the plan's end — and that review carries a gate the tip still owes
  // (enterFinalReview), so its fix merge is the one full sweep, or, when it
  // merges nothing, its own gate sweep at its end (loopOwesGate). With no
  // final review, the gate sweep runs here.
  // Work that waits behind an open HITL ticket and that no step still to come
  // holds, or holds too late for what it blocks, is set aside the moment the
  // run sees it, so it is the run's whenever the answer comes — also a ticket
  // the plan left out, one filed before the run, or one whose answer came before this look while something else still blocks it (heldWork).
  const held = heldWork(state, world)
  // …and a set-aside ticket that is finished, with no PR of its own still to land, is the run's no longer.
  const settled = Object.keys(state.aside).filter((k) => finished(world.tickets.find((t) => t.key === k)) && !prOwed(world, k))
  if (Object.keys(held).length || settled.length) return { kind: 'setAside', tickets: held, ...(settled.length ? { settled } : {}) }
  if (!step) {
    // Past the last step: what was set aside comes first — the work an answer
    // freed runs in rounds of its own, and the run waits for the HITL tickets
    // that still hold work (lastStretch). A run asked to stop ends where it
    // was told to, and leaves that work to Continue plan (planResumePoint).
    const last = strayRound() ?? (state.stopRequested ? null : lastStretch(state, world))
    if (last) return last
    if (state.stopRequested && Object.keys(state.aside).length) return endRunSweep() ?? { kind: 'turnOff' }
    return finalReviewStep(state, world) ?? endRunSweep() ?? { kind: 'finishPlan', report: !!world.tickets.length && world.tickets.every(finished) }
  }
  // Between steps nothing is in flight, so a stop takes effect now.
  if (state.stopRequested) return strayRound() ?? endRunSweep() ?? { kind: 'turnOff' }
  if (!world.tip) return { kind: 'pause', reason: 'no-branch', detail: 'the integration branch does not resolve in the repo' }
  const tip = world.tip
  const enter = (phase: Extract<AutoStep, { kind: 'enterPlanStep' }>['phase'], patch: { tickets?: string[]; prs?: string[]; baseSha?: string } = {}): AutoStep => ({
    kind: 'enterPlanStep',
    phase,
    tickets: patch.tickets ?? [],
    prs: patch.prs ?? [],
    baseSha: patch.baseSha ?? tip,
    tip,
  })
  switch (step.kind) {
    case 'implement': {
      const open = step.tickets.filter((k) => !finished(world.tickets.find((t) => t.key === k)))
      // Taken in for its HITL tickets before the run was stopped, and in work still or its PR not landed: the step's again, whatever became of those tickets.
      const again = takenInAgain(state, world, step.tickets)
      if (!open.length && !again.length) return { kind: 'skipPlanStep', reason: 'every ticket in it was already finished', tip }
      // Only HITL tickets that hold nothing: the plan goes past them, and they stay open for the human.
      // …once nothing they wait behind is left for the step to take in and run, or to land.
      const hitl = open.filter((k) => world.tickets.find((t) => t.key === k)!.hitl)
      const takesIn = again.length > 0 || Object.keys(outsideBlockers({ ...state, tickets: open, dispatched: {} }, world, hitl).take).length > 0
      const waits = waitedOn(open, world.tickets)
      const passed = open.filter((k) => world.tickets.find((t) => t.key === k)!.hitl && !waits.includes(k))
      if (passed.length === open.length && !takesIn) {
        return { kind: 'skipPlanStep', reason: `no AFK ticket waits behind ${open.join(', ')} (HITL) — left open for you`, tip }
      }
      // All it has left waits behind an open HITL ticket, or is one that holds
      // work: nothing of it can start. Set aside, and on to the next step.
      const aside = setAsideOf(state, world, open)
      if (!takesIn && open.every((k) => k in aside || passed.includes(k))) return { kind: 'skipPlanStep', reason: setAsideReason(aside, world.tickets), tip, aside }
      // Not the plan's first implement step, and something landed since the
      // last slice report: write one for this step's sessions to read first.
      const from = sliceReportFrom(state)
      if (plan.steps.slice(0, state.cursor).some((s) => s.kind === 'implement') && from !== tip) return { kind: 'enterSlice', from, tip }
      return enter('implementing', { tickets: [...open, ...again] })
    }
    case 'merge': {
      // Every open PR of the plan's tickets so far: the implement steps before
      // this one (a ticket already done when the plan started was skipped
      // there, but its PR still has to land), review fixes included, and
      // anything an earlier sweep left behind.
      const ours = new Set([
        ...plan.steps.slice(0, state.cursor).filter((s) => s.kind === 'implement').flatMap((s) => s.tickets),
        ...state.planLog.flatMap(recordTickets),
      ])
      const prs = world.prs
        .filter((p) => ours.has(p.ticketKey) && sweepable(p, world.tickets))
        .map((p) => p.key)
        .sort(byKey)
      return prs.length ? enter('merging', { prs }) : { kind: 'skipPlanStep', reason: 'no open PR to merge', tip }
    }
    case 'review': {
      const checkpoints = { ...state.checkpoints, start: state.checkpoints.start || tip }
      const base = reviewBaseSha(plan, state.cursor, checkpoints)
      if (base === tip) return { kind: 'skipPlanStep', reason: 'nothing landed since its base', tip }
      return enter(step.review.arch ? 'arch-reviewing' : 'reviewing', { baseSha: base })
    }
    case 'gate':
      return enter('gate')
  }
}

/**
 * Of a plan step's open tickets (`keys`), the ones the run sets aside
 * (DOC-420, Decision 1), each with what it waits behind:
 * - an AFK ticket nobody is working that waits behind an open HITL ticket —
 *   the one rule's answer, chains included (holdersOf) — or behind a ticket
 *   of the step this call sets aside (it is recorded behind that ticket) — or,
 *   with nothing open in front of it any more, behind
 *   a finished ticket whose PR is still to land (blockersToLand): started now
 *   it would be built without that code. The next merge step or the last
 *   stretch lands the PR, and the ticket runs after the last step — unless
 *   the step lands it itself, for a ticket it took in (landsInStep);
 * - a HITL ticket that holds the run (hitlHoldsRun): the human's, waited for
 *   after the last step ([] — it waits behind nothing).
 * Never a ticket in work (dispatched, or in progress), which the step waits
 * for, nor one paused by hand, whose way on is Unpause, nor one that also
 * waits behind another project's ticket, a paused one or one that is the other
 * side of a share's (blockedElsewhere): the answer alone would not free it, so
 * it holds its step as before. A step ends, or is skipped, once all it still
 * holds is in here.
 */
export function setAsideOf(state: Pick<AutoLoop, 'dispatched'> & Partial<Pick<AutoLoop, 'takenIn'>>, world: Pick<AutoWorld, 'tickets' | 'prs'>, keys: readonly string[]): AsideRecord {
  const out: AsideRecord = {}
  // One set aside in this call sets aside what it blocks, whatever their order: go round until a pass adds none.
  const pass = [...keys]
  for (let i = 0; i < pass.length; i++) {
    const key = pass[i]!
    const t = world.tickets.find((x) => x.key === key)
    if (!t || finished(t) || t.paused || key in out) continue
    if (t.hitl) {
      if (hitlHoldsRun(key, world.tickets)) out[key] = []
      continue
    }
    if (state.dispatched[key] || t.status !== 'todo' || blockedElsewhere(t, world.tickets)) continue
    const holders = holdersOf(key, world.tickets)
    // …or behind a ticket of the step that this call sets aside. (One set aside before, its answer in early, no longer
    // holds what it blocks: the step takes it in — outsideBlockers — or, when the run can't start it, pauses over it.)
    const earlier = (keys: readonly string[] = []) => keys.filter((b) => b in out && !finished(world.tickets.find((x) => x.key === b)))
    // Named by the ones it is blocked by directly, when any is; else by those further up its chain.
    const before = earlier(t.blockedBy).length ? earlier(t.blockedBy) : earlier(t.blockers)
    // …or, with every blocker finished, behind the ones whose code has not landed. One still open holds the step as before.
    // (A taken-in ticket's PR is landed inside the step: no reason to set what it blocks aside.)
    const behind = holders.length ? holders : before.length ? before : t.blockers.length ? [] : blockersToLand(world, key).filter((b) => !landsInStep(state, key, b))
    if (!behind.length) continue
    out[key] = [...behind].sort(byKey)
    pass.push(...keys.filter((k) => !(k in out)))
  }
  return out
}

/**
 * Does this ticket also wait behind something the operator's answer cannot
 * clear — a ticket paused by hand, or one never the run's to start: another
 * project's, or the other side of a share's (blockerKind)? Then a step does not
 * set it aside: it holds that step, which pauses over it (outsideBlockers). In
 * no step still to come it is set aside all the same (heldWork), and the pause
 * after the last step names what it waits behind.
 */
function blockedElsewhere(t: Pick<HoldTicket, 'blockers'>, tickets: readonly HoldTicket[]): boolean {
  return t.blockers.some((b) => isOutOfReach(blockerKind(tickets.find((x) => x.key === b))))
}

/**
 * In a run plan's implement step: does the step itself land this finished
 * blocker's PR before `key` starts (landTakenIn)? Yes when the blocker was
 * taken in, or `key` was: a ticket the step took in starts from a tip that
 * holds everything it waited for. Any other unlanded blocker is the next
 * merge step's, or the last stretch's (setAsideOf).
 */
function landsInStep(state: Partial<Pick<AutoLoop, 'takenIn'>>, key: string, blocker: string): boolean {
  const takenIn = state.takenIn ?? {}
  return blocker in takenIn || key in takenIn
}

/** A step's ticket and the ticket it waits behind that the run can't start. */
export interface OutsideHold {
  ticket: string
  by: string
  why: OutOfReach
}

/** What outsideBlockers found: `take` — the tickets to take into the step, each with the step's tickets it blocks; `held` — the step's tickets behind one the run can't start. */
export interface OutsideBlockers {
  take: TakenInRecord
  held: OutsideHold[]
}
const NO_OUTSIDE: OutsideBlockers = { take: {}, held: [] }

/**
 * A run plan's implement step, for its open tickets nobody is working
 * (`keys`) that wait behind an open ticket (DOC-415, Decision 6). For an AFK
 * ticket the whole chain is read (`blockers`):
 * - every ticket in it is AFK work of this project: the ones outside the step
 *   are taken in (`take`: added to the step and run there, in the order the
 *   chain frees them — one in work already is waited for, and its PR landed
 *   like the others');
 * - one is paused by hand, another project's, or not this side's to start:
 *   nothing is taken in for that ticket, and the step pauses over it once
 *   nothing of it can move (`held`, 'blocked-outside');
 * - else one is HITL: nothing is taken in — the ticket is set aside behind it
 *   and the plan goes on (setAsideOf).
 * For a HITL ticket each blocker outside the step is read on its own (TICK-2150):
 * one the run can bring to its end is taken in (runsToItsEnd), whatever else the
 * ticket waits behind, and nothing ever holds the step (never in `held`).
 */
export function outsideBlockers(state: Pick<AutoLoop, 'tickets' | 'dispatched' | 'takenIn'>, world: Pick<AutoWorld, 'tickets'>, keys: readonly string[]): OutsideBlockers {
  const find = (k: string) => world.tickets.find((t) => t.key === k)
  const take: TakenInRecord = {}
  const held: OutsideHold[] = []
  for (const key of keys) {
    const t = find(key)
    if (!t || finished(t) || t.paused || state.dispatched[key] || t.status !== 'todo' || !t.blockers.length) continue
    // Taken in for the step's own ticket: one taken in for a ticket that was itself taken in serves that one's.
    const roots = state.takenIn[key] ?? [key]
    const addToTake = (by: string) => {
      if (!state.tickets.includes(by)) take[by] = [...new Set([...(take[by] ?? []), ...roots])].sort(byKey)
    }
    if (t.hitl) {
      t.blockers.filter((b) => runsToItsEnd(b, world.tickets)).forEach(addToTake)
      continue
    }
    const waits = t.blockers.map((by) => ({ by, kind: blockerKind(find(by)) }))
    // (A paused ticket of the step itself is the step's own wait, as ever: Unpause frees it.)
    const cant = waits.flatMap(({ by, kind }) => (isOutOfReach(kind) && !state.tickets.includes(by) ? [{ ticket: key, by, why: kind }] : []))
    if (cant.length) {
      held.push(...cant)
      continue
    }
    if (waits.some((w) => w.kind === 'human')) continue
    waits.forEach(({ by }) => addToTake(by))
  }
  return { take, held: held.sort((a, b) => byKey(a.ticket, b.ticket) || byKey(a.by, b.by)) }
}

/**
 * Can the run bring this open blocker of a HITL ticket to its end by itself —
 * it and everything it waits behind AFK work of the project, in progress or
 * free to start? Not one somebody claimed and has not started: the step would
 * stand waiting for them, for a HITL ticket that may hold nothing.
 */
function runsToItsEnd(key: string, tickets: readonly HoldTicket[]): boolean {
  const find = (k: string) => tickets.find((t) => t.key === k)
  return [key, ...(find(key)?.blockers ?? [])].every((k) => {
    const b = find(k)
    const kind = blockerKind(b)
    return (kind === 'run' || kind === 'working') && !(b!.claimed && b!.status === 'todo')
  })
}

/** Was this ticket taken in for HITL tickets alone (an AFK one it was also taken in for counts no more once finished)? */
function takenInForHitl(state: Pick<AutoLoop, 'takenIn'>, key: string, tickets: readonly HoldTicket[]): boolean {
  const roots = (state.takenIn[key] ?? []).flatMap((r) => tickets.find((t) => t.key === r) ?? [])
  const human = roots.filter((t) => t.hitl && !t.paused)
  return human.length > 0 && roots.every((t) => human.includes(t) || finished(t))
}

/**
 * A ticket the step took in for HITL tickets alone, not started yet, that the
 * run can no longer bring to its end: paused or claimed since, or behind a new
 * blocker that is the human's, paused or another project's. The step lets it
 * go — it neither waits nor pauses for it, as it would not have taken it in —
 * and picks it up again should that clear while the step is on.
 */
function letGo(state: Pick<AutoLoop, 'takenIn' | 'dispatched'>, key: string, tickets: readonly HoldTicket[]): boolean {
  const t = tickets.find((x) => x.key === key)
  return !!t && t.status === 'todo' && !state.dispatched[key] && takenInForHitl(state, key, tickets) && !runsToItsEnd(key, tickets)
}

/** Continue plan: what the stopped run had taken into this step (`own`: its tickets) for HITL tickets, still in progress or finished with its PR to land. */
function takenInAgain(state: Pick<AutoLoop, 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, own: readonly string[]): string[] {
  return Object.keys(state.takenIn)
    .filter((k) => !own.includes(k) && state.takenIn[k]!.some((r) => own.includes(r)) && takenInForHitl(state, k, world.tickets))
    .filter((k) => prOwed(world, k) || world.tickets.find((t) => t.key === k)?.status === 'in_progress')
    .sort(byKey)
}

/** The pause's sentence: each ticket of the step, the ticket it waits behind, and why the run can't start that one. */
function blockedOutsideDetail(held: readonly OutsideHold[]): string {
  const by = [...new Set(held.map((h) => h.by))].sort(byKey)
  const lines = by.map((b) => {
    const waits = [...new Set(held.filter((h) => h.by === b).map((h) => h.ticket))].sort(byKey)
    const why = held.find((h) => h.by === b)!.why === 'paused' ? 'which is paused by hand' : "which this run can't start (another project's ticket, or not this side's)"
    return `${waits.join(', ')} ${waits.length === 1 ? 'waits' : 'wait'} behind ${b}, ${why}`
  })
  // A paused one only has to be unpaused: the step then takes it in, or it is another step's again.
  const unpause = by.filter((b) => held.find((h) => h.by === b)!.why === 'paused')
  const ways = [
    unpause.length ? `${unpause.join(', ')} ${unpause.length === 1 ? 'is' : 'are'} unpaused or finished` : '',
    by.length > unpause.length ? `${by.filter((b) => !unpause.includes(b)).join(', ')} ${by.length - unpause.length === 1 ? 'is' : 'are'} finished` : '',
  ].filter(Boolean)
  return `the step can start nothing: ${lines.join('; ')} — Retry step goes on once ${ways.join(' and ')}`.slice(0, PAUSE_DETAIL_MAX)
}

/**
 * In a run plan's implement step: the open PRs of finished taken-in tickets
 * that a ticket of the step still waits for (`waiting`: its unlanded ones,
 * unlandedInStep) — what the step's own merge sweep lands now (landTakenIn).
 * One taken in for a HITL ticket lands whatever that ticket does meanwhile:
 * nobody of the run waits for it, and no later step has to hold a merge.
 */
function takenInToLand(state: Pick<AutoLoop, 'tickets' | 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, waiting: readonly string[]): string[] {
  const forHitl = state.tickets.filter((k) => state.takenIn[k]?.some((r) => world.tickets.find((t) => t.key === r)?.hitl) && prOwed(world, k))
  const owed = new Set([...forHitl, ...waiting.flatMap((k) => blockersToLand(world, k).filter((b) => landsInStep(state, k, b)))])
  return world.prs.filter((p) => owed.has(p.ticketKey) && sweepable(p, world.tickets)).map((p) => p.key).sort(byKey)
}

/**
 * The sweep that landed taken-in tickets is over: back into the step — or, when
 * that merge left it nothing to do (what it still holds is the human's, or set
 * aside), straight on to the next one. Going back would look for PRs that have
 * landed already (NO_PR_RECHECK_MS), and tell the operator meanwhile that the
 * run stands still on a HITL ticket the step is about to go past. So the step
 * is asked what it would do with every look for a PR used up (`prChecks`).
 */
function landedStep(state: AutoLoop, world: AutoWorld): AutoStep {
  const back = { ...resumeStep(state, new Date(world.now).toISOString()), prChecks: NO_PR_RETRIES }
  const on = planStep(back, world)
  return on.kind === 'nextPlanStep' ? on : { kind: 'resumeStep' }
}

/** A finished ticket whose own PR is still to land. */
function prOwed(world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): boolean {
  return finished(world.tickets.find((t) => t.key === key)) && world.prs.some((p) => p.ticketKey === key && !landed(p))
}

/**
 * The finished tickets this one is directly blocked by whose PRs are still to
 * land. A ticket reads unblocked once its blockers are done, but its branch is
 * cut from the integration branch, which does not hold their code yet: a run
 * lands these first (setAsideOf, straysToLand, lastStretch).
 */
function blockersToLand(world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): string[] {
  const t = world.tickets.find((x) => x.key === key)
  return [...new Set(t?.blockedBy ?? [])].filter((b) => prOwed(world, b)).sort(byKey)
}

/**
 * In a run plan's implement step, what a ticket can't start before
 * (blockersToLand): it is neither dispatched nor claimable until those PRs
 * land. The step lands some itself, for a ticket it took in (landsInStep): a
 * ticket waiting only for those starts within the step once they have landed
 * (waitsForStepLanding); behind any other it is set aside as the step ends
 * (setAsideOf). [] in any other phase.
 */
export function unlandedInStep(state: Pick<AutoLoop, 'plan' | 'phase'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): string[] {
  return state.plan && state.phase === 'implementing' ? blockersToLand(world, key) : []
}

/**
 * In a run plan's implement step: does `key` wait only for PRs the step lands
 * itself (landsInStep)? Then it is not held for a later step — an
 * orchestrator's claim of it is told to wait, and its queue lists it as
 * waiting.
 */
export function waitsForStepLanding(state: Pick<AutoLoop, 'plan' | 'phase' | 'takenIn'>, world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string): boolean {
  const unlanded = unlandedInStep(state, world, key)
  return unlanded.length > 0 && unlanded.every((b) => landsInStep(state, key, b))
}

/**
 * In a run plan's implement step, what an orchestrator's ticket nobody has
 * claimed waits behind because of the human: what it is set aside behind
 * (`aside`, setAsideOf's answer for the step), else the open HITL tickets that
 * hold it (holdersOf) — it waits behind something else too, so the step does
 * not set it aside. No orchestrator is started or watched for it. [] in any
 * other phase.
 */
function heldInStep(state: Pick<AutoLoop, 'plan' | 'phase' | 'dispatched'>, world: Pick<AutoWorld, 'tickets'>, aside: AsideRecord, key: string): string[] {
  if (!state.plan || state.phase !== 'implementing' || state.dispatched[key]) return []
  return aside[key] ?? holdersOf(key, world.tickets)
}

/** Why a step was skipped with its tickets set aside — it names the HITL ticket. */
function setAsideReason(aside: AsideRecord, tickets: readonly AutoWorldTicket[]): string {
  const keys = Object.keys(aside).sort(byKey)
  const work = keys.filter((k) => aside[k]!.length)
  const own = keys.filter((k) => !aside[k]!.length)
  // Only the human's own tickets, each holding work elsewhere.
  if (!work.length) return `${own.join(', ')} (HITL) ${own.length === 1 ? 'holds' : 'hold'} work that waits for you — set aside; the run waits for ${own.length === 1 ? 'it' : 'them'} after its last step`
  const behind = [...new Set(work.flatMap((k) => aside[k]!))].sort(byKey)
  // Finished: only its PR is still to land.
  const unlanded = behind.filter((k) => finished(tickets.find((t) => t.key === k)))
  const hitl = behind.filter((k) => !unlanded.includes(k) && tickets.find((t) => t.key === k)?.hitl)
  // With the answer already in, what it waits behind is the work set aside before it.
  const earlier = behind.filter((k) => !hitl.includes(k) && !unlanded.includes(k) && !work.includes(k))
  const beside = own.filter((k) => !behind.includes(k))
  const waits = [hitl.length ? `behind ${hitl.join(', ')} (HITL)` : '', earlier.length ? `behind ${earlier.join(', ')}, set aside before ${work.length === 1 ? 'it' : 'them'}` : '', unlanded.length ? `for the pull request of ${unlanded.join(', ')} to land` : ''].filter(Boolean).join(' and ')
  return `${work.join(', ')} ${work.length === 1 ? 'waits' : 'wait'} ${waits}${beside.length ? `, beside ${beside.join(', ')} (HITL)` : ''} — set aside; the run takes ${work.length === 1 ? 'it' : 'them'} up after its last step`
}

/**
 * Between a plan's steps: the AFK work that waits behind an open HITL ticket
 * (holdersOf), not yet set aside and in no step still to come — a ticket the
 * plan left out, one filed before the run or during it, a finished step's
 * carryover. Set aside as soon as it is seen, so the run takes it up after
 * its last step whenever the answer comes — also when it waits behind a ticket
 * the run can't start as well (blockedElsewhere): no step will pause over it,
 * so with the answer in early nothing else would name that one before the run
 * ends. So is work filed while a step ran whose answer came before that step
 * ended, and that something else still blocks (answeredHolders): no look
 * between steps saw it held. A ticket of a step still to come is that step's to set aside: an early
 * answer lets it run there instead — unless that step is too late for a ticket
 * it blocks (comesTooLate). That one
 * is recorded as well: an early answer still lets it run in its step, and the
 * ticket it blocks is set aside behind it (setAsideOf) instead of standing at
 * a step that can never start it.
 * Recorded too as the run is turned off and as Continue plan is pressed
 * (setAutoMode), before the first tick: an answer that comes in between must
 * not leave it to nobody.
 */
export function heldWork(state: Pick<AutoLoop, 'plan' | 'cursor' | 'aside' | 'runStartedAt'>, world: Pick<AutoWorld, 'tickets'>): AsideRecord {
  const upcoming = state.plan ? ticketSteps(state.plan, state.cursor) : new Map<string, number>()
  const out: AsideRecord = {}
  for (const t of world.tickets) {
    const late = upcoming.has(t.key) && comesTooLate(t.key, state.plan!, upcoming, world.tickets)
    if (t.key in state.aside || (upcoming.has(t.key) && !late)) continue
    // The HITL ticket itself, its step too late: recorded, so what it blocks is set aside behind it even if it is handed to agents after all.
    if (late && hitlHoldsRun(t.key, world.tickets) && !blockedElsewhere(t, world.tickets)) out[t.key] = []
    // In no step still to come: whatever else it waits behind too, which the last stretch names (otherHolds).
    const openHolders = heldBehind(t, world.tickets, !upcoming.has(t.key))
    const holders = openHolders.length ? openHolders : answeredHolders(t, world.tickets, state.runStartedAt)
    if (holders.length) out[t.key] = holders.sort(byKey)
  }
  return out
}

/**
 * Does a step still to come run this ticket too late for an open ticket it
 * blocks — in the same step or a later one, or with no merge between? The
 * order planProblems refuses, which a blocker added while the run was on can
 * still make. `upcoming`: ticket → its step, of the steps still to come.
 */
function comesTooLate(key: string, plan: RunPlan, upcoming: ReadonlyMap<string, number>, tickets: AutoWorld['tickets']): boolean {
  const own = upcoming.get(key)!
  return tickets.some((t) => {
    const at = upcoming.get(t.key)
    return at !== undefined && !finished(t) && !!t.blockedBy?.includes(key) && (own >= at || !mergeBetween(plan, own, at))
  })
}

/** The open HITL tickets an AFK ticket nobody is working waits behind, when their answer alone would free it (or, `beside`, whatever else it waits behind) — [] when none does. */
function heldBehind(t: HoldTicket, tickets: readonly HoldTicket[], beside = false): string[] {
  return t.hitl || t.paused || t.status !== 'todo' || (!beside && blockedElsewhere(t, tickets)) ? [] : holdersOf(t.key, tickets)
}

/**
 * The HITL tickets, answered since the run started, that held this AFK ticket
 * while something else still blocks it — [] for any other. A step can see both
 * the hold and its answer come and go; what is left of it is the finished
 * ticket in the chain of what this one is blocked by, finished after this one
 * was filed. One answered before that never held it, and work no HITL ticket
 * held is not the run's to wait for (DOC-415, Decision 1). With nothing in
 * front of it any more it is a stray (strayTickets).
 */
function answeredHolders(t: AutoWorldTicket, tickets: readonly AutoWorldTicket[], runStartedAt: string): string[] {
  if (t.hitl || t.paused || t.status !== 'todo' || !t.blockers.length) return []
  const since = Math.max(Date.parse(runStartedAt), Date.parse(t.createdAt ?? ''))
  const answered: string[] = []
  // Blockers and theirs: each still open, or finished while this one waited.
  const chain = [...(t.blockedBy ?? [])]
  for (let i = 0; i < chain.length; i++) {
    const b = tickets.find((x) => x.key === chain[i])
    if (!b || (finished(b) && !(Date.parse(b.completedAt ?? '') >= since))) continue
    if (finished(b) && b.hitl && !b.paused) answered.push(b.key)
    chain.push(...(b.blockedBy ?? []).filter((k) => !chain.includes(k)))
  }
  return answered
}

/**
 * The open tickets a plan run holds, by key — what it set aside (`aside`; the
 * stopped run's, for Continue plan), and what waits for the operator now,
 * though the run has not recorded it: the AFK work behind an open HITL ticket whose answer alone would free it,
 * and the HITL ticket itself. (heldWork records more: work in no step still to come, whatever else it waits behind.)
 * A ticket one of them blocks is set aside when its step comes (setAsideOf),
 * so the plan's check takes them as blockers no step has to run, or run in
 * time (planProblems' `held`). Unlike setAsideOf it leaves out a HITL ticket the
 * answer alone would not clear (blockedElsewhere): what it blocks would hold
 * its step. `tickets`: the project's own.
 */
export function heldAtResume(aside: AsideRecord, tickets: readonly HoldTicket[]): string[] {
  return tickets
    .filter((t) => !finished(t) && (t.key in aside || heldBehind(t, tickets).length > 0 || (hitlHoldsRun(t.key, tickets) && !blockedElsewhere(t, tickets))))
    .map((t) => t.key)
}

/** The set-aside tickets still open, in key order. */
function asideLeft(state: Pick<AutoLoop, 'aside'>, world: Pick<AutoWorld, 'tickets'>): string[] {
  return Object.keys(state.aside)
    .filter((k) => !finished(world.tickets.find((t) => t.key === k)))
    .sort(byKey)
}

/**
 * A run plan past its last step, before it ends: the work it set aside.
 * - A finished ticket with a PR still to land — a HITL ticket answered with
 *   code (answeredWithCode), a set-aside ticket's blocker, or a set-aside or
 *   taken-up ticket's own, left open by a round cut short (prOwed) — lands
 *   first, in a round of its own.
 * - Set-aside tickets the answer freed (AFK, on the frontier) run in a round
 *   of their own (takeUp), its merge returning here: what that merge frees
 *   runs in the next round, so a PR is merged before the ticket it blocks starts.
 * - Nothing can start, and a HITL ticket that can be answered now still holds
 *   AFK work: the run waits on the human for it (`waiting-human`, with its
 *   Launch button), the pause naming it and what waits behind it. The same
 *   pause names what else only the human can clear (otherHolds): a set-aside
 *   ticket paused by hand, or one that waits behind a paused ticket, another
 *   project's, or one the run can't start.
 * - Nothing for the human, and what is left is in progress or claimed — by
 *   hand, or a session an earlier run left out — or waits behind a ticket that
 *   is: waited for, with no pause.
 * Null = no set-aside AFK work is open: the build ends as it always did —
 * final review, the gate its tip owes, the push. A set-aside HITL ticket with
 * no work behind it holds nothing, and stays open for the human.
 */
function lastStretch(state: AutoLoop, world: AutoWorld): AutoStep | null {
  const ticket = (k: string) => world.tickets.find((t) => t.key === k)
  const left = asideLeft(state, world)
  // Finished, its PR still open: an answered HITL ticket's, a blocker's, or a set-aside or taken-up ticket's own — a round cut short left it.
  const own = [...Object.keys(state.aside), ...state.takenUp].filter((k) => prOwed(world, k))
  const landing = [...new Set([...answeredWithCode(world), ...left.flatMap((k) => blockersToLand(world, k)), ...own])].sort(byKey)
  if (landing.length) return { kind: 'takeUp', tickets: landing }
  // What can start now: the set-aside tickets on the frontier — and an AFK ticket one of them waits behind that
  // nobody else would run (the HITL ticket handed to agents after all, a blocker filed before the run).
  const need = left.flatMap((k) => ticket(k)!.blockers).filter((b) => ticket(b)?.frontier && !ticket(b)!.hitl)
  const ready = [...new Set([...left.filter((k) => ticket(k)!.frontier && !ticket(k)!.hitl), ...need])].sort(byKey)
  if (ready.length) return { kind: 'takeUp', tickets: ready }
  const holders = holdersNow(world.tickets)
  const behind = behindHolders(holders, world.tickets)
  // Paused by hand while it waited: Unpause is its way on, as it is for a step's ticket.
  const paused = left.filter((k) => ticket(k)!.paused)
  // …and what no answer frees: the tickets it waits behind besides, each waited for or named — never left behind.
  const other = otherHolds(left.filter((k) => !behind.includes(k)), world.tickets)
  const human = [
    holders.length ? `${behind.join(', ')} ${behind.length === 1 ? 'waits' : 'wait'} behind ${holders.join(', ')} (HITL) — work ${holders.length === 1 ? 'it' : 'them'} and the run takes ${behind.length === 1 ? 'it' : 'them'} up` : '',
    paused.length ? `${paused.join(', ')}, set aside earlier, ${paused.length === 1 ? 'is' : 'are'} paused by hand — unpause and the run takes ${paused.length === 1 ? 'it' : 'them'} up` : '',
    other.paused.keys.length ? `${waitBehind(other.paused)}, paused by hand — unpause ${other.paused.by.length === 1 ? 'it' : 'them'} and the run goes on` : '',
    other.elsewhere.keys.length ? untilFinished(other.elsewhere, "which this run can't start", 'the run goes on') : '',
    other.stuck.length ? `${other.stuck.join(', ')}, set aside earlier, can't be started by this run — change what blocks ${other.stuck.length === 1 ? 'it' : 'them'}, or stop the run` : '',
  ].filter(Boolean)
  if (human.length) {
    const detail = `every step of the plan is done: ${human.join('; ')}`.slice(0, PAUSE_DETAIL_MAX)
    // The pause re-checks itself; it is written again only when what it waits on changed.
    if (state.paused?.reason === 'waiting-human' && state.paused.detail === detail) return { kind: 'wait', pending: holders, note: detail }
    return { kind: 'pause', reason: 'waiting-human', detail }
  }
  const wait = (pending: string[], note: string): AutoStep => ({ kind: 'wait', pending, note, ...(state.paused ? { clearsPause: true as const } : {}) })
  // In work already — launched by hand, or a session an earlier run left out: waited for, never dispatched twice.
  const { taken } = other
  if (taken.length) {
    const how = taken.every((k) => ticket(k)!.status === 'in_progress') ? 'in progress' : 'in progress or claimed'
    return wait(taken, `${taken.join(', ')} ${taken.length === 1 ? 'is' : 'are'} ${how} — set aside earlier, and the run waits for ${taken.length === 1 ? 'it' : 'them'}`)
  }
  if (other.working.keys.length) return wait(other.working.by, `${waitBehind(other.working)}, in progress or claimed — set aside earlier, and the run waits`)
  return null
}

/** Which tickets wait behind which, for a pause's sentence. */
function waitBehind({ keys, by }: HeldBy): string {
  return `${keys.join(', ')} ${keys.length === 1 ? 'waits' : 'wait'} behind ${by.join(', ')}`
}

/** …and what ends that wait: the tickets in front (`what` they are) being finished. `then` — how the run, or the loop, says it goes on. */
function untilFinished(held: HeldBy, what: string, then: string): string {
  return `${waitBehind(held)}, ${what} — ${then} once ${held.by.length === 1 ? 'it is' : 'they are'} finished`
}

/**
 * Into a round of its own over `tickets`, past the plan's last step
 * (lastStretch): they go out as fixing work, like a strays round — its merge
 * (light: the run's end still runs the full gate) returns between steps with
 * the cursor unmoved (`strayRound`, gateSwept), where the next round, the wait
 * or the run's end follows. Named in `takenUp`, which the journal reads.
 */
export function takeUp(state: AutoLoop, tickets: string[], at: string): AutoLoop {
  return {
    ...state,
    ...stepFields(newAutoLoop(at, state)),
    phase: 'fixing',
    phaseStartedAt: at,
    paused: null,
    fixTickets: [...tickets],
    strayRound: true,
    takenUp: [...new Set([...state.takenUp, ...tickets])],
  }
}

/** A step takes tickets in (outsideBlockers): they join its tickets, at the end of its queue, and the run's record of what it took in. */
export function takeIn(state: AutoLoop, tickets: TakenInRecord): AutoLoop {
  const fresh = Object.keys(tickets).filter((k) => !state.tickets.includes(k)).sort(byKey)
  const takenIn = { ...state.takenIn }
  for (const k of Object.keys(tickets).sort(byKey)) takenIn[k] = [...new Set([...(takenIn[k] ?? []), ...tickets[k]!])].sort(byKey)
  return { ...state, tickets: [...state.tickets, ...fresh], takenIn }
}

/**
 * Inside an implement step: into the merge sweep that lands taken-in tickets'
 * PRs. The step's tickets stay as they are. Its orchestrators have nothing in
 * work and nothing to claim by now (the step is not busy), so their sessions
 * are closed (the server's part) and their slots dropped: back in the step,
 * fresh ones start for the tickets the merge freed — with no run counted
 * against them.
 */
export function landTakenIn(state: AutoLoop, prs: string[], at: string): AutoLoop {
  return { ...state, ...mergeReset(prs), phase: 'merging', phaseStartedAt: at, landing: true, orchestrators: [] }
}

/** That sweep is over, and the step has more to do (landedStep): back to 'implementing' in it, where the tickets it freed start from the merged tip. */
export function resumeStep(state: AutoLoop, at: string): AutoLoop {
  return { ...state, ...mergeReset(), phase: 'implementing', phaseStartedAt: at, landing: false, tipRound: false, prChecks: 0, prCheckAt: '' }
}

/** Of a step's tickets, the ones the engine took in — what its record names. */
function takenInOf(state: Pick<AutoLoop, 'tickets' | 'takenIn'>): string[] {
  return state.tickets.filter((k) => k in state.takenIn)
}

/** The run plan's step in progress (or about to start), if a plan is running. */
export function currentPlanStep(state: AutoLoop) {
  return state.plan?.steps[state.cursor] ?? null
}

/** Where the next slice report covers from: the tip the last one covered to, else the plan's start. */
export function sliceReportFrom(state: Pick<AutoLoop, 'checkpoints'>): string {
  return state.checkpoints.slice || state.checkpoints.start || ''
}

/** Between steps: start the slice report before the implement step at the cursor. */
export function enterSlice(state: AutoLoop, step: Extract<AutoStep, { kind: 'enterSlice' }>, at: string): AutoLoop {
  return {
    ...state,
    phase: 'slice-reporting',
    phaseStartedAt: at,
    paused: null,
    sliceFrom: step.from,
    sliceDispatchedAt: '',
    sliceAgent: '',
    slicePane: '',
    slicedAt: '',
    sliceDoc: '',
    checkpoints: state.checkpoints.start ? state.checkpoints : { ...state.checkpoints, start: step.tip },
  }
}

/** The slice report is in: remember it for the step's sessions, checkpoint what it covered, back to idle (the step starts next tick). */
export function finishSlice(state: AutoLoop, tip: string, at: string): AutoLoop {
  return {
    ...state,
    phase: 'idle',
    phaseStartedAt: at,
    lastSliceDoc: state.sliceDoc || state.lastSliceDoc,
    sliceFrom: '',
    sliceDispatchedAt: '',
    sliceAgent: '',
    slicePane: '',
    slicedAt: '',
    sliceDoc: '',
    checkpoints: { ...state.checkpoints, slice: tip },
  }
}

/**
 * The run plan's record of the step in progress, as it stands — `skipped`
 * set when it never ran.
 */
export function planStepRecord(state: AutoLoop, at: string, skipped = ''): PlanStepRecord | null {
  const step = currentPlanStep(state)
  if (!step) return null
  const ran = !skipped
  return {
    stepId: step.id,
    kind: step.kind,
    tickets: ran && step.kind === 'implement' ? state.tickets : [],
    // A review step's findings — and, for any step, the fix tickets of a red tip its merge sweep found. Strays apart.
    fixTickets: ran ? reviewFixes(state, [...new Set([...state.archTickets, ...state.fixTickets])]) : [],
    ...(ran ? straysOf(strayFixes(state, state.fixTickets)) : {}),
    prs: ran ? state.prs : [],
    reviewKey: ran && step.kind === 'review' ? state.reviewKey : null,
    ...(ran && step.kind === 'review' && step.review.arch ? { archReviewKey: state.archReviewKey } : {}),
    ...(ran && state.forced.length ? { forced: state.forced } : {}),
    ...(ran && step.kind === 'implement' && takenInOf(state).length ? { takenIn: takenInOf(state) } : {}),
    ...(ran && step.kind === 'implement' ? { dispatch: { ...effectiveOrchestration({ ...state, phase: 'implementing' }) } } : {}),
    ...(ran && step.kind === 'implement' && state.lastSliceDoc ? { sliceDoc: state.lastSliceDoc } : {}),
    ...(ran && step.kind === 'merge' && state.mergeReport?.verify ? { tip: { scope: state.mergeReport.verify.scope, status: state.mergeReport.verify.status } } : {}),
    skipped,
    startedAt: state.stepStartedAt || at,
    endedAt: at,
  }
}

/** A run plan's step is over: log it, checkpoint the tip, and move the cursor on. */
export function advancePlan(from: AutoLoop, at: string, tip: string, skipped = '', aside: AsideRecord = {}): AutoLoop {
  // From the sweep inside an implement step (landedStep): the step's record is the step's, not that sweep's.
  const state = from.landing ? resumeStep(from, at) : from
  const set = Object.keys(aside).sort(byKey)
  const made = planStepRecord(state, at, skipped)
  // The tickets it leaves open, set aside behind a HITL ticket: on its record, and the run's to take up after its last step.
  const record = made && set.length ? { ...made, aside: set } : made
  const step = currentPlanStep(state)
  const cleared = newAutoLoop(at, state)
  return {
    ...state,
    ...stepFields(cleared),
    aside: withAside(state.aside, aside),
    phase: 'idle',
    phaseStartedAt: at,
    paused: null,
    cursor: state.cursor + 1,
    stepStartedAt: '',
    gatePassed: false,
    planLog: record ? [...state.planLog, record] : state.planLog,
    checkpoints: { ...state.checkpoints, ...(state.checkpoints.start ? {} : { start: tip }), ...(step ? { [step.id]: tip } : {}) },
  }
}

/**
 * Continue plan has something to do: a step left after where the run got to —
 * or, past its last step, tickets it set aside, which it goes on to take up
 * or wait for. The Run setup tab's button and the route's 409 both ask here.
 */
export function resumeHasWork(start: Pick<PlanResumeStart, 'cursor' | 'aside'>, plan: RunPlan): boolean {
  return start.cursor < plan.steps.length || Object.keys(start.aside).length > 0
}

/** `aside` with `more` set aside too — a ticket already there keeps what it was first set aside behind — and the `settled` ones dropped. */
export function withAside(aside: AsideRecord, more: AsideRecord, settled: readonly string[] = []): AsideRecord {
  const kept = settled.length ? Object.fromEntries(Object.entries(aside).filter(([k]) => !settled.includes(k))) : aside
  const fresh = Object.entries(more).filter(([k]) => !(k in kept))
  return fresh.length ? { ...kept, ...Object.fromEntries(fresh) } : kept
}

/** Into a gate sweep (owesGateSweep, loopOwesGate): a sweep with nothing to merge, out for the full gate on the tip alone. */
export function enterGateSweep(state: AutoLoop, step: Extract<AutoStep, { kind: 'gateSweep' }>, at: string): AutoLoop {
  return {
    ...state,
    phase: 'merging-fixes',
    phaseStartedAt: at,
    // From a wait on the human that is over: nothing is dispatched while a pause stands.
    paused: null,
    ...mergeReset([], true),
    endSweep: state.endSweep || step.end === true,
  }
}

/**
 * The end-of-run gate sweep is over — reported, and any red tip it found
 * fixed and merged: back between steps with the cursor where it was, so
 * planIdleStep ends the run (a stop: turned off; past the last step: the
 * final review, or the plan's end). `endSweep` stays, so it never goes out
 * again — unless the stop was taken back while it was out: then the run is
 * not ending, the step at the cursor runs as usual, and the plan moves on
 * from it step by step again.
 */
export function gateSwept(state: AutoLoop, at: string): AutoLoop {
  const ending = state.stopRequested || !currentPlanStep(state)
  return { ...state, ...stepFields(newAutoLoop(at, state)), phase: 'idle', phaseStartedAt: at, paused: null, endSweep: state.endSweep && ending, strayRound: false }
}

/**
 * A run's strays: AFK tickets on the frontier (todo, unblocked, unclaimed —
 * not HITL, not paused) filed into the project since the run started, that
 * none of its lists holds — not this loop's or step's tickets, its fix or
 * tip tickets, a plan step's or a finished step's, nor one it already picked
 * up or dispatched. Typically a session's follow-up ("found while fixing
 * TICK-n"), which no review files and no frontier snapshot took: left alone,
 * the run would ship with it still todo. Read at the end of every fixing
 * round, before a loop or a final review ends, and before a run plan ends
 * (planStep, planIdleStep); picked up as fixing work (pickUpStrays), in key
 * order. A queue run has none — its set is frozen by design — and a ticket
 * with no filing time is never one. One whose finished blocker still has a PR
 * to land is not picked up yet: that PR lands first (straysToLand).
 */
export function strayTickets(state: AutoLoop, world: Pick<AutoWorld, 'tickets' | 'prs'>): string[] {
  return strayCandidates(state, world).filter((k) => !blockersToLand(world, k).length)
}

/**
 * The finished tickets whose PRs the run lands before the strays they blocked
 * can go out (blockersToLand) — a HITL ticket a session filed, answered with
 * code while the same loop or step still worked. Less the ones the fixing
 * round in progress already holds: its merge lands them.
 */
export function straysToLand(state: AutoLoop, world: Pick<AutoWorld, 'tickets' | 'prs'>): string[] {
  const inHand = phaseTickets(state)
  return [...new Set(strayCandidates(state, world).flatMap((k) => blockersToLand(world, k)))].filter((k) => !inHand.includes(k)).sort(byKey)
}

/** The round the run's strays need now, or null: the ones that can start, and the PRs the others wait for. */
function strayStep(state: AutoLoop, world: Pick<AutoWorld, 'tickets' | 'prs'>): Extract<AutoStep, { kind: 'pickUpStrays' }> | null {
  const tickets = strayTickets(state, world)
  const landing = straysToLand(state, world)
  return tickets.length || landing.length ? { kind: 'pickUpStrays', tickets, ...(landing.length ? { landing } : {}) } : null
}

/** The run's strays, whether or not they can start yet. */
function strayCandidates(state: AutoLoop, world: Pick<AutoWorld, 'tickets'>): string[] {
  if (state.queue) return []
  const since = Date.parse(state.runStartedAt)
  if (!Number.isFinite(since)) return []
  const held = new Set([
    ...state.tickets,
    ...state.fixTickets,
    ...state.archTickets,
    ...state.tipTickets,
    ...state.strays,
    // Set aside behind a HITL ticket: the run's already, taken up after its last step (takeUp) — not a stray.
    ...Object.keys(state.aside),
    ...state.takenUp,
    // Taken into a step: the run's already.
    ...Object.keys(state.takenIn),
    ...Object.keys(state.dispatched),
    ...(state.plan?.steps.filter((s) => s.kind === 'implement').flatMap((s) => s.tickets) ?? []),
    ...state.planLog.flatMap(recordTickets),
  ])
  return world.tickets
    .filter((t) => t.frontier && !t.hitl && !t.paused && !held.has(t.key) && !!t.createdAt && Date.parse(t.createdAt) >= since)
    .map((t) => t.key)
    .sort(byKey)
}

/**
 * Into one more fixing round over the run's strays (strayTickets). In a
 * fixing phase they join its tickets and go out before its merge; from a
 * review or a merge sweep (where a loop or final review would have ended)
 * the run goes back into fixing with them, its merge then ending the loop as
 * before; a run plan between steps, about to end, goes into a strays round
 * (`strayRound`) whose merge — light, unless a stop was asked — returns it
 * between steps with the cursor unmoved. Either way they are named in `strays`, which the
 * journal reads. `landing` (straysToLand) are finished: they join the round
 * only for its merge to land their PRs, and are named in `takenUp`, as an
 * answered ticket is in the last stretch — unless a review or a red tip filed
 * them, whose record keeps them as its findings.
 */
export function pickUpStrays(state: AutoLoop, tickets: string[], at: string, landing: readonly string[] = []): AutoLoop {
  const strays = [...new Set([...state.strays, ...tickets])]
  const joined = [...new Set([...state.fixTickets, ...tickets, ...landing])]
  const filed = [...state.fixTickets, ...state.archTickets, ...state.tipTickets]
  const takenUp = [...new Set([...state.takenUp, ...landing.filter((k) => !filed.includes(k))])]
  // Strays' PRs are no tip fix: the round's merge never runs just the failed suites (sweepVerify).
  const reset = { prChecks: 0, prCheckAt: '', orchestrators: [], gateSweep: false, tipRound: false, takenUp }
  if (state.phase === 'fixing' || state.phase === 'arch-fixing') return { ...state, ...reset, fixTickets: joined, strays }
  if (state.phase === 'idle') {
    return { ...state, ...stepFields(newAutoLoop(at, state)), ...reset, phase: 'fixing', phaseStartedAt: at, paused: null, fixTickets: [...new Set([...tickets, ...landing])], strays, strayRound: !!state.plan }
  }
  // Off a review or a merge sweep: its merge state is spent — the round's own merge starts from nothing.
  return { ...state, ...reset, ...mergeReset(), phase: 'fixing', phaseStartedAt: at, fixTickets: joined, strays }
}

/** Of a run's fix tickets, the ones a review (or a red tip) filed — strays are a session's, not findings. */
export function reviewFixes(state: Pick<AutoLoop, 'strays'> & Partial<Pick<AutoLoop, 'takenUp'>>, keys: readonly string[]): string[] {
  // Nor is set-aside work the run took up again, or a finished ticket whose PR it landed for a stray: no review filed it.
  return keys.filter((k) => !(state.strays ?? []).includes(k) && !(state.takenUp ?? []).includes(k))
}

/** Of a run's fix tickets, its strays — the other side of reviewFixes, for a record's `strays`. */
export function strayFixes(state: Pick<AutoLoop, 'strays'>, keys: readonly string[]): string[] {
  return keys.filter((k) => (state.strays ?? []).includes(k))
}

/** A loop or step record's `strays`, spread in only when there are some. */
const straysOf = (strays: string[]) => (strays.length ? { strays } : {})

/** Every ticket a finished step worked: its own, its fixes and its strays. */
export function recordTickets(r: Pick<PlanStepRecord, 'tickets' | 'fixTickets' | 'strays'>): string[] {
  return [...r.tickets, ...r.fixTickets, ...(r.strays ?? [])]
}

/** The per-phase working fields — what a new step (or loop) starts from empty. */
export function stepFields(s: AutoLoop): Partial<AutoLoop> {
  return {
    baseSha: s.baseSha,
    tickets: s.tickets,
    fixTickets: s.fixTickets,
    dispatched: s.dispatched,
    agents: s.agents,
    watch: s.watch,
    forced: s.forced,
    orchestrators: s.orchestrators,
    prs: s.prs,
    prChecks: s.prChecks,
    prCheckAt: s.prCheckAt,
    mergeDispatchedAt: s.mergeDispatchedAt,
    mergeAgent: s.mergeAgent,
    mergePane: s.mergePane,
    mergeVerify: s.mergeVerify,
    mergeReportedAt: s.mergeReportedAt,
    mergeReport: s.mergeReport,
    tipTickets: s.tipTickets,
    tipRounds: s.tipRounds,
    tipRound: s.tipRound,
    resweep: s.resweep,
    gateSweep: s.gateSweep,
    landing: s.landing,
    reviewRequestedAt: s.reviewRequestedAt,
    reviewKey: s.reviewKey,
    archReviewKey: s.archReviewKey,
    archTickets: s.archTickets,
    sliceFrom: s.sliceFrom,
    sliceDispatchedAt: s.sliceDispatchedAt,
    sliceAgent: s.sliceAgent,
    slicePane: s.slicePane,
    slicedAt: s.slicedAt,
    sliceDoc: s.sliceDoc,
  }
}

/** Start the run plan's step at the cursor (planIdleStep chose how). */
export function enterPlanStep(state: AutoLoop, step: Extract<AutoStep, { kind: 'enterPlanStep' }>, at: string): AutoLoop {
  return {
    ...state,
    ...stepFields(newAutoLoop(at, state)),
    phase: step.phase,
    phaseStartedAt: at,
    stepStartedAt: at,
    paused: null,
    gatePassed: false,
    baseSha: step.baseSha,
    tickets: step.tickets,
    prs: step.prs,
    checkpoints: state.checkpoints.start ? state.checkpoints : { ...state.checkpoints, start: step.tip },
  }
}

/**
 * Past the run plan's last step: its history record goes in, then either the
 * outcome report runs (no open ticket left) or auto mode turns off. Also the
 * end of a run sent back between loops after that (`afterPlan`), its record in already.
 */
export function finishPlan(state: AutoLoop, at: string, report: boolean): AutoLoop {
  // Nothing left to continue: the plan ran to its end.
  const next = { ...newAutoLoop(at, withPlanHistory(state, at)), resume: null, afterPlan: state.afterPlan ?? {} }
  return report
    ? { ...next, enabled: true, phase: 'reporting', phaseStartedAt: at, ended: null }
    : { ...next, enabled: false, ended: { reason: 'plan-finished', at } }
}

/**
 * A run plan ending early (stopped, turned off) still leaves its record — and
 * where it got to (`resume`), so Continue plan can pick it up. The step it
 * stopped in is the one to continue from: it ran again from idle, finished
 * tickets are skipped and ones a carried-on session still holds are waited
 * on, not dispatched twice.
 */
export function withPlanHistory(state: AutoLoop, at: string): AutoLoop {
  if (!state.plan) return state
  const resume = planResumePoint(state, at)
  if (!state.planLog.length && state.phase === 'idle') return { ...state, resume }
  // The step it stopped in counts as far as it got — but the end-of-run gate
  // sweep belongs to no step: the step at the cursor never started.
  const partial = state.phase !== 'idle' && !state.endSweep && !state.strayRound ? planStepRecord(state, at) : null
  const log = partial ? { ...state, planLog: [...state.planLog, partial] } : state
  return { ...state, resume, history: [...state.history, planHistoryRecord(log, at)].slice(-AUTO_HISTORY_CAP) }
}

/** Where a plan run is up to, for Continue plan — null past its last step (nothing left). */
export function planResumePoint(state: AutoLoop, at: string): PlanResume | null {
  // Never entered a step (no start checkpoint yet), or past the last one: a fresh start is the same thing —
  // unless it set work aside: past its last step it was taking that up, or waiting for the answer, and Continue plan goes on there.
  if (!state.plan || !state.checkpoints.start) return null
  if (state.cursor >= state.plan.steps.length && !Object.keys(state.aside).length) return null
  return {
    plan: structuredClone(state.plan),
    cursor: state.cursor,
    planLog: [...state.planLog],
    checkpoints: { ...state.checkpoints },
    lastSliceDoc: state.lastSliceDoc,
    ungated: [...state.ungated],
    aside: { ...state.aside },
    takenIn: { ...state.takenIn },
    stoppedAt: at,
  }
}

/** What a resumed run starts from (resumePlanRun). */
export interface PlanResumeStart {
  /** The index in `plan` to pick up at. */
  cursor: number
  /** The records of the steps before it, one per step, in order. */
  planLog: PlanStepRecord[]
  checkpoints: Record<string, string>
  lastSliceDoc: string
  ungated: string[]
  /** What the stopped run had set aside — still the continued run's to finish. */
  aside: AsideRecord
  /** What its steps had taken in — the continued run lands them first, and the plan's check lets them block (planProblems' `held`). */
  takenIn: TakenInRecord
}

/**
 * Where the saved plan picks a stopped run up. The plan may have been edited
 * since (the run was locked; stopped, it isn't), so steps are matched by id:
 * the run continues at the first step the stopped run hadn't finished — the
 * leading run of steps with a record in the stopped run's log, each still as
 * it was when it ran, are done, and their records come along in the saved
 * plan's order. A finished step that was edited since (a ticket added, say)
 * counts as new: the run continues from it. An unedited plan resumes at the
 * step it stopped in. Checkpoints come whole: they're keyed by step id, so a
 * removed step's is harmless and a kept step's still names the right sha.
 */
export function resumePlanRun(resume: PlanResume, plan: RunPlan): PlanResumeStart {
  const records = new Map(resume.planLog.map((r) => [r.stepId, r]))
  const ran = new Map(resume.plan.steps.map((s) => [s.id, JSON.stringify(s)]))
  const planLog: PlanStepRecord[] = []
  for (const step of plan.steps) {
    const r = records.get(step.id)
    if (!r || ran.get(step.id) !== JSON.stringify(step)) break
    planLog.push(r)
  }
  return { cursor: planLog.length, planLog, checkpoints: { ...resume.checkpoints }, lastSliceDoc: resume.lastSliceDoc, ungated: [...resume.ungated], aside: { ...(resume.aside ?? {}) }, takenIn: { ...(resume.takenIn ?? {}) } }
}

/**
 * The run plan is done (or stopped): one history record for the whole run,
 * with what each step did.
 */
export function planHistoryRecord(state: AutoLoop, at: string): AutoLoopRecord {
  const log = state.planLog
  return {
    loop: state.loop,
    tickets: log.flatMap((r) => r.tickets),
    fixTickets: log.flatMap((r) => r.fixTickets),
    // The run's, not only its steps': a strays round between steps belongs to no step.
    ...straysOf([...new Set([...log.flatMap((r) => r.strays ?? []), ...state.strays])]),
    ...(state.takenUp.length ? { takenUp: [...state.takenUp] } : {}),
    ...(Object.keys(state.takenIn).length ? { takenIn: Object.keys(state.takenIn).sort(byKey) } : {}),
    ...(log.some((r) => r.forced?.length) ? { forced: log.flatMap((r) => r.forced ?? []) } : {}),
    ...(state.orchestration.mode === 'orchestrated' ? { orchestrated: true } : {}),
    plan: log,
    reviewKey: log.filter((r) => r.reviewKey).at(-1)?.reviewKey ?? null,
    startedAt: state.loopStartedAt,
    endedAt: at,
  }
}

/**
 * The watchdog's one step for this tick, or null when every open dispatched
 * ticket's session is working, within its grace, or unknown. What herdr can't
 * tell is read off the session's transcript (world.pulses): a stopped session
 * waiting on its own background task is left to wait, and a working one whose
 * turn has gone silent is interrupted and told to continue.
 */
export function watchStep(state: AutoLoop, world: AutoWorld, pending: string[], opts: { checkIn?: boolean } = {}): AutoStep | null {
  const at = new Date(world.now).toISOString()
  for (const key of pending) {
    if (!state.dispatched[key]) continue
    const seen = world.agents?.[key]
    if (!seen) continue
    const w = state.watch[key] ?? { stoppedSince: '', nudgedAt: '' }
    const pulse = world.pulses?.[key]
    if (seen === 'working') {
      const progressed = !!w.checkIns && world.now - Date.parse(w.nudgedAt) >= CHECK_IN_ANSWER_MS
      if (w.stoppedSince || progressed) {
        const set = { ...(progressed ? { checkIns: 0 } : {}), ...(w.background ? { background: false } : {}) }
        return { kind: 'watch', key, stoppedSince: '', ...(Object.keys(set).length ? { set } : {}) }
      }
      // A Figure-out queue's session has the human at its pane: never typed into.
      if (opts.checkIn !== false && pulse && isHung(pulse, w, world)) return { kind: 'unstick', key, silentSince: pulse.lastEntryAt }
      continue
    }
    const background = seen === 'stopped' && !!pulse?.background
    if (!w.stoppedSince) return { kind: 'watch', key, stoppedSince: at, ...(background ? { set: { background } } : {}) }
    const stoppedFor = world.now - Date.parse(w.stoppedSince)
    if (seen === 'gone') {
      if (stoppedFor >= AGENT_GONE_MS) return { kind: 'forceClose', key, reason: 'its herdr session is gone (pane closed or claude exited)' }
      continue
    }
    // Its background task began, or ended: ended, the clock starts again.
    if (background !== !!w.background) return { kind: 'watch', key, stoppedSince: background ? w.stoppedSince : at, set: { background } }
    if (background) continue
    // Its branch moved since the last check-in: it is getting somewhere.
    const tip = world.ticketTips?.[key]
    if (w.checkIns && tip && w.tip && tip !== w.tip) return { kind: 'watch', key, stoppedSince: w.stoppedSince, set: { checkIns: 0, tip } }
    // Still there, so the ticket is its to close: check in, and again every
    // STALL_NUDGE_MS — a session waiting on its own gate says so and waits on.
    // A Figure-out queue's stopped session is a grilling asking the human: never checked in with.
    if (opts.checkIn !== false && checkInDue(w, stoppedFor, world.now)) return { kind: 'nudge', key, ...(tip ? { tip } : {}) }
  }
  return null
}

/**
 * How long a session has had since `since`, in ms: counted from the machine's
 * last wake when that came later, as nothing ran while it slept. Every clock
 * that calls a session silent reads this one.
 */
const awakeSince = (since: number, { now, wokeAt = 0 }: Pick<AutoWorld, 'now' | 'wokeAt'>): number => now - Math.max(since, wokeAt)

/**
 * Whether a working session's turn is hung: nothing written for
 * WORK_SILENT_MS, and not interrupted for as long. herdr also reads a session
 * as working while its turn is over and its background agents run: that one
 * waits on them, not on a request. The machine's own sleep is no silence.
 */
function isHung(pulse: SessionPulse, w: AutoWatch, world: Pick<AutoWorld, 'now' | 'wokeAt'>): boolean {
  if (pulse.turnOver && pulse.background) return false
  if (awakeSince(Date.parse(pulse.lastEntryAt), world) < WORK_SILENT_MS) return false
  return !w.unstuckAt || world.now - Date.parse(w.unstuckAt) >= WORK_SILENT_MS
}

/** Stopped STALL_NUDGE_MS, and not checked in with for as long. */
function checkInDue(w: AutoWatch, stoppedFor: number, now: number): boolean {
  if (stoppedFor < STALL_NUDGE_MS) return false
  return !w.nudgedAt || now - Date.parse(w.nudgedAt) >= STALL_NUDGE_MS
}

/**
 * Orchestrated mode's step while the phase has AFK tickets an orchestrator may
 * claim, or has claimed (`startable`):
 * a fresh phase gets its orchestrators (the tickets shared out between as
 * many as the setting says, never more than there are tickets); then each
 * slot with tickets still open is watched the way watchStep watches a
 * ticket's session — stopped → noted → checked in with (again every
 * STALL_NUDGE_MS); gone → replaced.
 * The first slot that needs something is the tick's step.
 * The shares are cut from every open AFK ticket of the orchestrators (`open`),
 * so one that can be claimed only later is still its own group's; a slot with
 * none to claim yet is made without a session (`later`).
 */
export function orchestratorStep(state: AutoLoop, world: AutoWorld, startable: string[], open: string[]): AutoStep | null {
  if (!state.orchestrators.length) {
    const shares = phaseShares(state, open)
    const later = shares.flatMap((share, i) => (share.some((k) => startable.includes(k)) ? [] : [i]))
    return { kind: 'dispatchOrchestrators', shares, ...(later.length ? { later } : {}) }
  }
  for (const [index, o] of state.orchestrators.entries()) {
    const mine = slotTickets(state, index, startable)
    if (!mine.length) continue
    const step = slotStep(o, index, world, mine, state.orchestrators.length)
    if (step) return step
  }
  return null
}

function slotStep(o: AutoOrchestrator, index: number, world: AutoWorld, mine: string[], count: number): AutoStep | null {
  const who = count > 1 ? `orchestrator ${index + 1}` : 'orchestrator'
  if (!o.dispatchedAt) {
    if (o.runs >= ORCHESTRATOR_MAX_RUNS) {
      return {
        kind: 'pause',
        reason: 'orchestrator-failed',
        detail: `${o.runs} ${count > 1 ? `of ${who}'s sessions` : 'orchestrators'} in a row went away with ${mine.join(', ')} still open — Retry step starts a fresh one`,
      }
    }
    return { kind: 'dispatchOrchestrator', index }
  }
  const seen = world.orchestrators?.[index]
  if (!seen) return null
  if (seen === 'working') return o.watch.stoppedSince ? { kind: 'watchOrchestrator', index, stoppedSince: '' } : null
  if (!o.watch.stoppedSince) return { kind: 'watchOrchestrator', index, stoppedSince: new Date(world.now).toISOString() }
  const stoppedFor = world.now - Date.parse(o.watch.stoppedSince)
  if (seen === 'gone') {
    return stoppedFor >= AGENT_GONE_MS ? { kind: 'restartOrchestrator', index, reason: 'its herdr session is gone (pane closed or claude exited)' } : null
  }
  return checkInDue(o.watch, stoppedFor, world.now) ? { kind: 'nudgeOrchestrator', index } : null
}

/**
 * A run plan step's own-agent queue: of its undispatched own-agent tickets
 * (`solo`, in the step's order), `ready` are the ones to hand out this tick —
 * on the frontier, and no more than the step has sessions free for
 * (stepSoloSlots less the own-agent tickets still running) — and `queued`
 * the ones on the frontier that wait for a session. A fixing phase (a
 * review's fix tickets, plan or plain loop) runs FIX_SESSIONS_MAX at once:
 * a review that files a dozen fixes must not start a dozen worktrees and
 * test suites at the same moment. The plain loop's implementing phase is
 * held to STEP_SESSIONS_MAX, the same ceiling as a plan step of own agents;
 * its tickets were the frontier when the loop started, so none waits on that.
 * A queue run is held to its kind's sessions (QUEUE_POLICY), and — its set
 * frozen at the start, blocked ones included — waits on the frontier the way
 * a plan step does.
 */
export function soloQueue(state: AutoLoop, world: Pick<AutoWorld, 'tickets'>, solo: string[]): { ready: string[]; queued: string[] } {
  const ticket = (k: string) => world.tickets.find((t) => t.key === k)
  const step = implementStep(state)
  const fixing = state.phase === 'fixing' || state.phase === 'arch-fixing'
  const waiting = solo.filter((k) => !state.dispatched[k])
  const eligible = step || state.queue ? waiting.filter((k) => ticket(k)?.frontier) : waiting
  // A queue ticket held after its session went has no session left: it holds no slot.
  const running = solo.filter((k) => state.dispatched[k] && !finished(ticket(k)) && !state.gated.includes(k)).length
  const tookIn = solo.some((k) => k in state.takenIn)
  const slots = step ? stepSoloSlots(stepGroups(step).length, tookIn) : state.queue ? QUEUE_POLICY[state.queue].sessions : fixing ? FIX_SESSIONS_MAX : STEP_SESSIONS_MAX
  const free = Math.max(0, slots - running)
  return { ready: eligible.slice(0, free), queued: eligible.slice(free) }
}

/** Why a fix ticket waits: an earlier fix that shares `file` with it and has not landed. */
export interface FileHold {
  holder: string
  file: string
}

/**
 * Fix tickets that change the same file run one after another (TICK-1309).
 * A ticket's files are its finding's `file` and `otherFiles`. In a fixing
 * phase, an AFK fix ticket that shares one with another that has not landed —
 * still open, or finished with its PR still open — is held, so it branches
 * from the tip that one's merge leaves instead of beside it: two fixes on one
 * file side by side are a 409 at the merge, and the merge session then writes
 * code no implementer or reviewer saw. Which one goes first: a ticket already
 * dispatched or in progress holds its files (it is running and is never
 * held), else the lowest key. A held ticket holds none of its own files: it
 * does not run this round, so it keeps nobody else out of it. A
 * HITL ticket holds nothing (the human's decision never holds the AFK
 * fixes), nor does one finished with no PR. A held ticket is neither
 * dispatched nor claimable: the round merges what it has, and the sweep
 * sends what is left out in a new round (fixesLeft). Any other phase holds
 * nothing.
 */
export function fileHolds(state: Pick<AutoLoop, 'phase' | 'fixTickets' | 'dispatched'>, world: Pick<AutoWorld, 'tickets' | 'prs'>): Map<string, FileHold> {
  const holds = new Map<string, FileHold>()
  if (state.phase !== 'fixing' && state.phase !== 'arch-fixing') return holds
  const prOpen = (k: string) => world.prs.some((p) => p.ticketKey === k && !landed(p))
  const onFile = [...new Set(state.fixTickets)]
    .sort(byKey)
    .flatMap((key) => {
      const t = world.tickets.find((x) => x.key === key)
      const files = [...new Set([t?.file, ...(t?.otherFiles ?? [])].map(normalizeFindingPath).filter(Boolean))]
      if (!t || !files.length || t.hitl || t.status === 'merged' || (finished(t) && !prOpen(key))) return []
      return [{ key, files, running: t.status !== 'todo' || !!state.dispatched[key] }]
    })
  const holderOf = new Map<string, string>()
  // Running tickets claim their files first; then the rest, in key order.
  for (const { key, files, running } of [...onFile.filter((x) => x.running), ...onFile.filter((x) => !x.running)]) {
    const shared = running ? undefined : files.find((f) => holderOf.has(f))
    if (shared) holds.set(key, { holder: holderOf.get(shared)!, file: shared })
    else for (const f of files) if (!holderOf.has(f)) holderOf.set(f, key)
  }
  return holds
}

/** One line for the wait note: who waits for whom, and on which file. */
export function fileHoldNote(holds: ReadonlyMap<string, FileHold>): string {
  const lines = [...holds].map(([k, h]) => `${k} after ${h.holder} (${h.file})`)
  return `${lines.join(', ')} — same file, ${holds.size === 1 ? 'goes' : 'go'} out once ${holds.size === 1 ? 'that one merges' : 'the earlier one merges'}`
}

/**
 * After a fix round's merge sweep: its fix tickets still open that it never
 * sent out — the ones fileHolds held for an earlier fix on the same file,
 * which has landed now (and any HITL finding made AFK meanwhile) — for a new
 * round from the merged tip. HITL tickets are the human's and stay out of it.
 */
export function fixesLeft(state: Pick<AutoLoop, 'fixTickets' | 'dispatched'>, world: { tickets: ReadonlyArray<Pick<AutoWorldTicket, 'key' | 'status' | 'hitl'>> }): string[] {
  return [...new Set(state.fixTickets)]
    .filter((k) => {
      const t = world.tickets.find((x) => x.key === k)
      return !!t && t.status === 'todo' && !t.hitl && !state.dispatched[k]
    })
    .sort(byKey)
}

/** The phase's ticket keys (implementing / fixing), else []. */
export function phaseTickets(state: AutoLoop): string[] {
  return state.phase === 'implementing' ? state.tickets : state.phase === 'fixing' || state.phase === 'arch-fixing' ? state.fixTickets : []
}

/** Orchestrated mode: the orchestrators' claimed, unfinished tickets, over every orchestrator (never a solo agent's). */
export function inFlight(state: AutoLoop, world: Pick<AutoWorld, 'tickets'>): string[] {
  return orchestratedKeys(state, phaseTickets(state)).filter((k) => state.dispatched[k] && !finished(world.tickets.find((t) => t.key === k)))
}

/** One orchestrator's claimed, unfinished tickets — what counts against ITS budget. */
export function inFlightOf(state: AutoLoop, world: Pick<AutoWorld, 'tickets'>, index: number): string[] {
  return slotTickets(state, index, inFlight(state, world))
}

export type ClaimVerdict =
  | { ok: true; again: boolean }
  | { ok: false; status: 404 | 409; wait: boolean; message: string }

/**
 * May the orchestrator claim `key` now? Only a ticket of the running phase,
 * not finished, and only while fewer than `budget` are in flight — `wait`
 * marks the refusal that clears itself once a ticket in flight is done. A
 * ticket already claimed is handed back again (`again`), so a repeated claim
 * is harmless.
 */
export function claimVerdict(state: AutoLoop | null | undefined, world: Pick<AutoWorld, 'tickets' | 'prs'>, key: string, orchestrator?: number): ClaimVerdict {
  const no = (status: 404 | 409, message: string, wait = false): ClaimVerdict => ({ ok: false, status, wait, message })
  if (!state?.enabled) return no(409, 'auto mode is off')
  // The sweep that lands a taken-in ticket inside the step: the step goes on after it, so the refusal clears itself.
  if (state.landing && isMergePhase(state.phase)) return no(409, `the run is landing a pull request inside this step — claim ${key} again once it has`, true)
  if (state.phase !== 'implementing' && state.phase !== 'fixing' && state.phase !== 'arch-fixing') return no(409, `the loop is ${state.phase} — there is nothing to claim`)
  const { mode, budget } = effectiveOrchestration(state)
  if (mode !== 'orchestrated') return no(409, 'this phase is not running orchestrated — the loop dispatches its own sessions')
  const keys = phaseTickets(state)
  if (!keys.includes(key)) return no(404, `${key} is not one of this phase's tickets (${keys.join(', ')})`)
  if (!orchestratedKeys(state, [key]).length) return no(409, `${key} runs as its own agent — the loop dispatches it itself; it is not an orchestrator's`)
  const t = world.tickets.find((x) => x.key === key)
  if (finished(t)) return no(409, `${key} is already finished`)
  if (state.dispatched[key]) return { ok: true, again: true }
  if (t?.pausedAfk) return no(409, `${key} is paused by hand — not yours to claim until it is unpaused`)
  if (t?.hitl) return no(409, `${key} is HITL — the human works it, so never claim it; the run waits on it only while AFK work is blocked by it`)
  const hold = fileHolds(state, world).get(key)
  if (hold) return no(409, `${key} changes ${hold.file}, as ${hold.holder} does — it goes out in the next fix round, once ${hold.holder} has merged; not yours this round`)
  if (state.plan && t && !t.frontier) return no(409, `${key} is blocked or claimed by someone else — claim it once it's free`, true)
  const unlanded = unlandedInStep(state, world, key)
  // A taken-in ticket's PR is landed inside the step (landTakenIn): the claim clears itself.
  if (waitsForStepLanding(state, world, key)) return no(409, `${key} waits for the pull request of ${unlanded.join(', ')} to land — the run lands it within this step; claim it once it has`, true)
  // Only the PRs that hold it past the step are named: the step may land another it waits for itself.
  const later = unlanded.filter((b) => !landsInStep(state, key, b))
  if (later.length) return no(409, `${key} waits for the pull request of ${later.join(', ')} to land, which does not happen within this step — the run takes it up later; not yours this step`)
  const slot = slotOf(state, key)
  if (orchestrator !== undefined && orchestrator !== slot) {
    return no(409, `${key} is orchestrator ${slot + 1}'s, not orchestrator ${orchestrator + 1}'s — claim only tickets your queue lists as yours`)
  }
  const flying = inFlightOf(state, world, slot)
  if (flying.length >= budget) {
    return no(409, `${flying.length} of ${budget} tickets already in flight (${flying.join(', ')}) — finish one first`, true)
  }
  return { ok: true, again: false }
}

/**
 * Retry step: clear a pause and let the current step run again. Tickets the
 * loop dispatched that nobody ever claimed (still todo, unassigned) are handed
 * to herdr again; a sweep, review or report that never got going is re-asked.
 * A report that has landed is kept and applied as if it came on time — a
 * review's verdict (`reviewIn`: the key of a review whose findings are filed),
 * and a sweep's too (red: its fix tickets are worked), unless the run stands
 * paused on what it said. A sweep with none is swept again even when every PR
 * has landed (`resweep`) — the step never finishes on a sweep that didn't report.
 */
export function retryStep(state: AutoLoop, world: Pick<AutoWorld, 'tickets'> & { reviewIn?: string | null }, at = new Date().toISOString()): AutoLoop {
  // The phase's clock restarts with it, or the stall watchdog would pause it again at once.
  // A sweep's report that is in is applied — unless the pause is about what it said (PRs left, a red tip): then it sweeps again.
  const landed = isMergePhase(state.phase) && !!state.mergeReportedAt && (!state.paused || state.paused.reason === 'phase-stalled')
  const next: AutoLoop = { ...(landed ? state : clearJobDispatch(state)), paused: null, phaseStartedAt: at, dispatched: { ...state.dispatched }, agents: { ...state.agents }, watch: { ...state.watch } }
  const keys = phaseTickets(state)
  // Orchestrated: a slot with no session left gets a fresh one, and the
  // tickets its last session had in flight go back to be claimed again.
  const orchestrated = effectiveOrchestration(state).mode === 'orchestrated'
  const orch = new Set(orchestratedKeys(state, keys))
  const orphaned = (k: string) => orchestrated && orch.has(k) && !!state.orchestrators.length && !state.orchestrators[slotOf(state, k)]?.dispatchedAt
  for (const k of keys) {
    const t = world.tickets.find((x) => x.key === k)
    if (t && ((t.status === 'todo' && !t.claimed) || (orphaned(k) && !finished(t)))) {
      delete next.dispatched[k]
      delete next.agents[k]
    }
    const { unstuckAt } = state.watch[k] ?? {}
    delete next.watch[k]
    // A session still out was interrupted when it was: Retry step is no reason to do it again sooner.
    if (unstuckAt && next.dispatched[k]) next.watch[k] = { stoppedSince: '', nudgedAt: '', unstuckAt }
  }
  if (keys.length) next.orchestrators = state.orchestrators.map((o) => ({ ...o, runs: 0 }))
  if ((state.phase === 'reviewing' || state.phase === 'arch-reviewing') && !(state.reviewKey && world.reviewIn === state.reviewKey)) {
    next.reviewRequestedAt = ''
    next.reviewKey = null
    if (state.phase === 'arch-reviewing') next.archReviewKey = null
  }
  return next
}

/**
 * Close the loop in progress into history and set up the next one. A stop
 * request carries over into 'idle', which honours it — unless the loop just
 * finished the project, in which case the outcome report runs first.
 * `endSweep` carries over too: a gate sweep that could not run its check
 * leaves the tip still owed one, and idle would send it out again, loop after
 * empty loop.
 */
export function finishLoop(state: AutoLoop, at: string): AutoLoop {
  const record: AutoLoopRecord = {
    loop: state.loop,
    tickets: state.tickets,
    // What the review (or a red tip) filed; strays — a session's follow-ups — apart.
    fixTickets: reviewFixes(state, state.fixTickets),
    ...straysOf(strayFixes(state, state.fixTickets)),
    ...(state.forced.length ? { forced: state.forced } : {}),
    ...(state.orchestration.mode === 'orchestrated' ? { orchestrated: true } : {}),
    ...(state.takenUp.length ? { takenUp: [...state.takenUp] } : {}),
    reviewKey: state.reviewKey,
    startedAt: state.loopStartedAt,
    endedAt: at,
  }
  // Back between loops straight from the outcome report (heldAtEnd): no loop ran, so none is recorded.
  const history = state.phase === 'reporting' ? state.history : [...state.history, record].slice(-AUTO_HISTORY_CAP)
  return { ...newAutoLoop(at, { ...state, history }), enabled: true, stopRequested: state.stopRequested, endSweep: state.endSweep }
}

/** What's still outstanding in the current phase, for the page's chips. */
export function autoPending(state: AutoLoop): { tickets: string[]; prs: string[] } {
  if (state.phase === 'implementing') return { tickets: state.tickets, prs: [] }
  if (state.phase === 'fixing' || state.phase === 'arch-fixing') return { tickets: state.fixTickets, prs: [] }
  if (isMergePhase(state.phase)) return { tickets: [], prs: state.prs }
  return { tickets: [], prs: [] }
}

/**
 * What the run is waiting on the human for: the open HITL tickets of the phase
 * in progress that hold the run (waitedOn), which the engine waits on and never
 * dispatches — or, between loops with nothing left to start, the ones the
 * plain loop pauses on. `only` = nothing else is open in the phase — or the
 * engine found nothing else of it able to move (`hitlWait`, hitlStandstill) —
 * so the run stands still until they're done. A HITL ticket that holds nothing
 * is not waited on, nor one the step is still working for (askedFor). A queue run waits on every HITL ticket of its set.
 * A Figure-out queue dispatches its HITL tickets itself, so it waits on the
 * human only for one held after its session went (`gated`) — the human
 * launches that one again. Null when auto is off or the phase has none.
 */
export interface HumanWait {
  tickets: string[]
  only: boolean
}
export function humanWait(state: AutoLoop | null | undefined, tickets: readonly HoldTicket[]): HumanWait | null {
  if (!state?.enabled) return null
  if (betweenLoops(state)) {
    const holders = state.once ? [] : holdersNow(tickets)
    return holders.length ? { tickets: holders, only: true } : null
  }
  const byTicket = new Map(tickets.map((t) => [t.key, t]))
  // A ticket that no longer exists counts as finished, as it does for the engine.
  const open = phaseTickets(state).filter((k) => !finished(byTicket.get(k)))
  // A queue that starts its HITL tickets itself (a Figure-out queue) waits on the human only for one held
  // after its session went. (Launched again, it is in progress: no longer waiting on a launch.)
  const queue = queuePolicy(state)
  const waits = () => {
    if (!queue) return askedFor(state, open, tickets)
    if (queue.waitsOn === 'held') return open.filter((k) => state.gated.includes(k) && byTicket.get(k)!.status !== 'in_progress')
    return open.filter((k) => byTicket.get(k)!.hitl)
  }
  const mine = waits()
  // The engine saw nothing else of the step able to move (hitlStandstill) — the rest open, but blocked behind these.
  const still = state.hitlWait?.tickets ?? []
  return mine.length ? { tickets: mine, only: mine.length === open.length || (!!still.length && mine.every((k) => still.includes(k))) } : null
}

/** humanWait as a page asks it, of a project and its tickets off the tracker: the launcher (useHitlLauncher) and the project page's title. */
export function projectHumanWait(
  project: { auto?: AutoLoop | null; mode?: ProjectMode; share: { side: string } | null } | null | undefined,
  mine: Parameters<typeof holdTickets>[1],
  all: Parameters<typeof holdTickets>[2],
): HumanWait | null {
  return project ? humanWait(project.auto, holdTickets(project.mode, mine, all, project.share)) : null
}

/**
 * The run paused with nothing in flight because only the human can set it
 * going again: the plain loop between loops, or a run plan past its last
 * step, waiting for the HITL tickets that hold the work it set aside (lastStretch).
 */
function betweenLoops(state: AutoLoop): boolean {
  return state.phase === 'idle' && !state.queue && !state.only.length && state.paused?.reason === 'waiting-human'
}

/**
 * The HITL tickets a run stands still on: every one it is waiting on the
 * human for, when nothing else of the step can move — no other open ticket
 * of it is in flight (its session or an orchestrator's claim out, or in
 * progress by hand) or able to start (on the frontier). [] when it isn't
 * standing still on the human. It is:
 * - an implement step (or a plain loop's implementing phase) with an open
 *   HITL ticket that holds the run (hitlHoldsRun), the rest of its tickets
 *   unable to start (blocked or claimed);
 * - the plain loop between loops, paused because the AFK work left is behind
 *   HITL tickets — or, a one-loop run, because only HITL tickets are on the
 *   frontier.
 * Never a fix phase (a review's HITL finding holds nothing), a queue run (a
 * research run and a Figure-out queue tell their own standstill), or a
 * phase paused for something else (the pause says it). A ticket merely
 * paused by hand is not the human's work: it is never named here (Unpause
 * is its way on, not an answer), and it moves nothing either.
 */
export function hitlStandstill(state: AutoLoop, tickets: ReadonlyArray<HoldTicket & Pick<AutoWorldTicket, 'frontier'>>): string[] {
  if (!state.enabled || state.queue) return []
  const byTicket = new Map(tickets.map((t) => [t.key, t]))
  if (state.phase === 'idle') {
    if (!betweenLoops(state)) return []
    return state.once ? hitlOnFrontier(tickets) : holdersNow(tickets)
  }
  if (state.phase !== 'implementing' || state.paused) return []
  const open = state.tickets.filter((k) => !finished(byTicket.get(k)))
  const human = askedFor(state, open, tickets).filter((k) => hitlHoldsRun(k, tickets))
  if (!human.length) return []
  const moving = open.some((k) => {
    const t = byTicket.get(k)!
    return !t.hitl && (!!state.dispatched[k] || t.status === 'in_progress' || t.frontier)
  })
  return moving ? [] : human.sort(byKey)
}

/**
 * The run's `hitlWait` after a tick that found it standing still on `stuck`
 * (hitlStandstill): undefined = unchanged. One of its tickets finishing while
 * the rest still wait is the same standstill — `since` is kept; a ticket that
 * joins it starts a new one.
 */
export function hitlWaitAfter(prev: HitlWait | null, stuck: readonly string[], at: string): HitlWait | null | undefined {
  if (!stuck.length) return prev ? null : undefined
  const within = !!prev && stuck.every((k) => prev.tickets.includes(k))
  if (within && prev!.tickets.length === stuck.length) return undefined
  return { tickets: [...stuck], since: within ? prev!.since : at }
}

// ── Herdr cleanup ───────────────────────────────────────────────────────────
// Each loop dispatches a pane per ticket, a merge tab per sweep, and jReview
// tabs per review — left alone they stack up in herdr loop after loop. So
// after every step that ends a phase, the loop closes the panes it no longer
// needs (closing a tab's last pane closes the tab; an emptied workspace goes
// too and is recreated on the next dispatch).

/** Steps after which the loop sweeps its finished herdr panes away. */
export const CLEANUP_STEPS: ReadonlySet<AutoStep['kind']> = new Set<AutoStep['kind']>([
  'startLoop',
  'enterMerge',
  'enterReview',
  'enterFix',
  'pickUpStrays',
  'takeUp',
  'landTakenIn',
  'finishLoop',
  'enterFinalReview',
  'finishFinalReview',
  'enterReport',
  'complete',
  'turnOff',
  'nextPlanStep',
  'skipPlanStep',
  'finishPlan',
  'sliceDone',
  'gateSwept',
])

export interface HerdrPaneSeen {
  paneId: string
  tabLabel: string
  /** The pane's herdr label — jTicket names every pane it dispatches into; a pane the human split has none. */
  paneLabel: string
  agentStatus: string
}

/** The jobs the loop runs as 'KEY · <job>' panes of their own. */
/** A slot's job name — the pane label's tail and its herdr agent name's head: the first keeps the old name. */
export function orchestratorJob(index: number): string {
  return index ? `orchestrate-${index + 1}` : 'orchestrate'
}
const LOOP_JOBS = ['merge', 'outcome report', 'slice report', ...Array.from({ length: PLAN_ORCHESTRATORS_MAX }, (_, i) => orchestratorJob(i))]

/**
 * Which panes are finished loop work, safe to close. Never a pane whose agent
 * is working or blocked, and never one the loop can't vouch for (unlabelled,
 * a job it doesn't run, a ticket still open — HITL work waits in its pane).
 * Closed: in the project's tabs ('KEY', 'KEY · …'), a done ticket's pane and
 * the merge / outcome-report panes. A review's tabs ('review K', 'triage K')
 * are never this sweep's: the review watcher (server/plugins/reviewWatcher.ts)
 * is the one sweep that closes them, once the review's hand-back lands.
 */
export function panesToClean(
  panes: HerdrPaneSeen[],
  ctx: { projectKey: string; doneTickets: ReadonlySet<string> },
): string[] {
  const jobLabels = new Set(LOOP_JOBS.map((j) => `${ctx.projectKey} · ${j}`))
  const isProjectTab = (label: string) => label === ctx.projectKey || label.startsWith(`${ctx.projectKey} · `)
  const ticketOf = (label: string) => label.split(' · ')[0]!

  return panes
    .filter((p) => p.agentStatus !== 'working' && p.agentStatus !== 'blocked')
    .filter((p) => {
      if (!isProjectTab(p.tabLabel) || !p.paneLabel) return false
      return jobLabels.has(p.paneLabel) || ctx.doneTickets.has(ticketOf(p.paneLabel))
    })
    .map((p) => p.paneId)
}
