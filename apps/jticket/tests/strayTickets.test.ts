// Strays: AFK tickets filed into the project while a run went on, outside
// every list it was working. PROJ-73's retro: a fix session filed TICK-1068
// (afk, unblocked), the fixing phase dispatched only its fix list, and the run
// shipped with TICK-1068 still todo. The run now picks them up as one more
// fixing round — at the end of each fixing round, before a loop or final
// review ends, and before a plan ends — and the journal names them.
import { describe, expect, it } from 'vitest'
import {
  coerceAutoLoop,
  advancePlan,
  finishFinalReview,
  finishLoop,
  gateSwept,
  planHistoryRecord,
  newAutoLoop,
  pickUpStrays,
  planStep,
  strayTickets,
  straysToLand,
  type AutoLoop,
  type AutoWorld,
  type AutoWorldPr,
  type AutoWorldTicket,
} from '../app/utils/autoLoop'
import { journalEvents } from '../app/utils/runJournal'
import { newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

const AT = '2026-11-29T07:28:09.000Z'
const T0 = Date.parse(AT)
const iso = (m: number) => new Date(T0 + m * 60_000).toISOString()

function loop(patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, ...patch }
}
function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, createdAt: iso(-60), ...patch }
}
const done = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { status: 'done', frontier: false, ...patch })
/** Filed while the run went on — a session's follow-up. */
const filed = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { createdAt: iso(110), ...patch })
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets: [], prs: [], tip: 'sha-tip', base: null, review: null, now: T0 + 120 * 60_000, ...patch }
}
function plan(kinds: PlanStepKind[]): RunPlan {
  return { steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? ['T-1'] : [] })) } as RunPlan
}
const pr = (key: string, ticketKey: string, status: AutoWorldPr['status'] = 'open'): AutoWorldPr => ({ key, ticketKey, status })

describe('which tickets are strays', () => {
  const state = loop({ phase: 'fixing', plan: plan(['implement', 'merge', 'review', 'implement']), cursor: 2, tickets: [], fixTickets: ['T-5'], planLog: [] })

  it('is an AFK frontier ticket filed since the run started that none of its lists holds', () => {
    expect(strayTickets(state, { tickets: [done('T-5'), filed('T-8')], prs: [] })).toEqual(['T-8'])
  })

  it('is never one filed before the run, HITL, paused, blocked or claimed, or one with no filing time', () => {
    const tickets = [
      t('T-20'), // filed before the run: the human left it out
      filed('T-21', { hitl: true }),
      filed('T-22', { paused: true }),
      filed('T-23', { frontier: false }), // blocked, or claimed
      filed('T-24', { createdAt: undefined }),
    ]
    expect(strayTickets(state, { tickets, prs: [] })).toEqual([])
  })

  it('is never one the run already holds — its fix list, a plan step, one it dispatched or picked up already', () => {
    const holding = { ...state, fixTickets: ['T-5', 'T-30'], dispatched: { 'T-31': iso(100) }, strays: ['T-32'], plan: { steps: [...state.plan!.steps.slice(0, 3), { ...state.plan!.steps[3]!, tickets: ['T-33'] }] } as RunPlan }
    expect(strayTickets(holding, { tickets: ['T-30', 'T-31', 'T-32', 'T-33'].map((k) => filed(k)), prs: [] })).toEqual([])
  })

  it('is in key order', () => {
    expect(strayTickets(state, { tickets: [filed('T-10'), filed('T-9')], prs: [] })).toEqual(['T-9', 'T-10'])
  })

  it('is none for a queue run, whose set is frozen by design', () => {
    expect(strayTickets({ ...state, queue: 'research' }, { tickets: [filed('T-8')], prs: [] })).toEqual([])
  })
})

