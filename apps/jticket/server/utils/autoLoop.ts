// Auto mode's engine: gathers what a tick needs to know, asks planStep
// (app/utils/autoLoop.ts) what happens next, and does it.
//
// Discipline, borrowed from jReview's review watcher:
//   - the store is the only state; every tick re-reads it, so a restart
//     resumes wherever the loop was
//   - CLAIM, THEN ACT: a step's new state is saved before its side effect
//     (dispatch, review request) runs, so a second tick — or a restart
//     mid-dispatch — never fires it twice
//   - never throw: a failed side effect becomes `paused`, shown on the page
//     with a Retry step button
//   - store writes are synchronous load → mutate → save with no await in
//     between (the store has no lock); async work happens outside them
import { basename } from 'node:path'
import {
  CARRYOVER_LABEL,
  CLEANUP_STEPS,
  OUTCOME_LABEL,
  coerceMergeReport,
  claimVerdict,
  coerceOrchestration,
  fileHolds,
  currentPlanStep,
  effectiveOrchestration,
  enterSlice,
  enterFinalReview,
  finalReviewDue,
  finishFinalReview,
  finishSlice,
  FINAL_REVIEW,
  FINAL_REVIEWERS,
  orchestratedKeys,
  runnerFor,
  SLICE_LABEL,
  advancePlan,
  enterPlanStep,
  finishPlan,
  enterGateSweep,
  gateSwept,
  landTakenIn,
  resumeStep,
  takeIn,
  withPlanHistory,
  withQueueHistory,
  queuePolicy,
  type QueueKind,
  finishLoop,
  pickUpStrays,
  takeUp,
  withAside,
  humanWait,
  hitlStandstill,
  hitlWaitAfter,
  isMergePhase,
  newAutoLoop,
  newOrchestrator,
  orchestratorJob,
  panesToClean,
  phaseTickets,
  slotOf,
  slotRunner,
  slotTickets,
  planStep,
  retryStep,
  sweepVerify,
  ticketsInWork,
  ungatedAfter,
  AGENT_GONE_MS,
  STALL_NUDGE_MS,
  TIP_RED_LABEL,
  type AsideRecord,
  type TakenInRecord,
  type AutoAgentSeen,
  type AutoLoop,
  type AutoOrchestration,
  type SweepLevel,
  type ClaimVerdict,
  type AutoPause,
  type PlanResumeStart,
  type AutoStep,
  type AutoWorld,
  type SessionPulse,
  type HerdrPaneSeen,
  type RunEndReason,
  PAUSE_DETAIL_MAX,
  adoptQueueSession,
  queueByHand,
  shipBlocker,
  sweepOutGate,
  tipGateAfter,
  mergeReset,
  recordTickets,
  replacedSweepAction,
  awaitedAgent,
  awaitedJob,
  jobWatchOf,
  retryJob,
} from '../../app/utils/autoLoop'
import { unlandedInStep, waitsForStepLanding, heldAtResume, heldWork } from '../../app/utils/asideRules'
import { isTicketFinished } from '../../app/utils/ticketState'
import { openBlockerKeys } from '../../app/utils/hitlHold'
import { heldFromAgents, isDecisionGrilling, waitsOnHuman } from '../../app/utils/prompts'
import { openHitlTickets } from '../../app/utils/stillToWalk'
import { decisionsDue, isDecisionsTicket } from '../../app/utils/contractPage'
import { isReproduction } from '../../app/utils/deploys'
import { ticketIsFrontier, type Project, type Store, type Ticket } from './store'
import { dropRefusedSlot } from './graphLease'
import { findByRef } from './ids'
import { projectRepoPath, verifyCeilingFor } from './codebases'
import { findingsGateFor } from './research'
import type { FindingsGate } from '../../app/utils/researchTickets'
import { integrationDiffBase } from './integrationBase'
import { resolveRepoDir } from './github'
import { commitOid } from './integrationSync'
import { readReview, reviewHead, sanitizeReviewKey } from './reviewStore'
import { createReview, retryReviewer, retryTriage, type CreateReviewInput } from './reviewActions'
import { closeReviewSessionPane } from './reviewHerdr'
import { agentSessionId } from './herdrBridge'
import { lastWake } from './keepAwake'
import { readPulse } from './transcriptPulse'
import { deadReviewSessions, reviewSessionsSeen } from './reviewWatch'
import type { SessionMeta } from './herdrDispatch'
import { outcomeReportPrompt } from './outcomeReport'
import { sliceReportPrompt } from './sliceReport'
import { outcomeDocOf } from '../../app/utils/graphs'
import { projectTypeNoun } from '../../app/utils/projectType'
import { planProblems, RUN_SESSIONS_MAX, VERIFY_CEILING_DEFAULT, type Effort, type PlanModel, type PlanProblem, type PlanTicket, type RunPlan, type Runner, type VerifyCeiling } from '../../app/utils/runPlan'
import { isFindingTicket, releasedFindingLabels, ticketFindingOf } from '../../app/utils/reviewFindings'
import { prReviewRunState } from '../../app/utils/prReview'
import { gateHealthUrl, knownFlakesText, sweepFlakeRule, type KnownFlake } from '../../app/utils/gateIssues'
import { GATE_HEALTH_API } from '../../app/utils/prompts'
import { isCommandHandoff, runsSkill } from '../../app/utils/handoff'
import { closeOutSteps, DECIDED_MARK, decideRule, sweepDecideRule, ticketRecord } from '../../app/utils/runDecisions'
import { knownFlakesFor, recordSweepFlakes, type SweepFlakes } from './gateIssues'
import type { SightingLoad } from '../../app/utils/gateIssues'

/** Consensus reviews are two reviewers: a finding both raise is worth a fix ticket. */
export const AUTO_REVIEWERS = 2
/** What the jButton's loop runs its reviewers on (a run plan's review step names its own). */
export const AUTO_REVIEW_RUNNER: Runner = { model: 'opus', effort: 'high' }

function findProject(store: Store, projectId: string) {
  return findByRef(store.projects, projectId)
}

/**
 * Load, mutate the project's loop state, save — synchronously. `fn` returns
 * false to skip the write. Returns the saved state (null when the project or
 * its loop is gone).
 */
function updateAuto(projectId: string, fn: (auto: AutoLoop, store: Store, project: Project) => void | false): AutoLoop | null {
  const store = loadStore()
  const project = findProject(store, projectId)
  if (!project?.auto) return null
  if (fn(project.auto, store, project) === false) return project.auto
  project.updatedAt = now()
  saveStore(store)
  return project.auto
}

function pause(projectId: string, reason: AutoPause['reason'], detail: string) {
  updateAuto(projectId, (auto) => {
    if (auto.paused?.reason === reason && auto.paused.detail === detail) return false
    auto.paused = { reason, detail: detail.slice(0, PAUSE_DETAIL_MAX), at: now() }
  })
}

const errText = (err: any) => String(err?.statusMessage ?? err?.data?.message ?? err?.message ?? err).slice(0, 300)

/** The integration branch tip, or null when there's no repo / branch to resolve. */
export function integrationTip(project: Project): Promise<string | null> {
  return branchTip(project, project.integrationBranch.trim())
}

/** The tip of a branch in the project's repo, or null when there's no repo / branch to resolve. */
async function branchTip(project: Project, branch: string): Promise<string | null> {
  if (!branch || !project.repo.trim()) return null
  try {
    return await branchOid(resolveRepoDir(project.repo), branch)
  } catch {
    return null
  }
}

/**
 * Where the integration branch's own work starts, as a commit — what a
 * finished build's final review reads from: where the branch meets the
 * default branch, or, stacked, its slice base (integrationDiffBase — the same
 * point the Diff tab and the slice size are measured from). Null when it
 * can't be resolved; the run then ends without the review rather than wait.
 */
export async function integrationBaseSha(store: Store, project: Project): Promise<string | null> {
  try {
    const dir = resolveRepoDir(project.repo)
    const base = await commitOid(dir, (await integrationDiffBase(project, dir, store)).ref)
    if (!base) console.error(`[jticket] ${project.key}: the integration branch's base does not resolve — its run ends without the final review`)
    return base
  } catch (err) {
    console.error(`[jticket] ${project.key}: could not read the integration branch's base — its run ends without the final review:`, errText(err))
    return null
  }
}

/** The key of the review the phase waits on when its findings are in — what Retry step must apply, not throw away (retryStep). */
export async function reviewInFor(project: Project | undefined): Promise<string | null> {
  const key = project?.auto?.enabled ? project.auto.reviewKey : null
  const seen = await reviewState(key)
  return seen && seen !== 'missing' && seen.status === 'ticketed' ? key : null
}

async function reviewState(key: string | null): Promise<AutoWorld['review']> {
  if (!key) return null
  const review = await readReview(sanitizeReviewKey(key))
  return review ? { status: review.status, ticketKeys: review.tickets?.ticketKeys ?? [] } : 'missing'
}

/** An agent's herdr status as the watchdog reads it — undefined status = herdr lists no such agent; undefined back = a status it says nothing of. */
function agentSeen(status: string | undefined): AutoAgentSeen | undefined {
  if (status === undefined) return 'gone'
  if (status === 'working') return 'working'
  return status === 'idle' || status === 'done' || status === 'blocked' ? 'stopped' : undefined
}

/**
 * herdr's view of each open ticket the loop dispatched this phase, keyed by
 * ticket (see resolveAgent for which session counts as the ticket's), with
 * what that session's transcript says and, for a stopped one, its ticket
 * branch's tip. A ticket left out is unknown; herdr down → {} and the watchdog
 * stands still.
 */
async function agentsSeen(auto: AutoLoop, store: Store, project: Project): Promise<Pick<AutoWorld, 'agents' | 'pulses' | 'ticketTips'>> {
  if (auto.phase !== 'implementing' && auto.phase !== 'fixing' && auto.phase !== 'arch-fixing') return {}
  // Only the solo agents' tickets — an orchestrator's are its own to watch.
  const all = phaseTickets(auto)
  const orch = new Set(orchestratedKeys(auto, all))
  const keys = all.filter((k) => {
    const t = store.tickets.find((x) => x.key === k && x.projectId === project.id)
    return !orch.has(k) && auto.dispatched[k] && t && t.status !== 'done' && t.status !== 'merged'
  })
  if (!keys.length) return {}
  const byName = await herdrAgents()
  if (!byName) return {}
  const agents: Record<string, AutoAgentSeen> = {}
  const pulses: Record<string, SessionPulse> = {}
  const ticketTips: Record<string, string> = {}
  for (const k of keys) {
    const agent = resolveAgent(k, auto.agents[k], byName)
    const status = agent === 'gone' ? 'gone' : agent ? agentSeen(agent.status) : undefined
    if (!status) continue
    agents[k] = status
    if (!agent || agent === 'gone') continue
    const sessionId = agentSessionId(agent.name, k)
    const pulse = sessionId ? readPulse(sessionId) : null
    if (pulse) pulses[k] = pulse
    if (status !== 'stopped') continue
    const tip = await branchTip(project, store.tickets.find((t) => t.key === k && t.projectId === project.id)?.branch ?? '')
    if (tip) ticketTips[k] = tip
  }
  return { agents, pulses, ticketTips }
}

/**
 * Orchestrated mode: herdr's view of each dispatched orchestrator, by slot.
 * A slot left out is unknown (not dispatched, herdr down), which the watchdog
 * leaves alone — but one whose name was never recorded (a restart
 * mid-dispatch) counts as gone once AGENT_GONE_MS × 2 have passed, so it gets
 * replaced.
 */
async function orchestratorsSeen(auto: AutoLoop): Promise<Record<number, AutoAgentSeen> | undefined> {
  if (effectiveOrchestration(auto).mode !== 'orchestrated' || (auto.phase !== 'implementing' && auto.phase !== 'fixing' && auto.phase !== 'arch-fixing')) return undefined
  const dispatched = auto.orchestrators.map((o, i) => [i, o] as const).filter(([, o]) => o.dispatchedAt)
  if (!dispatched.length) return undefined
  const byName = dispatched.some(([, o]) => o.agent) ? await herdrAgents() : null
  const seen: Record<number, AutoAgentSeen> = {}
  for (const [i, o] of dispatched) {
    if (!o.agent) {
      if (Date.now() - Date.parse(o.dispatchedAt) > AGENT_GONE_MS * 2) seen[i] = 'gone'
      continue
    }
    if (!byName) continue
    const status = agentSeen(byName.get(o.agent))
    if (status) seen[i] = status
  }
  return seen
}

/**
 * herdr's view of the one session the phase waits on (awaitedJob) — for a
 * review, of the sessions it still needs a report from. undefined = unknown:
 * nothing out, never recorded (a restart mid-dispatch), or herdr down.
 */
async function jobSeen(auto: AutoLoop): Promise<AutoAgentSeen | undefined> {
  if (auto.paused || !awaitedJob(auto)) return undefined
  if (auto.phase === 'reviewing' || auto.phase === 'arch-reviewing') {
    const review = await readReview(sanitizeReviewKey(auto.reviewKey!))
    const byName = review ? await herdrAgents() : null
    return review && byName ? reviewSessionsSeen(review, byName) : undefined
  }
  const agent = awaitedAgent(auto)
  const byName = agent ? await herdrAgents() : null
  return byName ? agentSeen(byName.get(agent)) : undefined
}

/** herdr's named agents → status; null when herdr can't be asked. */
export async function herdrAgents(): Promise<Map<string, string> | null> {
  try {
    // The herdr bridge's mirror while it is connected (no CLI call), else `herdr agent list`.
    const agents: Array<{ name?: string; agent_status?: string }> = await bridgeAgents()
    return new Map(agents.filter((a) => a.name).map((a) => [a.name!, a.agent_status ?? 'unknown']))
  } catch {
    return null
  }
}

/**
 * A ticket's session: the recorded name when herdr still lists it. Otherwise
 * the ticket's sessions by name ('tick-7', 'tick-7-2', …): exactly one is
 * taken as its session (a re-dispatch by hand, or a dispatch from before
 * names were recorded); several are ambiguous → null, so the watchdog leaves
 * the ticket alone rather than nudge — or close — the wrong one. 'gone' =
 * the recorded session is gone and nothing else carries the ticket's name.
 */
function resolveAgent(key: string, recorded: string | undefined, byName: Map<string, string>): { name: string; status: string } | 'gone' | null {
  if (recorded && byName.has(recorded)) return { name: recorded, status: byName.get(recorded)! }
  const base = key.toLowerCase()
  const mine = [...byName.keys()].filter((n) => n === base || new RegExp(`^${base}-\\d+$`).test(n))
  if (mine.length === 1) return { name: mine[0]!, status: byName.get(mine[0]!)! }
  return !mine.length && recorded ? 'gone' : null
}

/** A review finding ticket's files (its record, else its **Where:** line) — what fileHolds orders fix tickets by. */
function findingFiles(t: Ticket): { file?: string; otherFiles?: string[] } {
  if (!isFindingTicket(t)) return {}
  const { file, otherFiles } = ticketFindingOf(t)
  return { ...(file ? { file } : {}), ...(otherFiles?.length ? { otherFiles } : {}) }
}

/** The synchronous half of the world: tickets and PRs, straight off the store. */
export function storeWorld(store: Store, project: Project): Pick<AutoWorld, 'tickets' | 'prs' | 'sessionsFree'> {
  const all = store.tickets
  const mine = all.filter((t) => t.projectId === project.id)
  const keyOf = new Map(mine.map((t) => [t.id, t.key]))
  const byId = new Map(all.map((t) => [t.id, t]))
  return {
    tickets: mine.map((t) => ({
      key: t.key,
      status: t.status,
      frontier: ticketIsFrontier(t, all, project.share),
      blockers: openBlockerKeys(t, byId),
      blockedBy: t.blockedBy.flatMap((id) => keyOf.get(id) ?? []),
      hitl: heldFromAgents(project.mode, t),
      claimed: !!t.assignee,
      paused: t.labels.includes('paused'),
      pausedAfk: t.labels.includes('paused') && !waitsOnHuman(project.mode, t),
      createdAt: t.createdAt,
      completedAt: t.completedAt,
      ...findingFiles(t),
    })),
    prs: store.prs
      .filter((p) => keyOf.has(p.ticketId))
      .map((p) => ({ key: p.key, ticketKey: keyOf.get(p.ticketId)!, status: p.status })),
    sessionsFree: runSessionsFree(store),
  }
}

