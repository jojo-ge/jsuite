// A step takes in the ticket that blocks it, or the run pauses and names it
// (TICK-2058; DOC-415, Decision 6; DOC-419, Decision 3). The engine's pure
// half: what a step takes in, when the taken-in ticket's pull request lands,
// when the step pauses instead, and what the pages and the journal say.
// tests/hitlHoldRun.test.ts drives the same over whole runs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  advancePlan,
  claimVerdict,
  hitlStandstill,
  humanWait,
  landTakenIn,
  newAutoLoop,
  planResumePoint,
  planStep,
  planStepRecord,
  resumePlanRun,
  resumeStep,
  soloQueue,
  strayTickets,
  sweepVerify,
  takeIn,
  ungatedAfter,
  type AutoLoop,
  type AutoWorld,
  type AutoWorldTicket,
} from '../app/utils/autoLoop'
import { outsideBlockers, setAsideOf, waitsForStepLanding } from '../app/utils/asideRules'
import { noticeSnapshot, storeEvents } from '../app/utils/notifications'
import { journalEvents } from '../app/utils/runJournal'
import { newPlanStep, planProblems, type PlanStepKind, type PlanTicket, type RunPlan } from '../app/utils/runPlan'
import { layoutRunPlan } from '../app/utils/runPlanGraph'
import { planRunState, runHolds, runSetupView, setupProblems, stepsTakenIn, takenInKeys, type RunSetupTicketInput } from '../app/utils/runSetupView'
import { takenInView } from '../app/utils/takenIn'

const AT = '2026-12-30T10:00:00.000Z'
const LATER = '2026-12-30T10:05:00.000Z'
const loop = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, ...patch })
const t = (key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket => ({ key, status: 'todo', frontier: !patch.blockers?.length, hitl: false, blockers: [], claimed: false, ...patch })
const done = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { status: 'done', frontier: false, ...patch })
const world = (tickets: AutoWorldTicket[], patch: Partial<AutoWorld> = {}): AutoWorld => ({ tickets, prs: [], tip: 'sha-tip', base: 'sha-base', review: null, now: Date.parse(AT), ...patch })
const step = (id: string, kind: PlanStepKind, tickets: string[] = []) => newPlanStep({ steps: [] }, kind, { id, tickets })
const pr = (key: string, ticketKey: string, status: 'open' | 'merged' = 'open') => ({ key, ticketKey, status })

// The run that stood for 3.8 hours (DOC-393): TICK-1084 (T-84) is the step's
// ticket; TICK-1097 (T-97) blocks it and is in no step.
const plan: RunPlan = { steps: [step('s1', 'implement', ['T-84']), step('s2', 'merge')] }
const inStep = (patch: Partial<AutoLoop> = {}) => loop({ plan, phase: 'implementing', tickets: ['T-84'], checkpoints: { start: 'sha-0' }, ...patch })
const blocked = t('T-84', { blockers: ['T-97'], blockedBy: ['T-97'] })
const took = (patch: Partial<AutoLoop> = {}) => inStep({ tickets: ['T-84', 'T-97'], takenIn: { 'T-97': ['T-84'] }, ...patch })