describe('a ticket filed mid-fixing goes out before the run ships (PROJ-73)', () => {
  // A plan's review step, fixing its findings; a fix session files T-8 on its way out.
  const fixing = loop({ phase: 'fixing', plan: plan(['implement', 'merge', 'review']), cursor: 2, fixTickets: ['T-5', 'T-6'], dispatched: { 'T-5': iso(100), 'T-6': iso(100) } })
  const tickets = [done('T-5'), done('T-6'), filed('T-8')]
  const prs = [pr('PR-5', 'T-5'), pr('PR-6', 'T-6')]

  it('is picked up at the end of the fixing round, before its merge', () => {
    expect(planStep(fixing, world({ tickets, prs }))).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
  })

  it('joins the round, which dispatches it — then merges every PR, its own included', () => {
    const picked = pickUpStrays(fixing, ['T-8'], iso(120))
    expect(picked).toMatchObject({ phase: 'fixing', fixTickets: ['T-5', 'T-6', 'T-8'], strays: ['T-8'], strayRound: false })
    expect(planStep(picked, world({ tickets, prs }))).toEqual({ kind: 'dispatchTickets', keys: ['T-8'] })
    const fixed = { ...picked, dispatched: { ...picked.dispatched, 'T-8': iso(121) } }
    expect(planStep(fixed, world({ tickets: [done('T-5'), done('T-6'), filed('T-8', { status: 'done', frontier: false })], prs: [...prs, pr('PR-8', 'T-8')] }))).toEqual({
      kind: 'enterMerge',
      prs: ['PR-5', 'PR-6', 'PR-8'],
    })
  })

  it('is journaled by name, and not as a review finding', () => {
    const events = journalEvents(fixing, pickUpStrays(fixing, ['T-8'], iso(120)), iso(120))
    expect(events).toMatchObject([{ kind: 'strays-picked-up', detail: 'T-8', data: { tickets: ['T-8'] } }])
    expect(events.some((e) => e.kind === 'fix-tickets-filed')).toBe(false)
  })
})

describe('a stray whose finished blocker has a PR still to land (TICK-2141)', () => {
  // A session filed H (T-8, HITL) and R (T-9, behind H); H was answered with code while the same round worked.
  const fixing = loop({ phase: 'fixing', fixTickets: ['T-5'], dispatched: { 'T-5': iso(100) } })
  const H = done('T-8', { hitl: true, createdAt: iso(110) })
  const tickets = [done('T-5'), H, filed('T-9', { blockedBy: ['T-8'] })]
  const prs = [pr('PR-5', 'T-5'), pr('PR-8', 'T-8')]

  it('is no stray yet: the round takes the blocker in, and its merge lands that PR', () => {
    const w = world({ tickets, prs })
    expect(strayTickets(fixing, w)).toEqual([])
    expect(planStep(fixing, w)).toEqual({ kind: 'pickUpStrays', tickets: [], landing: ['T-8'] })
    const picked = pickUpStrays(fixing, [], iso(120), ['T-8'])
    expect(picked).toMatchObject({ fixTickets: ['T-5', 'T-8'], strays: [], takenUp: ['T-8'] })
    expect(straysToLand(picked, w)).toEqual([])
    expect(planStep(picked, w)).toEqual({ kind: 'enterMerge', prs: ['PR-5', 'PR-8'] })
    // Landed: R goes out from the tip that holds it.
    const landed = world({ tickets, prs: prs.map((p) => ({ ...p, status: 'merged' as const })) })
    const reported = { ...picked, phase: 'merging-fixes' as const, prs: ['PR-5', 'PR-8'], mergeDispatchedAt: iso(121), mergeReportedAt: iso(122) }
    expect(planStep(reported, landed)).toEqual({ kind: 'pickUpStrays', tickets: ['T-9'] })
  })

  it('goes beside the strays that can start', () => {
    expect(planStep(fixing, world({ tickets: [...tickets, filed('T-10')], prs }))).toEqual({ kind: 'pickUpStrays', tickets: ['T-10'], landing: ['T-8'] })
  })

  it('the landed ticket is journaled as taken up, and is no finding — unless a review filed it', () => {
    const picked = pickUpStrays(fixing, [], iso(120), ['T-8'])
    expect(journalEvents(fixing, picked, iso(120)).map((e) => [e.kind, e.detail])).toEqual([['tickets-taken-up', 'T-8']])
    expect(finishLoop(picked, iso(130)).history.at(-1)).toMatchObject({ fixTickets: ['T-5'], takenUp: ['T-8'] })
    // A review's own HITL finding, answered with code after its round's merge went out.
    const own = loop({ phase: 'merging-fixes', fixTickets: ['T-5', 'T-8'] })
    expect(finishLoop(pickUpStrays(own, [], iso(120), ['T-8']), iso(130)).history.at(-1)).toMatchObject({ fixTickets: ['T-5', 'T-8'] })
  })
})