/** How many more tickets may start before all runs together are at the ceiling they share (RUN_SESSIONS_MAX). */
export function runSessionsFree(store: Pick<Store, 'projects' | 'tickets'>): number {
  const open = new Set(store.tickets.filter((t) => !isTicketFinished(t)).map((t) => t.key))
  const out = store.projects.reduce((n, p) => n + ticketsInWork(p.auto, (k) => open.has(k)), 0)
  return Math.max(0, RUN_SESSIONS_MAX - out)
}

/**
 * One tick for one project. Safe to call at any time — does nothing unless
 * auto mode is on — and never throws.
 */
const advancing = new Set<string>()

export async function advanceAutoLoop(projectId: string): Promise<AutoStep | null> {
  // One tick per project at a time: the plugin's timer and the endpoint's
  // nudge must never plan from the same stale state.
  if (advancing.has(projectId)) return null
  advancing.add(projectId)
  try {
    // The async half of the world first (git, the review store), then everything else
    // off a fresh store read, so the plan and the write see the same state.
    const before = loadStore()
    const p0 = findProject(before, projectId)
    if (!p0?.auto?.enabled) return null
    // A contract is decided before any of it is written — and before the run takes a slot for it.
    if (p0.mode === 'standard' && decisionsDue(before.tickets.filter((t) => t.projectId === p0.id))) {
      await advanceContract(projectId, true)
      return { kind: 'wait', pending: [], note: 'waiting for the contract to be decided' }
    }
    // A run that hasn't passed its slot check dispatches nothing (TICK-1308).
    if (p0.auto.slotGate && (await holdForSlot(projectId))) return { kind: 'wait', pending: [], note: 'waiting for the slot' }
    await adoptHandSessions(before, p0)
    const tip = await integrationTip(p0)
    const review = p0.auto.phase === 'reviewing' || p0.auto.phase === 'arch-reviewing' ? await reviewState(p0.auto.reviewKey) : null
    const sessions = await agentsSeen(p0.auto, before, p0)
    const orchestrators = await orchestratorsSeen(p0.auto)
    const job = await jobSeen(p0.auto)
    // Only a finished build about to end needs its base: a few git reads, not
    // some every tick. Left undefined, a build that finishes between the two
    // store reads waits one tick for it (finalReviewStep) rather than end unreviewed.
    const reviewProject = p0.mode === 'prreview'
    const base = finalReviewDue(p0.auto, { ...storeWorld(before, p0), reviewProject }) ? await integrationBaseSha(before, p0) : undefined

    const store = loadStore()
    const project = findProject(store, projectId)
    if (!project?.auto?.enabled) return null
    const step = planStep(project.auto, { ...storeWorld(store, project), tip, base, review, now: Date.now(), wokeAt: lastWake(), ...sessions, orchestrators, job, reviewProject, verifyCeiling: verifyCeilingFor(store, project) })
    await apply(project.id, step)
    // Only a tick that moved nothing can leave the run standing still on the human — or end a standstill already recorded.
    if (step.kind === 'wait' || step.kind === 'pause' || project.auto.hitlWait) recordHitlWait(project.id)
    if (CLEANUP_STEPS.has(step.kind)) await cleanUpHerdr(project.id)
    return step
  } catch (err) {
    console.error(`[jticket] auto loop tick failed for ${projectId}:`, err)
    return null
  } finally {
    advancing.delete(projectId)
  }
}

/**
 * A Figure-out queue taking on the tickets of its set in progress with no
 * session of its own (queueByHand) — a held ticket launched again from the
 * board, or one launched by hand before the queue reached it — as its own
 * sessions in flight (adoptQueueSession): watched, flagged when it asks, held
 * again when it goes. herdr down → nothing taken on this tick.
 */
async function adoptHandSessions(store: Store, project: Project): Promise<void> {
  const auto = project.auto
  if (!auto || queuePolicy(auto)?.gone !== 'hold') return
  // Nothing in progress by hand → no herdr read.
  if (!handSessionsToAdopt(auto, storeWorld(store, project).tickets, new Map()).length) return
  const byName = await herdrAgents()
  if (!byName) return
  updateAuto(project.id, (auto, store, project) => {
    if (!auto.enabled || queuePolicy(auto)?.gone !== 'hold') return false
    // Read again inside the write: a Launch may have taken one on since herdr was read.
    const found = handSessionsToAdopt(auto, storeWorld(store, project).tickets, byName)
    let adopted = false
    for (const [key, agent] of found) adopted = adoptQueueSession(auto, key, agent, now()) || adopted
    if (!adopted) return false
  })
}

/**
 * Which tickets of a queue run's set to take on, and under which herdr agent:
 * each one in progress by hand (queueByHand), under the one session herdr
 * lists by its name (resolveAgent) — or, when herdr lists none, under the
 * ticket's own default name, so the watchdog reads it as gone and, past
 * AGENT_GONE_MS, holds the ticket for the human instead of leaving the queue
 * and a Stop waiting on a session nobody is running. Several sessions by its
 * name are ambiguous: it is taken on under the default name too, and the
 * watchdog reads it as resolveAgent does for any of the run's tickets.
 */
export function handSessionsToAdopt(auto: AutoLoop, tickets: Array<Pick<Ticket, 'key' | 'status'>>, byName: Map<string, string>): Array<readonly [string, string]> {
  const pending = auto.tickets.filter((k) => !isTicketFinished(tickets.find((t) => t.key === k)))
  return queueByHand(auto, tickets, pending).map((k) => {
    const agent = resolveAgent(k, undefined, byName)
    return [k, agent && agent !== 'gone' ? agent.name : k.toLowerCase()] as const
  })
}

/**
 * Record whether the run now stands still on the human (hitlStandstill) as
 * `auto.hitlWait`, read off the state the tick just wrote. The run journal
 * turns it into `hitl-waiting`, the notifier into "waiting only on you", and
 * Running flags the run as waiting on the operator (humanWait's `only`).
 */
function recordHitlWait(projectId: string): void {
  updateAuto(projectId, (auto, store, project) => {
    const next = hitlWaitAfter(auto.hitlWait, hitlStandstill(auto, storeWorld(store, project).tickets), now())
    if (next === undefined) return false
    auto.hitlWait = next
  })
}

async function apply(projectId: string, step: AutoStep): Promise<void> {
  const at = now()
  switch (step.kind) {
    case 'wait':
      // What the human was asked for is in, and the run waits for something else: it no longer reads as waiting on them.
      if (step.clearsPause) {
        updateAuto(projectId, (auto) => {
          if (auto.paused?.reason !== 'waiting-human') return false
          auto.paused = null
        })
      }
      return

    case 'pause':
      return pause(projectId, step.reason, step.detail)

    case 'complete':
      // A queue run's one phase ends here, and leaves its record as it goes.
      return endRun(projectId, 'complete', (auto, at) => newAutoLoop(at, withQueueHistory(auto, at)))

    case 'turnOff':
      return endRun(projectId, 'stopped', (auto, at) => newAutoLoop(at, withQueueHistory(withPlanHistory(auto, at), at)))

    case 'enterPlanStep':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, enterPlanStep(auto, step, at))
      })
      return

    case 'skipPlanStep':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, advancePlan(auto, at, step.tip, step.reason, step.aside))
      })
      return

    case 'setAside':
      // Work that waits behind an open HITL ticket, in no step still to come or
      // in one too late for what it blocks: the run's to finish (heldWork) —
      // and set-aside tickets since finished are dropped (`settled`). Nothing
      // else moves.
      updateAuto(projectId, (auto) => {
        auto.aside = withAside(auto.aside, step.tickets, step.settled)
      })
      return

    case 'holdAfterPlan':
      updateAuto(projectId, (auto) => {
        auto.afterPlan = withAside(auto.afterPlan ?? {}, step.tickets)
      })
      return

    case 'takeUp':
      // Past the last step: a round of its own over what an answer freed.
      updateAuto(projectId, (auto) => {
        Object.assign(auto, takeUp(auto, step.tickets, at))
      })
      return

    case 'gateSwept':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, gateSwept(auto, at))
      })
      return

    case 'takeIn':
      // Open AFK tickets outside the step that block its tickets: they join it, and go out like its own (DOC-415, Decision 6).
      updateAuto(projectId, (auto) => {
        Object.assign(auto, takeIn(auto, step.tickets))
      })
      return

    case 'landTakenIn': {
      // A taken-in ticket is finished: its PR lands inside the step, before the ticket it blocks starts.
      // The step's orchestrators have nothing in work and nothing to claim: their sessions are closed for the sweep, and fresh ones start after it.
      let panes: string[] = []
      updateAuto(projectId, (auto) => {
        panes = orchestratorPanes(auto)
        Object.assign(auto, landTakenIn(auto, step.prs, at))
      })
      void closeOrchestratorPanes(panes)
      return
    }

    case 'resumeStep':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, resumeStep(auto, at))
      })
      return

    case 'nextPlanStep':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, advancePlan(auto, at, step.tip, '', step.aside))
      })
      return

    case 'finishPlan':
      // With a report to write the run goes on (it ends, and is pushed, once
      // the report is in — 'complete'); without one it ends here.
      if (!step.report) return endRun(projectId, 'plan-finished', (auto, at) => finishPlan(auto, at, false))
      updateAuto(projectId, (auto) => {
        Object.assign(auto, finishPlan(auto, at, true))
      })
      return

    case 'startLoop':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, {
          phase: 'implementing',
          phaseStartedAt: at,
          loopStartedAt: at,
          paused: null,
          baseSha: step.baseSha,
          tickets: step.tickets,
          // A one-loop run: this loop is the only one — it stops at its own end.
          stopRequested: auto.stopRequested || auto.once,
          once: false,
          only: [],
          // This loop lands work of its own: its tip may owe a gate sweep again.
          endSweep: false,
          fixTickets: [],
          dispatched: {},
          agents: {},
          watch: {},
          forced: [],
          gated: [],
          orchestrators: [],
          ...mergeReset(),
          tipTickets: [],
          tipRounds: 0,
          tipRound: false,
          reviewRequestedAt: '',
          reviewKey: null,
        } satisfies Partial<AutoLoop>)
      })
      return

    case 'dispatchTickets':
      return dispatchTickets(projectId, step.keys)

    case 'recheckPrs':
      updateAuto(projectId, (auto) => {
        auto.prChecks += 1
        auto.prCheckAt = at
      })
      return

    case 'enterSlice':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, enterSlice(auto, step, at))
      })
      return

    case 'dispatchSlice':
      return dispatchSlice(projectId)

    case 'sliceDone':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, finishSlice(auto, step.tip, at))
      })
      return

    case 'enterMerge':
      updateAuto(projectId, (auto) => {
        auto.phase = auto.phase === 'fixing' ? 'merging-fixes' : auto.phase === 'arch-fixing' ? 'arch-merging' : 'merging'
        auto.phaseStartedAt = at
        Object.assign(auto, mergeReset(step.prs))
      })
      return

    case 'dispatchMerge':
      return dispatchMerge(projectId, step.prs)

    case 'enterReview':
      updateAuto(projectId, (auto) => {
        // Coming off the architectural pass: keep its review for the record (and
        // for the regular reviewers to read), then ask for the regular one.
        if (auto.phase === 'arch-reviewing' || auto.phase === 'arch-fixing' || auto.phase === 'arch-merging') auto.archReviewKey = auto.archReviewKey || auto.reviewKey
        // A red tip the sweep just found: its fix tickets go into this review's fix phase.
        const red = auto.mergeReport?.verify?.status === 'red' ? auto.mergeReport.verify.tickets : []
        if (red.length) auto.tipTickets = [...new Set([...auto.tipTickets, ...red])]
        auto.phase = 'reviewing'
        auto.phaseStartedAt = at
        auto.reviewRequestedAt = ''
        auto.reviewKey = null
        Object.assign(auto, mergeReset())
      })
      return

    case 'startReview':
      return startReview(projectId)

    case 'gateSweep':
      // The review filed nothing to fix (or the run is ending between steps,
      // `end`): one sweep, with nothing to merge, runs the full gate on the
      // tip before the run ships.
      updateAuto(projectId, (auto) => {
        Object.assign(auto, enterGateSweep(auto, step, at))
      })
      return

    case 'enterFix':
      updateAuto(projectId, (auto) => {
        // Back from a merge sweep that found the tip red: the same fix phase
        // again, its tickets added to the ones already fixed (which are done
        // and so cost nothing) — the step's record keeps them all.
        const again = isMergePhase(auto.phase)
        const arch = auto.phase === 'arch-reviewing' || auto.phase === 'arch-merging'
        const all = again ? [...new Set([...auto.fixTickets, ...step.tickets])] : step.tickets
        auto.phase = arch ? 'arch-fixing' : 'fixing'
        auto.phaseStartedAt = at
        auto.fixTickets = all
        if (arch) {
          auto.archReviewKey = auto.archReviewKey || auto.reviewKey
          auto.archTickets = again ? [...new Set([...auto.archTickets, ...step.tickets])] : step.tickets
        }
        if (step.tip) {
          auto.tipRounds += 1
          auto.tipTickets = []
        }
        // What this round's merge lands decides its check (sweepVerify): a red tip's fixes alone, or anything else.
        auto.tipRound = step.tip === true && !step.withHeld
        auto.gateSweep = false
        auto.orchestrators = []
        auto.prChecks = 0
        auto.prCheckAt = ''
      })
      return

    case 'pickUpStrays':
      // AFK tickets filed into the project during the run, outside its lists:
      // one more fixing round, so the run never ships with them still todo —
      // and the PRs some of them wait for, landed by that round's merge.
      updateAuto(projectId, (auto) => {
        Object.assign(auto, pickUpStrays(auto, step.tickets, at, step.landing))
      })
      return

    case 'finishLoop':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, finishLoop(auto, at))
      })
      return

    case 'enterFinalReview':
      updateAuto(projectId, (auto) => {
        Object.assign(auto, enterFinalReview(auto, step, at))
      })
      return

    case 'finishFinalReview': {
      // The commit its regular reviewers read, kept on the record (finalReview.ts).
      const head = await reviewHead(findProject(loadStore(), projectId)?.auto?.reviewKey ?? null)
      // With a report to write the run goes on (it ends, and is pushed, once
      // the report is in — 'complete'), and so it does with AFK work left
      // behind a HITL ticket ('loop'); otherwise it ends here, pushed.
      const then = step.then
      if (then !== 'report' && then !== 'loop') return endRun(projectId, then, (auto, at) => finishFinalReview(auto, step.tip, at, head, then))
      updateAuto(projectId, (auto) => {
        Object.assign(auto, finishFinalReview(auto, step.tip, at, head, then))
      })
      return
    }

    case 'enterReport':
      updateAuto(projectId, (auto) => {
        auto.phase = 'reporting'
        auto.phaseStartedAt = at
        auto.paused = null
        auto.reportDispatchedAt = ''
        auto.reportAgent = ''
        auto.reportPane = ''
        auto.reportedAt = ''
        auto.reportDoc = ''
      })
      return

    case 'dispatchReport':
      return dispatchReport(projectId)

    case 'watch':
      updateAuto(projectId, (auto) => {
        const w = auto.watch[step.key] ?? { stoppedSince: '', nudgedAt: '' }
        auto.watch = { ...auto.watch, [step.key]: { ...w, ...step.set, stoppedSince: step.stoppedSince } }
      })
      return

    case 'nudge':
      return nudgeTicket(projectId, step.key, step.tip)

    case 'unstick':
      return unstickTicket(projectId, step.key, step.silentSince)

    case 'dispatchOrchestrators':
      return dispatchOrchestrators(projectId, step.shares, step.later)

    case 'dispatchOrchestrator':
      return dispatchOrchestrator(projectId, step.index)

    case 'watchOrchestrator':
      updateAuto(projectId, (auto) => {
        const o = auto.orchestrators[step.index]
        if (!o) return false
        auto.orchestrators = auto.orchestrators.with(step.index, { ...o, watch: { ...o.watch, stoppedSince: step.stoppedSince } })
      })
      return

    case 'nudgeOrchestrator':
      return nudgeOrchestrator(projectId, step.index)

    case 'restartOrchestrator':
      return restartOrchestrator(projectId, step.index, step.reason)

    case 'watchJob':
      updateAuto(projectId, (auto) => {
        if (!awaitedJob(auto)) return false
        auto.jobWatch = { ...jobWatchOf(auto), deadSince: step.deadSince }
      })
      return

    case 'resumeStalled':
      updateAuto(projectId, (auto) => {
        if (auto.paused?.reason !== 'phase-stalled') return false
        auto.paused = null
      })
      return

    case 'retryJob':
      return retryDeadJob(projectId, step.why)

    case 'forceClose': {
      // A queue that holds its gone sessions' tickets (a Figure-out queue) never closes one the human didn't finish.
      if (queuePolicy(findProject(loadStore(), projectId)?.auto)?.gone === 'hold') {
        updateAuto(projectId, (auto, store, project) => {
          holdFigureOut(store, project, auto, step.key, step.reason)
        })
        return
      }
      // A research ticket closes only through the findings gate — read first
      // (the pool document is a file read), applied inside the write.
      const before = loadStore()
      const project = findProject(before, projectId)
      const ticket = project?.mode === 'research' ? before.tickets.find((t) => t.key === step.key && t.projectId === project.id) : undefined
      const gate = ticket ? await findingsGateFor(ticket) : null
      updateAuto(projectId, (auto, store, project) => {
        forceCloseOrHold(store, project, auto, step.key, step.reason, gate)
      })
      return
    }
  }
}

