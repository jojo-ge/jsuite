// The one rule for a HITL ticket and a run (app/utils/hitlHold.ts), and what
// the engine's pure half does with it. tests/hitlHoldRun.test.ts drives whole
// runs over the real store.
import { describe, expect, it } from 'vitest'
import { finishFinalReview, finishLoop, hitlStandstill, humanWait, newAutoLoop, planStep, type AutoLoop, type AutoWorld, type AutoWorldTicket } from '../app/utils/autoLoop'
import { hitlHoldsRun, holdTickets, openBlockerKeys, ticketsBehind } from '../app/utils/hitlHold'
import { newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

const AT = '2026-12-30T10:00:00.000Z'
const loop = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, ...patch })
const t = (key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket => ({ key, status: 'todo', frontier: !patch.blockers?.length, hitl: false, blockers: [], claimed: false, ...patch })
const human = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { hitl: true, ...patch })
const done = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { status: 'done', frontier: false, ...patch })
const world = (tickets: AutoWorldTicket[], patch: Partial<AutoWorld> = {}): AutoWorld => ({ tickets, prs: [], tip: 'sha-tip', base: 'sha-base', review: null, now: Date.parse(AT), ...patch })
const step = (id: string, kind: PlanStepKind, tickets: string[] = []) => newPlanStep({ steps: [] }, kind, { id, tickets })

describe('hitlHoldsRun — does this open HITL ticket hold the run?', () => {
  it('only while an open AFK ticket is blocked by it', () => {
    expect(hitlHoldsRun('H', [human('H'), t('A')])).toBe(false)
    expect(hitlHoldsRun('H', [human('H'), t('A', { blockers: ['H'] })])).toBe(true)
    expect(hitlHoldsRun('H', [human('H'), done('A', { blockers: ['H'] })])).toBe(false)
    expect(hitlHoldsRun('H', [human('H', { status: 'in_progress' }), t('A', { blockers: ['H'] })])).toBe(true)
  })

  it('counts a chain, through HITL tickets too', () => {
    const chain = [human('H'), human('I', { blockers: ['H'] }), t('A', { blockers: ['I', 'H'] })]
    expect(hitlHoldsRun('H', chain)).toBe(true)
    expect(ticketsBehind('H', chain).map((x) => x.key)).toEqual(['I', 'A'])
    expect(hitlHoldsRun('H', [human('H'), human('I', { blockers: ['H'] })])).toBe(false)
  })

  it('is no for a finished ticket, an AFK one, an unknown one, and one paused by hand on either side', () => {
    const behind = t('A', { blockers: ['H'] })
    expect(hitlHoldsRun('H', [human('H', { status: 'done' }), behind])).toBe(false)
    expect(hitlHoldsRun('H', [t('H'), behind])).toBe(false)
    expect(hitlHoldsRun('H', [behind])).toBe(false)
    expect(hitlHoldsRun('H', [human('H', { paused: true }), behind])).toBe(false)
    expect(hitlHoldsRun('H', [human('H'), t('A', { hitl: true, paused: true, blockers: ['H'] })])).toBe(false)
  })

  it('reads a chain off the store, through another project\'s ticket, ending at a finished one or a cycle', () => {
    const row = (id: string, blockedBy: string[], status = 'todo') => ({ id, key: id.toUpperCase(), status, blockedBy })
    const keys = (id: string, all: ReturnType<typeof row>[]) => openBlockerKeys(all.find((x) => x.id === id)!, new Map(all.map((x) => [x.id, x]))).sort()
    expect(keys('a', [row('h', []), row('x', ['h']), row('a', ['x'])])).toEqual(['H', 'X'])
    expect(keys('a', [row('h', []), row('x', ['h'], 'done'), row('a', ['x'])])).toEqual([])
    expect(keys('a', [row('h', ['x']), row('x', ['h']), row('a', ['x'])])).toEqual(['H', 'X'])
  })

  it('reads blockers off the store: only open ones, of any project, by key', () => {
    const all = [
      { id: 'h', key: 'H', status: 'todo' as const, labels: ['hitl'], blockedBy: [] },
      { id: 'x', key: 'X', status: 'merged' as const, labels: [], blockedBy: [] },
      { id: 'a', key: 'A', status: 'todo' as const, labels: ['afk', 'paused'], blockedBy: ['h', 'x', 'gone'] },
    ]
    expect(openBlockerKeys(all[2]!, new Map(all.map((x) => [x.id, x])))).toEqual(['H'])
    expect(holdTickets('standard', [all[2]!], all)).toEqual([{ key: 'A', status: 'todo', hitl: true, paused: true, blockers: ['H'] }])
  })
})