describe('before a loop or a final review ends', () => {
  it('a plain loop whose review filed nothing goes into fixing for a stray instead of finishing the loop', () => {
    const reviewed = loop({ phase: 'reviewing', phaseStartedAt: iso(110), tickets: ['T-1'], reviewRequestedAt: iso(110), reviewKey: 'r-1', baseSha: 'sha-base' })
    const w = world({ tickets: [done('T-1'), filed('T-8')], review: { status: 'ticketed', ticketKeys: [] } })
    expect(planStep(reviewed, w)).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
    expect(planStep(reviewed, { ...w, tickets: [done('T-1')] })).toEqual({ kind: 'finishLoop' })
    expect(pickUpStrays(reviewed, ['T-8'], iso(120))).toMatchObject({ phase: 'fixing', fixTickets: ['T-8'], strays: ['T-8'] })
  })

  it('a final review whose fixes merged picks a stray up before it ends — and does not count it a finding', () => {
    const merging = loop({
      phase: 'merging-fixes',
      final: { base: 'sha-base', after: 'loop', report: true, startedAt: iso(100) },
      fixTickets: ['T-5'],
      prs: ['PR-5'],
      mergeDispatchedAt: iso(110),
      mergeReportedAt: iso(115),
      mergeReport: { unmerged: [], verify: { status: 'green', summary: '', tickets: [], failed: [], scope: 'full' } },
    })
    const w = world({ tickets: [done('T-5'), filed('T-8')], prs: [pr('PR-5', 'T-5', 'merged')] })
    expect(planStep(merging, w)).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
    const picked = pickUpStrays(merging, ['T-8'], iso(120))
    expect(picked).toMatchObject({ phase: 'fixing', fixTickets: ['T-5', 'T-8'], final: { base: 'sha-base' } })
    // The sweep that just reported is spent: the round's own merge starts from nothing.
    expect(picked).toMatchObject({ prs: [], mergeDispatchedAt: '', mergeReportedAt: '', mergeReport: null })
    expect(finishFinalReview(picked, 'sha-tip', iso(140)).finalReview?.fixTickets).toEqual(['T-5'])
  })
})

describe('before a run plan ends', () => {
  const past = loop({ phase: 'idle', plan: plan(['implement', 'merge']), cursor: 2, checkpoints: { start: 'sha-0', s1: 'sha-1', s2: 'sha-2' } })
  const w = world({ tickets: [done('T-1'), filed('T-8')] })

  it('past its last step, goes into a strays round instead of finishing', () => {
    expect(planStep(past, w)).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
    expect(planStep(past, { ...w, tickets: [done('T-1')] })).toMatchObject({ kind: 'finishPlan' })
  })

  it('a stop between steps does the same before turning off', () => {
    const stopping = { ...past, cursor: 1, stopRequested: true }
    expect(planStep(stopping, w)).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
  })

  it('the round belongs to no step: its merge goes back between steps with the cursor unmoved', () => {
    const round = pickUpStrays(past, ['T-8'], iso(120))
    expect(round).toMatchObject({ phase: 'fixing', fixTickets: ['T-8'], strays: ['T-8'], strayRound: true, cursor: 2 })
    const sweptAt = {
      ...round,
      phase: 'merging-fixes' as const,
      prs: ['PR-8'],
      mergeDispatchedAt: iso(130),
      mergeReportedAt: iso(140),
      mergeReport: { unmerged: [], verify: { status: 'green' as const, summary: '', tickets: [], failed: [], scope: 'full' as const } },
    }
    const after = world({ tickets: [done('T-1'), filed('T-8', { status: 'done', frontier: false })], prs: [pr('PR-8', 'T-8', 'merged')] })
    expect(planStep(sweptAt, after)).toEqual({ kind: 'gateSwept' })
    const back = gateSwept(sweptAt, iso(141))
    expect(back).toMatchObject({ phase: 'idle', cursor: 2, strayRound: false, strays: ['T-8'] })
    expect(planStep(back, after)).toMatchObject({ kind: 'finishPlan' })
  })
})

describe('the run start that strays are read against', () => {
  it('is carried while the run is on and stamped afresh by a new run', () => {
    const on = loop({ runStartedAt: AT, strays: ['T-8'] })
    expect(newAutoLoop(iso(200), on)).toMatchObject({ runStartedAt: AT, strays: ['T-8'] })
    expect(newAutoLoop(iso(300), { ...on, enabled: false })).toMatchObject({ runStartedAt: iso(300), strays: [] })
  })

  it('falls back to the loop start for a run stored before it was stamped', () => {
    expect(coerceAutoLoop({ enabled: true, phase: 'fixing', loopStartedAt: AT, phaseStartedAt: iso(100) })).toMatchObject({ runStartedAt: AT, strays: [], strayRound: false })
  })
})