/** What the session ledger records about a loop-dispatched session: its loop and run-plan step kind. */
/**
 * A run ending itself — out of work, its plan finished, or the loop / step a
 * stop was asked to finish. The integration branch is pushed and its roll-up
 * PR opened first (shipRun: never throws; a review project has none), then
 * the state is reset to `next` with why it ended and how the push went. A run
 * turned off by hand while the push was out stays as the human left it.
 */
async function endRun(projectId: string, reason: Exclude<RunEndReason, 'turned-off'>, next: (auto: AutoLoop, at: string) => AutoLoop): Promise<void> {
  // A queue run that doesn't ship (Run research, a Figure-out queue) has no branch to push.
  const queue = queuePolicy(findProject(loadStore(), projectId)?.auto)
  const shipped = queue && !queue.ships ? null : await shipRun(projectId, reason)
  const at = now()
  let panes: string[] = []
  updateAuto(projectId, (auto, store, project) => {
    if (!auto.enabled) return false
    panes = orchestratorPanes(auto)
    Object.assign(auto, next(auto, at), { enabled: false, ended: { reason, at, hitl: hitlLeftOpen(store, project) }, shipped })
  })
  return closeOrchestratorPanes(panes)
}

/**
 * What a run that ends leaves for the human, by key (the strip and the journal's `run-ended` name them): the
 * project's open HITL tickets by the Still to walk box's own rule, so a review's advisory notes are left out.
 */
function hitlLeftOpen(store: Store, project: Project): string[] {
  return openHitlTickets(project.mode, store.tickets.filter((t) => t.projectId === project.id)).map((t) => t.key)
}

function loopSessionMeta(auto: AutoLoop): SessionMeta {
  return { loop: auto.loop, stepKind: auto.final ? 'final-review' : (currentPlanStep(auto)?.kind ?? '') }
}

/**
 * A queue run's sessions, by kind: what the server says to them and who runs
 * them — the text and env pins beside the app's QUEUE_POLICY, which holds how
 * the engine treats the kind. A Record, so a new kind can't be left out.
 *
 *   rider    appended to the hand-off of every ticket the run dispatches —
 *            given that hand-off, so it is one line after the skill's own
 *            command and the rule in full after any other text
 *   nudge    the check-in typed into a session stopped with its ticket open
 *            (only read when the policy checks in)
 *   runner   the model and effort its sessions are pinned to, read when a
 *            session starts — null: what the run gives the ticket (runnerFor)
 */
export const QUEUE_SESSIONS: Readonly<Record<QueueKind, {
  rider: (ticketKey: string, projectKey: string, handoff?: string) => string
  nudge: (ticketKey: string, projectKey: string) => string
  runner: (() => { model: string; effort: string }) | null
}>> = {
  research: { rider: researchTicketInstruction, nudge: researchNudgePrompt, runner: () => ({ model: RESEARCH_MODEL, effort: RESEARCH_EFFORT }) },
  'figure-out': { rider: figureOutTicketInstruction, nudge: autoNudgePrompt, runner: null },
}

/**
 * The CLI model id and effort a run's ticket session is pinned to: a queue
 * run's own pins (QUEUE_SESSIONS — Run research's JTICKET_RESEARCH_MODEL /
 * _EFFORT), else what the run or its plan gave the ticket.
 */
function sessionRunner(auto: AutoLoop, key: string): { model: string; effort: string } {
  const pinned = auto.queue ? QUEUE_SESSIONS[auto.queue].runner : null
  if (pinned) return pinned()
  const runner = runnerFor(auto, key)
  return { model: modelIdFor(runner.model), effort: runner.effort }
}

/** Whether the run on right now works its tickets with no branch (QUEUE_POLICY's `branchless`). */
function isBranchlessRun(projectId: string): boolean {
  return !!queuePolicy(findProject(loadStore(), projectId)?.auto)?.branchless
}

/**
 * Hand each ticket to herdr, one after another (pane packing reads the tab's
 * layout, so parallel splits would race). Each is claimed in `dispatched`
 * before its session starts; a failure un-claims it and pauses the loop.
 */
async function dispatchTickets(projectId: string, keys: string[]) {
  // A branchless queue's ticket is worked in the main checkout (researched, grilled): no branch is cut.
  const branchless = isBranchlessRun(projectId)
  for (const key of keys) {
    if (!branchless) await ensureTicketBranch(key)

    let prompt = ''
    let claimed = false as boolean
    const state = updateAuto(projectId, (auto, store, project) => {
      if (!auto.enabled || auto.paused || auto.dispatched[key]) return false
      // Stop pressed while this batch was going out: a queue run starts no further ticket.
      if (auto.queue && auto.stopRequested) return false
      const ticket = store.tickets.find((t) => t.key === key)
      if (!ticket) return false
      // localPrPrompt answers the /jresearch hand-off on a research project and the plan's /jplan
      // hand-off — the grilling — on a plan; a queue run adds its kind's rider.
      const handoff = localPrPrompt(store, project, ticket)
      prompt = auto.queue
        ? `${handoff} ${QUEUE_SESSIONS[auto.queue].rider(ticket.key, project.key, handoff)}`
        : `${withSlice(auto, handoff)} ${autoTicketInstruction(ticket.key, project.key, verifyCeilingFor(store, project), handoff)}`
      auto.dispatched[key] = now()
      claimed = true
    })
    if (!state?.enabled || !claimed) continue

    try {
      const store = loadStore()
      const ticket = store.tickets.find((t) => t.key === key)
      if (!ticket) throw new Error(`${key} no longer exists`)
      const runner = sessionRunner(state, key)
      const { agent } = await dispatchTicketSession(store, ticket, prompt, { model: runner.model, effort: runner.effort, session: loopSessionMeta(state) })
      updateAuto(projectId, (auto) => {
        auto.agents = { ...auto.agents, [key]: agent }
      })
    } catch (err) {
      updateAuto(projectId, (auto) => {
        delete auto.dispatched[key]
        auto.paused = { reason: 'dispatch-failed', detail: `${key}: ${errText(err)}`, at: now() }
      })
      return
    }
  }
}

/**
 * Cut the ticket's local branch before its work starts, as the hand-off
 * button does — the local-PR prompt names it. Best-effort: a failed cut still
 * hands off (the agent cuts one itself).
 */
async function ensureTicketBranch(key: string) {
  const store = loadStore()
  const ticket = store.tickets.find((t) => t.key === key)
  if (!ticket || ticket.branch) return
  const cut = await cutTicketBranch(store, ticket).catch(() => null)
  if (!cut) return
  const fresh = loadStore()
  const t = fresh.tickets.find((x) => x.key === key)
  if (t && !t.branch) {
    t.branch = cut.branch
    t.updatedAt = now()
    saveStore(fresh)
  }
}

export interface HumanLaunch {
  launched: Array<{ ticket: string; agent: string; tabId: string }>
  failed: Array<{ ticket: string; error: string }>
}

/**
 * POST /api/projects/:id/auto/hitl — the human starting the HITL tickets the
 * phase in progress is waiting on (humanWait; a ticket merely paused is
 * unpaused instead, never launched): all of them, or `keys`. The
 * engine never dispatches these; this is the human's own launch, sent the
 * hand-off the run sends its other tickets — the slice report to read first,
 * the local-PR prompt (a decision ticket's is its grilling), the model and
 * effort the plan gave the ticket — minus the "nobody is watching" rider,
 * each in a tab of its own. Nothing is recorded on the run: the engine keeps
 * waiting on the tickets, and its watchdog leaves a session it didn't start
 * alone — except a queue that holds its gone sessions' tickets (a Figure-out
 * queue): the held ticket it relaunches becomes the run's session in flight
 * again (adoptQueueSession), so a Stop waits for it and the watchdog watches
 * it. One after another (tab creation races otherwise). 409 when the run
 * isn't waiting on a named ticket; a launch where nothing started rethrows
 * the first failure.
 */
export async function launchHumanTickets(projectId: string, keys: string[] = []): Promise<HumanLaunch> {
  const before = loadStore()
  const p0 = findProject(before, projectId)
  if (!p0) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  if (!p0.auto?.enabled) throw createError({ statusCode: 409, statusMessage: 'auto mode is off — dispatch HITL tickets from the board' })
  const wait = humanWait(p0.auto, storeWorld(before, p0).tickets)
  if (!wait) throw createError({ statusCode: 409, statusMessage: `${p0.key}'s run is not waiting on a HITL ticket` })
  // A ticket paused by hand is waited on too, but it isn't the human's to run:
  // unpaused, the engine dispatches it itself.
  const mine = wait.tickets.filter((k) => before.tickets.some((t) => t.key === k && waitsOnHuman(p0.mode, t)))
  const stray = keys.filter((k) => !mine.includes(k))
  if (stray.length) {
    const paused = stray.filter((k) => wait.tickets.includes(k))
    throw createError({
      statusCode: 409,
      statusMessage: paused.length
        ? `${paused.join(', ')} ${paused.length === 1 ? 'is' : 'are'} paused, not HITL — unpause ${paused.length === 1 ? 'it' : 'them'} and the run dispatches ${paused.length === 1 ? 'it' : 'them'}`
        : `the run is not waiting on you for ${stray.join(', ')}${mine.length ? ` — it is waiting on ${mine.join(', ')}` : ''}`,
    })
  }
  if (!mine.length) throw createError({ statusCode: 409, statusMessage: `${wait.tickets.join(', ')} ${wait.tickets.length === 1 ? 'is' : 'are'} paused, not HITL — unpause to let the run dispatch ${wait.tickets.length === 1 ? 'it' : 'them'}` })

  const out: HumanLaunch = { launched: [], failed: [] }
  let firstError: unknown
  for (const key of keys.length ? keys : mine) {
    try {
      // A grilling has nothing to commit, and a reproduction lives and dies in its own throwaway worktree.
      const grilling = before.tickets.some((t) => t.key === key && (isDecisionGrilling(t) || isReproduction(t)))
      if (!grilling && !queuePolicy(p0.auto)?.branchless) await ensureTicketBranch(key)
      const store = loadStore()
      const project = findProject(store, projectId)
      if (!project?.auto?.enabled) throw new Error('auto mode was turned off')
      const ticket = store.tickets.find((t) => t.key === key && t.projectId === project.id)
      if (!ticket) throw new Error(`${key} no longer exists`)
      const runner = sessionRunner(project.auto, key)
      const prompt = withSlice(project.auto, localPrPrompt(store, project, ticket))
      const { agent, tabId } = await dispatchTicketSession(store, ticket, prompt, {
        ownTab: true,
        model: runner.model,
        effort: runner.effort,
        session: loopSessionMeta(project.auto),
      })
      // A queue that holds its gone sessions' tickets (a Figure-out queue) takes the relaunch on as
      // its own session in flight: no longer held, watched again, and waited for by a Stop.
      if (queuePolicy(project.auto)?.gone === 'hold') {
        updateAuto(projectId, (auto) => {
          if (!auto.enabled || !adoptQueueSession(auto, key, agent, now())) return false
        })
      }
      out.launched.push({ ticket: key, agent, tabId })
    } catch (err) {
      firstError ??= err
      out.failed.push({ ticket: key, error: errText(err) })
    }
  }
  if (!out.launched.length) throw firstError
  return out
}

async function dispatchMerge(projectId: string, prs: string[]) {
  const before = findProject(loadStore(), projectId)
  if (!before?.auto?.enabled || before.auto.paused || before.auto.mergeDispatchedAt) return
  // Retry after a sweep went silent: the one this replaces may still be running its gate on the branch.
  const earlier = before.auto.resweep ? await settleReplacedSweep(before.key, before.auto) : ''
  // The tip it goes out from (git, so read before the write): a sweep that never reports holds only a tip it may have moved.
  const from = (await integrationTip(before)) ?? ''
  let prompt = ''
  let project = undefined as Project | undefined
  let id = ''
  const state = updateAuto(projectId, (auto, store, p) => {
    if (!auto.enabled || auto.paused || auto.mergeDispatchedAt) return false
    // The level is fixed here: a stop asked for while the sweep is out doesn't change what it was told to run.
    const level = sweepVerify(auto, { tickets: storeWorld(store, p).tickets, verifyCeiling: verifyCeilingFor(store, p) })
    // A failed-suites sweep runs again what the red tip's last report said failed.
    const failed = level === 'failed' && auto.tipGate?.status === 'red' ? { failed: auto.tipGate.failed, failedSummary: auto.tipGate.summary } : {}
    // The dispatch time is the sweep's id: its report echoes it, so a replaced sweep's report is never taken for this one's.
    id = now()
    const repo = projectRepoPath(p)
    const check = { level, ungated: auto.ungated, resweep: auto.resweep && !auto.gateSweep, gateSweep: auto.gateSweep, sweep: id, ...(earlier ? { earlierSweep: earlier } : {}), ...failed, repo, knownFlakes: knownFlakesFor(store, repo) }
    const sweep = auto.gateSweep ? gateSweepPrompt(p.key, p.integrationBranch, projectRepoPath(p)) : mergeSweepPrompt(store, p, prs)
    prompt = `${sweep} ${mergeReportInstruction(p.key, check)}`
    project = p
    auto.mergeVerify = level
    auto.mergeDispatchedAt = id
    auto.mergeAgent = ''
    auto.mergePane = ''
    // Until it reports, the tip is unchecked — whatever happens to the run meanwhile.
    auto.tipGate = sweepOutGate(auto.tipGate, id, from, level)
  })
  if (!state?.enabled || !project) return
  try {
    const res = await dispatchMergeSession(project, prompt, { model: MERGE_MODEL, effort: MERGE_EFFORT, session: loopSessionMeta(state) })
    // Who it runs as, for a Retry that replaces it (settleReplacedSweep) — only while it is still the sweep out.
    updateAuto(projectId, (auto) => {
      if (auto.mergeDispatchedAt !== id) return false
      auto.mergeAgent = res.agent ?? ''
      auto.mergePane = res.paneId ?? ''
    })
  } catch (err) {
    updateAuto(projectId, (auto) => {
      auto.mergeDispatchedAt = ''
      auto.paused = { reason: 'dispatch-failed', detail: `merge sweep: ${errText(err)}`, at: now() }
    })
  }
}