describe('the jButton\'s loop, between loops', () => {
  const held = [done('T-1'), human('T-2'), t('T-3', { blockers: ['T-2'] })]
  const waiting = (tickets = held) => {
    const step = planStep(loop(), world(tickets))
    if (step.kind !== 'pause') throw new Error(step.kind)
    return loop({ paused: { reason: step.reason, detail: step.detail, at: AT }, hitlWait: { tickets: ['T-2'], since: AT } })
  }

  it('goes to the final review with only HITL tickets left, and writes no outcome report', () => {
    const tickets = [done('T-1'), human('T-2')]
    expect(planStep(loop(), world(tickets))).toEqual({ kind: 'enterFinalReview', base: 'sha-base', report: false })
    // Nothing to review: it just ends.
    expect(planStep(loop(), world(tickets, { base: null }))).toEqual({ kind: 'complete' })
  })

  it('starts what can start before it waits for the ticket that holds the rest', () => {
    expect(planStep(loop(), world([...held, t('T-4')]))).toMatchObject({ kind: 'startLoop', tickets: ['T-4'] })
    const step = planStep(loop(), world(held))
    expect(step).toMatchObject({ kind: 'pause', reason: 'waiting-human' })
    expect((step as { detail: string }).detail).toContain('T-3 waits behind T-2 (HITL)')
  })

  it('names the wait for the Launch button, launched or not, and records it as a standstill', () => {
    const state = waiting()
    expect(humanWait(state, held)).toEqual({ tickets: ['T-2'], only: true })
    expect(hitlStandstill(state, held)).toEqual(['T-2'])
    const launched = [held[0]!, human('T-2', { status: 'in_progress', frontier: false, claimed: true }), held[2]!]
    expect(humanWait(state, launched)).toEqual({ tickets: ['T-2'], only: true })
    expect(planStep(state, world(launched)).kind).toBe('wait')
    // A ticket that holds nothing is not waited on beside it.
    expect(humanWait(state, [...held, human('T-9')])).toEqual({ tickets: ['T-2'], only: true })
  })

  it('starts the freed ticket once the answer is in — after its PR landed, when it has one', () => {
    const answered = [done('T-1'), human('T-2', { status: 'done', frontier: false }), t('T-3', { blockedBy: ['T-2'] })]
    expect(planStep(waiting(), world(answered))).toMatchObject({ kind: 'startLoop', tickets: ['T-3'] })
    const prs = (status: 'open' | 'merged') => [{ key: 'PR-2', ticketKey: 'T-2', status }]
    expect(planStep(waiting(), world(answered, { prs: prs('open') }))).toMatchObject({ kind: 'startLoop', tickets: ['T-2'] })
    expect(planStep(loop({ phase: 'implementing', tickets: ['T-2'] }), world(answered, { prs: prs('open') }))).toEqual({ kind: 'enterMerge', prs: ['PR-2'] })
    expect(planStep(waiting(), world(answered, { prs: prs('merged') }))).toMatchObject({ kind: 'startLoop', tickets: ['T-3'] })
    // Nothing waited for it: its PR stays the human's. And a one-loop run runs its one loop on the AFK work.
    expect(planStep(loop(), world([answered[1]!, t('T-3')], { prs: prs('open') }))).toMatchObject({ kind: 'startLoop', tickets: ['T-3'] })
    expect(planStep(loop({ once: true }), world(answered, { prs: prs('open') }))).toMatchObject({ kind: 'startLoop', tickets: ['T-3'] })
  })

  it('names the next ticket of a chain once the first is answered', () => {
    const chain = [human('T-2'), human('T-3', { blockers: ['T-2'] }), t('T-4', { blockers: ['T-3', 'T-2'] })]
    const state = waiting(chain)
    expect(humanWait(state, chain)!.tickets).toEqual(['T-2'])
    const next = [human('T-2', { status: 'done' }), human('T-3'), t('T-4', { blockers: ['T-3'] })]
    expect(planStep(state, world(next))).toMatchObject({ kind: 'pause', detail: expect.stringContaining('behind T-3') })
    expect(humanWait(state, next)!.tickets).toEqual(['T-3'])
  })

  it('still waits for Unpause on an AFK ticket paused by hand', () => {
    const tickets = [done('T-1'), human('T-2', { paused: true, pausedAfk: true })]
    expect(planStep(loop(), world(tickets))).toMatchObject({ kind: 'pause', reason: 'waiting-human', detail: expect.stringContaining('T-2 is paused by hand') })
    // A HITL one paused by hand is the human's either way: the run ends past it.
    expect(planStep(loop(), world([done('T-1'), human('T-2', { paused: true })]))).toMatchObject({ kind: 'enterFinalReview' })
  })

  it('keeps a wait on very many tickets as one pause', () => {
    const many = Array.from({ length: 120 }, (_, i) => t(`T-${i + 10}`, { blockers: ['T-2'] }))
    const step = planStep(loop(), world([human('T-2'), ...many])) as { detail: string }
    expect(step.detail).toHaveLength(500)
    expect(planStep(loop({ paused: { reason: 'waiting-human', detail: step.detail, at: AT } }), world([human('T-2'), ...many])).kind).toBe('wait')
  })

  it('leaves a one-loop run, a run asked to stop and a PR review project as they were', () => {
    const tickets = [done('T-1'), human('T-2')]
    expect(planStep(loop({ once: true }), world(tickets))).toMatchObject({ kind: 'pause', reason: 'waiting-human', detail: expect.stringContaining('only HITL tickets are on the frontier (T-2)') })
    expect(planStep(loop({ stopRequested: true }), world(tickets))).toEqual({ kind: 'turnOff' })
    expect(planStep(loop(), world(tickets, { reviewProject: true }))).toEqual({ kind: 'complete' })
  })
})