describe('a step takes in the open AFK ticket of the project that blocks it', () => {
  it('adds the ticket to the step and dispatches it', () => {
    const tickets = [blocked, t('T-97')]
    expect(planStep(inStep(), world(tickets))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-84'] } })
    const next = takeIn(inStep(), { 'T-97': ['T-84'] })
    expect(next).toMatchObject({ tickets: ['T-84', 'T-97'], takenIn: { 'T-97': ['T-84'] } })
    expect(planStep(next, world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-97'] })
    // It runs as its own agent, never an orchestrator's.
    expect(claimVerdict(next, world(tickets), 'T-97')).toMatchObject({ ok: false })
  })

  it('takes a ticket in while the rest of the step still works, and one already in progress too', () => {
    const three: RunPlan = { steps: [step('s1', 'implement', ['T-80', 'T-84']), step('s2', 'merge')] }
    const state = loop({ plan: three, phase: 'implementing', tickets: ['T-80', 'T-84'], dispatched: { 'T-80': AT }, checkpoints: { start: 'sha-0' } })
    const working = t('T-80', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(state, world([working, blocked, t('T-97')]))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-84'] } })
    // Launched by hand, or left by an earlier run: taken in all the same — the step waits for it, and lands its pull request.
    const byHand = t('T-97', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(inStep(), world([blocked, byHand]))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-84'] } })
    expect(planStep(took(), world([blocked, byHand])).kind).toBe('wait')
  })

  it('takes a whole chain in, and names the step\'s own ticket for each', () => {
    const chain = [t('T-84', { blockers: ['T-97', 'T-96'], blockedBy: ['T-97'] }), t('T-97', { blockers: ['T-96'], blockedBy: ['T-96'] }), t('T-96')]
    expect(planStep(inStep(), world(chain))).toEqual({ kind: 'takeIn', tickets: { 'T-96': ['T-84'], 'T-97': ['T-84'] } })
    // A blocker filed later in front of a ticket that was itself taken in serves the same ticket of the step.
    const later = [blocked, t('T-97', { blockers: ['T-95'], blockedBy: ['T-95'] }), t('T-95')]
    expect(outsideBlockers(took(), world(later), ['T-84', 'T-97']).take).toEqual({ 'T-95': ['T-84'] })
  })

  it('takes nothing in when the chain ends in a HITL ticket of the project: the step sets its ticket aside', () => {
    const H = t('T-8', { hitl: true })
    const chain = [t('T-84', { blockers: ['T-97', 'T-8'], blockedBy: ['T-97'] }), t('T-97', { blockers: ['T-8'], blockedBy: ['T-8'] }), H]
    expect(outsideBlockers(inStep(), world(chain), ['T-84'])).toEqual({ take: {}, held: [] })
    expect(planStep(inStep(), world(chain))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip', aside: { 'T-84': ['T-8'] } })
  })

  it('never takes one in for a ticket that is paused, in work, or free', () => {
    const X = t('T-97')
    const none = (own: AutoWorldTicket, state = inStep()) => expect(outsideBlockers(state, world([own, X]), ['T-84']).take).toEqual({})
    none(t('T-84', { hitl: true, paused: true, blockers: ['T-97'] }))
    none(t('T-84', { status: 'in_progress', blockers: ['T-97'] }))
    none(blocked, inStep({ dispatched: { 'T-84': AT } }))
    none(t('T-84'))
    // …nor one of the step's own tickets, which the step runs anyway.
    expect(outsideBlockers(took(), world([blocked, X]), ['T-84', 'T-97']).take).toEqual({})
  })

  it('runs beside two orchestrators too, where the step has no own-agent session otherwise', () => {
    const one = ['T-1', 'T-2', 'T-3', 'T-84']
    const two = ['T-5', 'T-6', 'T-7', 'T-8']
    const grouped: RunPlan = { steps: [{ ...step('s1', 'implement', [...one, ...two]), groups: [one, two] }, step('s2', 'merge')] }
    const state = loop({ plan: grouped, phase: 'implementing', tickets: [...one, ...two, 'T-97'], takenIn: { 'T-97': ['T-84'] }, checkpoints: { start: 'sha-0' } })
    const tickets = [...[...one, ...two].filter((k) => k !== 'T-84').map((k) => done(k)), blocked, t('T-97')]
    expect(soloQueue(state, world(tickets), ['T-97'])).toEqual({ ready: ['T-97'], queued: [] })
    expect(planStep(state, world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-97'] })
    // One at a time: a second taken-in ticket waits for that session.
    const second = loop({ ...state, tickets: [...state.tickets, 'T-96'], takenIn: { 'T-96': ['T-84'], 'T-97': ['T-84'] }, dispatched: { 'T-97': AT } })
    const working = t('T-97', { status: 'in_progress', frontier: false, claimed: true })
    expect(soloQueue(second, world([...tickets.slice(0, -1), working, t('T-96')]), ['T-97', 'T-96'])).toEqual({ ready: [], queued: ['T-96'] })
    // A step that took nothing in has none, as before.
    expect(soloQueue(loop({ ...state, takenIn: {} }), world(tickets), ['T-97'])).toEqual({ ready: [], queued: ['T-97'] })
  })

  it('takes a finished blocker\'s open pull request with it: the step lands that before the taken-in ticket starts', () => {
    // T-97 waits for T-60's code: T-60 is done, its pull request open, and no step holds it.
    const tickets = [blocked, t('T-97', { blockedBy: ['T-60'] }), done('T-60')]
    const prs = [pr('PR-60', 'T-60')]
    expect(planStep(inStep(), world(tickets, { prs }))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-84'] } })
    // Taken in, it is neither dispatched nor set aside: its branch would lack that code, and the step lands it.
    expect(setAsideOf(took(), world(tickets, { prs }), ['T-84', 'T-97'])).toEqual({})
    expect(planStep(took(), world(tickets, { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-60'] })
    expect(planStep(took(), world(tickets, { prs: [pr('PR-60', 'T-60', 'merged')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-97'] })
  })

  it('is never a stray: the run holds it already', () => {
    const DURING = '2026-12-30T10:00:01.000Z'
    const filed = [done('T-84'), t('T-97', { createdAt: DURING })]
    const between = (patch: Partial<AutoLoop>) => loop({ plan, cursor: 1, checkpoints: { start: 'sha-0' }, runStartedAt: AT, ...patch })
    expect(strayTickets(between({}), world(filed))).toEqual(['T-97'])
    expect(strayTickets(between({ takenIn: { 'T-97': ['T-84'] } }), world(filed))).toEqual([])
  })
})

describe('the blocker\'s code lands first', () => {
  const prs = [pr('PR-97', 'T-97')]
  const finished = [t('T-84', { blockedBy: ['T-97'] }), done('T-97')]

  it('merges the taken-in ticket\'s pull request and does not dispatch the blocked ticket', () => {
    expect(planStep(took({ dispatched: { 'T-97': AT } }), world(finished, { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
    const merging = landTakenIn(took({ dispatched: { 'T-97': AT } }), ['PR-97'], LATER)
    // The step's tickets and sessions stay as they were.
    expect(merging).toMatchObject({ phase: 'merging', landing: true, prs: ['PR-97'], tickets: ['T-84', 'T-97'], dispatched: { 'T-97': AT }, cursor: 0 })
    expect(planStep(merging, world(finished, { prs }))).toEqual({ kind: 'dispatchMerge', prs: ['PR-97'] })
  })

  it('goes back into the same step once it has merged, and then dispatches the blocked ticket', () => {
    const swept = { ...landTakenIn(took({ dispatched: { 'T-97': AT } }), ['PR-97'], LATER), mergeDispatchedAt: LATER, mergeReportedAt: LATER, mergeReport: { unmerged: [], verify: null } }
    const merged = [t('T-84', { blockedBy: ['T-97'] }), t('T-97', { status: 'merged', frontier: false })]
    expect(planStep(swept, world(merged, { prs: [pr('PR-97', 'T-97', 'merged')] }))).toEqual({ kind: 'resumeStep' })
    const back = resumeStep(swept, LATER)
    expect(back).toMatchObject({ phase: 'implementing', landing: false, prs: [], mergeDispatchedAt: '', tickets: ['T-84', 'T-97'], cursor: 0, planLog: [] })
    expect(planStep(back, world(merged, { prs: [pr('PR-97', 'T-97', 'merged')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-84'] })
  })

  it('waits for the rest of the step before it merges: no session is left unwatched under a sweep', () => {
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-80', 'T-84']), step('s2', 'merge')] }
    const state = loop({ plan: two, phase: 'implementing', tickets: ['T-80', 'T-84', 'T-97'], takenIn: { 'T-97': ['T-84'] }, dispatched: { 'T-80': AT, 'T-97': AT }, checkpoints: { start: 'sha-0' } })
    const working = t('T-80', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(state, world([working, ...finished], { prs }))).toMatchObject({ kind: 'wait', note: expect.stringContaining('T-84 waits for the pull request of T-97 to land — the run lands it once nothing else of the step is in work') })
    expect(planStep(state, world([done('T-80'), ...finished], { prs: [...prs, pr('PR-80', 'T-80')] }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
  })

  it('frees the blocked ticket at once when the taken-in ticket finished with no pull request', () => {
    expect(planStep(took({ dispatched: { 'T-97': AT } }), world(finished))).toEqual({ kind: 'dispatchTickets', keys: ['T-84'] })
  })

  it('does not set the blocked ticket aside while it waits for that merge', () => {
    expect(setAsideOf(took(), world(finished, { prs }), ['T-84', 'T-97'])).toEqual({})
    // Without the take-in, a finished blocker's open pull request still sets it aside (TICK-2141): nothing lands that one inside a step.
    expect(setAsideOf(inStep(), world(finished, { prs }), ['T-84'])).toEqual({ 'T-84': ['T-97'] })
  })

  it('lands each pull request of a chain before the next ticket of it starts', () => {
    const state = inStep({ tickets: ['T-84', 'T-96', 'T-97'], takenIn: { 'T-96': ['T-84'], 'T-97': ['T-84'] } })
    const first = [t('T-84', { blockers: ['T-97'], blockedBy: ['T-97'] }), t('T-97', { blockedBy: ['T-96'] }), done('T-96')]
    // T-96 is done, its pull request open: T-97 does not start before it has landed.
    expect(planStep(state, world(first, { prs: [pr('PR-96', 'T-96')] }))).toEqual({ kind: 'landTakenIn', prs: ['PR-96'] })
    expect(planStep(state, world(first, { prs: [pr('PR-96', 'T-96', 'merged')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-97'] })
    const second = [t('T-84', { blockedBy: ['T-97'] }), done('T-97', { blockedBy: ['T-96'] }), t('T-96', { status: 'merged', frontier: false })]
    expect(planStep(state, world(second, { prs: [pr('PR-96', 'T-96', 'merged'), pr('PR-97', 'T-97')] }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
  })

  it('runs that merge at the light level, and the next full sweep is told its pull requests', () => {
    const merging = landTakenIn(took(), ['PR-97'], LATER)
    expect(sweepVerify(merging, { tickets: [] })).toBe('light')
    // It is the landing that makes it light: any other sweep from here would run the full gate.
    expect(sweepVerify({ ...merging, landing: false }, { tickets: [] })).toBe('full')
    // A stop asked for does not make it full: the step goes on after it, and the run's end runs the gate its PRs are owed.
    expect(sweepVerify({ ...merging, stopRequested: true }, { tickets: [] })).toBe('light')
    expect(sweepVerify({ ...merging, stopRequested: true, landing: false }, { tickets: [] })).toBe('full')
    const ungated = ungatedAfter(merging, 'light', { unmerged: [], verify: { status: 'green', summary: '', tickets: [], scope: 'light', failed: [], flakes: 0 } })
    expect(ungated).toEqual(['PR-97'])
    // The full sweep reads them from the run, and clears them once it has run.
    expect(ungatedAfter({ ungated, prs: ['PR-84'] }, 'full', { unmerged: [], verify: { status: 'green', summary: '', tickets: [], scope: 'full', failed: [], flakes: 0 } })).toEqual([])
  })

  it('a red tip follows the path it has today, and the step goes on after its fixes', () => {
    const red = { unmerged: [], verify: { status: 'red' as const, summary: 'cart spec', tickets: ['T-99'], scope: 'light' as const, failed: [], flakes: 0 } }
    const swept = { ...landTakenIn(took(), ['PR-97'], LATER), mergeDispatchedAt: LATER, mergeReportedAt: LATER, mergeReport: red }
    const tickets = [t('T-84', { blockedBy: ['T-97'] }), t('T-97', { status: 'merged', frontier: false }), t('T-99')]
    const merged = { prs: [pr('PR-97', 'T-97', 'merged')] }
    expect(planStep(swept, world(tickets, merged))).toEqual({ kind: 'enterFix', tickets: ['T-99'], tip: true })
    // The fix round's own merge comes back into the step too, not on to the next one.
    const fixed = { ...swept, phase: 'merging-fixes' as const, fixTickets: ['T-99'], prs: ['PR-99'], mergeReport: { unmerged: [], verify: null } }
    const after = [t('T-84', { blockedBy: ['T-97'] }), t('T-97', { status: 'merged', frontier: false }), t('T-99', { status: 'merged', frontier: false })]
    expect(planStep(fixed, world(after, { prs: [pr('PR-97', 'T-97', 'merged'), pr('PR-99', 'T-99', 'merged')] }))).toEqual({ kind: 'resumeStep' })
  })

  it('a stop asked meanwhile changes nothing: the step still goes on, and the run\'s end runs the gate', () => {
    const swept = { ...landTakenIn(took({ stopRequested: true, ungated: ['PR-97'] }), ['PR-97'], LATER), mergeDispatchedAt: LATER, mergeReportedAt: LATER, mergeReport: { unmerged: [], verify: null } }
    const merged = [t('T-84', { blockedBy: ['T-97'] }), t('T-97', { status: 'merged', frontier: false })]
    expect(planStep(swept, world(merged, { prs: [pr('PR-97', 'T-97', 'merged')] }))).toEqual({ kind: 'resumeStep' })
  })

  it('does not merge under an orchestrator that still has a ticket to claim, and closes the idle ones for the sweep', () => {
    const own = ['T-84', 'T-85', 'T-86', 'T-87']
    const grouped: RunPlan = { steps: [{ ...step('s1', 'implement', own), groups: [own] }, step('s2', 'merge')] }
    const out = [{ tickets: own, dispatchedAt: AT, agent: 'a-1', paneId: 'p-1', runs: 1, watch: { stoppedSince: '', nudgedAt: '', nudges: 0 } }] as unknown as AutoLoop['orchestrators']
    const state = loop({ plan: grouped, phase: 'implementing', tickets: [...own, 'T-97'], takenIn: { 'T-97': ['T-84'] }, dispatched: { 'T-97': AT }, orchestrators: out, checkpoints: { start: 'sha-0' } })
    const prs = [pr('PR-97', 'T-97')]
    // T-87 is free and nobody has claimed it yet: the orchestrator may at any moment.
    const free = [...finished, done('T-85'), done('T-86'), t('T-87')]
    expect(planStep(state, world(free, { prs, orchestrators: { 0: 'working' } })).kind).not.toBe('landTakenIn')
    // Everything but the blocked ticket is finished: the sweep goes out, and the orchestrator's slot is dropped with it.
    const idle = [...finished, done('T-85'), done('T-86'), done('T-87')]
    expect(planStep(state, world(idle, { prs, orchestrators: { 0: 'stopped' } }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
    const merging = landTakenIn(state, ['PR-97'], LATER)
    expect(merging.orchestrators).toEqual([])
    // A claim that still arrives is told to come back, not that the ticket is gone.
    expect(claimVerdict(merging, world(idle, { prs }), 'T-84', 0)).toMatchObject({ ok: false, status: 409, wait: true, message: expect.stringContaining('landing a pull request inside this step') })
    // Back in the step, a fresh orchestrator starts for the ticket the merge freed.
    const merged = [t('T-84', { blockedBy: ['T-97'] }), t('T-97', { status: 'merged', frontier: false }), done('T-85'), done('T-86'), done('T-87')]
    expect(planStep(resumeStep(merging, LATER), world(merged, { prs: [pr('PR-97', 'T-97', 'merged')] }))).toMatchObject({ kind: 'dispatchOrchestrators', shares: [['T-84']] })
  })

  it('tells an orchestrator to claim the blocked ticket once the pull request has landed', () => {
    const own = ['T-84', 'T-85', 'T-86', 'T-87']
    const grouped: RunPlan = { steps: [{ ...step('s1', 'implement', own), groups: [own] }, step('s2', 'merge')] }
    const state = loop({ plan: grouped, phase: 'implementing', tickets: [...own, 'T-97'], takenIn: { 'T-97': ['T-84'] }, checkpoints: { start: 'sha-0' } })
    const rest = own.slice(1).map((k) => t(k))
    const verdict = claimVerdict(state, world([...finished, ...rest], { prs: [pr('PR-97', 'T-97')] }), 'T-84', 0)
    expect(verdict).toMatchObject({ ok: false, wait: true, message: expect.stringContaining('the run lands it within this step') })
    // Its queue lists the ticket as waiting, not held for a later step (orchestratorQueue reads the same).
    const w = world([...finished, ...rest], { prs: [pr('PR-97', 'T-97')] })
    expect(waitsForStepLanding(state, w, 'T-84')).toBe(true)
    // A finished blocker no step took in is the next merge step's to land: held, and the claim is refused for good.
    const plain = { ...state, tickets: own, takenIn: {} }
    expect(waitsForStepLanding(plain, w, 'T-84')).toBe(false)
    expect(claimVerdict(plain, w, 'T-84', 0)).toMatchObject({ ok: false, status: 409, wait: false, message: expect.stringContaining('the pull request of T-97 to land, which does not happen within this step') })
  })

  it('names only the pull requests the step does not land, when it lands one of the two the ticket waits for (TICK-2163)', () => {
    const own = ['T-84', 'T-85', 'T-86', 'T-87']
    const grouped: RunPlan = { steps: [{ ...step('s1', 'implement', own), groups: [own] }, step('s2', 'merge')] }
    const state = loop({ plan: grouped, phase: 'implementing', tickets: [...own, 'T-97'], takenIn: { 'T-97': ['T-84'] }, checkpoints: { start: 'sha-0' } })
    // T-97 was taken in; T-98 finished outside the step, and its PR is a later merge's.
    const tickets = [t('T-84', { blockedBy: ['T-97', 'T-98'] }), done('T-97'), done('T-98'), ...own.slice(1).map((k) => t(k))]
    const verdict = claimVerdict(state, world(tickets, { prs: [pr('PR-97', 'T-97'), pr('PR-98', 'T-98')] }), 'T-84', 0)
    expect(verdict).toMatchObject({ ok: false, status: 409, wait: false, message: expect.stringContaining('the pull request of T-98 to land, which does not happen within this step') })
    expect(verdict).not.toMatchObject({ message: expect.stringContaining('T-97') })
  })
})

describe('a HITL ticket of the step behind an AFK ticket outside it (TICK-2150)', () => {
  // T-8 is the step's only ticket, and the operator's. T-97 blocks it and is in no step.
  const own: RunPlan = { steps: [step('s1', 'implement', ['T-8']), step('s2', 'merge')] }
  const H = (patch: Partial<AutoWorldTicket> = {}) => t('T-8', { hitl: true, ...patch })
  const waits = H({ blockers: ['T-97'], blockedBy: ['T-97'] })
  const between = (patch: Partial<AutoLoop> = {}) => loop({ plan: own, checkpoints: { start: 'sha-0' }, ...patch })
  const within = (patch: Partial<AutoLoop> = {}) => between({ phase: 'implementing', tickets: ['T-8'], ...patch })
  const tookFor = (patch: Partial<AutoLoop> = {}) => within({ tickets: ['T-8', 'T-97'], takenIn: { 'T-97': ['T-8'] }, ...patch })
  const prs = [pr('PR-97', 'T-97')]
  const passed = { kind: 'skipPlanStep', reason: 'no AFK ticket waits behind T-8 (HITL) — left open for you' }

  it('enters the step for it, takes the ticket in, runs it, and lands its pull request inside the step', () => {
    expect(planStep(between(), world([waits, t('T-97')]))).toMatchObject({ kind: 'enterPlanStep', phase: 'implementing', tickets: ['T-8'] })
    expect(planStep(within(), world([waits, t('T-97')]))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-8'] } })
    expect(planStep(tookFor(), world([waits, t('T-97')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-97'] })
    const out = { dispatched: { 'T-97': AT } }
    expect(planStep(tookFor(out), world([H({ blockedBy: ['T-97'] }), done('T-97')], { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
    // Landed: the step ends with that merge — it neither waits for the HITL ticket nor goes back to look for a pull request.
    const landed = world([H({ blockedBy: ['T-97'] }), done('T-97', { status: 'merged' })], { prs: [pr('PR-97', 'T-97', 'merged')] })
    const swept = { ...landTakenIn(tookFor(out), ['PR-97'], AT), mergeDispatchedAt: AT, mergeReportedAt: LATER }
    expect(planStep(swept, landed)).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip' })
    expect(advancePlan(swept, LATER, 'sha-tip')).toMatchObject({ phase: 'idle', cursor: 1, landing: false, planLog: [{ stepId: 's1', tickets: ['T-8', 'T-97'], takenIn: ['T-97'], prs: [] }] })
  })

  it('lands that pull request also when the human finished the HITL ticket meanwhile', () => {
    const finished = [done('T-8', { hitl: true, blockedBy: ['T-97'] }), done('T-97')]
    expect(planStep(tookFor({ dispatched: { 'T-97': AT } }), world(finished, { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
  })

  it('takes a chain whole, and one already in progress', () => {
    const chain = [H({ blockers: ['T-97', 'T-96'], blockedBy: ['T-97'] }), t('T-97', { blockers: ['T-96'], blockedBy: ['T-96'] }), t('T-96')]
    expect(planStep(within(), world(chain))).toEqual({ kind: 'takeIn', tickets: { 'T-96': ['T-8'], 'T-97': ['T-8'] } })
    expect(planStep(within(), world([waits, t('T-97', { status: 'in_progress', frontier: false, claimed: true })]))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-8'] } })
  })

  it('takes in what the run can finish, whatever else the HITL ticket waits behind', () => {
    const beside = (other: AutoWorldTicket[], key: string) => outsideBlockers(within(), world([H({ blockers: ['T-97', key] }), t('T-97'), ...other]), ['T-8'])
    expect(beside([t('T-50', { hitl: true, paused: true })], 'T-50')).toEqual({ take: { 'T-97': ['T-8'] }, held: [] })
    expect(beside([], 'X-5')).toEqual({ take: { 'T-97': ['T-8'] }, held: [] })
    expect(beside([t('T-7', { hitl: true })], 'T-7')).toEqual({ take: { 'T-97': ['T-8'] }, held: [] })
  })

  it.each([
    ['paused by hand', [t('T-97', { hitl: true, paused: true })], ['T-97']],
    ['in another project', [], ['X-5']],
    ['behind another project\'s ticket itself', [t('T-97', { blockers: ['X-5'] })], ['T-97', 'X-5']],
    ['claimed by somebody who has not started it', [t('T-97', { claimed: true, frontier: false })], ['T-97']],
  ])('a blocker %s: nothing is taken in, the run does not pause, and the step is passed', (_why, others, blockers) => {
    const tickets = [H({ blockers }), ...others]
    expect(outsideBlockers(within(), world(tickets), ['T-8'])).toEqual({ take: {}, held: [] })
    expect(planStep(between(), world(tickets))).toMatchObject(passed)
    // …also in a step that had other work to do.
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-1']), step('s2', 'merge')] }
    const state = loop({ plan: two, phase: 'implementing', tickets: ['T-8', 'T-1'], dispatched: { 'T-1': AT }, checkpoints: { start: 'sha-0' } })
    expect(planStep(state, world([...tickets, done('T-1')], { prs: [pr('PR-1', 'T-1')] }))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip' })
  })

  it('with AFK work behind the HITL ticket: takes the blocker in first, then sets both aside', () => {
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-9']), step('s2', 'merge')] }
    const A = (blockers: string[]) => t('T-9', { blockers, blockedBy: ['T-8'] })
    const before = [waits, A(['T-8', 'T-97']), t('T-97')]
    // (Between steps T-8 is on record as the run's first: heldWork.)
    expect(planStep(loop({ plan: two, checkpoints: { start: 'sha-0' }, aside: { 'T-8': [] } }), world(before))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-8', 'T-9'] })
    const state = loop({ plan: two, phase: 'implementing', tickets: ['T-8', 'T-9'], checkpoints: { start: 'sha-0' } })
    expect(planStep(state, world(before))).toEqual({ kind: 'takeIn', tickets: { 'T-97': ['T-8'] } })
    // While it runs, nobody is asked for a ticket that can't be answered yet.
    const running = loop({ ...state, tickets: ['T-8', 'T-9', 'T-97'], takenIn: { 'T-97': ['T-8'] }, dispatched: { 'T-97': AT } })
    const working = [waits, A(['T-8', 'T-97']), t('T-97', { status: 'in_progress', frontier: false, claimed: true })]
    const step1 = planStep(running, world(working))
    expect(step1.kind).toBe('wait')
    expect((step1 as { note?: string }).note).not.toContain('waiting on you')
    expect(humanWait(running, working)).toBeNull()
    expect(hitlStandstill(running, working)).toEqual([])
    // Landed: both wait for the operator, after the last step.
    const landed = [H({ blockedBy: ['T-97'] }), A(['T-8']), done('T-97', { status: 'merged' })]
    const swept = { ...landTakenIn(running, ['PR-97'], AT), mergeDispatchedAt: AT, mergeReportedAt: LATER }
    expect(planStep(swept, world(landed, { prs: [pr('PR-97', 'T-97', 'merged')] }))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip', aside: { 'T-8': [], 'T-9': ['T-8'] } })
  })

  describe('and AFK work behind the HITL ticket', () => {
    const three: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-9', 'T-5']), step('s2', 'merge')] }
    const state = (patch: Partial<AutoLoop> = {}) => loop({ plan: three, phase: 'implementing', tickets: ['T-8', 'T-9', 'T-5', 'T-97'], takenIn: { 'T-97': ['T-8'] }, checkpoints: { start: 'sha-0' }, ...patch })
    const A = (...blockers: string[]) => t('T-9', { blockers, blockedBy: ['T-8'] })

    it('does not ask for the HITL ticket while the taken-in ticket\'s pull request is still to land', () => {
      const sibling = t('T-5', { status: 'in_progress', frontier: false, claimed: true })
      const tickets = [H({ blockedBy: ['T-97'] }), A('T-8'), sibling, done('T-97')]
      const run = state({ dispatched: { 'T-5': AT, 'T-97': AT } })
      const wait = planStep(run, world(tickets, { prs })) as { kind: string; note?: string }
      expect(wait.kind).toBe('wait')
      expect(wait.note).not.toContain('waiting on you')
      expect(humanWait(run, tickets)).toBeNull()
      // Merged: it can be answered.
      expect(humanWait(run, [...tickets.slice(0, 3), done('T-97', { status: 'merged' })])).toEqual({ tickets: ['T-8'], only: false })
    })

    it('does not say the run stands still on it when the taken-in ticket finished with no pull request', () => {
      const tickets = [H({ blockedBy: ['T-97'] }), A('T-8'), done('T-5'), done('T-97')]
      expect(hitlStandstill(state({ dispatched: { 'T-97': AT } }), tickets)).toEqual([])
      expect(planStep(state({ dispatched: { 'T-97': AT }, prChecks: 2 }), world(tickets))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip', aside: { 'T-8': [], 'T-9': ['T-8'] } })
    })

    it('says it waits on you, and does not pause, once the taken-in ticket gains a blocker the run can\'t clear', () => {
      const tickets = [H({ blockers: ['T-97', 'X-5'] }), A('T-8', 'T-97', 'X-5'), done('T-5'), t('T-97', { blockers: ['X-5'] })]
      expect(planStep(state(), world(tickets))).toMatchObject({ kind: 'wait', note: expect.stringContaining('waiting on you for T-8 (HITL)') })
      expect(humanWait(state(), tickets)).toMatchObject({ tickets: ['T-8'] })
      expect(hitlStandstill(state(), tickets)).toEqual(['T-8'])
    })
  })

  it.each([
    ['another project\'s ticket in front of it', t('T-97', { blockers: ['X-5'] })],
    ['paused by hand', t('T-97', { hitl: true, paused: true })],
    ['claimed by somebody', t('T-97', { claimed: true, frontier: false })],
  ])('lets a ticket it took in go: %s', (_why, now) => {
    const swept = { prChecks: 2 }
    expect(planStep(tookFor(swept), world([H({ blockers: ['T-97', ...now.blockers] }), now]))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip' })
    // Not one whose session is out: that is waited for.
    expect(planStep(tookFor({ ...swept, dispatched: { 'T-97': AT } }), world([H({ blockers: ['T-97'] }), now])).kind).toBe('wait')
    // …nor one an AFK ticket of the step waits behind as well.
    const both = loop({ ...tookFor(swept), tickets: ['T-8', 'T-84', 'T-97'], takenIn: { 'T-97': ['T-8', 'T-84'] } })
    expect(planStep(both, world([H({ blockers: ['T-97'] }), t('T-84', { blockers: ['T-97', ...now.blockers] }), now])).kind).not.toBe('nextPlanStep')
  })

  it('a continued run lands what the stopped one took in for it', () => {
    const tickets = [H({ blockedBy: ['T-97'] }), done('T-97')]
    const resumed = { takenIn: { 'T-97': ['T-8'] } }
    expect(planStep(between(resumed), world(tickets, { prs }))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-8', 'T-97'] })
    expect(planStep(tookFor(), world(tickets, { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
    // …with its session still out, and with the HITL ticket finished while the run was off, too.
    const working = t('T-97', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(between(resumed), world([waits, working]))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-8', 'T-97'] })
    expect(planStep(between(resumed), world([done('T-8', { hitl: true }), done('T-97')], { prs }))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-97'] })
    // Landed before the stop: nothing is left to enter it for.
    expect(planStep(between(resumed), world([H(), done('T-97', { status: 'merged' })], { prs: [pr('PR-97', 'T-97', 'merged')] }))).toMatchObject(passed)
    // Taken in by no run: that pull request is a merge step's, and the step is passed as before.
    expect(planStep(between(), world(tickets, { prs }))).toMatchObject(passed)
  })
})

describe('the run pauses and names a blocker it cannot start', () => {
  it('pauses with a reason of its own that names the blocker and the ticket it blocks', () => {
    // Paused by hand.
    const paused = [blocked, t('T-97', { hitl: true, paused: true })]
    expect(planStep(inStep(), world(paused))).toEqual({
      kind: 'pause',
      reason: 'blocked-outside',
      detail: 'the step can start nothing: T-84 waits behind T-97, which is paused by hand — Retry step goes on once T-97 is unpaused or finished',
    })
    // Another project's ticket: it is not among the project's tickets.
    const elsewhere = [t('T-84', { blockers: ['X-5'] })]
    expect(planStep(inStep(), world(elsewhere))).toEqual({
      kind: 'pause',
      reason: 'blocked-outside',
      detail: "the step can start nothing: T-84 waits behind X-5, which this run can't start (another project's ticket, or not this side's) — Retry step goes on once X-5 is finished",
    })
    // …also through an AFK ticket of the project: nothing is taken in for a chain the run can't finish.
    const through = [t('T-84', { blockers: ['T-97', 'X-5'], blockedBy: ['T-97'] }), t('T-97', { blockers: ['X-5'] })]
    expect(planStep(inStep(), world(through))).toMatchObject({ kind: 'pause', reason: 'blocked-outside', detail: expect.stringContaining('T-84 waits behind X-5') })
    expect(outsideBlockers(inStep(), world(through), ['T-84']).take).toEqual({})
  })

  it('only once nothing of the step can move', () => {
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-80', 'T-84']), step('s2', 'merge')] }
    const state = (patch: Partial<AutoLoop> = {}) => loop({ plan: two, phase: 'implementing', tickets: ['T-80', 'T-84'], checkpoints: { start: 'sha-0' }, ...patch })
    const held = t('T-84', { blockers: ['X-5'] })
    expect(planStep(state(), world([t('T-80'), held]))).toEqual({ kind: 'dispatchTickets', keys: ['T-80'] })
    const working = t('T-80', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(state({ dispatched: { 'T-80': AT } }), world([working, held])).kind).toBe('wait')
    expect(planStep(state({ dispatched: { 'T-80': AT } }), world([done('T-80'), held], { prs: [pr('PR-80', 'T-80')] }))).toMatchObject({ kind: 'pause', reason: 'blocked-outside' })
  })

  it('leaves a paused ticket of the step itself to the step\'s own wait: Unpause frees it, with no Retry', () => {
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-80', 'T-84']), step('s2', 'merge')] }
    const state = loop({ plan: two, phase: 'implementing', tickets: ['T-80', 'T-84'], checkpoints: { start: 'sha-0' } })
    const tickets = [t('T-80', { hitl: true, paused: true }), t('T-84', { blockers: ['T-80'] })]
    expect(outsideBlockers(state, world(tickets), ['T-84'])).toEqual({ take: {}, held: [] })
    expect(planStep(state, world(tickets)).kind).toBe('wait')
    // …and so is a ticket the step took in that was paused afterwards.
    const after = [blocked, t('T-97', { hitl: true, paused: true })]
    expect(planStep(took(), world(after)).kind).toBe('wait')
  })

  it('does not pause while the step waits on you for a HITL ticket of its own: the answer still clears that wait by itself', () => {
    const three: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-2', 'T-84']), step('s2', 'merge')] }
    const state = loop({ plan: three, phase: 'implementing', tickets: ['T-8', 'T-2', 'T-84'], checkpoints: { start: 'sha-0' } })
    const elsewhere = t('T-84', { blockers: ['X-5'] })
    const asked = [t('T-8', { hitl: true }), t('T-2', { blockers: ['T-8'], blockedBy: ['T-8'] }), elsewhere]
    expect(planStep(state, world(asked))).toMatchObject({ kind: 'wait', note: expect.stringContaining('waiting on you for T-8 (HITL)') })
    expect(humanWait(state, asked)).toMatchObject({ tickets: ['T-8'] })
    expect(hitlStandstill(state, asked)).toEqual(['T-8'])
    // Answered: T-2 starts. Only once it is finished can nothing move, and the pause names what is left.
    const answered = [done('T-8', { hitl: true }), t('T-2', { blockedBy: ['T-8'] }), elsewhere]
    expect(planStep(state, world(answered))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
    expect(planStep(loop({ ...state, dispatched: { 'T-2': AT } }), world([done('T-8', { hitl: true }), done('T-2'), elsewhere]))).toMatchObject({ kind: 'pause', reason: 'blocked-outside' })
  })

  it('names each blocker\'s way on: a paused one unpaused or finished, another project\'s finished', () => {
    const two: RunPlan = { steps: [step('s1', 'implement', ['T-84', 'T-85']), step('s2', 'merge')] }
    const state = loop({ plan: two, phase: 'implementing', tickets: ['T-84', 'T-85'], checkpoints: { start: 'sha-0' } })
    const tickets = [blocked, t('T-97', { paused: true, frontier: false }), t('T-85', { blockers: ['X-5'] })]
    expect(planStep(state, world(tickets))).toMatchObject({
      kind: 'pause',
      detail: "the step can start nothing: T-85 waits behind X-5, which this run can't start (another project's ticket, or not this side's); T-84 waits behind T-97, which is paused by hand — Retry step goes on once T-97 is unpaused or finished and X-5 is finished",
    })
  })

  it('goes on with Retry step when the blocker is finished, and pauses again when it is not', () => {
    const pause = planStep(inStep(), world([t('T-84', { blockers: ['X-5'] })]))
    expect(pause.kind).toBe('pause')
    const pausedState = inStep({ paused: { reason: 'blocked-outside', detail: 'x', at: AT } })
    // While the pause stands nothing moves.
    expect(planStep(pausedState, world([t('T-84')])).kind).toBe('wait')
    // Retry step clears it (retryStep): still blocked → the same pause; finished → the ticket goes out.
    expect(planStep(inStep(), world([t('T-84', { blockers: ['X-5'] })]))).toEqual(pause)
    expect(planStep(inStep(), world([t('T-84')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-84'] })
  })

  it('does not pause for a HITL ticket of the project: the ticket is set aside and the plan goes on', () => {
    const tickets = [t('T-84', { blockers: ['T-8'], blockedBy: ['T-8'] }), t('T-8', { hitl: true })]
    expect(planStep(inStep(), world(tickets))).toMatchObject({ kind: 'nextPlanStep', aside: { 'T-84': ['T-8'] } })
  })

  it('starts no orchestrator for a ticket that waits behind one the run cannot start, or one it took in', () => {
    const own = ['T-84', 'T-85', 'T-86', 'T-87']
    const grouped: RunPlan = { steps: [{ ...step('s1', 'implement', own), groups: [own] }, step('s2', 'merge')] }
    const state = (patch: Partial<AutoLoop> = {}) => loop({ plan: grouped, phase: 'implementing', tickets: own, checkpoints: { start: 'sha-0' }, ...patch })
    const all = (blockers: string[]) => own.map((k) => t(k, { blockers }))
    // Every ticket of the group behind another project's ticket: the step pauses, and no session is started for the group.
    expect(planStep(state(), world(all(['X-5'])))).toMatchObject({ kind: 'pause', reason: 'blocked-outside' })
    // …and behind a ticket the step took in: the group's slot is made, with no session yet.
    const taken = state({ tickets: [...own, 'T-97'], takenIn: { 'T-97': own }, dispatched: { 'T-97': AT } })
    const running = t('T-97', { status: 'in_progress', frontier: false, claimed: true })
    expect(planStep(taken, world([...all(['T-97']), running])).kind).toBe('wait')
  })

  it('sends the notice every pause sends, and no new kind', () => {
    const snap = (auto: AutoLoop) => noticeSnapshot([{ id: 'p1', key: 'PROJ-9', title: 'Build', share: null, auto }], [])
    const told = (reason: 'blocked-outside' | 'merge-incomplete') => storeEvents(snap(inStep()), snap(inStep({ paused: { reason, detail: 'T-84 waits behind X-5', at: AT } })))
    expect(told('blocked-outside')).toMatchObject([{ kind: 'paused', reason: 'blocked-outside', detail: 'T-84 waits behind X-5' }])
    expect(told('blocked-outside').map((e) => e.kind)).toEqual(told('merge-incomplete').map((e) => e.kind))
  })
})

describe('Continue plan after a step took a ticket in', () => {
  const tickets: PlanTicket[] = [
    { key: 'T-84', status: 'todo', blockedBy: ['T-97'] },
    { key: 'T-97', status: 'in_progress', blockedBy: [] },
  ]

  it('keeps what the step took in in the resume point, and carries it into the continued run', () => {
    const stopped = took({ dispatched: { 'T-97': AT } })
    const resume = planResumePoint(stopped, LATER)!
    expect(resume).toMatchObject({ cursor: 0, takenIn: { 'T-97': ['T-84'] } })
    expect(resumePlanRun(resume, plan)).toMatchObject({ cursor: 0, takenIn: { 'T-97': ['T-84'] } })
    // A run stored before this had none.
    expect(resumePlanRun({ ...resume, takenIn: undefined }, plan).takenIn).toEqual({})
  })

  it('the plan\'s check does not refuse the step for that blocker — and still refuses the shape in a plan that is saved', () => {
    const refusal = [expect.objectContaining({ message: expect.stringContaining('T-84 is blocked by T-97, which is open and not in the plan') })]
    // Saved by a person or a planner: no run holds the blocker.
    expect(planProblems(plan, tickets)).toEqual(refusal)
    const off = { ...newAutoLoop(LATER), resume: planResumePoint(took(), LATER) }
    const run = planRunState(off, plan)
    expect(run.canResume).toBe(true)
    expect(setupProblems(plan, run, tickets, [])).toEqual([])
    expect(runHolds(off, run, [])).toEqual(['T-97'])
    // The same blocker put into the step by hand is refused as before, taken in or not known to be.
    const byHand: RunPlan = { steps: [step('s1', 'implement', ['T-84', 'T-97']), step('s2', 'merge')] }
    expect(planProblems(byHand, tickets)).toEqual([expect.objectContaining({ message: expect.stringContaining('T-84 is blocked by T-97, which runs in the same step') })])
    // A stopped run that took nothing in is checked as before.
    const plain = { ...newAutoLoop(LATER), resume: planResumePoint(inStep(), LATER) }
    expect(setupProblems(plan, planRunState(plain, plan), tickets, [])).toEqual(refusal)
  })

  it('the continued run lands the taken-in ticket\'s pull request before the blocked ticket starts', () => {
    // Finished while the run was off: the step is entered with its own ticket only.
    const finished = [t('T-84', { blockedBy: ['T-97'] }), done('T-97')]
    const prs = [pr('PR-97', 'T-97')]
    const between = loop({ plan, cursor: 0, checkpoints: { start: 'sha-0' }, takenIn: { 'T-97': ['T-84'] } })
    expect(planStep(between, world(finished, { prs }))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-84'] })
    expect(planStep(inStep({ takenIn: { 'T-97': ['T-84'] } }), world(finished, { prs }))).toEqual({ kind: 'landTakenIn', prs: ['PR-97'] })
    // Not taken in by any run: set aside for after the last step, as before (TICK-2141).
    expect(planStep(loop({ plan, cursor: 0, checkpoints: { start: 'sha-0' } }), world(finished, { prs }))).toMatchObject({ kind: 'skipPlanStep', aside: { 'T-84': ['T-97'] } })
  })
})

describe('the journal and the step\'s record', () => {
  it('has an event for a ticket taken in, with what it blocks and the step', () => {
    const before = inStep()
    const after = takeIn(before, { 'T-97': ['T-84'] })
    const events = journalEvents(before, after, LATER)
    expect(events.filter((e) => e.kind === 'tickets-taken-in')).toMatchObject([{ detail: 'T-97', stepId: 's1', data: { tickets: ['T-97'], blocks: { 'T-97': ['T-84'] } } }])
    // Said once.
    expect(journalEvents(after, { ...after, phaseStartedAt: LATER }, LATER).filter((e) => e.kind === 'tickets-taken-in')).toEqual([])
  })

  it('has an event for the pause, with its own reason', () => {
    const paused = inStep({ paused: { reason: 'blocked-outside', detail: 'the step can start nothing: T-84 waits behind X-5', at: LATER } })
    expect(journalEvents(inStep(), paused, LATER).filter((e) => e.kind === 'paused')).toMatchObject([{ detail: 'the step can start nothing: T-84 waits behind X-5', data: { reason: 'blocked-outside' } }])
  })

  it('names the taken-in tickets on the step\'s record', () => {
    expect(planStepRecord(took(), LATER)).toMatchObject({ stepId: 's1', tickets: ['T-84', 'T-97'], takenIn: ['T-97'] })
    expect(planStepRecord(inStep(), LATER)!.takenIn).toBeUndefined()
    // …and only the ones this step holds.
    expect(planStepRecord(inStep({ takenIn: { 'T-97': ['T-70'] } }), LATER)!.takenIn).toBeUndefined()
    // The journal's step-finished line carries them.
    const ended = { ...took(), cursor: 1, phase: 'idle' as const, tickets: [], planLog: [{ ...planStepRecord(took(), LATER)!, endedAt: LATER }] }
    expect(journalEvents(took(), ended, LATER).find((e) => e.kind === 'step-finished')).toMatchObject({ data: { tickets: ['T-84', 'T-97'], takenIn: ['T-97'] } })
  })
})

describe('the pages show the ticket in the step, marked as taken in', () => {
  const input = (key: string, patch: Partial<RunSetupTicketInput> = {}): RunSetupTicketInput => ({ key, title: key, status: 'todo', hitl: false, pickedUpAt: null, completedAt: null, blockers: [], ...patch })
  const view = (auto: AutoLoop) =>
    runSetupView({ plan, auto, tickets: [input('T-84', { blockers: ['T-97'] }), input('T-97', { status: 'in_progress' })], problems: [], wait: null, runDefault: auto.orchestration, now: Date.parse(LATER) })

  it('the Run setup tab: in the step that took it in, after the step\'s own tickets', () => {
    const s1 = view(took({ dispatched: { 'T-97': AT } })).steps[0]!
    expect(s1.title).toBe('Implement · 1 ticket + 1 taken in')
    expect(s1.tickets.map((x) => ({ key: x.key, takenIn: x.takenIn, blocks: x.blocks, state: x.state, group: x.group, place: x.place }))).toEqual([
      { key: 'T-84', takenIn: false, blocks: [], state: 'queued', group: 0, place: 1 },
      { key: 'T-97', takenIn: true, blocks: ['T-84'], state: 'running', group: 0, place: 2 },
    ])
    // A step that took nothing in is drawn as before.
    expect(view(inStep()).steps[0]!.tickets.map((x) => x.key)).toEqual(['T-84'])
  })

  it('the Run setup tab: on a finished step from its record, and on a stopped run from what Continue plan carries', () => {
    const record = { ...planStepRecord(took(), LATER)!, endedAt: LATER }
    const past = loop({ plan, cursor: 1, phase: 'idle', planLog: [record], checkpoints: { start: 'sha-0' }, takenIn: {} })
    expect(view(past).steps[0]!.tickets.filter((x) => x.takenIn).map((x) => x.key)).toEqual(['T-97'])
    const off = { ...newAutoLoop(LATER), resume: planResumePoint(took(), LATER) }
    expect(view(off).steps[0]!.tickets.filter((x) => x.takenIn).map((x) => x.key)).toEqual(['T-97'])
  })

  it('the Run setup tab: beside two orchestrators the taken-in ticket has its one session (TICK-2149)', () => {
    const groups = [['T-1', 'T-2', 'T-3', 'T-84'], ['T-4', 'T-5', 'T-6', 'T-7']]
    const two: RunPlan = { steps: [{ ...step('s1', 'implement', groups.flat()), groups }, step('s2', 'merge')] }
    const s1 = (auto: AutoLoop) => runSetupView({ plan: two, auto, tickets: groups.flat().map((k) => input(k)), problems: [], wait: null, runDefault: auto.orchestration, now: Date.parse(LATER) }).steps[0]!
    const with97 = s1(loop({ plan: two, phase: 'implementing', tickets: [...groups.flat(), 'T-97'], checkpoints: { start: 'sha-0' }, takenIn: { 'T-97': ['T-84'] } }))
    expect(with97.soloSlots).toBe(1)
    expect(with97.solo.map((x) => [x.key, x.waits])).toEqual([['T-97', false]])
    expect(s1(loop({ plan: two, phase: 'implementing', tickets: groups.flat(), checkpoints: { start: 'sha-0' } })).soloSlots).toBe(0)
  })

  it('the tab\'s graph: a card in the band of the step that took it in — running, past the step, and stopped (TICK-2149)', () => {
    const record = { ...planStepRecord(took(), LATER)!, endedAt: LATER }
    const past = loop({ plan, cursor: 1, phase: 'idle', planLog: [record], checkpoints: { start: 'sha-0' }, takenIn: { 'T-97': ['T-84'] } })
    const off = { ...newAutoLoop(LATER), resume: planResumePoint(took(), LATER) }
    const graphTicket = (key: string, blockedBy: string[] = []) => ({ key, title: key, hitl: false, paused: false, finished: false, blockedBy })
    const info = { 'T-84': graphTicket('T-84', ['T-97']), 'T-97': graphTicket('T-97') }
    for (const auto of [took(), past, off]) {
      const l = layoutRunPlan(plan, info, auto.orchestration, 'full', [], stepsTakenIn(view(auto)))
      expect(l.tickets.map((x) => [x.key, x.step, x.takenIn])).toEqual([['T-84', 0, false], ['T-97', 0, true]])
      expect(l.blockers).toMatchObject([{ from: 'T-97', to: 'T-84', ok: true, side: true }])
    }
    // Nothing taken in, and a run that is off with nothing to continue: the plan alone.
    expect(stepsTakenIn(view(inStep()))).toEqual([[], []])
    expect(stepsTakenIn(view(newAutoLoop(LATER)))).toEqual([[], []])
    // The tab hands the graph that list, and the card wears the mark.
    const read = (name: string) => readFileSync(join(__dirname, '../app/components', name), 'utf8')
    expect(read('RunSetup.vue')).toMatch(/const graphTakenIn = computed\(\(\) => stepsTakenIn\(planView\.value\)\)/)
    expect(read('RunSetup.vue')).toMatch(/<RunPlanGraph[^>]*:taken-in="graphTakenIn"/)
    expect(read('RunPlanGraph.vue')).toMatch(/v-if="t\.takenIn"[^>]*data-testid="run-graph-taken-in"[^>]*>taken in</)
  })

  it('the tab asks for the taken-in tickets beside the plan\'s own, and marks them', () => {
    const record = { ...planStepRecord(took(), LATER)!, endedAt: LATER }
    const past = loop({ plan, cursor: 1, phase: 'idle', planLog: [record], checkpoints: { start: 'sha-0' }, takenIn: { 'T-60': ['T-50'] } })
    expect(takenInKeys(past, planRunState(past, plan))).toEqual(['T-60', 'T-97'])
    const off = { ...newAutoLoop(LATER), resume: planResumePoint(took(), LATER) }
    expect(takenInKeys(off, planRunState(off, plan))).toEqual(['T-97'])
    expect(takenInKeys(null, planRunState(null, plan))).toEqual([])
    // The components draw what the helpers say: the tab its rows and badge, the strip its chip and sentence.
    const read = (name: string) => readFileSync(join(__dirname, '../app/components', name), 'utf8')
    const tab = read('RunSetup.vue')
    expect(tab).toMatch(/const tookIn = computed\(\(\) => takenInKeys\(auto\.value, run\.value\)\)/)
    expect(tab).toMatch(/\.\.\.draft\.value\.steps\.flatMap\(\(s\) => s\.tickets\), \.\.\.tookIn\.value/)
    expect(tab).toMatch(/v-if="t\.takenIn"[^>]*data-testid="run-setup-taken-in-badge"[^>]*>taken in</)
    expect(tab).toMatch(/v-if="t\.takenIn"[^>]*data-testid="run-setup-taken-in"/)
    const strip = read('AutoLoopPanel.vue')
    expect(strip).toMatch(/const takenIn = computed\(\(\) => takenInView\(auto\.value\)\)/)
    expect(strip).toMatch(/v-if="takenInKeys\.has\(t\.key\)"[^>]*data-testid="auto-taken-in-chip"/)
    expect(strip).toMatch(/v-if="takenIn && auto\.phase === 'implementing'"[^>]*data-testid="auto-taken-in"/)
    expect(strip).toMatch(/if \(a\.landing && takenIn\.value\) return/)
  })

  it('the strip: the tickets the step in progress took in, and one sentence', () => {
    expect(takenInView(took())).toEqual({
      tickets: ['T-97'],
      blocks: { 'T-97': ['T-84'] },
      landing: false,
      text: 'Taken into this step: T-97 — not in the plan, but T-84 waits behind it. Its pull request lands inside the step.',
    })
    expect(takenInView(landTakenIn(took(), ['PR-97'], LATER))).toMatchObject({
      landing: true,
      text: 'Taken into this step: T-97. A merge sweep is landing its pull request (a light check) before the step goes on.',
    })
    // Nothing taken in, another step's take-in, a run that is off, a plain loop: nothing to say.
    expect(takenInView(inStep())).toBeNull()
    expect(takenInView(inStep({ takenIn: { 'T-97': ['T-70'] } }))).toBeNull()
    expect(takenInView({ ...took(), enabled: false })).toBeNull()
    expect(takenInView(loop({ phase: 'implementing', tickets: ['T-97'], takenIn: { 'T-97': ['T-84'] } }))).toBeNull()
    expect(takenInView(null)).toBeNull()
  })
})

describe('the docs describe both results in the Run setup row (TICK-2058)', () => {
  const root = join(__dirname, '../../..')
  const row = readFileSync(join(root, 'CLAUDE.md'), 'utf8').split('\n').find((r) => r.includes('| **Run setup** tab |'))
  const section = readFileSync(join(root, '.claude/skills/jsuite/reference/features.md'), 'utf8').split(/^## /m).find((x) => x.includes('**Run setup / run plans**'))

  it.each([
    ['CLAUDE.md, the Run setup row', row],
    ["the jsuite skill's reference, Run setup / run plans", section],
  ])('%s', (_name, text) => {
    const said = text?.replace(/\*\*/g, '').replace(/\s+/g, ' ') ?? ''
    // The first result: the step takes the blocker in, and its pull request lands before the blocked ticket starts.
    expect(said).toMatch(/takes in the ticket that blocks it/i)
    expect(said).toMatch(/outsideBlockers/)
    expect(said).toMatch(/lands inside the step/)
    expect(said).toMatch(/light/)
    // The second: a blocker the run can't start pauses it, by a reason of its own.
    expect(said).toMatch(/blocked-outside/)
    expect(said).toMatch(/paused by hand or another project's/)
    expect(said).toMatch(/Retry step/)
    // A HITL ticket of the step gets the first result, never the second (TICK-2150).
    expect(said).toMatch(/HITL ticket of the step gets the first result only/)
    // And the records.
    expect(said).toMatch(/tickets-taken-in/)
    expect(said).toMatch(/auto\.takenIn/)
  })
})