/**
 * jobStep's retry. A sweep's or report's dispatch is cleared and the next tick
 * sends it out again (which closes the dead session's pane first); a review
 * keeps going, only its dead sessions replaced — each one's pane closed, then
 * a fresh session on the same slot.
 */
async function retryDeadJob(projectId: string, why: string) {
  const before = findProject(loadStore(), projectId)?.auto
  const job = before && awaitedJob(before)
  if (!before || !job) return
  const key = job === 'review' ? sanitizeReviewKey(before.reviewKey!) : ''
  const review = key ? await readReview(key) : null
  const byName = review ? await herdrAgents() : null
  const dead = review && byName ? deadReviewSessions(review, byName) : []
  // Back since the tick looked (a retry pressed in the review room, a report that landed): nothing to replace, and nothing spent.
  if (key && !dead.length) return
  let retried = false as boolean
  updateAuto(projectId, (auto) => {
    // Its report landed, the human pressed Retry or turned the run off while herdr was read: not this job's any more.
    if (!auto.enabled || auto.paused || awaitedJob(auto) !== job || auto.phaseStartedAt !== before.phaseStartedAt) return false
    Object.assign(auto, retryJob(auto, why, now()))
    retried = true
  })
  if (!retried) return
  for (const s of dead) {
    try {
      await closeReviewSessionPane(key, s)
      await (s.n === null ? retryTriage(key) : retryReviewer(key, s.n))
    } catch (err) {
      console.error(`[jticket] auto loop could not re-dispatch ${s.n === null ? 'the consensus session' : `reviewer ${s.n}`} of review ${key}:`, errText(err))
    }
  }
  // One that didn't start leaves nobody to report, and nothing left to watch die: said now, not by the clock.
  const after = dead.length ? await readReview(key) : null
  const failed = dead.map((s) => (s.n === null ? after?.triage : after?.reviewers.find((r) => r.n === s.n))).find((s) => s?.status === 'failed')
  if (failed) pause(projectId, 'review-failed', `review ${key}: a session died and its replacement did not start${failed.error ? ` (${failed.error})` : ''} — Retry step asks for a new review`)
}

/**
 * Close the pane an earlier session of the loop's `job` ran in, before the one
 * that replaces it goes out — so a session given up on can't report as well.
 * Only a pane still carrying the label its dispatch gave it, and never one
 * with an agent working in it (someone resumed claude there). Best-effort:
 * never holds the dispatch, and the old session's report is refused by its id.
 */
async function closeJobPane(projectKey: string, job: string, paneId: string): Promise<void> {
  if (!paneId) return
  try {
    const list = await herdrJson<any>(['pane', 'list'])
    const pane = (list?.result?.panes ?? []).find((p: any) => p.pane_id === paneId)
    if (pane?.label !== `${projectKey} · ${job}` || pane.agent_status === 'working') return
    await herdrJson(['pane', 'close', paneId])
    invalidateHerdrState()
  } catch { /* already gone, or herdr refused */ }
}

/**
 * Before a re-sweep goes out, the silent sweep it replaces (replacedSweepAction):
 * stopped or gone → its pane is closed; still working, or its transcript says a
 * background task of its own is → left alone, and its agent's name returned for
 * the new sweep's hand-off. '' = nothing out there, or herdr can't be asked.
 * Best-effort: never holds the dispatch.
 */
async function settleReplacedSweep(projectKey: string, auto: AutoLoop): Promise<string> {
  if (!auto.mergeAgent) return ''
  const byName = await herdrAgents()
  // A sweep is dispatched for no ticket.
  const sessionId = agentSessionId(auto.mergeAgent, '')
  const background = sessionId ? readPulse(sessionId)?.background : 0
  const action = replacedSweepAction(byName ? (byName.get(auto.mergeAgent) ?? 'gone') : null, background)
  if (action === 'warn') return auto.mergeAgent
  if (action === 'close') await closeJobPane(projectKey, 'merge', auto.mergePane)
  return ''
}

const STALL_MINUTES = STALL_NUDGE_MS / 60_000

/**
 * What a loop-dispatched ticket checks before its PR, as one clause. The
 * codebase's full gate runs on the integration tip later in the run, before
 * it ships (sweepVerify), so a ticket runs only what its change needs; a
 * codebase capped at light checks (`verifyCeiling`) runs no whole suite
 * anywhere, so a ticket's criteria asking for one don't stretch it.
 */
function ticketChecks(ticketKey: string, ceiling: VerifyCeiling, verb: string): string {
  const only = 'only what your change needs — the specs for the files you touched, lint and typecheck — not the whole suite'
  return ceiling === 'light'
    ? `Checks: this codebase never runs a whole test suite (backend, frontend, package or e2e) — not here, not in the loop's merge sweeps — so ${verb} ${only}, even if ${ticketKey}'s acceptance criteria or a codebase rule ask for a full run (say so in its resolution)`
    : `Checks: the codebase's full gate runs on the integration branch later in the run, before it ships — the merge that lands this ticket's PR usually runs only a light check — so ${verb} ${only}, unless ${ticketKey}'s acceptance criteria ask for a full run`
}

/**
 * Appended to every ticket the loop dispatches (whatever overrides shaped the
 * rest): in auto mode nobody watches the pane, and the loop waits on the
 * ticket — so it ends done, with anything unfinished filed as a new ticket —
 * but never by cutting short a check that is still running: the loop's
 * check-ins leave a waiting session alone. The full gate runs on the
 * integration tip later in the run, before it ships (sweepVerify), so a ticket
 * runs only the checks its own change needs. One line — herdr submits the
 * prompt as typed input. A choice nobody settled is the session's
 * (decideRule); what is never its to choose becomes a HITL ticket.
 *
 * After `handoff` that runs /jimplement it is one sentence: the skill's
 * "Dispatched by jTicket's auto loop" rules say the rest, and a hand-off that
 * long would reach the session as a paste, its skill not run (handoff.ts).
 */
export function autoTicketInstruction(ticketKey: string, projectKey: string, ceiling: VerifyCeiling = VERIFY_CEILING_DEFAULT, handoff = ''): string {
  if (runsSkill(handoff, 'jimplement')) {
    return `Dispatched by jTicket's auto loop, nobody watching: decide, record, do not ask; finish with ${ticketKey} marked done.`
  }
  return (
    `This ticket was dispatched by jTicket's auto loop, which is waiting on it and has nobody watching this pane: ` +
    `finish with ${ticketKey} marked done, and never end your turn with a question for the human. If you can't complete it, record what's done and what's left in its resolution, ` +
    `file the remainder as a new AFK ticket in ${projectKey}, and still mark ${ticketKey} done. ` +
    `${decideRule(projectKey, ticketRecord(ticketKey), closeOutSteps(ticketKey, projectKey))} ` +
    `${ticketChecks(ticketKey, ceiling, 'before your PR run')}; this takes precedence over a codebase rule that asks for the full gate before every PR. ` +
    `While a check or subagent you started is still running or queued, wait for it — ending your turn to wait for its notification is fine: the loop checks in every ${STALL_MINUTES} minutes and leaves a waiting session alone. Never stop a running check, skip it, or tear down its worktree to close ${ticketKey} sooner, and never file a ticket whose only job is to run a check.`
  )
}

/**
 * What the watchdog types into a session that stopped with its ticket open: a
 * check-in, not an order — the session knows whether it is waiting on its own
 * gate, finished, or stuck, and chooses. One line.
 */
export function autoNudgePrompt(ticketKey: string, projectKey: string): string {
  return (
    `jTicket's auto loop checking in: ${ticketKey} is still open and this session has been stopped for ${STALL_MINUTES} minutes. You choose what happens next. ` +
    `If something you started is still running or queued — a test run, a gate, a subagent — keep waiting for it and carry on when it ends; do not stop it, skip it, or tear down its worktree to finish sooner. ` +
    `If the work is complete, make sure its local PR is open and mark ${ticketKey} done. ` +
    `If you are stuck and it can't be completed, record what's done and what's left in its resolution, file the remainder as a new AFK ticket in ${projectKey}, and mark ${ticketKey} done. ` +
    `A choice nobody settled does not make you stuck: decide it and record it. Only what is hard to undo, money, accounts or secrets, and facts only the operator knows need the operator's answer: file that question as a HITL ticket, with your recommendation, unless one asks it already. ${closeOutSteps(ticketKey, projectKey)} ` +
    `Don't ask a question — nobody is watching this pane. The loop will not close ${ticketKey} for you; it checks in again in ${STALL_MINUTES} minutes if you are still stopped with it open.`
  )
}

/**
 * Appended to every ticket a research run dispatches (Run research): the same
 * "nobody is watching, decide and record, finish with the ticket done" as the loop's rider, in
 * research's terms — there is no PR and no check to run, the ticket ends with
 * its findings document, and a follow-up it files is not this run's. One line.
 * After `handoff` that runs /jresearch it is one sentence: the skill's
 * "Dispatched by a research run" rules say the rest.
 */
export function researchTicketInstruction(ticketKey: string, projectKey: string, handoff = ''): string {
  if (runsSkill(handoff, 'jresearch')) {
    return `Dispatched by ${projectKey}'s research run, nobody watching: decide, record, do not ask; finish with ${ticketKey} marked done.`
  }
  return (
    `This ticket was dispatched by ${projectKey}'s research run, which is waiting on it and has nobody watching this pane: ` +
    `finish with ${ticketKey} marked done, and never end your turn with a question for the human. ` +
    `${decideRule(projectKey, `Write it in a comment on ${ticketKey} that starts "${DECIDED_MARK}", with the choice and the reason.`, 'What cannot be answered without the operator is part of what the findings document says is not established.')} ` +
    `If the question can't be fully answered, publish what you found as the findings document — saying what is established and what is not — record it on ${ticketKey} and still mark it done. ` +
    `${ticketKey} can only be marked done once its findings document passes the sources check — at least one source, or a real reason for having none: run the jresearch skill's check script first, and if marking done is refused, fix what the refusal names and mark it done again. ` +
    `A follow-up research ticket you file is not picked up by this run: it waits for the operator, so don't wait on it. ` +
    `While a search, a fetch or a subagent you started is still running, wait for it — ending your turn to wait for its notification is fine: the run checks in every ${STALL_MINUTES} minutes and leaves a waiting session alone.`
  )
}

/**
 * Appended to every ticket a plan's Figure-out queue dispatches (Grill
 * Figure-outs): the human IS at this pane — it is a grilling — but the queue
 * waits on the ticket to start the next one, so it ends done, with its
 * decision doc recorded. One line. After `handoff` that runs /jplan it is one
 * sentence: the skill's "started by …'s Figure-out queue" rules say the rest.
 */
export function figureOutTicketInstruction(ticketKey: string, projectKey: string, handoff = ''): string {
  if (runsSkill(handoff, 'jplan')) {
    return `This ticket was started by ${projectKey}'s Figure-out queue, which starts the next once ${ticketKey} is done: I answer in this pane — ask with the AskUserQuestion tool.`
  }
  return (
    `This ticket was started by ${projectKey}'s Figure-out queue, which grills the plan's Figure-out tickets one at a time and starts the next once ${ticketKey} is done. ` +
    `The human answers in this pane: grill them here, asking each question with the AskUserQuestion tool so herdr flags the pane. ` +
    `Finish by publishing the decision doc, recording it on ${ticketKey} and marking ${ticketKey} done — the queue waits for that. ` +
    `If the human wants to stop partway, record what was decided so far in a comment on ${ticketKey} and leave it open; the queue holds it for them and moves on only once this session ends.`
  )
}

/**
 * A Figure-out queue's watchdog step for a grilling whose session is gone
 * with its ticket open, inside one synchronous store write: the ticket is
 * never closed for the human — it is left open with a comment saying why and
 * listed in `auto.gated`, so the watchdog stops looking at it, the run waits
 * on the human for it (humanWait → its Launch button) and the queue moves on.
 */
export function holdFigureOut(store: Store, project: Project, auto: AutoLoop, key: string, reason: string): 'held' | 'none' {
  // Its session is gone: the claim it made goes too, so the held ticket holds no queue slot
  // until the human launches it again.
  const ticket = store.tickets.find((t) => t.key === key && t.projectId === project.id)
  if (ticket && ticket.status === 'in_progress' && !auto.gated.includes(key)) {
    ticket.status = 'todo'
    ticket.assignee = ''
  }
  return holdTicket(store, project, auto, key, 'jticket Figure-out queue', `Not closed by the Figure-out queue: ${reason}, and ${key} is still open. Left open for you — launch it again from the run, or finish it with its decision doc and mark it done. The queue moves on to the next Figure-out.`)
}

/**
 * Leave a run's open ticket open for the human instead of closing it: a
 * comment saying why, and the key in `auto.gated` so the watchdog stops
 * looking at it. Once per ticket; a finished one is left alone.
 */
function holdTicket(store: Store, project: Project, auto: AutoLoop, key: string, author: string, body: string): 'held' | 'none' {
  if (auto.gated.includes(key)) return 'none'
  const ticket = store.tickets.find((t) => t.key === key && t.projectId === project.id)
  if (!ticket || isTicketFinished(ticket)) return 'none'
  const at = now()
  ticket.comments.push({ id: newId('cmt'), author, body, createdAt: at, ...entityOwnership(project.share) })
  ticket.updatedAt = at
  auto.gated = [...auto.gated, key]
  return 'held'
}

/** The research run's check-in with a session that stopped with its ticket open — the choice is the session's. One line. */
export function researchNudgePrompt(ticketKey: string, projectKey: string): string {
  return (
    `jTicket's research run on ${projectKey} checking in: ${ticketKey} is still open and this session has been stopped for ${STALL_MINUTES} minutes. You choose what happens next. ` +
    `If something you started is still running — a search, a fetch, a subagent — keep waiting for it and carry on when it ends. ` +
    `If the research is complete, make sure its findings document is published, recorded on ${ticketKey} and passes the sources check (the jresearch skill's check script), and mark ${ticketKey} done — a refusal names what the document lacks: fix it and mark it done again. ` +
    `If you are stuck, publish what you have as the findings document — saying what is established and what is not — record it on ${ticketKey} and mark it done. ` +
    `Don't ask a question — nobody is watching this pane. The run will not close ${ticketKey} for you; it checks in again in ${STALL_MINUTES} minutes if you are still stopped with it open.`
  )
}

/** A check-in is due: none yet, or the last one was STALL_NUDGE_MS ago. Claimed in the same write, so two ticks never prompt twice. */
function checkInDue(w: { nudgedAt: string } | undefined): boolean {
  return !w?.nudgedAt || Date.now() - Date.parse(w.nudgedAt) >= STALL_NUDGE_MS
}