describe('work filed behind a HITL ticket where a run would end', () => {
  const tickets = [done('T-1'), human('T-8'), t('T-9', { blockers: ['T-8'] })]
  const reviewing = (patch: Partial<AutoLoop> = {}) =>
    loop({ phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-2', final: { base: 'sha-base', after: 'loop', report: true, startedAt: AT }, ...patch })
  const clean = { review: { status: 'ticketed', ticketKeys: [] } }

  it('sends a final review back between loops, where the run waits', () => {
    const step = planStep(reviewing(), world(tickets, clean))
    expect(step).toMatchObject({ kind: 'finishFinalReview', then: 'loop' })
    const next = finishFinalReview(reviewing(), 'sha-tip', AT, '', 'loop')
    expect(next).toMatchObject({ enabled: true, phase: 'idle', final: null, ended: null, finalReview: { tip: 'sha-tip' } })
    expect(planStep(next, world(tickets))).toMatchObject({ kind: 'pause', reason: 'waiting-human' })
    // Asked to stop, or nothing behind it: it ends.
    expect(planStep(reviewing({ stopRequested: true }), world(tickets, clean))).toMatchObject({ then: 'report' })
    expect(planStep(reviewing(), world(tickets.slice(0, 2), clean))).toMatchObject({ then: 'report' })
  })

  it('and an outcome report too, without recording a loop that never ran', () => {
    const reported = loop({ phase: 'reporting', reportDispatchedAt: AT, reportedAt: AT })
    expect(planStep(reported, world(tickets))).toEqual({ kind: 'finishLoop' })
    expect(finishLoop(reported, AT)).toMatchObject({ enabled: true, phase: 'idle', reportedAt: '', history: [] })
    expect(planStep(reported, world(tickets.slice(0, 1)))).toEqual({ kind: 'complete' })
  })
})

describe('a run plan\'s step', () => {
  const plan: RunPlan = { steps: [step('s1', 'implement', ['T-1', 'T-2']), step('s2', 'merge')] }
  const running = (patch: Partial<AutoLoop> = {}) => loop({ plan, phase: 'implementing', tickets: ['T-1', 'T-2'], dispatched: { 'T-1': AT }, checkpoints: { start: 'sha-0' }, ...patch })

  it('ends past a HITL ticket that blocks nothing once its AFK tickets are finished', () => {
    const working = [t('T-1', { status: 'in_progress', frontier: false }), human('T-2')]
    expect(planStep(running(), world(working)).kind).toBe('wait')
    expect(humanWait(running(), working)).toBeNull()
    const prs = [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' as const }]
    expect(planStep(running(), world([done('T-1'), human('T-2')], { prs }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('waits for one that holds AFK work, in the step or after it', () => {
    const tickets = [done('T-1'), human('T-2'), t('T-3', { blockers: ['T-2'] })]
    expect(planStep(running(), world(tickets))).toMatchObject({ kind: 'wait', note: 'waiting on you for T-2 (HITL)' })
    expect(humanWait(running(), tickets)).toEqual({ tickets: ['T-2'], only: true })
    expect(hitlStandstill(running(), tickets)).toEqual(['T-2'])
  })

  it('still waits for a ticket paused by hand', () => {
    expect(planStep(running(), world([done('T-1'), human('T-2', { paused: true })])).kind).toBe('wait')
  })

  it('is skipped when all it has left is HITL tickets that hold nothing', () => {
    const idle = running({ phase: 'idle', tickets: [], dispatched: {} })
    expect(planStep(idle, world([done('T-1'), human('T-2')]))).toMatchObject({ kind: 'skipPlanStep', reason: expect.stringContaining('T-2 (HITL)') })
    expect(planStep(idle, world([done('T-1'), human('T-2'), t('T-3', { blockers: ['T-2'] })]))).toMatchObject({ kind: 'enterPlanStep' })
  })

  it('never merges the PR of a HITL ticket still open', () => {
    const prs = [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' as const }, { key: 'PR-2', ticketKey: 'T-2', status: 'open' as const }]
    const atMerge = running({ phase: 'idle', cursor: 1, tickets: [], dispatched: {} })
    expect(planStep(atMerge, world([done('T-1'), human('T-2', { status: 'in_progress' })], { prs }))).toMatchObject({ phase: 'merging', prs: ['PR-1'] })
    expect(planStep(atMerge, world([done('T-1'), human('T-2', { status: 'done' })], { prs }))).toMatchObject({ phase: 'merging', prs: ['PR-1', 'PR-2'] })
  })
})