// TICK-1336: the records a retro reads kept strays among the review's fixes,
// and a ticket filed while the outcome report was written shipped todo.
describe('records keep strays apart from review fixes', () => {
  it('a loop\'s record, and its loop-finished event', () => {
    const fixing = loop({ phase: 'merging-fixes', tickets: ['T-1'], fixTickets: ['T-5', 'T-8'], strays: ['T-8'], reviewKey: 'r-1' })
    const next = finishLoop(fixing, iso(150))
    expect(next.history.at(-1)).toMatchObject({ tickets: ['T-1'], fixTickets: ['T-5'], strays: ['T-8'] })
    const ended = journalEvents(fixing, next, iso(150)).find((e) => e.kind === 'loop-finished')!
    expect(ended.data).toMatchObject({ fixTickets: ['T-5'], strays: ['T-8'] })
    // A loop with none leaves the field out.
    expect(finishLoop(loop({ fixTickets: ['T-5'] }), iso(150)).history.at(-1)).not.toHaveProperty('strays')
  })

  it('a plan step\'s record, its step-finished event, and the plan\'s record', () => {
    const p = plan(['implement', 'merge', 'review'])
    const review = loop({ plan: p, cursor: 2, phase: 'merging-fixes', fixTickets: ['T-5', 'T-8'], archTickets: [], strays: ['T-8', 'T-9'], reviewKey: 'r-2', stepStartedAt: iso(100) })
    const after = advancePlan(review, iso(150), 'sha-tip')
    expect(after.planLog.at(-1)).toMatchObject({ stepId: 's3', fixTickets: ['T-5'], strays: ['T-8'] })
    const ended = journalEvents(review, after, iso(150)).find((e) => e.kind === 'step-finished')!
    expect(ended.data).toMatchObject({ fixTickets: ['T-5'], strays: ['T-8'] })
    // The plan's record carries the run's strays — T-9 came from a strays round between steps, in no step.
    expect(planHistoryRecord(after, iso(160))).toMatchObject({ fixTickets: ['T-5'], strays: ['T-8', 'T-9'] })
    // A step's strays stay held by the run: they are never strays again.
    expect(strayTickets({ ...after, strays: [] }, { tickets: [filed('T-8')], prs: [] })).toEqual([])
  })
})

describe('a stray filed while the outcome report is written', () => {
  const reporting = loop({ phase: 'reporting', phaseStartedAt: iso(100), reportDispatchedAt: iso(100), reportedAt: '', runStartedAt: AT })
  const w = world({ tickets: [done('T-1'), filed('T-8')] })

  it('waits for the report, then is picked up before the run ships', () => {
    expect(planStep(reporting, { ...w, now: Date.parse(iso(105)) })).toMatchObject({ kind: 'wait' })
    const reported = { ...reporting, reportedAt: iso(115) }
    expect(planStep(reported, w)).toEqual({ kind: 'pickUpStrays', tickets: ['T-8'] })
    expect(planStep(reported, world({ tickets: [done('T-1')] }))).toEqual({ kind: 'complete' })
  })

  it('its round merges, and the run then ends — no second final review or report', () => {
    const picked = pickUpStrays({ ...reporting, reportedAt: iso(115) }, ['T-8'], iso(120))
    expect(picked).toMatchObject({ phase: 'fixing', fixTickets: ['T-8'], strays: ['T-8'], reportedAt: iso(115) })
    const merged = {
      ...picked,
      phase: 'merging-fixes' as const,
      prs: ['PR-8'],
      mergeDispatchedAt: iso(130),
      mergeReportedAt: iso(140),
      mergeReport: { unmerged: [], verify: { status: 'green' as const, summary: '', tickets: [], failed: [], scope: 'full' as const } },
    }
    const after = world({ tickets: [done('T-1'), filed('T-8', { status: 'done', frontier: false })], prs: [pr('PR-8', 'T-8', 'merged')] })
    expect(planStep(merged, after)).toEqual({ kind: 'complete' })
  })
})