/** Check in with a stopped session. Claimed first; a failed prompt still counts (the next one follows STALL_NUDGE_MS later). */
async function nudgeTicket(projectId: string, key: string, tip?: string) {
  const byName = await herdrAgents()
  let agent = ''
  let projectKey = ''
  const state = updateAuto(projectId, (auto, _store, project) => {
    const w = auto.watch[key]
    if (!auto.enabled || !w || !checkInDue(w)) return false
    const found = byName && resolveAgent(key, auto.agents[key], byName)
    agent = found && found !== 'gone' ? found.name : ''
    projectKey = project.key
    auto.watch = { ...auto.watch, [key]: { ...w, nudgedAt: now(), checkIns: (w.checkIns ?? 0) + 1, ...(tip ? { tip } : {}) } }
  })
  if (!state?.enabled || !agent) return
  try {
    await submitPrompt(agent, state.queue ? QUEUE_SESSIONS[state.queue].nudge(key, projectKey) : autoNudgePrompt(key, projectKey))
  } catch (err) {
    console.error(`[jticket] auto loop could not nudge ${key} (${agent}):`, errText(err))
  }
}

/** Between the esc and the "continue": claude takes a moment to let go of the turn. */
const ESC_SETTLE_MS = 1_000

/**
 * Get a working session whose turn hangs on a request going again: esc, then
 * "continue". Claimed first, so a failed attempt is not repeated for
 * WORK_SILENT_MS either.
 */
async function unstickTicket(projectId: string, key: string, silentSince: string) {
  const byName = await herdrAgents()
  const agent = byName && resolveAgent(key, findProject(loadStore(), projectId)?.auto?.agents[key], byName)
  // It stopped, or went, since the tick looked: nothing to interrupt.
  if (!agent || agent === 'gone' || agent.status !== 'working') return
  const state = updateAuto(projectId, (auto) => {
    if (!auto.enabled) return false
    auto.watch = { ...auto.watch, [key]: { ...(auto.watch[key] ?? { stoppedSince: '', nudgedAt: '' }), unstuckAt: now() } }
  })
  if (!state?.enabled) return
  console.log(`[jticket] auto loop: ${key} (${agent.name}) is working but has written nothing since ${silentSince} — interrupting it`)
  try {
    await herdrJson(['agent', 'send-keys', agent.name, 'esc'])
    await new Promise((done) => setTimeout(done, ESC_SETTLE_MS))
    await submitPrompt(agent.name, 'continue')
  } catch (err) {
    console.error(`[jticket] auto loop could not get ${key} (${agent.name}) going again:`, errText(err))
  }
}

/**
 * The watchdog's forceClose step, inside one synchronous store write. A
 * research ticket whose findings fail the findings gate (`gate`, read by the
 * caller; null for any other ticket) is not closed past it: it is left open,
 * flagged with a comment saying why, and listed in `auto.gated` so the
 * watchdog stops looking at it and the run waits on the operator. Anything
 * else is force-closed as before. Returns what happened.
 */
export function forceCloseOrHold(
  store: Store,
  project: Project,
  auto: AutoLoop,
  key: string,
  reason: string,
  gate: FindingsGate | null,
): 'closed' | 'held' | 'none' {
  if (gate && !gate.ok) {
    return holdTicket(store, project, auto, key, 'jticket research run', `Not closed by the research run: ${reason}, and ${gate.why}. Left open for you — fix the findings document (or record one) and mark ${key} done, or stop the run.`)
  }
  if (!forceCloseTicket(store, project, key, reason)) return 'none'
  if (!auto.forced.includes(key)) auto.forced = [...auto.forced, key]
  return 'closed'
}

/**
 * The watchdog's last resort, inside one synchronous store write: mark the
 * ticket done with a comment saying why, and file what it may have left as a
 * carryover ticket in the same project — which inherits the closed ticket's
 * place in front of anything it blocked, so dependents (in this project or
 * another) still wait for the real work — and its own open blockers, so what
 * is left doesn't start before them. A carryover that itself gets closed
 * this way files its own as HITL: the loop stops retrying and waits on you.
 */
export function forceCloseTicket(store: Store, project: Project, key: string, reason: string): Ticket | null {
  const ticket = store.tickets.find((t) => t.key === key && t.projectId === project.id)
  if (!ticket || ticket.status === 'done' || ticket.status === 'merged') return null
  const at = now()
  const pr = store.prs.find((p) => p.ticketId === ticket.id && (p.status === 'open' || p.status === 'conflicted'))
  const repeat = ticket.labels.includes(CARRYOVER_LABEL)
  // A research project's only run is its research run.
  const who = project.mode === 'research' ? 'the research run' : 'the auto loop'

  const carry: Ticket = {
    id: newId('tick'),
    key: project.share
      ? sharedTicketKey(project.share, store.tickets.filter((t) => t.projectId === project.id))
      : nextKey(store, 'ticket'),
    title: `Finish ${ticket.key}: ${ticket.title}`.slice(0, 200),
    description: [
      `Carried over by ${who}: ${ticket.key} was closed unfinished because ${reason}.`,
      `Check how far it got — its resolution and comments${ticket.branch ? `, branch \`${ticket.branch}\`` : ''}${pr ? `, and ${pr.key} (merged by the loop's sweep if it was open)` : ''} — and finish what's left.`,
      repeat ? `This is the second time this work was closed unfinished, so it's HITL: look at why before handing it to an agent again.` : '',
      ticket.description ? `---\n\n${ticket.description}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    acceptanceCriteria: [...ticket.acceptanceCriteria],
    type: ticket.type,
    status: 'todo',
    projectId: project.id,
    assignee: '',
    labels: [...ticket.labels.filter((l) => l !== 'afk' && l !== 'hitl' && l !== CARRYOVER_LABEL), repeat ? 'hitl' : 'afk', CARRYOVER_LABEL],
    resolution: '',
    // Its open ones: a session that needed the operator put its HITL ticket in front of the work.
    blockedBy: ticket.blockedBy.filter((id) => store.tickets.some((t) => t.id === id && !isTicketFinished(t))),
    comments: [],
    branch: '',
    prompt: ticket.prompt,
    promptMode: ticket.promptMode,
    completedAt: null,
    pickedUpAt: null,
    ...entityOwnership(project.share),
    transfer: '',
    transferAt: '',
    createdAt: at,
    updatedAt: at,
  }
  store.tickets.push(carry)
  for (const t of store.tickets) {
    if (t.id !== carry.id && t.blockedBy.includes(ticket.id) && t.status !== 'done' && t.status !== 'merged' && !t.blockedBy.includes(carry.id)) {
      t.blockedBy = [...t.blockedBy, carry.id]
      t.updatedAt = at
    }
  }

  const note = `Closed by ${who}: ${reason}. Whatever is left is ${carry.key}.`
  ticket.comments.push({ id: newId('cmt'), author: project.mode === 'research' ? 'jticket research run' : 'jticket auto loop', body: note, createdAt: at, ...entityOwnership(project.share) })
  ticket.resolution = ticket.resolution.trim() ? `${ticket.resolution.trim()}\n\n---\n\n**${note}**` : `**${note}**`
  ticket.completedAt = stampCompletion(ticket, 'done', at)
  ticket.status = 'done'
  ticket.updatedAt = at
  return carry
}

/**
 * Appended to the auto loop's sweep prompt (whatever overrides shaped the
 * rest): the loop waits on this report, not on PR statuses, to know the sweep
 * is finished. One line — herdr submits the prompt as typed input.
 */
export function mergeReportInstruction(projectKey: string, check: TipCheck = {}): string {
  const again = check.resweep
    ? `An earlier sweep of these PRs went silent before it reported back, so this one runs again: a PR that is already merged is done — do not merge it again — and the tip check still has to run, even if you merge nothing. `
    : ''
  // The silent sweep this replaces is still working, or waiting on its own background task: its gate may be running on this very branch.
  const beside = check.earlierSweep
    ? `That earlier sweep's session (herdr agent ${check.earlierSweep}) is still working or waiting on a check it started, so its gate may be running on this branch now: before you run the tip check, see whether a gate run on the integration branch is still going (its processes, the codebase's verification lock), and if one is, wait for it to finish rather than start a second one beside it — then run your own check on the tip as it is. `
    : ''
  const id = check.sweep ? `"sweep": "${check.sweep}", ` : ''
  return (
    again +
    beside +
    `${tipVerifyInstruction(projectKey, check)} ` +
    `Nobody is watching this pane. ${sweepDecideRule(projectKey)} ` +
    `When you are finished — every PR merged or stopped on, and the tip checked — report back to jTicket's auto loop: ` +
    `POST http://localhost:43000/api/projects/${projectKey}/auto/merge-report with JSON {${id}"unmerged": [{"pr": "<PR key>", "reason": "<why it did not land>"}], "verify": {"status": "green" | "red" | "skipped", "summary": "<what you ran and how it went>", "tickets": ["<the fix tickets you filed, when red>"], "failed": ["<when red: each suite or check that failed, by the name the codebase's gate gives it>"], "flakes": [{"file": "<test file>", "test": "<test name>", "kind": "flake" | "timeout" | "infra", "suite": "<infra: the suite>", "reruns": <n>, "error": "<its first lines>"}]}} ` +
    `("unmerged" is an empty list when everything landed, "flakes" an empty list when nothing passed only on a rerun — a green tip with flakes is still green${check.sweep ? '; "sweep" is this sweep\'s id, exactly as given' : ''}). The loop waits for this report before it moves on.`
  )
}

/** What a sweep is asked to check on the merged tip: the level (sweepVerify), and the PRs earlier light sweeps landed with no full gate yet. */
export interface TipCheck {
  level?: SweepLevel
  ungated?: string[]
  /** A sweep of the same PRs went silent and the run was retried (`resweep`): some may have landed already, and the check runs all the same. */
  resweep?: boolean
  /** A gate sweep (`auto.gateSweep`): nothing to merge — the check is the whole job. */
  gateSweep?: boolean
  /** A failed-suites sweep: the suites the red tip's last report named, and what it said. */
  failed?: string[]
  failedSummary?: string
  /** The sweep's id (its dispatch time), echoed in its report so a replaced sweep's report is told apart. */
  sweep?: string
  /** A re-sweep: the herdr agent of the silent sweep it replaces, still working or waiting on its own background task (settleReplacedSweep). */
  earlierSweep?: string
  /** Gate health's unsolved test issues in the codebase (knownFlakesFor), named so the sweep knows them — and the codebase they are listed for. */
  knownFlakes?: readonly KnownFlake[]
  repo?: string
}

/**
 * A run plan, a final review or a plain loop is ending with PRs landed since
 * the last full gate (owesGateSweep, loopOwesGate): the sweep that runs it
 * on the tip has nothing to merge. Stands in for the merge template.
 */
export function gateSweepPrompt(projectKey: string, branch: string, repo: string): string {
  return (
    `Run the full gate on ${projectKey}'s integration branch ${branch} (repo ${repo}) — nothing to merge: the merges before it ran only light or failed-suites checks, and none is left to run the whole gate, so this tip has not passed the codebase's whole gate yet and the run won't ship until it has. ` +
    `Do not merge, rebase or push anything, and leave any open PR alone. Everything stays local.`
  )
}

/** How a sweep waits for its check: a turn that ends costs nothing, a poll loop costs hours (RF-39). */
const SWEEP_WAIT =
  'To wait for it, start it in the background and end your turn: its task notification wakes you when it finishes. Arm no Monitor, and run no sleep or placeholder command to wait. '

/**
 * The tip check, in the sweep's hand-off: the run's tickets ran only the
 * checks their own change needed, so the merged tip is checked here, where
 * branches that were green alone meet — with the codebase's full gate, unless
 * a later sweep covers it. A
 * light sweep (sweepVerify) runs only lint,
 * typecheck and the merged PRs' own tests — no whole suite: a later sweep of
 * the run carries the gate. The full sweep after light ones is told which
 * PRs landed without it, so a failure is still pinned on one. One line.
 */
export function tipVerifyInstruction(projectKey: string, check: TipCheck = {}): string {
  const light = check.level === 'light'
  // The sweep's hand-off names the codebase's known flakes; it reruns them like any other failure.
  const flakes = knownFlakesText(check.knownFlakes ?? [], check.repo ? gateHealthUrl(check.repo) : `${GATE_HEALTH_API}?project=${projectKey}`)
  const known = flakes ? `${flakes} ` : ''
  // Nothing merged is no reason to skip a re-run, or a gate sweep (which merges nothing by design).
  const skipNothingMerged = check.resweep || check.gateSweep ? '' : 'nothing merged, or '
  const red = (prs: string) =>
    `Green → say so. Red → do not fix it yourself: file one AFK bug ticket per distinct failure in ${projectKey} (POST http://localhost:43000/api/tickets with "labels": ["afk", "${TIP_RED_LABEL}"]) naming the failing check, its error output, and ${prs} that touch it, list those tickets in the report, and name each suite or check that failed in its "failed" list — the loop fixes them before it builds on the tip, and the fix merge runs only those again. `
  if (check.level === 'failed') {
    const named = [...new Set(check.failed ?? [])]
    const which = named.length
      ? `the ones the last check named — ${named.join(', ')}`
      : `the ones the last check found failing${check.failedSummary ? ` (it said: ${check.failedSummary})` : ''}`
    return (
      `Then check the merged tip, narrowly: these PRs fix a red tip, so after the last merge run only the suites that failed — ${which} — plus the codebase's check (lint and typecheck), on the integration branch, in a worktree of that branch, never in a checkout that is on another branch. ` +
      `If the codebase's verification sweep can be narrowed to suites, narrow it to exactly those and its check (e.g. --only <failed>,check); no other suite. Wait for what you run to finish. ${SWEEP_WAIT}` +
      `${sweepFlakeRule()} ${known}` +
      red('the PRs you just merged') +
      `If ${skipNothingMerged}the codebase has none of these checks, the status is "skipped" and the summary says why.`
    )
  }
  if (light) {
    return (
      `Then check the merged tip, lightly: this merge's check is the light one, so after the last merge run only the cheap checks on the integration branch, in a worktree of that branch, never in a checkout that is on another branch: lint, typecheck, and the tests of the files the PRs you just merged added or changed, filtered down to those files (the test files they added or touched, and the tests of the source files they changed). ` +
      `No whole suite: no full unit, backend, frontend or end-to-end run, and not the codebase's verification sweep unless it can be narrowed to exactly that. Wait for what you run to finish. ${SWEEP_WAIT}` +
      `${sweepFlakeRule()} ${known}` +
      red('the PRs you just merged') +
      `If ${skipNothingMerged}the codebase has none of these checks, the status is "skipped" and the summary says why.`
    )
  }
  const ungated = [...new Set(check.ungated ?? [])]
  const owed = ungated.length
    ? `Earlier merges of this run landed ${ungated.join(', ')} with only a light check (or only the suites that had failed), so this is the first full run over ${ungated.length === 1 ? 'it' : 'them'} too: a failure may come from ${ungated.length === 1 ? 'that PR' : 'those PRs'}${check.gateSweep ? '' : ' as well as the ones you just merged'}. `
    : ''
  const blame = check.gateSweep ? (ungated.length ? `the PRs (${ungated.join(', ')})` : 'the PRs merged since the last full gate') : ungated.length ? `the PRs (the ones you just merged, or ${ungated.join(', ')})` : 'the PRs you just merged'
  return (
    `${check.gateSweep ? 'Check the tip, once' : 'Then check the merged tip, once: after the last merge'}, run the codebase's full pre-PR gate on the integration branch — the way its docs and worktree guide say to (its verification sweep, or its check and test commands), in a worktree of that branch, never in a checkout that is on another branch. The tickets ran only the checks their own change needed, so this is the one full run: wait for it to finish, however long it queues. ${SWEEP_WAIT}` +
    owed +
    `${sweepFlakeRule()} ${known}` +
    red(blame) +
    `If ${skipNothingMerged}you can find no gate to run, the status is "skipped" and the summary says why.`
  )
}

/**
 * The sweep's "I'm finished" (POST /api/projects/:id/auto/merge-report).
 * Throws 409 when no sweep is waiting on a report; a repeat report is a no-op.
 * One that lands while the run stands paused for that stalled sweep is only
 * stamped here too: the next tick sees it is in and clears the pause (jobLanded). `tip` is the
 * integration tip as the report came in — what its check was made on, kept
 * as the tip's gate for the push at the run's end (shipBlocker).
 */
export function recordMergeReport(project: Project, raw: unknown, tip: string | null = null, ceiling: VerifyCeiling = VERIFY_CEILING_DEFAULT): AutoLoop {
  const auto = project.auto
  const sweeping = auto?.enabled && isMergePhase(auto.phase) && !!auto.mergeDispatchedAt
  const said = raw && typeof raw === 'object' && typeof (raw as { sweep?: unknown }).sweep === 'string' ? (raw as { sweep: string }).sweep.trim() : ''
  // A sweep whose run is over (turned off, Unlock & stop) or past it: nothing
  // waits on its report any more, but it is still the tip's last check — kept
  // as the tip's gate, so the mark it left (`sweepOut`) doesn't hold every
  // later run's push. By its id; a report with none only while the run is off.
  const out = auto?.tipGate?.sweepOut ?? ''
  if (auto && !sweeping && out && (said ? said === out : !auto.enabled)) {
    const report = coerceMergeReport(raw) ?? { unmerged: [] }
    const level = auto.tipGate!.sweepOutLevel || 'full'
    if (report.verify) report.verify.scope = level
    auto.tipGate = tipGateAfter(auto.tipGate, report, tip, now(), level)
    project.updatedAt = auto.tipGate.at
    return auto
  }
  if (!auto || !sweeping) {
    throw createError({ statusCode: 409, statusMessage: `no auto-loop merge sweep is waiting on a report for ${project.key}` })
  }
  // Retry step sent a new sweep after this one went silent: the loop waits on that one's report, not this.
  if (said && said !== auto.mergeDispatchedAt) {
    throw createError({ statusCode: 409, statusMessage: `this report is from a merge sweep that was replaced (it went out at ${said}); the sweep out now went out at ${auto.mergeDispatchedAt}, and its report is the one ${project.key}'s loop waits for — stop here` })
  }
  if (auto.mergeReportedAt) return auto
  auto.mergeReportedAt = now()
  auto.mergeReport = coerceMergeReport(raw) ?? { unmerged: [] }
  // What it was asked to run is ours to say, not the session's; and a light
  // sweep's PRs are owed a full gate until one runs (ungatedAfter).
  const level = auto.mergeVerify || 'full'
  if (auto.mergeReport.verify) auto.mergeReport.verify.scope = level
  auto.ungated = ungatedAfter(auto, level, auto.mergeReport, ceiling)
  auto.tipGate = tipGateAfter(auto.tipGate, auto.mergeReport, tip, auto.mergeReportedAt, level)
  auto.resweep = false
  project.updatedAt = auto.mergeReportedAt
  return auto
}

/**
 * A slice or outcome report from a session the loop gave up on and replaced:
 * refused, like a replaced sweep's (`sweep`). `job` is the id the hand-off
 * gave it — the dispatch time; a report with none is taken as the one out now's.
 */
function refuseReplacedReport(raw: any, dispatchedAt: string, what: string, projectKey: string): void {
  const said = typeof raw?.job === 'string' ? raw.job.trim() : ''
  if (!said || said === dispatchedAt) return
  throw createError({ statusCode: 409, statusMessage: `this ${what} is from a session that was replaced (it went out at ${said}); the one out now went out at ${dispatchedAt}, and its report is the one ${projectKey}'s loop waits for — stop here` })
}

/**
 * The merge-report route's whole write (the caller saves): the sweep's listed
 * flakes become Gate health sightings first — keyed by the sweep's id, so the
 * same report applied twice adds them once, and recorded even when the
 * report itself is refused (409: no sweep waiting) — then the report, with
 * the count stamped on its tip check for the journal. A malformed flake is
 * dropped and named; it never refuses the report, and flakes never turn a
 * green tip red. `error` is the report's refusal, for the caller to throw
 * once it has saved what was recorded.
 */
export function applyMergeReport(
  store: Store,
  project: Project,
  body: unknown,
  ctx: { tip: string | null; ceiling: VerifyCeiling; now: string; load?: Omit<SightingLoad, 'scope'> },
): { auto: AutoLoop | null; error: unknown; flakes: SweepFlakes } {
  const b = (body && typeof body === 'object' ? body : {}) as { sweep?: unknown; verify?: { flakes?: unknown } }
  // The sweep's id — the one it echoes, else the one out now — keys its sightings.
  const said = typeof b.sweep === 'string' ? b.sweep.trim() : ''
  const sweepId = said || project.auto?.mergeDispatchedAt || project.auto?.tipGate?.sweepOut || ''
  const raw = b.verify && typeof b.verify === 'object' ? b.verify.flakes : undefined
  const flakes: SweepFlakes = sweepId
    ? recordSweepFlakes(store, project, raw, sweepId, { now: ctx.now, load: ctx.load })
    : { recorded: [], dropped: raw === undefined ? [] : [{ index: -1, why: 'no merge sweep to record them for' }] }
  let auto: AutoLoop
  try {
    auto = recordMergeReport(project, body, ctx.tip, ctx.ceiling)
  } catch (error) {
    return { auto: null, error, flakes }
  }
  // The count rides on the tip check, so the journal's merge-reported event carries it.
  const verify = auto.mergeReport?.verify
  if (verify && flakes.recorded.length) verify.flakes = flakes.recorded.length
  return { auto, error: null, flakes }
}

async function dispatchReport(projectId: string) {
  let prompt = ''
  let project = undefined as Project | undefined
  // The tip the run's end would push (git, so read before the write).
  const p0 = findProject(loadStore(), projectId)
  const tip = p0 ? await integrationTip(p0) : null
  // A session this one replaces (jobStep, Retry step) is closed first.
  if (p0?.auto?.reportPane && !p0.auto.reportDispatchedAt) await closeJobPane(p0.key, 'outcome report', p0.auto.reportPane)
  let id = ''
  const state = updateAuto(projectId, (auto, store, p) => {
    if (!auto.enabled || auto.paused || auto.reportDispatchedAt) return false
    // The dispatch time is the job's id, as a sweep's is.
    id = now()
    const ticketOf = new Map(store.tickets.map((t) => [t.id, t]))
    prompt = outcomeReportPrompt({
      project: p,
      job: id,
      // A tip that isn't green won't be pushed: the report says so, for whoever ships it anyway.
      tipNotGreen: shipBlocker(auto.tipGate, tip, verifyCeilingFor(store, p)),
      existingDoc: outcomeDocOf(store.docs, p.id)?.key ?? null,
      sliceDocs: store.docs.filter((d) => d.projectId === p.id && d.labels.includes(SLICE_LABEL)).map((d) => d.key),
      merged: store.prs
        .filter((pr) => pr.projectId === p.id && pr.status === 'merged' && pr.mergeCommit)
        .sort((a, b) => (a.mergedAt ?? '').localeCompare(b.mergedAt ?? ''))
        .map((pr) => ({ pr: pr.key, sha: pr.mergeCommit, title: pr.title || ticketOf.get(pr.ticketId)?.title || '' })),
    })
    project = p
    auto.reportDispatchedAt = id
    auto.reportAgent = ''
    auto.reportPane = ''
  })
  if (!state?.enabled || !project || !id) return
  try {
    const res = await dispatchProjectSession(project, 'outcome report', prompt, { model: REPORT_MODEL, session: loopSessionMeta(state) })
    // Who it runs as, for the watchdog (jobStep) — only while it is still the one out.
    updateAuto(projectId, (auto) => {
      if (auto.reportDispatchedAt !== id) return false
      auto.reportAgent = res.agent ?? ''
      auto.reportPane = res.paneId ?? ''
    })
  } catch (err) {
    updateAuto(projectId, (auto) => {
      auto.reportDispatchedAt = ''
      auto.paused = { reason: 'dispatch-failed', detail: `outcome report: ${errText(err)}`, at: now() }
    })
  }
}

// ── Slice reports ───────────────────────────────────────────────────────────

/**
 * The sentence every hand-off of an implement step with a slice report to
 * read carries — '' when there is none.
 */
export function sliceInstruction(auto: Pick<AutoLoop, 'lastSliceDoc' | 'phase' | 'plan'>, compact = false): string {
  if (!(auto.lastSliceDoc && auto.phase === 'implementing' && auto.plan)) return ''
  // After a command, its skill says how the report is read and what it is for.
  if (compact) return `Read the slice report ${auto.lastSliceDoc} before you start.`
  return `Before you start the work, read the slice report ${auto.lastSliceDoc} — GET http://localhost:43000/api/documents/${auto.lastSliceDoc} (jt: \`jt get /api/documents/${auto.lastSliceDoc}\`) — what the previous slice of this project built, where, and the decisions it made; build on it.`
}

/**
 * `handoff` with the slice sentence AFTER it, never before: a hand-off opens
 * with its slash command (/jimplement, /jorchestrate), and Claude Code only
 * expands a command that is the first thing typed — with the sentence in
 * front, the session ran without its skill.
 */
export function withSlice(auto: Pick<AutoLoop, 'lastSliceDoc' | 'phase' | 'plan'>, handoff: string): string {
  const slice = sliceInstruction(auto, isCommandHandoff(handoff))
  return slice ? `${handoff} ${slice}` : handoff
}

/**
 * Hand the slice report to herdr: one session that reads the diff since the
 * last report, the tickets that landed in it and their reviews, and writes
 * the facts down for the next step's sessions.
 */
async function dispatchSlice(projectId: string) {
  let prompt = ''
  let project = undefined as Project | undefined
  // A session this one replaces (jobStep, Retry step) is closed first.
  const p0 = findProject(loadStore(), projectId)
  if (p0?.auto?.slicePane && !p0.auto.sliceDispatchedAt) await closeJobPane(p0.key, 'slice report', p0.auto.slicePane)
  let id = ''
  const state = updateAuto(projectId, (auto, store, p) => {
    if (!auto.enabled || auto.paused || auto.sliceDispatchedAt || auto.phase !== 'slice-reporting') return false
    // The slice: every step the plan has run since the last report.
    const since = auto.planLog.filter((r) => !auto.lastSliceDoc || r.endedAt > sliceReportedAt(auto, store))
    const tickets = [...new Set(since.flatMap(recordTickets))]
    const reviews = [...new Set(since.flatMap((r) => [r.reviewKey, r.archReviewKey ?? null]).filter((k): k is string => !!k))]
    // The dispatch time is the job's id, as a sweep's is.
    id = now()
    prompt = sliceReportPrompt({
      project: p,
      job: id,
      step: auto.cursor + 1,
      from: auto.sliceFrom,
      tip: auto.checkpoints.start ? latestCheckpoint(auto) : '',
      tickets,
      reviews,
      previousDoc: auto.lastSliceDoc || null,
    })
    project = p
    auto.sliceDispatchedAt = id
    auto.sliceAgent = ''
    auto.slicePane = ''
  })
  if (!state?.enabled || !project || !id) return
  try {
    const res = await dispatchProjectSession(project, 'slice report', prompt, { model: SLICE_MODEL, effort: SLICE_EFFORT, session: loopSessionMeta(state) })
    // Who it runs as, for the watchdog (jobStep) — only while it is still the one out.
    updateAuto(projectId, (auto) => {
      if (auto.sliceDispatchedAt !== id) return false
      auto.sliceAgent = res.agent ?? ''
      auto.slicePane = res.paneId ?? ''
    })
  } catch (err) {
    updateAuto(projectId, (auto) => {
      auto.sliceDispatchedAt = ''
      auto.paused = { reason: 'dispatch-failed', detail: `slice report: ${errText(err)}`, at: now() }
    })
  }
}

/** When the last slice report landed — the doc's updatedAt — so the next one covers the steps since. */
function sliceReportedAt(auto: AutoLoop, store: Store): string {
  return store.docs.find((d) => d.key === auto.lastSliceDoc)?.updatedAt ?? ''
}

/** The newest checkpoint the plan has — the tip as of the last finished step. */
function latestCheckpoint(auto: AutoLoop): string {
  const last = auto.planLog.at(-1)
  return (last && auto.checkpoints[last.stepId]) || auto.checkpoints.start || ''
}

/**
 * The slice report session's "I'm finished" (POST
 * /api/projects/:id/auto/slice-report, body {doc, job?}). The doc is one of the
 * project's, or one with no project (linked to it here); it gets the 'slice'
 * and 'slice:step-<n>' labels. 400 for another project's doc, 409 when no
 * report is being waited on or it is a replaced session's; a repeat report is
 * a no-op. In, it clears the pause of a run that gave up waiting for it (jobLanded, on the next tick).
 */
export function recordSliceReport(store: Store, project: Project, raw: any): AutoLoop {
  const auto = project.auto
  if (!auto?.enabled || auto.phase !== 'slice-reporting' || !auto.sliceDispatchedAt) {
    throw createError({ statusCode: 409, statusMessage: `no slice report is being waited on for ${project.key}` })
  }
  refuseReplacedReport(raw, auto.sliceDispatchedAt, 'slice report', project.key)
  if (auto.slicedAt) return auto
  const ref = typeof raw?.doc === 'string' ? raw.doc.trim() : ''
  const doc = findByRef(store.docs, ref)
  if (!doc) throw createError({ statusCode: 400, statusMessage: `unknown doc: ${ref || '(none given)'} — send {"doc": "DOC-n"}` })
  if (doc.projectId && doc.projectId !== project.id) throw createError({ statusCode: 400, statusMessage: `${doc.key} is not one of ${project.key}'s docs` })
  const at = now()
  // A report posted with no project is this one's: linked, stamped as minted here.
  if (!doc.projectId) {
    doc.projectId = project.id
    Object.assign(doc, entityOwnership(project.share))
  }
  const labels = [SLICE_LABEL, `${SLICE_LABEL}:step-${auto.cursor + 1}`]
  doc.labels = [...doc.labels, ...labels.filter((l) => !doc.labels.includes(l))]
  doc.updatedAt = at
  auto.slicedAt = at
  auto.sliceDoc = doc.key
  project.updatedAt = at
  return auto
}

/**
 * The outcome report session's "I'm finished" (POST
 * /api/projects/:id/auto/outcome-report, body {doc, job?}). The doc must be one of
 * the project's; it becomes the project's one 'outcome'-labelled doc. Throws
 * 409 when no report is being waited on or it is a replaced session's; a
 * repeat report is a no-op. In, it clears the pause of a run that gave up waiting (jobLanded, on the next tick).
 */
export function recordOutcomeReport(store: Store, project: Project, raw: any): AutoLoop {
  const auto = project.auto
  if (!auto?.enabled || auto.phase !== 'reporting' || !auto.reportDispatchedAt) {
    throw createError({ statusCode: 409, statusMessage: `no auto-loop outcome report is being waited on for ${project.key}` })
  }
  refuseReplacedReport(raw, auto.reportDispatchedAt, 'outcome report', project.key)
  if (auto.reportedAt) return auto
  const ref = typeof raw?.doc === 'string' ? raw.doc.trim() : ''
  const doc = findByRef(store.docs, ref)
  if (!doc) throw createError({ statusCode: 400, statusMessage: `unknown doc: ${ref || '(none given)'} — send {"doc": "DOC-n"}` })
  if (doc.projectId !== project.id) throw createError({ statusCode: 400, statusMessage: `${doc.key} is not one of ${project.key}'s docs` })
  const at = now()
  for (const d of store.docs) {
    if (d.projectId !== project.id) continue
    const want = d.id === doc.id
    if (want !== d.labels.includes(OUTCOME_LABEL)) {
      d.labels = want ? [...d.labels, OUTCOME_LABEL] : d.labels.filter((l) => l !== OUTCOME_LABEL)
      d.updatedAt = at
    }
  }
  doc.updatedAt = at
  auto.reportedAt = at
  auto.reportDoc = doc.key
  project.updatedAt = at
  return auto
}

async function startReview(projectId: string) {
  let body = null as CreateReviewInput | null
  const state = updateAuto(projectId, (auto, _store, project) => {
    if (!auto.enabled || auto.paused || auto.reviewRequestedAt) return false
    const step = currentPlanStep(auto)
    // A finished build's final review is a plan's review step as it comes, architecture pass on.
    const final = !!auto.final
    const setting = final ? FINAL_REVIEW : step?.kind === 'review' ? step.review : null
    const arch = auto.phase === 'arch-reviewing'
    const runner: Runner = arch ? (setting?.arch ?? { model: 'opus', effort: 'high' }) : setting ? { model: setting.model, effort: setting.effort } : AUTO_REVIEW_RUNNER
    const what = final ? `final review${arch ? ' (architecture)' : ''}` : auto.plan ? `run plan ${auto.loop}, step ${auto.cursor + 1}${arch ? ' (architecture)' : ''}` : `auto loop ${auto.loop}`
    body = {
      repoPath: resolveRepoDir(project.repo),
      branch: project.integrationBranch,
      base: auto.baseSha,
      title: `${project.key} · ${what} · ${basename(project.repo.trim()) || project.title}`,
      reviewers: arch ? 1 : final ? FINAL_REVIEWERS : step?.kind === 'review' ? step.reviewers : AUTO_REVIEWERS,
      consensus: { projectKey: project.key, loop: auto.loop },
      // The pass: an architectural review's architectural findings are mandatory;
      // the regular pass keeps only what every reviewer raised.
      pass: arch ? 'architecture' : 'consensus',
      model: modelIdFor(runner.model),
      effort: runner.effort,
      // What the reviewers read first: the slice report, and — for the regular
      // pass after an architectural one — that pass's review.
      context: {
        ...(auto.lastSliceDoc ? { docs: [auto.lastSliceDoc] } : {}),
        ...(!arch && auto.archReviewKey ? { review: auto.archReviewKey } : {}),
      },
    }
    auto.reviewRequestedAt = now()
  })
  if (!state?.enabled || !body) return
  try {
    // The engine resolves refs, maybe cuts a worktree, and asks gh about PRs before answering.
    const res = await createReview(body)
    updateAuto(projectId, (auto) => {
      auto.reviewKey = res.key
    })
  } catch (err) {
    updateAuto(projectId, (auto) => {
      auto.reviewRequestedAt = ''
      auto.paused = { reason: 'review-failed', detail: `review: ${errText(err)}`, at: now() }
    })
  }
}

/** The herdr panes of the loop's orchestrators in this phase — the sessions the loop itself started. */
function orchestratorPanes(auto: AutoLoop): string[] {
  return auto.orchestrators.map((o) => o.paneId).filter(Boolean)
}

/**
 * Close the loop's own orchestrator sessions when the run ends or is turned
 * off, whatever they're doing: a /jorchestrate session with no loop behind
 * it has nothing to claim and no one to report to, yet keeps its Fable
 * session (and any subagent it started) running — PROJ-4's ran on for 46
 * minutes after its loop had ended. Best-effort, like cleanUpHerdr.
 */
async function closeOrchestratorPanes(paneIds: string[]): Promise<void> {
  if (!paneIds.length) return
  let closed = 0
  for (const id of paneIds) {
    try {
      await herdrJson(['pane', 'close', id])
      closed++
    } catch { /* already gone, or herdr down */ }
  }
  if (closed) invalidateHerdrState()
}

/**
 * Close the herdr panes the loop is finished with (see panesToClean) so they
 * don't stack up loop after loop. Best-effort: herdr down, or a pane that
 * won't close, leaves things as they were — never pauses the loop.
 */
export async function cleanUpHerdr(projectId: string): Promise<number> {
  try {
    const store = loadStore()
    const project = findProject(store, projectId)
    if (!project?.auto) return 0
    const doneTickets = new Set(
      store.tickets
        .filter((t) => t.projectId === project.id && (t.status === 'done' || t.status === 'merged'))
        .map((t) => t.key),
    )
    const [tabList, paneList] = await Promise.all([herdrJson<any>(['tab', 'list']), herdrJson<any>(['pane', 'list'])])
    const tabLabel = new Map<string, string>(
      (tabList?.result?.tabs ?? []).map((t: any) => [t.tab_id, String(t.label ?? '')]),
    )
    const panes: HerdrPaneSeen[] = (paneList?.result?.panes ?? []).map((p: any) => ({
      paneId: p.pane_id,
      tabLabel: tabLabel.get(p.tab_id) ?? '',
      paneLabel: String(p.label ?? ''),
      agentStatus: String(p.agent_status ?? 'unknown'),
    }))
    const ids = panesToClean(panes, { projectKey: project.key, doneTickets })
    let closed = 0
    for (const id of ids) {
      try {
        await herdrJson(['pane', 'close', id])
        closed++
      } catch { /* already gone, or herdr refused — next time */ }
    }
    if (closed) invalidateHerdrState()
    return closed
  } catch (err) {
    console.error(`[jticket] auto loop herdr cleanup failed for ${projectId}:`, errText(err))
    return 0
  }
}

// ── Orchestrated mode ───────────────────────────────────────────────────────

/**
 * An orchestrator's hand-off — one line (herdr submits it as typed input);
 * /jorchestrate carries the rest. `slot`/`of` are 1-based: with several
 * orchestrators side by side, each is told which it is so its queue and
 * claims are scoped to its share.
 */
export function orchestratorPrompt(projectKey: string, phase: string, keys: string[], budget: number, model: PlanModel = 'opus', effort: Effort = 'high', slot = 1, of = 1): string {
  const who = of > 1 ? `you are orchestrator ${slot} of ${of} (orchestrator=${slot} on the queue and every claim), your tickets: ` : ''
  return (
    `/jorchestrate ${projectKey} — jTicket's auto loop, ${phase} phase: ${who}${keys.join(', ')}, at most ${budget} in flight, subagents with model: "${model}", effort: "${effort}". ` +
    `Decide, record, do not ask — and end your turn between subagent reports: the watchdog counts that as working.`
  )
}

/** What the watchdog types into an orchestrator that stopped with tickets open — a check-in, as autoNudgePrompt is. One line. */
export function orchestratorNudgePrompt(projectKey: string, pending: string[], slot = 1, of = 1): string {
  const who = of > 1 ? ` (you are orchestrator ${slot} of ${of} — orchestrator=${slot} on the queue and claims)` : ''
  return (
    `jTicket's auto loop checking in: ${pending.join(', ')} in ${projectKey} ${pending.length === 1 ? 'is' : 'are'} still open and this session has been stopped for ${STALL_MINUTES} minutes${who}. You choose what happens next. ` +
    `If a subagent or a check one of them started is still running or queued, keep waiting for it — do not stop it or close a ticket with its checks unrun. ` +
    `Otherwise carry on with /jorchestrate: GET the queue, finish what's in flight, claim what's left. Decide, record, do not ask, as that skill says: a ticket that cannot go on without the operator's answer is closed out, and the new AFK ticket for what is left of it is blocked by the HITL ticket that asks. ` +
    `The loop will not replace a session that is still here; it checks in again in ${STALL_MINUTES} minutes if you are still stopped.`
  )
}

/**
 * Appended to the prompt an implementer subagent gets from a claim (whatever
 * overrides shaped the rest) — where it and the local-PR hand-off disagree,
 * this wins: the orchestrator owns the worktree, the spec check and "done".
 */
export function orchestratedTicketInstruction(ticketKey: string, projectKey: string, ceiling: VerifyCeiling = VERIFY_CEILING_DEFAULT): string {
  return (
    `You are an implementer subagent under jTicket's orchestrated auto loop; where this differs from the hand-off above, this wins. ` +
    `Work in the worktree your orchestrator gives you — don't create one or tear it down. ` +
    `Skip /jimplement's /code-review step: your orchestrator spec-checks the work against ${ticketKey}'s acceptance criteria, and the loop reviews the whole diff at the end. ` +
    `${ticketChecks(ticketKey, ceiling, 'run')}. Run them in the foreground and wait for them: your turn ending is your hand-back, so never report back while a check is still running or queued. ` +
    `Do NOT mark ${ticketKey} done — stop once its local PR is open, the acceptance criteria are met and those checks are green, and report back the PR key, what you built, and anything left undone. ` +
    `If you can't complete it, record what's done and what's left in its resolution, file the remainder as a new AFK ticket in ${projectKey}, and say so. ` +
    decideRule(projectKey, ticketRecord(ticketKey), closeOutSteps(ticketKey, projectKey, 'orchestrator'))
  )
}

/**
 * A fresh phase's orchestrators: one slot per share, made all at once so the
 * shares are fixed before any session starts, then dispatched one after
 * another (pane packing reads the tab's layout, so parallel splits would race).
 * A slot in `later` has no ticket to claim yet: a later tick dispatches it.
 */
async function dispatchOrchestrators(projectId: string, shares: string[][], later: number[] = []) {
  const state = updateAuto(projectId, (auto) => {
    if (!auto.enabled || auto.paused || auto.orchestrators.length) return false
    auto.orchestrators = shares.map((tickets) => newOrchestrator(0, tickets))
  })
  if (!state?.enabled) return
  for (let i = 0; i < shares.length; i++) if (!later.includes(i)) await dispatchOrchestrator(projectId, i)
}

/** Hand slot `index` a fresh session for its share — the first run, or a replacement after a restart. */
async function dispatchOrchestrator(projectId: string, index: number) {
  let prompt = ''
  let project = undefined as Project | undefined
  const state = updateAuto(projectId, (auto, store, p) => {
    const o = auto.orchestrators[index]
    if (!auto.enabled || auto.paused || !o || o.dispatchedAt) return false
    // Its share, minus what's finished or become the human's since (HITL,
    // paused) — the orchestrator never sees those.
    const afk = slotTickets(auto, index, phaseTickets(auto)).filter((k) => {
      const t = store.tickets.find((x) => x.key === k && x.projectId === p.id)
      return !t || !(heldFromAgents(p.mode, t) || t.status === 'done' || t.status === 'merged')
    })
    // The slot's own runner (its group's, on a plan step), under the phase's budget.
    const { budget } = effectiveOrchestration(auto)
    const { model, effort } = slotRunner(auto, index)
    prompt = withSlice(auto, orchestratorPrompt(p.key, auto.phase, afk, budget, model, effort, index + 1, auto.orchestrators.length))
    project = p
    auto.orchestrators = auto.orchestrators.with(index, { ...newOrchestrator(o.runs + 1, o.tickets), dispatchedAt: now() })
  })
  if (!state?.enabled || !project) return
  try {
    const { agent, paneId } = await dispatchProjectSession(project, orchestratorJob(index), prompt, {
      model: ORCHESTRATE_MODEL,
      session: { ...loopSessionMeta(state), role: 'orchestrate', orchestrator: index + 1 },
      tickets: state.orchestrators[index]?.tickets ?? [],
    })
    updateAuto(projectId, (auto) => {
      const o = auto.orchestrators[index]
      if (!o) return false
      auto.orchestrators = auto.orchestrators.with(index, { ...o, agent, paneId })
    })
  } catch (err) {
    updateAuto(projectId, (auto) => {
      const o = auto.orchestrators[index]
      if (o) auto.orchestrators = auto.orchestrators.with(index, newOrchestrator(Math.max(0, o.runs - 1), o.tickets))
      auto.paused = { reason: 'dispatch-failed', detail: `${orchestratorJob(index)}: ${errText(err)}`, at: now() }
    })
  }
}

/** Check in with a stopped orchestrator. Claimed first; a failed prompt still counts (the next one follows STALL_NUDGE_MS later). */
async function nudgeOrchestrator(projectId: string, index: number) {
  let agent = ''
  let text = ''
  const state = updateAuto(projectId, (auto, store, project) => {
    const o = auto.orchestrators[index]
    if (!auto.enabled || !o?.dispatchedAt || !checkInDue(o.watch)) return false
    const open = slotTickets(auto, index, phaseTickets(auto)).filter((k) => {
      const t = store.tickets.find((x) => x.key === k)
      return t && t.status !== 'done' && t.status !== 'merged'
    })
    agent = o.agent
    text = orchestratorNudgePrompt(project.key, open, index + 1, auto.orchestrators.length)
    auto.orchestrators = auto.orchestrators.with(index, { ...o, watch: { ...o.watch, nudgedAt: now() } })
  })
  if (!state?.enabled || !agent) return
  try {
    await submitPrompt(agent, text)
  } catch (err) {
    console.error(`[jticket] auto loop could not nudge its orchestrator (${agent}):`, errText(err))
  }
}

/**
 * Replace a stalled or vanished orchestrator: the in-flight tickets of ITS
 * share go back to be claimed (each keeps its branch and whatever was
 * committed on it, with a comment saying why), its pane is closed, and the
 * next tick dispatches a fresh session for the slot — up to
 * ORCHESTRATOR_MAX_RUNS a phase. The other orchestrators carry on.
 */
async function restartOrchestrator(projectId: string, index: number, reason: string) {
  let paneId = ''
  updateAuto(projectId, (auto, store, project) => {
    const o = auto.orchestrators[index]
    if (!o?.dispatchedAt) return false
    paneId = o.paneId
    const at = now()
    for (const k of slotTickets(auto, index, phaseTickets(auto))) {
      const t = store.tickets.find((x) => x.key === k && x.projectId === project.id)
      if (!auto.dispatched[k] || !t || t.status === 'done' || t.status === 'merged') continue
      delete auto.dispatched[k]
      // Back to todo and unclaimed, so the next orchestrator can claim it —
      // left in_progress with the old assignee it is off the frontier, and
      // no agent can make that write for itself.
      t.status = 'todo'
      t.assignee = ''
      t.comments.push({
        id: newId('cmt'),
        author: 'jticket auto loop',
        body: `The loop's orchestrator was replaced while ${k} was in flight: ${reason}. The next orchestrator picks it up again${t.branch ? ` from \`${t.branch}\`` : ''}.`,
        createdAt: at,
        ...entityOwnership(project.share),
      })
      t.updatedAt = at
    }
    auto.orchestrators = auto.orchestrators.with(index, newOrchestrator(o.runs, o.tickets))
  })
  if (!paneId) return
  try {
    await herdrJson(['pane', 'close', paneId])
    invalidateHerdrState()
  } catch { /* already gone */ }
}

export interface OrchestratorClaim {
  ticket: string
  title: string
  /** The ticket's local branch (cut off the integration branch). */
  branch: string
  integrationBranch: string
  /** The implementer subagent's prompt — the local-PR hand-off plus orchestratedTicketInstruction. */
  prompt: string
  /** True when this ticket was already claimed — the same claim handed back. */
  again: boolean
  inFlight: string[]
  budget: number
  /** The model/effort this ticket's subagent runs at — the slot's runner (its group's, else the step's). */
  subagentModel: string
  subagentEffort: string
  /** The slice report to read first, when the plan's tip moved since the last implement step. */
  sliceDoc: string | null
  /** Which orchestrator (1-based) holds this ticket, out of how many run side by side. */
  orchestrator: number
  orchestrators: number
}

/**
 * POST /api/projects/:id/auto/claim — the orchestrator takes `key` for one of
 * its subagents. Refused (409, `wait: true` in the error data) while the
 * budget is full; the claim is recorded before the branch is cut.
 */
export async function claimForOrchestrator(projectId: string, key: string, orchestrator?: number): Promise<OrchestratorClaim> {
  const out: { verdict?: ClaimVerdict } = {}
  updateAuto(projectId, (auto, store, project) => {
    const v = (out.verdict = claimVerdict(auto, storeWorld(store, project), key, orchestrator))
    if (!v.ok || v.again) return false
    auto.dispatched = { ...auto.dispatched, [key]: now() }
  })
  const v = out.verdict ?? claimVerdict(null, { tickets: [], prs: [] }, key)
  if (!v.ok) throw createError({ statusCode: v.status, statusMessage: v.message, data: { wait: v.wait } })

  await ensureTicketBranch(key)
  if (!v.again) stampPickedUp(key)
  const store = loadStore()
  const project = findProject(store, projectId)!
  const ticket = store.tickets.find((t) => t.key === key && t.projectId === project.id)
  if (!ticket) throw createError({ statusCode: 404, statusMessage: `${key} no longer exists` })
  const auto = project.auto!
  return {
    ticket: key,
    title: ticket.title,
    branch: ticket.branch,
    integrationBranch: project.integrationBranch,
    prompt: `${withSlice(auto, localPrPrompt(store, project, ticket))} ${orchestratedTicketInstruction(key, project.key, verifyCeilingFor(store, project))}`,
    again: v.again,
    // What this ticket's orchestrator has in flight — its own budget's worth.
    inFlight: slotTickets(auto, slotOf(auto, key), phaseTickets(auto)).filter((k) => {
      const t = store.tickets.find((x) => x.key === k)
      return auto.dispatched[k] && t && t.status !== 'done' && t.status !== 'merged'
    }),
    budget: effectiveOrchestration(auto).budget,
    subagentModel: slotRunner(auto, slotOf(auto, key)).model,
    subagentEffort: slotRunner(auto, slotOf(auto, key)).effort,
    sliceDoc: auto.lastSliceDoc || null,
    orchestrator: slotOf(auto, key) + 1,
    orchestrators: Math.max(1, auto.orchestrators.length),
  }
}

/**
 * GET /api/projects/:id/auto/queue[?orchestrator=n] — an orchestrator's view
 * of its phase. With several orchestrators side by side, `orchestrator`
 * (1-based) scopes it: another orchestrator's tickets read `other`, and
 * `inFlight` / `budget` are the caller's own.
 */
export function orchestratorQueue(store: Store, project: Project, orchestrator?: number) {
  const auto = project.auto
  if (!auto?.enabled || effectiveOrchestration(auto).mode !== 'orchestrated') {
    throw createError({ statusCode: 409, statusMessage: `${project.key} is not running an orchestrated auto loop` })
  }
  const count = Math.max(1, auto.orchestrators.length)
  const mine = orchestrator === undefined ? undefined : orchestrator - 1
  if (mine !== undefined && (!Number.isInteger(mine) || mine < 0 || mine >= count)) {
    throw createError({ statusCode: 400, statusMessage: `orchestrator must be 1…${count}` })
  }
  const orch = new Set(orchestratedKeys(auto, phaseTickets(auto)))
  const world = storeWorld(store, project)
  const holds = fileHolds(auto, world)
  const tickets = phaseTickets(auto).map((k) => {
    const t = store.tickets.find((x) => x.key === k && x.projectId === project.id)
    const status = t?.status ?? 'done'
    const done = status === 'done' || status === 'merged'
    const solo = !orch.has(k)
    const slot = solo ? null : slotOf(auto, k)
    return {
      key: k,
      title: t?.title ?? '(deleted)',
      status,
      branch: t?.branch ?? '',
      // Which orchestrator it belongs to (1-based); null = it runs as its own agent.
      orchestrator: slot === null ? null : slot + 1,
      // 'human' = HITL, or paused by hand: not yours to claim or wait on; the
      // run waits on a HITL one only while AFK work is blocked by it, and on a
      // paused one until it is unpaused.
      // 'solo' = the loop runs it as its own agent beside you.
      // 'other' = another orchestrator's — not yours either. 'held' = a fix
      // that shares a file with an earlier one that hasn't merged: it goes out
      // in the next fix round, never this one — or a run plan's ticket whose
      // finished blocker has a PR still to land. Don't claim it or wait on it.
      // (One whose blocker the step took in is 'waiting': that PR lands inside the step, and the claim is refused with wait until it has.)
      state: done
        ? 'finished'
        : solo
          ? 'solo'
          : mine !== undefined && slot !== mine
            ? 'other'
            : auto.dispatched[k]
              ? 'in-flight'
              : t && heldFromAgents(project.mode, t)
                ? 'human'
                : holds.has(k) || (unlandedInStep(auto, world, k).length && !waitsForStepLanding(auto, world, k))
                  ? 'held'
                  : 'waiting',
    }
  })
  const own = mine === undefined ? tickets : tickets.filter((t) => t.orchestrator === mine + 1)
  return {
    project: project.key,
    phase: auto.phase,
    loop: auto.loop,
    budget: effectiveOrchestration(auto).budget,
    // The Agent-tool alias and effort the orchestrator launches its subagents
    // with — its own group's on a plan step; the step's for an unscoped read.
    subagentModel: mine === undefined ? effectiveOrchestration(auto).model : slotRunner(auto, mine).model,
    subagentEffort: mine === undefined ? effectiveOrchestration(auto).effort : slotRunner(auto, mine).effort,
    // The slice report every session of this step reads first (DOC-n), if there is one.
    sliceDoc: auto.lastSliceDoc || null,
    orchestrator: mine === undefined ? null : mine + 1,
    orchestrators: count,
    repo: resolveRepoDir(project.repo),
    integrationBranch: project.integrationBranch,
    inFlight: own.filter((t) => t.state === 'in-flight').map((t) => t.key),
    tickets,
  }
}

// ── Run plans (the Run setup tab) ───────────────────────────────────────────

/**
 * Every ticket a plan's blockers can name: the project's, plus whatever
 * outside it they wait on (those can't be placed in the plan, so an open one
 * is a problem).
 */
export function planTickets(store: Store, project: Project): PlanTicket[] {
  const mine = store.tickets.filter((t) => t.projectId === project.id)
  const byId = new Map(store.tickets.map((t) => [t.id, t]))
  const inProject = new Set(mine.map((t) => t.id))
  const outside = [...new Set(mine.flatMap((t) => t.blockedBy))].filter((id) => !inProject.has(id))
  return [...mine, ...outside.map((id) => byId.get(id)).filter((t): t is Ticket => !!t)].map((t) => ({
    key: t.key,
    status: t.status,
    // A contract's decisions are settled before the run's first step (advanceAutoLoop): they block no step.
    blockedBy: t.blockedBy.flatMap((id) => { const b = byId.get(id); return b && !isDecisionsTicket(b) ? [b.key] : [] }),
  }))
}

/**
 * What stops `plan` from running on `project` — [] when nothing does. Steps
 * a running plan has already started are frozen: not re-checked. Tickets from
 * outside the project can't be placed in it. `aside` — continuing a stopped
 * plan — is what that run had set aside: work the continued run holds is no
 * problem as a blocker (heldAtResume). `takenIn` — continuing too — is what
 * its steps had taken in: the engine put those blockers in the step itself,
 * and lands each before the ticket it blocks starts. A plan a person or a
 * planner saves is checked with neither, so the same shape is refused there.
 */
export function runPlanProblems(store: Store, project: Project, plan: RunPlan, frozen = 0, aside?: AsideRecord, takenIn: TakenInRecord = {}): PlanProblem[] {
  const mine = new Set(store.tickets.filter((t) => t.projectId === project.id).map((t) => t.key))
  const problems = planProblems(plan, planTickets(store, project), { frozen, held: aside ? [...heldAtResume(aside, storeWorld(store, project).tickets), ...Object.keys(takenIn)] : [] })
  plan.steps.forEach((s, i) => {
    if (i < frozen) return
    for (const k of s.tickets) {
      if (!mine.has(k) && store.tickets.some((t) => t.key === k)) problems.push({ stepId: s.id, message: `${k} belongs to another project.` })
    }
  })
  return problems
}

/** Why the project's plan can't be edited right now — null when it can. A running plan is locked whole; unlocking it stops the run. */
export function runPlanLock(project: Project): string | null {
  const auto = project.auto
  if (auto?.enabled && auto.plan) return `${project.key}'s plan is running — Unlock & stop in Run setup ends the run, then the plan can change`
  return null
}

/**
 * PUT /api/projects/:id/run-plan — save the Run setup draft. A draft may be
 * half-built (the problems come back for the page to show). While a plan is
 * running it is locked whole (409): the engine walks its own copy, and the
 * only way to change it is to stop the run.
 */
export function saveRunPlan(store: Store, project: Project, plan: RunPlan): { plan: RunPlan; problems: PlanProblem[] } {
  const locked = runPlanLock(project)
  if (locked) throw createError({ statusCode: 409, statusMessage: locked })
  const problems = runPlanProblems(store, project, plan)
  project.runPlan = plan
  project.updatedAt = now()
  return { plan, problems }
}

// ── The jButton's controls (POST /api/projects/:id/auto) ────────────────────

/**
 * Why a project can't go into auto mode — null when it can. Build projects
 * and PR review projects run it: a review project's loop fixes its findings
 * on the local mirror of the PR head, so it needs its pull request first, and
 * waits for a review still out (the reviewers are reading that branch).
 */
export function autoModeBlocker(store: Store, project: Project): string | null {
  const review = project.mode === 'prreview'
  if (project.mode !== 'standard' && !review) return `auto mode drives build and review projects — ${project.key} is a ${projectTypeNoun(project.mode)} project`
  if (!project.repo.trim()) return `${project.key} has no repo — set one on the project first`
  if (review && !project.prReview) return `${project.key} has no pull request yet — pick one on its page first; the loop fixes that PR's findings`
  if (!project.integrationBranch.trim()) return `${project.key} has no integration branch — cut one first; every loop merges into it`
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — only its creator's side can run it in auto mode`
  if (review && prReviewRunState(project.prReview) === 'running') return `${project.key}'s review is still out — wait for its findings; the loop would move the branch under its reviewers`
  return null
}

/**
 * Why a hand dispatch of an AFK ticket is refused (409) — null when it isn't.
 * A project whose run is on (the jButton, or a research run) owns its AFK
 * tickets; HITL tickets stay the human's, so the caller only asks this for a
 * dispatch holding an AFK one. One text for every hand-dispatch door — a
 * card's herdr button (`dispatch`) and One session (`batch`) — so the same
 * refusal reads the same whichever button was pressed.
 */
export function handDispatchRefusal(project: Project | null | undefined, kind: 'dispatch' | 'batch'): string | null {
  if (!project?.auto?.enabled) return null
  // A queue run that doesn't own the AFK tickets (a Figure-out queue runs only its Figure-outs) leaves them the human's to dispatch.
  const queue = queuePolicy(project.auto)
  if (queue) return queue.ownsAfk ? `a ${queue.name} is on for this project — its tickets are the run's to start, and one filed since waits for the next run (Stop the run to ${kind} by hand)` : null
  return `auto mode is driving this project — turn the jButton off to ${kind} AFK tickets by hand`
}

/**
 * The jButton starting on a PR review project: its open in-scope findings
 * filed HITL — from when a review board held only records — become AFK, so
 * the loop takes them (releasedFindingLabels). Out-of-scope findings, paused
 * tickets and anything the human added by hand are left as they are. Returns
 * the keys it changed; the caller saves the store.
 */
export function releaseReviewFindings(store: Store, project: Project): string[] {
  if (project.mode !== 'prreview') return []
  const at = now()
  const released: string[] = []
  for (const t of store.tickets) {
    if (t.projectId !== project.id) continue
    const labels = releasedFindingLabels(t)
    if (labels === t.labels) continue
    t.labels = [...labels]
    t.updatedAt = at
    released.push(t.key)
  }
  return released
}

/** What a plan run has set aside, with what waits for the operator as the board stands now (heldWork). */
function withHeldWork(store: Store, project: Project, auto: AutoLoop): AsideRecord {
  return withAside(auto.aside, heldWork(auto, storeWorld(store, project)))
}

export function setAutoMode(
  store: Store,
  project: Project,
  patch: {
    enabled?: boolean
    stopRequested?: boolean
    retry?: boolean
    /** With retry — the phase's review, when its findings are already in (reviewInFor). */
    reviewIn?: string | null
    once?: boolean
    only?: string[]
    orchestration?: AutoOrchestration
    /** With enabled: true — walk this run plan instead of looping. */
    plan?: RunPlan
    /** With plan — pick it up where the last run stopped (resumePlanRun) instead of at step 1. */
    resumeAt?: PlanResumeStart
    /** Run plan: pass the gate in progress. */
    continueGate?: boolean
  },
): AutoLoop {
  const at = now()
  let auto = project.auto ?? newAutoLoop(at)
  if (patch.enabled === true && !auto.enabled) {
    // A fresh start: whatever the last run left behind is history now. A
    // one-loop run carries `once` (and its picks) into the first loop.
    auto = { ...newAutoLoop(at, auto), enabled: true, ended: null, once: patch.once === true, only: patch.only ?? [] }
    // Nothing is dispatched until the run has a slot and it holds the branch (TICK-1308, holdForSlot).
    // A run that shipped let go of the slot it had: this one takes a slot again — or the one set by hand since.
    auto.slotGate = { connect: null, ...(project.auto?.slotByHand ? { by: 'hand' as const } : project.auto?.shipped?.ok ? { released: true } : {}) }
    // A plan run — from the top, or from where the stopped one got to. Either
    // way the resume point is spent: this run leaves its own when it stops.
    if (patch.plan) auto = { ...auto, once: false, only: [], plan: structuredClone(patch.plan), cursor: 0, resume: null }
    if (patch.plan && patch.resumeAt) {
      auto = { ...auto, cursor: patch.resumeAt.cursor, planLog: [...patch.resumeAt.planLog], checkpoints: { ...patch.resumeAt.checkpoints }, lastSliceDoc: patch.resumeAt.lastSliceDoc, ungated: [...(patch.resumeAt.ungated ?? [])], aside: { ...(patch.resumeAt.aside ?? {}) }, takenIn: { ...(patch.resumeAt.takenIn ?? {}) } }
      // The work the plan's check took as held (heldAtResume) is the run's from here, whenever the answer comes.
      auto.aside = withHeldWork(store, project, auto)
    }
    // How this run dispatches — fixed while it runs, remembered for the next.
    if (patch.orchestration) auto.orchestration = coerceOrchestration(patch.orchestration) ?? auto.orchestration
  } else if (patch.enabled === false && auto.enabled) {
    // Off now. Ticket sessions already running in herdr are left alone (their
    // PRs are still worth having); the loop's orchestrators are closed — with
    // no loop to answer to they'd keep a Fable session going for nothing.
    void closeOrchestratorPanes(orchestratorPanes(auto))
    dropRefusedSlot(store, project)
    // What waits for the operator now goes into the resume point: the answer may come while the run is off.
    if (auto.plan) auto = { ...auto, aside: withHeldWork(store, project, auto) }
    auto = { ...newAutoLoop(at, withQueueHistory(withPlanHistory(auto, at), at)), enabled: false, ended: { reason: 'turned-off', at, hitl: hitlLeftOpen(store, project) } }
  }
  if (patch.continueGate && auto.enabled && auto.phase === 'gate') auto = { ...auto, gatePassed: true }
  if (typeof patch.stopRequested === 'boolean' && auto.enabled) auto = { ...auto, stopRequested: patch.stopRequested }
  // Retry on a run held for its slot is Start anyway: the gate is passed by hand (TICK-1308).
  if (patch.retry && auto.enabled && auto.paused?.reason === 'waiting-slot') {
    dropRefusedSlot(store, project)
    auto = { ...auto, slotGate: null, paused: null }
  } else if (patch.retry && auto.enabled) auto = retryStep(auto, { ...storeWorld(store, project), reviewIn: patch.reviewIn })
  project.auto = auto
  project.updatedAt = at
  return auto
}
