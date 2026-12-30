// The one rule for a HITL ticket and a run (app/utils/hitlHold.ts), and what
// the engine's pure half does with it. tests/hitlHoldRun.test.ts drives whole
// runs over the real store.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { advancePlan, claimVerdict, coerceAutoLoop, enterFinalReview, finishFinalReview, finishLoop, finishPlan, hitlStandstill, humanWait, newAutoLoop, planResumePoint, planStep, projectHumanWait, resumeHasWork, resumePlanRun, withAside, runnerFor, strayTickets, takeUp, type AutoLoop, type AutoWorld, type AutoWorldTicket } from '../app/utils/autoLoop'
import { heldAtResume, heldWork, outsideBlockers, setAsideOf } from '../app/utils/asideRules'
import { asideView } from '../app/utils/setAside'
import { behindHolders, blockerKind, hitlHoldsRun, holdersNow, holdersOf, holdTickets, openBlockerKeys, otherHolds, ticketsBehind } from '../app/utils/hitlHold'
import { newPlanStep, planProblems, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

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

  it('names the holders that can be answered now, and the AFK work behind them, in key order', () => {
    const tickets = [t('T-10', { blockers: ['T-8', 'T-7'] }), t('T-9', { blockers: ['T-7'] }), human('T-8', { blockers: ['T-7'] }), human('T-7'), human('T-6')]
    expect(holdersNow(tickets)).toEqual(['T-7'])
    expect(behindHolders(['T-7', 'T-8'], tickets)).toEqual(['T-9', 'T-10'])
    // Work paused by hand is not work an answer sets going.
    expect(behindHolders(['T-7'], [human('T-7'), t('T-9', { paused: true, blockers: ['T-7'] })])).toEqual([])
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
    expect(holdTickets('standard', [all[2]!], all, null)).toEqual([{ key: 'A', status: 'todo', hitl: true, paused: true, blockers: ['H'] }])
    expect(holdTickets('standard', [{ ...all[0]!, assignee: 'me' }], all, null)).toMatchObject([{ key: 'H', claimed: true }])
    // The other side of a share's, or on its way there: never this side's to start.
    const theirs = (patch: object) => holdTickets('standard', [{ ...all[0]!, ...patch }], all, { side: 'creator' })[0]!.frontier
    expect([theirs({ owner: 'importer' }), theirs({ transfer: 'offered' }), theirs({ owner: 'creator' }), theirs({})]).toEqual([false, false, undefined, undefined])
  })
})

describe('blockerKind — what is this open blocker to a run?', () => {
  it.each([
    ['another project\'s ticket', undefined, 'elsewhere'],
    ['the other side of a share\'s', t('X', { frontier: false }), 'elsewhere'],
    ['one paused by hand', t('X', { hitl: true, paused: true, frontier: false }), 'paused'],
    ['a HITL ticket', human('X', { frontier: false }), 'human'],
    ['a HITL ticket in progress', human('X', { status: 'in_progress', frontier: false }), 'human'],
    ['one in progress', t('X', { status: 'in_progress', frontier: false }), 'working'],
    ['one claimed', t('X', { claimed: true, frontier: false }), 'working'],
    ['one that can start', t('X'), 'run'],
    ['one that waits for its own blockers', t('X', { blockers: ['Y'] }), 'run'],
    ['one claimed that waits for its own blockers', t('X', { claimed: true, blockers: ['Y'] }), 'run'],
    // A page knows no frontier but a share's: not known is not "never".
    ['one whose frontier is not known', t('X', { frontier: undefined }), 'run'],
  ] as const)('%s', (_name, blocker, kind) => {
    expect(blockerKind(blocker)).toBe(kind)
  })
})

describe('projectHumanWait — what the project page, the strip and the Run setup tab say', () => {
  // The step took T-5 in for the HITL ticket T-8, which holds T-9. This side of the share is the creator.
  const row = (key: string, labels: string[], blockedBy: string[], owner = 'creator') => ({ id: key, key, status: 'todo' as const, labels, blockedBy, owner })
  const tickets = (owner: string) => [row('T-5', ['afk'], [], owner), row('T-8', ['hitl'], ['T-5']), row('T-9', ['afk'], ['T-8'])]
  const auto = loop({ phase: 'implementing', tickets: ['T-8', 'T-5'], takenIn: { 'T-5': ['T-8'] } })
  const asked = (owner: string, share: { side: string } | null) => projectHumanWait({ auto, mode: 'standard', share }, tickets(owner), tickets(owner))

  it('names the HITL ticket once the ticket taken in for it is the peer\'s, as the engine does (TICK-2152)', () => {
    expect(asked('importer', { side: 'creator' })).toEqual({ tickets: ['T-8'], only: false })
  })

  it('names nothing while that ticket is this side\'s, which the run still works on', () => {
    expect(asked('creator', { side: 'creator' })).toBeNull()
    expect(asked('', null)).toBeNull()
    expect(projectHumanWait(undefined, [], [])).toBeNull()
  })

  it('no caller of holdTickets can leave the share out', () => {
    const theirs = tickets('importer')
    // @ts-expect-error — `pnpm typecheck` goes red here if `share` is optional again.
    holdTickets('standard', theirs, theirs)
    expect(holdTickets('standard', theirs, theirs, { side: 'creator' })[0]!.frontier).toBe(false)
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

  // Filed and answered inside that last stretch (TICK-2159): by its end no HITL ticket is open, and something else still blocks the work.
  describe('answered before that end, when something else still blocks the work', () => {
    const FILED = '2026-12-30T10:05:00.000Z'
    const A8 = done('T-8', { hitl: true, completedAt: '2026-12-30T10:10:00.000Z' })
    const T2 = (patch: Partial<AutoWorldTicket> = {}) => t('T-2', { blockers: ['T-5'], blockedBy: ['T-8', 'T-5'], createdAt: FILED, ...patch })
    const T5 = human('T-5', { paused: true, pausedAfk: true })
    const reported = loop({ phase: 'reporting', reportDispatchedAt: AT, reportedAt: AT })

    it.each([
      { name: 'a ticket paused by hand', five: [T5], says: 'T-5 is paused by hand, and nothing else can start — unpause and the loop carries on' },
      { name: 'one paused by hand and claimed', five: [{ ...T5, frontier: false, claimed: true }], says: 'T-5 is paused by hand, and nothing else can start — unpause and the loop carries on' },
      { name: "another project's ticket", five: [], says: "T-2 waits behind T-5, which this run can't start — the loop carries on once it is finished" },
      { name: "the other side of a share's ticket", five: [t('T-5', { frontier: false })], says: "T-2 waits behind T-5, which this run can't start — the loop carries on once it is finished" },
      { name: 'one in progress by hand', five: [t('T-5', { status: 'in_progress', frontier: false })], says: 'T-2 waits behind T-5, in progress or claimed — the loop carries on once it is finished' },
      {
        name: 'a paused one and the one in progress in front of it',
        five: [{ ...T5, frontier: false, blockers: ['T-4'] }, t('T-4', { status: 'in_progress', frontier: false })],
        patch: { blockers: ['T-5', 'T-4'] },
        says: 'T-5 is paused by hand, and nothing else can start — unpause and the loop carries on; T-2 waits behind T-4, in progress or claimed — the loop carries on once it is finished',
      },
    ] as Array<{ name: string; five: AutoWorldTicket[]; patch?: Partial<AutoWorldTicket>; says: string }>)('the run goes on, and its wait names $name', ({ five, patch, says }) => {
      const board = [done('T-1'), A8, ...five, T2(patch)]
      for (const after of ['plan', 'loop'] as const) {
        const state = reviewing({ final: { base: 'sha-base', after, report: true, startedAt: AT } })
        expect(planStep(state, world(board, clean))).toMatchObject({ kind: 'finishFinalReview', then: 'loop' })
        const next = finishFinalReview(state, 'sha-tip', AT, '', 'loop')
        expect(planStep(next, world(board))).toEqual({ kind: 'pause', reason: 'waiting-human', detail: says })
      }
      expect(planStep(reported, world(board))).toEqual({ kind: 'finishLoop' })
      expect(planStep(finishLoop(reported, AT), world(board))).toEqual({ kind: 'pause', reason: 'waiting-human', detail: says })
    })

    it('ends as before when asked to stop, on a PR review project, and past work no HITL ticket held', () => {
      const board = [done('T-1'), A8, T5, T2()]
      expect(planStep(reviewing({ stopRequested: true }), world(board, clean))).toMatchObject({ then: 'report' })
      expect(planStep(reviewing(), world(board, { ...clean, reviewProject: true }))).toMatchObject({ then: 'report' })
      const unheld = [done('T-1'), A8, T5, T2({ blockedBy: ['T-5'] })]
      expect(planStep(reviewing(), world(unheld, clean))).toMatchObject({ then: 'report' })
      expect(planStep(reported, world(unheld))).toEqual({ kind: 'complete' })
    })
  })
})

// Its steps over and `plan` dropped, a run plan's run waits between loops for held work alone (TICK-2160).
describe('between loops after a run plan', () => {
  const T7 = human('T-7', { paused: true, pausedAfk: true })
  const after = (afterPlan: AutoLoop['afterPlan'] = {}, patch: Partial<AutoLoop> = {}) => loop({ afterPlan, ...patch })

  it('goes on to the final review, or its end, past a ticket paused by hand that no HITL ticket held', () => {
    const board = [done('T-1'), T7]
    expect(planStep(after(), world(board))).toEqual({ kind: 'enterFinalReview', base: 'sha-base', report: false })
    expect(planStep(after(), world(board, { base: null }))).toEqual({ kind: 'finishPlan', report: false })
    expect(planStep(loop(), world(board))).toMatchObject({ kind: 'pause' })
  })

  it('ends past a ticket that waits behind one the plan left out', () => {
    const board = [done('T-1'), T7, t('T-3', { blockers: ['T-7'] })]
    expect(planStep(after(), world(board))).toEqual({ kind: 'finishPlan', report: false })
    // …once the tip has had its full gate.
    expect(planStep(after({}, { ungated: ['PR-1'] }), world(board))).toEqual({ kind: 'gateSweep', end: true })
    expect(planStep(loop(), world(board))).toMatchObject({ kind: 'pause' })
  })

  it('records held work first, once, and waits for it — paused too, but not once it is the human\'s', () => {
    const board = [done('T-1'), T7, human('T-8'), t('T-2', { blockers: ['T-8'] })]
    expect(planStep(after(), world(board))).toEqual({ kind: 'holdAfterPlan', tickets: { 'T-2': ['T-8'] } })
    const held = after({ 'T-2': ['T-8'] })
    expect(planStep(held, world(board))).toMatchObject({ kind: 'pause', detail: expect.stringContaining('T-2 waits behind T-8 (HITL)') })
    const answered = (T2: AutoWorldTicket) => world([done('T-1'), T7, done('T-8', { hitl: true }), T2])
    expect(planStep(held, answered(human('T-2', { paused: true, pausedAfk: true })))).toMatchObject({ kind: 'pause', detail: expect.stringMatching(/^T-2 is paused by hand/) })
    expect(planStep(held, answered(human('T-2')))).toMatchObject({ kind: 'enterFinalReview' })
  })

  it('waits for held work already in progress too, and still once the answer is in', () => {
    const T2 = t('T-2', { status: 'in_progress', frontier: false, blockers: ['T-8'] })
    const board = [done('T-1'), T7, human('T-8'), T2]
    expect(planStep(after(), world(board))).toEqual({ kind: 'holdAfterPlan', tickets: { 'T-2': ['T-8'] } })
    const held = after({ 'T-2': ['T-8'] })
    expect(planStep(held, world(board))).toMatchObject({ kind: 'pause', detail: expect.stringContaining('T-2 waits behind T-8 (HITL)') })
    expect(planStep(held, world([done('T-1'), T7, done('T-8', { hitl: true }), { ...T2, blockers: [] }]))).toMatchObject({ kind: 'pause' })
    // Finished by hand: its PR lands before the run ends.
    const prs = [{ key: 'PR-2', ticketKey: 'T-2', status: 'open' as const }]
    expect(planStep(held, world([done('T-1'), T7, done('T-2')], { prs }))).toMatchObject({ kind: 'startLoop', tickets: ['T-2'] })
  })

  it('records it while the final review still runs, and goes back for it though it was paused before that ended', () => {
    const final = { base: 'sha-base', after: 'plan' as const, report: false, startedAt: AT }
    const reviewing = after({}, { phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-2', final })
    const clean = { review: { status: 'ticketed', ticketKeys: [] } }
    expect(planStep(reviewing, world([done('T-1'), human('T-8'), t('T-2', { blockers: ['T-8'] })], clean))).toEqual({ kind: 'holdAfterPlan', tickets: { 'T-2': ['T-8'] } })
    const paused = [done('T-1'), T7, done('T-8', { hitl: true }), human('T-2', { paused: true, pausedAfk: true })]
    expect(planStep({ ...reviewing, afterPlan: { 'T-2': ['T-8'] } }, world(paused, clean))).toMatchObject({ kind: 'finishFinalReview', then: 'loop' })
    expect(planStep(reviewing, world(paused, clean))).toMatchObject({ then: 'plan-finished' })
    // A plan's final review stored before the field.
    expect(coerceAutoLoop({ enabled: true, phase: 'reviewing', final })!.afterPlan).toEqual({})
  })

  it('is what a plan\'s end leaves, carried through the final review, the report and every loop, and gone with the run', () => {
    const plan: RunPlan = { steps: [step('s1', 'implement', ['T-1'])] }
    const atEnd = loop({ plan, cursor: 1, checkpoints: { start: 'sha-0' } })
    const enter = { kind: 'enterFinalReview', base: 'sha-base', report: false } as const
    const reviewing = enterFinalReview(atEnd, enter, AT)
    expect(reviewing).toMatchObject({ plan: null, afterPlan: {}, final: { after: 'plan' } })
    const back = { ...finishFinalReview(reviewing, 'sha-tip', AT, '', 'loop'), afterPlan: { 'T-2': ['T-8'] } }
    expect(finishLoop(back, AT).afterPlan).toEqual({ 'T-2': ['T-8'] })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(back)))!.afterPlan).toEqual({ 'T-2': ['T-8'] })
    // Reviewed again: still a plan's run.
    expect(enterFinalReview(back, enter, AT)).toMatchObject({ afterPlan: { 'T-2': ['T-8'] }, final: { after: 'plan' } })
    // Straight to the outcome report, with no final review between.
    expect(finishPlan(atEnd, AT, true)).toMatchObject({ phase: 'reporting', plan: null, afterPlan: {} })
    expect(newAutoLoop(AT, { ...back, enabled: false }).afterPlan).toBeNull()
    // The jButton's loop never has one.
    expect(enterFinalReview(loop(), enter, AT)).toMatchObject({ afterPlan: null, final: { after: 'loop' } })
    expect(coerceAutoLoop({ enabled: true })!.afterPlan).toBeNull()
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

  it('names one that holds AFK work for the Launch button while the rest of the step still runs', () => {
    const tickets = [t('T-1', { status: 'in_progress', frontier: false }), human('T-2'), t('T-3', { blockers: ['T-2'] })]
    expect(planStep(running(), world(tickets))).toMatchObject({ kind: 'wait', note: 'waiting on you for T-2 (HITL)' })
    expect(humanWait(running(), tickets)).toEqual({ tickets: ['T-2'], only: false })
    expect(hitlStandstill(running(), tickets)).toEqual([])
  })

  it('still waits for a ticket paused by hand', () => {
    expect(planStep(running(), world([done('T-1'), human('T-2', { paused: true })])).kind).toBe('wait')
  })

  it('is skipped when all it has left is HITL tickets that hold nothing', () => {
    const idle = running({ phase: 'idle', tickets: [], dispatched: {} })
    expect(planStep(idle, world([done('T-1'), human('T-2')]))).toMatchObject({ kind: 'skipPlanStep', reason: expect.stringContaining('T-2 (HITL)') })
  })

  it('never merges the PR of a HITL ticket still open', () => {
    const prs = [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' as const }, { key: 'PR-2', ticketKey: 'T-2', status: 'open' as const }]
    const atMerge = running({ phase: 'idle', cursor: 1, tickets: [], dispatched: {} })
    expect(planStep(atMerge, world([done('T-1'), human('T-2', { status: 'in_progress' })], { prs }))).toMatchObject({ phase: 'merging', prs: ['PR-1'] })
    expect(planStep(atMerge, world([done('T-1'), human('T-2', { status: 'done' })], { prs }))).toMatchObject({ phase: 'merging', prs: ['PR-1', 'PR-2'] })
  })
})

describe('a run plan goes past a step that waits for the operator (TICK-2079)', () => {
  // B (T-2) waits for R (T-9), which waits for H (T-8): the example's chain. C (T-3) is independent.
  const plan: RunPlan = { steps: [step('s1', 'implement', ['T-2']), step('s2', 'merge'), step('s3', 'implement', ['T-3']), step('s4', 'merge')] }
  const H = human('T-8')
  const R = t('T-9', { blockers: ['T-8'], blockedBy: ['T-8'] })
  const B = t('T-2', { blockers: ['T-9', 'T-8'], blockedBy: ['T-9'] })
  const at = (cursor: number, patch: Partial<AutoLoop> = {}) => loop({ plan, cursor, checkpoints: { start: 'sha-0' }, ...patch })
  const inStep = (tickets: string[], patch: Partial<AutoLoop> = {}) => at(0, { phase: 'implementing', tickets, ...patch })
  const aside = { 'T-2': ['T-8'], 'T-9': ['T-8'] }

  it('asks the one rule which HITL tickets a ticket waits behind, chains included', () => {
    expect(holdersOf('T-2', [H, R, B])).toEqual(['T-8'])
    expect(holdersOf('T-9', [H, R, B])).toEqual(['T-8'])
    expect(holdersOf('T-3', [H, R, B, t('T-3')])).toEqual([])
    // Answered: nothing holds any more.
    expect(holdersOf('T-2', [done('T-8'), R, B])).toEqual([])
    // A HITL ticket that holds nothing is nobody's holder: its only ticket behind is paused by hand.
    expect(holdersOf('T-9', [H, t('T-9', { hitl: true, paused: true, blockers: ['T-8'] })])).toEqual([])
  })

  it('a step whose open tickets all wait behind an open HITL ticket ends, and its tickets are set aside', () => {
    const one = [H, R, B, t('T-3')]
    expect(planStep(inStep(['T-2']), world(one))).toEqual({ kind: 'nextPlanStep', tip: 'sha-tip', aside: { 'T-2': ['T-8'] } })
    // The HITL ticket itself, when the step holds it: set aside with the work behind it.
    const withH: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-9']), step('s2', 'merge')] }
    expect(planStep(loop({ plan: withH, phase: 'implementing', tickets: ['T-8', 'T-9'], checkpoints: { start: 'sha-0' } }), world([H, R]))).toMatchObject({ kind: 'nextPlanStep', aside: { 'T-8': [], 'T-9': ['T-8'] } })
    // …and a finished ticket's PR beside them still ends the step at once.
    const prs = [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' as const }]
    expect(planStep(inStep(['T-1', 'T-2'], { dispatched: { 'T-1': AT } }), world([done('T-1'), ...one], { prs }))).toMatchObject({ kind: 'nextPlanStep', aside: { 'T-2': ['T-8'] } })
  })

  it('a step with one ticket that can still start, or is in work, does not end', () => {
    const tickets = (third: AutoWorldTicket) => [H, R, B, third]
    // Can still start: it goes out.
    expect(planStep(inStep(['T-2', 'T-3']), world(tickets(t('T-3'))))).toEqual({ kind: 'dispatchTickets', keys: ['T-3'] })
    // In work — its session out, or in progress by hand.
    const working = t('T-3', { status: 'in_progress', frontier: false })
    expect(planStep(inStep(['T-2', 'T-3'], { dispatched: { 'T-3': AT } }), world(tickets(working))).kind).toBe('wait')
    expect(planStep(inStep(['T-2', 'T-3']), world(tickets(working))).kind).toBe('wait')
    // Blocked by another project's ticket: the step does not end, and with nothing able to move it pauses and names both (TICK-2058).
    expect(planStep(inStep(['T-2', 'T-3']), world(tickets(t('T-3', { blockers: ['X-1'], frontier: false }))))).toMatchObject({ kind: 'pause', reason: 'blocked-outside', detail: expect.stringContaining('T-3 waits behind X-1') })
    // Paused by hand itself: the step waits as before.
    expect(planStep(inStep(['T-2', 'T-3']), world(tickets(t('T-3', { hitl: true, paused: true })))).kind).toBe('wait')
    expect(setAsideOf(inStep(['T-2', 'T-3']), world(tickets(working)), ['T-2', 'T-3'])).toEqual({ 'T-2': ['T-8'] })
    // Also behind another project's ticket, or a paused one: the answer alone would not free it, so it holds its step as before.
    const elsewhere = t('T-3', { blockers: ['T-8', 'X-1'], frontier: false })
    expect(planStep(inStep(['T-3']), world([H, elsewhere]))).toMatchObject({ kind: 'pause', reason: 'blocked-outside' })
    expect(setAsideOf(inStep(['T-3']), world([H, elsewhere]), ['T-3'])).toEqual({})
    const behindPaused = [H, t('T-5', { hitl: true, paused: true }), t('T-3', { blockers: ['T-8', 'T-5'], frontier: false })]
    expect(setAsideOf(inStep(['T-3']), world(behindPaused), ['T-3'])).toEqual({})
    // Outside the plan no step ever pauses over it, so it is recorded between steps (TICK-2157).
    expect(planStep(at(0, { plan: { steps: [step('s1', 'implement', ['T-1']), step('s2', 'merge')] } }), world([H, t('T-1'), elsewhere]))).toEqual({ kind: 'setAside', tickets: { 'T-3': ['T-8'] } })
    // In work when the HITL ticket was filed in front of it: its session is still out, and the step waits for it.
    const caught = t('T-3', { status: 'in_progress', frontier: false, blockers: ['T-8'] })
    expect(planStep(inStep(['T-2', 'T-3'], { dispatched: { 'T-3': AT } }), world(tickets(caught))).kind).toBe('wait')
    expect(setAsideOf(inStep(['T-2', 'T-3'], { dispatched: { 'T-3': AT } }), world(tickets({ ...caught, status: 'todo' })), ['T-3'])).toEqual({})
  })

  // One answer to what the other blocker is, whoever asks (TICK-2151): the run can't start it, so the ticket is not set aside and its step pauses over it.
  it.each([
    ['another project\'s ticket', [], 'elsewhere'],
    ['a ticket paused by hand', [t('T-5', { hitl: true, paused: true, frontier: false })], 'paused'],
    ['a ticket that is the other side of a share\'s', [t('T-5', { frontier: false })], 'elsewhere'],
  ] as const)('behind the HITL ticket and %s: every reader says the run can\'t start it', (_name, five, why) => {
    const T2 = t('T-2', { blockers: ['T-8', 'T-5'], blockedBy: ['T-8', 'T-5'] })
    const tickets = [H, T2, ...five]
    const state = inStep(['T-2'])
    expect(outsideBlockers(state, world(tickets), ['T-2'])).toEqual({ take: {}, held: [{ ticket: 'T-2', by: 'T-5', why }] })
    expect(setAsideOf(state, world(tickets), ['T-2'])).toEqual({})
    expect(planStep(state, world(tickets))).toMatchObject({ kind: 'pause', reason: 'blocked-outside', detail: expect.stringContaining('T-2 waits behind T-5') })
    // Between steps it is not skipped, nor recorded while its step is still to come, nor held for Continue plan's check.
    expect(planStep(at(0), world([...tickets, t('T-3')])).kind).toBe('enterPlanStep')
    expect(heldWork({ plan, cursor: 0, aside: {}, runStartedAt: AT }, { tickets })).toEqual({})
    // In no step still to come, nothing else would ever name it: recorded (TICK-2157).
    expect(heldWork({ plan: { steps: [step('m', 'merge')] }, cursor: 0, aside: {}, runStartedAt: AT }, { tickets })).toEqual({ 'T-2': ['T-8'] })
    expect(heldAtResume({}, tickets)).toEqual(['T-8'])
    // Recorded by the stopped run, it is held there: a later step it blocks is let through, and pauses over what is in front of it.
    expect(heldAtResume({ 'T-2': ['T-8'] }, tickets)).toEqual(['T-8', 'T-2'])
    const behindIt = t('T-3', { blockers: ['T-2', 'T-8', 'T-5'], blockedBy: ['T-2'] })
    expect(planStep(at(2, { phase: 'implementing', tickets: ['T-3'], aside: { 'T-2': ['T-8'] } }), world([...tickets, behindIt]))).toMatchObject({ kind: 'pause', reason: 'blocked-outside', detail: expect.stringContaining('T-3 waits behind T-5') })
    // For a HITL ticket of the step it is not taken in.
    expect(outsideBlockers(inStep(['T-7']), world([human('T-7', { blockers: ['T-5'] }), ...five]), ['T-7'])).toEqual({ take: {}, held: [] })
    // …and what waits after the last step names it.
    expect(otherHolds(['T-2'], tickets)[why]).toEqual({ keys: ['T-2'], by: ['T-5'] })
  })

  it('skips a step with nothing left to start, and the reason names the HITL ticket', () => {
    const skip = planStep(at(0, { aside: { 'T-9': ['T-8'] } }), world([H, R, B, t('T-3')]))
    expect(skip).toMatchObject({ kind: 'skipPlanStep', aside: { 'T-2': ['T-8'] } })
    expect((skip as { reason: string }).reason).toBe('T-2 waits behind T-8 (HITL) — set aside; the run takes it up after its last step')
    // The record of the step keeps what it set aside, and the run carries it.
    const next = advancePlan(at(0, { aside: { 'T-9': ['T-8'] } }), AT, 'sha-tip', 'r', { 'T-2': ['T-8'] })
    expect(next).toMatchObject({ cursor: 1, aside, planLog: [{ stepId: 's1', skipped: 'r', aside: ['T-2'] }] })
    // A HITL ticket of the step that holds work elsewhere is set aside too; one that holds nothing is passed as before.
    const own: RunPlan = { steps: [step('s1', 'implement', ['T-8', 'T-7']), step('s2', 'merge')] }
    const skipOwn = planStep(loop({ plan: own, checkpoints: { start: 'sha-0' }, aside: { 'T-9': ['T-8'] } }), world([H, R, human('T-7')]))
    expect(skipOwn).toMatchObject({ kind: 'skipPlanStep', aside: { 'T-8': [] }, reason: expect.stringContaining('T-8 (HITL) holds work that waits for you') })
  })

  it('sets a later step\'s ticket aside too when a set-aside ticket blocks it — and takes that ticket in once the answer is in (TICK-2058)', () => {
    const L = (blockers: string[]) => t('T-3', { blockers, blockedBy: ['T-2'], frontier: false })
    // The HITL ticket still open: the chain reaches it.
    expect(planStep(at(2, { aside }), world([H, R, B, L(['T-2', 'T-9', 'T-8'])]))).toMatchObject({ kind: 'skipPlanStep', aside: { 'T-3': ['T-8'] }, reason: expect.stringContaining('T-3 waits behind T-8 (HITL)') })
    // Answered early: the set-aside work is free again, so the step is not skipped. It starts, and takes that work in.
    const freed = [done('T-8'), t('T-9'), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), L(['T-2', 'T-9'])]
    expect(planStep(at(2, { aside }), world(freed))).toMatchObject({ kind: 'enterSlice' })
    expect(setAsideOf(at(2, { aside }), world(freed), ['T-3'])).toEqual({})
    expect(planStep(at(2, { aside, phase: 'implementing', tickets: ['T-3'] }), world(freed))).toEqual({ kind: 'takeIn', tickets: { 'T-2': ['T-3'], 'T-9': ['T-3'] } })
    // …also when a finished blocker's PR is still to land in front of it: the step lands that for a ticket it took in.
    const unlanded = [done('T-8'), done('T-9'), t('T-2', { blockedBy: ['T-9'] }), L(['T-2'])]
    const pr9 = { prs: [{ key: 'PR-9', ticketKey: 'T-9', status: 'open' as const }] }
    expect(planStep(at(2, { aside }), world(unlanded, pr9))).toMatchObject({ kind: 'enterSlice' })
    expect(planStep(at(2, { aside, phase: 'implementing', tickets: ['T-3'] }), world(unlanded, pr9))).toEqual({ kind: 'takeIn', tickets: { 'T-2': ['T-3'] } })
    expect(planStep(at(2, { aside, phase: 'implementing', tickets: ['T-3', 'T-2'], takenIn: { 'T-2': ['T-3'] } }), world(unlanded, pr9))).toEqual({ kind: 'landTakenIn', prs: ['PR-9'] })
    // A set-aside ticket that still can't run — it waits behind a ticket paused by hand — is not taken in: the step says what it stands on.
    const stuck = [done('T-8'), t('T-9', { hitl: true, paused: true }), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), L(['T-2', 'T-9'])]
    expect(planStep(at(2, { aside, phase: 'implementing', tickets: ['T-3'] }), world(stuck))).toMatchObject({ kind: 'pause', reason: 'blocked-outside', detail: expect.stringContaining('T-3 waits behind T-9, which is paused by hand') })
    // …while a ticket of a step still to come that the early answer freed just runs there.
    expect(planStep(at(0), world([done('T-8'), done('T-9'), t('T-2'), t('T-3')]))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-2'] })
  })

  it('between steps, sets aside held work that no step still to come holds — left out of the plan, or filed before the run', () => {
    const X = t('T-20', { blockers: ['T-8'], blockedBy: ['T-8'], createdAt: '2026-01-01T00:00:00.000Z' })
    expect(planStep(at(2), world([H, R, B, X, t('T-3')]))).toEqual({ kind: 'setAside', tickets: { 'T-2': ['T-8'], 'T-9': ['T-8'], 'T-20': ['T-8'] } })
    // B's step is still to come: B is its step's to set aside.
    expect(planStep(at(0), world([H, R, B, X, t('T-3')]))).toEqual({ kind: 'setAside', tickets: { 'T-9': ['T-8'], 'T-20': ['T-8'] } })
    // Recorded once.
    expect(planStep(at(2, { aside: { ...aside, 'T-20': ['T-8'] } }), world([H, R, B, X, t('T-3')])).kind).toBe('enterSlice')
    // Never a stray: the run takes it up as set-aside work.
    const filed = { ...R, createdAt: AT, blockers: [], frontier: true }
    expect(strayTickets(at(4), { tickets: [filed], prs: [] })).toEqual(['T-9'])
    expect(strayTickets(at(4, { aside }), { tickets: [filed], prs: [] })).toEqual([])
  })

  describe('a finished blocker whose PR is still to land (TICK-2141)', () => {
    // H is answered with code; B, right behind it, reads as free — but the tip does not hold that code yet.
    const answered = done('T-8', { hitl: true })
    const free = t('T-2', { blockedBy: ['T-8'] })
    const open = [{ key: 'PR-8', ticketKey: 'T-8', status: 'open' as const }]
    const merged = [{ ...open[0]!, status: 'merged' as const }]

    it('sets the ticket aside behind it, and skips a step with nothing else to start', () => {
      expect(setAsideOf(at(0), world([answered, free], { prs: open }), ['T-2'])).toEqual({ 'T-2': ['T-8'] })
      expect(setAsideOf(at(0), world([answered, free], { prs: merged }), ['T-2'])).toEqual({})
      expect(planStep(at(0), world([answered, free, t('T-3')], { prs: open }))).toMatchObject({ kind: 'skipPlanStep', aside: { 'T-2': ['T-8'] }, reason: 'T-2 waits for the pull request of T-8 to land — set aside; the run takes it up after its last step' })
      expect(planStep(at(0), world([answered, free, t('T-3')], { prs: merged }))).toMatchObject({ kind: 'enterPlanStep', tickets: ['T-2'] })
    })

    it('still holds the step for a ticket that also waits behind an open one no HITL ticket holds', () => {
      const both = t('T-2', { blockedBy: ['T-8', 'T-4'], blockers: ['T-4'] })
      expect(setAsideOf(at(0), world([answered, t('T-4', { status: 'in_progress', frontier: false }), both], { prs: open }), ['T-2'])).toEqual({})
    })

    it('neither starts nor counts it in its step while the others work, and ends the step without it', () => {
      const working = t('T-3', { status: 'in_progress', frontier: false })
      const wait = planStep(inStep(['T-3', 'T-2'], { dispatched: { 'T-3': AT } }), world([answered, free, working], { prs: open }))
      expect(wait).toMatchObject({ kind: 'wait', note: 'T-2 waits for the pull request of T-8 to land — set aside when the step ends' })
      const prs = [...open, { key: 'PR-3', ticketKey: 'T-3', status: 'open' as const }]
      expect(planStep(inStep(['T-3', 'T-2'], { dispatched: { 'T-3': AT } }), world([answered, free, done('T-3')], { prs }))).toMatchObject({ kind: 'nextPlanStep', aside: { 'T-2': ['T-8'] } })
    })

    it('sets aside with it a ticket of the same step it blocks, in either order', () => {
      const tickets = [answered, free, t('T-3', { blockers: ['T-2'], blockedBy: ['T-2'], frontier: false }), done('T-1')]
      for (const keys of [['T-2', 'T-3'], ['T-3', 'T-2']]) expect(setAsideOf(at(0), world(tickets, { prs: open }), keys)).toEqual({ 'T-2': ['T-8'], 'T-3': ['T-2'] })
      const both: RunPlan = { steps: [step('s1', 'implement', ['T-3', 'T-2']), step('s2', 'merge')] }
      expect(planStep(loop({ plan: both, checkpoints: { start: 'sha-0' } }), world(tickets, { prs: open }))).toMatchObject({
        kind: 'skipPlanStep',
        reason: 'T-2, T-3 wait for the pull request of T-8 to land — set aside; the run takes them up after its last step',
      })
    })

    it('starts, checks in with and replaces no orchestrator for it alone', () => {
      const own = ['T-2', 'T-4', 'T-5', 'T-6']
      const group: RunPlan = { steps: [{ ...step('s1', 'implement', [...own, 'T-3']), groups: [own] }, step('s2', 'merge')] }
      const working = t('T-3', { status: 'in_progress', frontier: false })
      const tickets = [answered, free, done('T-4'), done('T-5'), done('T-6'), working]
      const base = { plan: group, phase: 'implementing' as const, tickets: [...own, 'T-3'], dispatched: { 'T-3': AT } }
      const out = (watch = { stoppedSince: '', nudgedAt: '' }) => [{ tickets: own, dispatchedAt: AT, agent: 'o', paneId: 'p', runs: 1, watch }]
      const long = { stoppedSince: '2026-12-30T08:00:00.000Z', nudgedAt: '' }
      expect(planStep(loop(base), world(tickets, { prs: open })).kind).toBe('wait')
      expect(planStep(loop({ ...base, orchestrators: out(long) }), world(tickets, { prs: open, orchestrators: { 0: 'stopped' } })).kind).toBe('wait')
      expect(planStep(loop({ ...base, orchestrators: out(long) }), world(tickets, { prs: open, orchestrators: { 0: 'gone' } })).kind).toBe('wait')
      // With its blocker landed it is the orchestrator's again.
      expect(planStep(loop(base), world(tickets, { prs: merged }))).toMatchObject({ kind: 'dispatchOrchestrators', shares: [['T-2']] })
    })

    it('refuses an orchestrator\'s claim of it, and not as a wait', () => {
      const group: RunPlan = { steps: [{ ...step('s1', 'implement', ['T-2', 'T-3', 'T-4', 'T-5']), groups: [['T-2', 'T-3', 'T-4', 'T-5']] }, step('s2', 'merge')] }
      const state = loop({ plan: group, phase: 'implementing', tickets: ['T-2', 'T-3', 'T-4', 'T-5'] })
      const tickets = [answered, free, t('T-3'), t('T-4'), t('T-5')]
      expect(claimVerdict(state, { tickets, prs: open }, 'T-2')).toMatchObject({ ok: false, status: 409, wait: false, message: expect.stringContaining('the pull request of T-8') })
      expect(claimVerdict(state, { tickets, prs: open }, 'T-3')).toMatchObject({ ok: true })
      expect(claimVerdict(state, { tickets, prs: merged }, 'T-2')).toMatchObject({ ok: true })
    })
  })

  describe('an orchestrator\'s ticket behind an open HITL ticket (TICK-2148)', () => {
    // T-2 waits behind H; T-3 runs as its own agent, so the step goes on.
    const own = ['T-2', 'T-4', 'T-5', 'T-6']
    const group: RunPlan = { steps: [{ ...step('s1', 'implement', [...own, 'T-3']), groups: [own] }, step('s2', 'merge')] }
    const held = t('T-2', { blockers: ['T-8'], blockedBy: ['T-8'] })
    const working = t('T-3', { status: 'in_progress', frontier: false })
    const rest = [done('T-4'), done('T-5'), done('T-6'), working]
    const base = { plan: group, phase: 'implementing' as const, tickets: [...own, 'T-3'], dispatched: { 'T-3': AT } }
    const long = { stoppedSince: '2026-12-30T08:00:00.000Z', nudgedAt: '' }
    const out = (patch: Partial<AutoLoop['orchestrators'][number]> = {}) => [{ tickets: own, dispatchedAt: AT, agent: 'o', paneId: 'p', runs: 1, watch: { stoppedSince: '', nudgedAt: '' }, ...patch }]

    it('starts, checks in with, replaces and pauses on none while every open ticket of its group waits so', () => {
      const tickets = [H, held, ...rest]
      const wait = { kind: 'wait', note: 'T-2 waits behind T-8 — set aside when the step ends' }
      expect(planStep(loop(base), world(tickets))).toMatchObject(wait)
      expect(planStep(loop({ ...base, orchestrators: out() }), world(tickets, { orchestrators: { 0: 'stopped' } }))).toMatchObject(wait)
      expect(planStep(loop({ ...base, orchestrators: out({ watch: long }) }), world(tickets, { orchestrators: { 0: 'stopped' } }))).toMatchObject(wait)
      expect(planStep(loop({ ...base, orchestrators: out({ watch: long }) }), world(tickets, { orchestrators: { 0: 'gone' } }))).toMatchObject(wait)
      // Three went away before: not a fourth, and no `orchestrator-failed`.
      expect(planStep(loop({ ...base, orchestrators: out({ dispatchedAt: '', runs: 3 }) }), world(tickets))).toMatchObject(wait)
    })

    it('nor when the ticket also waits behind one the answer cannot free, which the step does not set aside', () => {
      const both = t('T-2', { blockers: ['T-8', 'X-1'], blockedBy: ['T-8', 'X-1'] })
      const tickets = [H, both, ...rest]
      expect(setAsideOf(at(0), world(tickets), ['T-2'])).toEqual({})
      expect(planStep(loop(base), world(tickets))).toMatchObject({ kind: 'wait', note: 'T-2 waits behind T-8' })
    })

    it('runs it once the answer is in — after its code landed, when it has any', () => {
      const answered = [done('T-8', { hitl: true }), t('T-2', { blockedBy: ['T-8'] }), ...rest]
      const pr = (status: 'open' | 'merged') => ({ prs: [{ key: 'PR-8', ticketKey: 'T-8', status }] })
      expect(planStep(loop(base), world(answered, pr('open'))).kind).toBe('wait')
      for (const landed of [{}, pr('merged')]) {
        expect(planStep(loop(base), world(answered, landed))).toMatchObject({ kind: 'dispatchOrchestrators', shares: [['T-2']] })
        // The orchestrator that finished the rest is checked in with for it, or replaced when gone.
        expect(planStep(loop({ ...base, orchestrators: out({ watch: long }) }), world(answered, { ...landed, orchestrators: { 0: 'stopped' } }))).toEqual({ kind: 'nudgeOrchestrator', index: 0 })
        expect(planStep(loop({ ...base, orchestrators: out({ watch: long }) }), world(answered, { ...landed, orchestrators: { 0: 'gone' } }))).toMatchObject({ kind: 'restartOrchestrator', index: 0 })
      }
    })

    it('watches the orchestrator as before while its group has other work', () => {
      const tickets = [H, held, t('T-4', { status: 'in_progress', frontier: false }), done('T-5'), done('T-6'), working]
      const state = loop({ ...base, dispatched: { 'T-3': AT, 'T-4': AT }, orchestrators: out({ watch: long }) })
      expect(planStep(state, world(tickets, { orchestrators: { 0: 'stopped' } }))).toEqual({ kind: 'nudgeOrchestrator', index: 0 })
    })

    it('watches it for a ticket in flight that a HITL ticket came to block', () => {
      const state = loop({ ...base, dispatched: { 'T-3': AT, 'T-2': AT }, orchestrators: out({ watch: long }) })
      expect(planStep(state, world([H, { ...held, status: 'in_progress' }, ...rest], { orchestrators: { 0: 'stopped' } }))).toEqual({ kind: 'nudgeOrchestrator', index: 0 })
    })

    it('starts none for a ticket behind one set aside earlier, the answer already in: the step takes that one in (TICK-2058)', () => {
      const tickets = [done('T-8'), t('T-9'), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), ...rest]
      const state = { ...base, aside: { 'T-9': ['T-8'] } }
      expect(planStep(loop(state), world(tickets))).toEqual({ kind: 'takeIn', tickets: { 'T-9': ['T-2'] } })
      // Taken in, T-9 goes out as its own agent — and no orchestrator starts for the ticket that waits behind it.
      const took = { ...state, tickets: [...base.tickets, 'T-9'], takenIn: { 'T-9': ['T-2'] } }
      expect(planStep(loop(took), world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-9'] })
      const out9 = [done('T-8'), t('T-9', { status: 'in_progress', frontier: false }), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), ...rest]
      expect(planStep(loop({ ...took, dispatched: { 'T-9': AT } }), world(out9)).kind).toBe('wait')
    })

    it('keeps the ticket in its own group\'s share, and starts no session for a group that only waits', () => {
      const two = ['T-12', 'T-13', 'T-14', 'T-15']
      const plan: RunPlan = { steps: [{ ...step('s1', 'implement', [...own, ...two]), groups: [own, two] }, step('s2', 'merge')] }
      const state = { plan, phase: 'implementing' as const, tickets: [...own, ...two] }
      const behindH = (k: string) => t(k, { blockers: ['T-8'], blockedBy: ['T-8'] })
      const free = own.map((k) => t(k))
      // One of the second group waits: its share still names it.
      expect(planStep(loop(state), world([H, ...free, behindH('T-12'), t('T-13'), t('T-14'), t('T-15')]))).toEqual({ kind: 'dispatchOrchestrators', shares: [own, two] })
      // All of it waits: its slot is made, and its session starts once one is free.
      expect(planStep(loop(state), world([H, ...free, ...two.map(behindH)]))).toEqual({ kind: 'dispatchOrchestrators', shares: [own, two], later: [1] })
      const made = [out()[0]!, { ...out()[0]!, tickets: two, dispatchedAt: '', runs: 0 }]
      expect(planStep(loop({ ...state, orchestrators: made }), world([H, ...free, ...two.map(behindH)], { orchestrators: { 0: 'working' } })).kind).toBe('wait')
      expect(planStep(loop({ ...state, orchestrators: made }), world([done('T-8'), ...free, ...two.map((k) => t(k))], { orchestrators: { 0: 'working' } }))).toEqual({ kind: 'dispatchOrchestrator', index: 1 })
    })
  })

  describe('past the last step', () => {
    const end = (patch: Partial<AutoLoop> = {}) => at(4, { aside, ...patch })
    const waiting = (tickets: AutoWorldTicket[]) => {
      const pause = planStep(end(), world(tickets))
      if (pause.kind !== 'pause') throw new Error(pause.kind)
      return end({ paused: { reason: pause.reason, detail: pause.detail, at: AT } })
    }

    it('waits on the HITL ticket that holds AFK work, and names it and what waits behind it', () => {
      const tickets = [H, R, B, done('T-3')]
      expect(planStep(end(), world(tickets))).toEqual({ kind: 'pause', reason: 'waiting-human', detail: 'every step of the plan is done: T-2, T-9 wait behind T-8 (HITL): work it and the run takes them up' })
      expect(planStep(waiting(tickets), world(tickets))).toMatchObject({ kind: 'wait', pending: ['T-8'] })
      expect(humanWait(waiting(tickets), tickets)).toEqual({ tickets: ['T-8'], only: true })
      expect(hitlStandstill(waiting(tickets), tickets)).toEqual(['T-8'])
    })

    it('waits only while one does: with none, the build ends as before', () => {
      // A HITL ticket that holds nothing: the final review.
      expect(planStep(at(4), world([human('T-8'), done('T-3')]))).toMatchObject({ kind: 'enterFinalReview' })
      // Nothing open at all: what was set aside is settled and dropped from the record, then the build ends.
      const allDone = world([done('T-8'), done('T-9'), done('T-2'), done('T-3')])
      expect(planStep(end(), allDone)).toEqual({ kind: 'setAside', tickets: {}, settled: ['T-2', 'T-9'] })
      expect(withAside(aside, {}, ['T-2', 'T-9'])).toEqual({})
      expect(planStep(end({ aside: {} }), allDone)).toMatchObject({ kind: 'enterFinalReview', report: true })
      // With nothing left of it, a run stopped here has nothing to continue.
      expect(planResumePoint(end({ aside: {} }), AT)).toBeNull()
    })

    it('after the answer, runs what it freed in a round of its own — and what that round\'s merge frees in the next', () => {
      const freed = [done('T-8'), t('T-9'), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), done('T-3')]
      expect(planStep(waiting([H, R, B, done('T-3')]), world(freed))).toEqual({ kind: 'takeUp', tickets: ['T-9'] })
      const round = takeUp(waiting([H, R, B, done('T-3')]), ['T-9'], AT)
      expect(round).toMatchObject({ phase: 'fixing', fixTickets: ['T-9'], strayRound: true, paused: null, takenUp: ['T-9'], cursor: 4 })
      expect(planStep(round, world(freed))).toEqual({ kind: 'dispatchTickets', keys: ['T-9'] })
      // R done, its PR still open: it lands before B starts.
      const prs = [{ key: 'PR-9', ticketKey: 'T-9', status: 'open' as const }]
      const rDone = [done('T-8'), done('T-9'), t('T-2', { blockedBy: ['T-9'] }), done('T-3')]
      expect(planStep(end({ takenUp: ['T-9'] }), world(rDone, { prs }))).toEqual({ kind: 'takeUp', tickets: ['T-9'] })
      // Merged: R is settled, and B — free now — is the next round.
      const merged = world(rDone, { prs: [{ ...prs[0]!, status: 'merged' }] })
      expect(planStep(end({ takenUp: ['T-9'] }), merged)).toEqual({ kind: 'setAside', tickets: {}, settled: ['T-9'] })
      expect(planStep(end({ aside: { 'T-2': ['T-8'] }, takenUp: ['T-9'] }), merged)).toEqual({ kind: 'takeUp', tickets: ['T-2'] })
    })

    it('lands the PR of a HITL ticket answered with code before the work behind it starts', () => {
      const prs = [{ key: 'PR-8', ticketKey: 'T-8', status: 'open' as const }]
      const answered = [done('T-8', { hitl: true }), t('T-9', { blockedBy: ['T-8'] }), B, done('T-3')]
      expect(planStep(end(), world(answered, { prs }))).toEqual({ kind: 'takeUp', tickets: ['T-8'] })
    })

    it('a run asked to stop does not wait or take work up: it turns off, and Continue plan still has what was set aside', () => {
      const tickets = [H, R, B, done('T-3')]
      expect(planStep(end({ stopRequested: true }), world(tickets))).toEqual({ kind: 'turnOff' })
      const resume = planResumePoint(waiting(tickets), AT)!
      expect(resume).toMatchObject({ cursor: 4, aside })
      const log = plan.steps.map((s) => ({ stepId: s.id, kind: s.kind, tickets: [], fixTickets: [], prs: [], reviewKey: null, skipped: '', startedAt: AT, endedAt: AT }))
      expect(resumePlanRun({ ...resume, planLog: log }, plan)).toMatchObject({ cursor: 4, aside })
      // With nothing set aside, past the last step there is nothing to continue.
      expect(planResumePoint(at(4), AT)).toBeNull()
      expect(resumeHasWork({ cursor: 4, aside }, plan)).toBe(true)
      expect(resumeHasWork({ cursor: 4, aside: {} }, plan)).toBe(false)
      expect(resumeHasWork({ cursor: 3, aside: {} }, plan)).toBe(true)
    })

    it('lands the PR of a taken-up ticket a round cut short left open, though nothing waits behind it', () => {
      // B was taken up, the run was stopped mid-round, and its session finished with the PR open.
      const prs = [{ key: 'PR-2', ticketKey: 'T-2', status: 'open' as const }]
      const tickets = [done('T-8'), done('T-9'), done('T-2'), done('T-3')]
      expect(planStep(end({ aside: { 'T-2': ['T-8'] }, takenUp: ['T-9', 'T-2'] }), world(tickets, { prs }))).toEqual({ kind: 'takeUp', tickets: ['T-2'] })
      // …also once the record no longer holds it.
      expect(planStep(end({ aside: {}, takenUp: ['T-9', 'T-2'] }), world(tickets, { prs }))).toEqual({ kind: 'takeUp', tickets: ['T-2'] })
      // Landed: the build ends.
      expect(planStep(end({ aside: {}, takenUp: ['T-9', 'T-2'] }), world(tickets, { prs: [{ ...prs[0]!, status: 'merged' }] }))).toMatchObject({ kind: 'enterFinalReview' })
    })

    it('waits for a set-aside ticket that is already in progress, and never dispatches it twice', () => {
      // Continue plan while the session of the earlier run still works R.
      const tickets = [done('T-8'), t('T-9', { status: 'in_progress', frontier: false }), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), done('T-3')]
      expect(planStep(end(), world(tickets))).toMatchObject({ kind: 'wait', pending: ['T-9'], note: 'T-2 was set aside, and waits behind T-9, in progress or claimed: the run takes it up once that is finished; T-9 was set aside, and is being worked already: the run waits for it' })
    })

    it('waits for Unpause on a set-aside ticket paused by hand, as a step does', () => {
      const tickets = [done('T-8'), done('T-9'), t('T-2', { hitl: true, paused: true }), done('T-3')]
      expect(planStep(end({ aside: { 'T-2': ['T-8'] } }), world(tickets))).toEqual({ kind: 'pause', reason: 'waiting-human', detail: 'every step of the plan is done: T-2 was set aside, and is paused by hand: unpause it and the run takes it up' })
    })

    describe('a set-aside ticket whose answer is in, still behind something else (TICK-2142)', () => {
      const r = (...blockers: string[]) => t('T-9', { blockers, blockedBy: blockers, frontier: !blockers.length })
      const mine = { aside: { 'T-9': ['T-8'] } }
      const H8 = done('T-8', { hitl: true })
      const busy = (key: string, patch: Partial<AutoWorldTicket> = {}) => t(key, { status: 'in_progress', frontier: false, claimed: true, ...patch })
      const paused = { hitl: true, paused: true, frontier: false }

      it.each([
        { name: 'an AFK ticket launched by hand', tickets: [H8, busy('T-5'), r('T-5')], by: ['T-5'] },
        { name: 'one claimed by hand and not started', tickets: [H8, t('T-5', { claimed: true, frontier: false }), r('T-5')], by: ['T-5'] },
        { name: 'its HITL ticket, handed to agents while its session works', tickets: [busy('T-8'), r('T-8')], by: ['T-8'] },
        { name: 'one further up the chain', tickets: [H8, busy('T-5'), t('T-6', { blockers: ['T-5'] }), r('T-6', 'T-5')], by: ['T-5'] },
        { name: 'a HITL ticket that work in progress still blocks', tickets: [busy('T-5'), human('T-8', { blockers: ['T-5'] }), r('T-8', 'T-5')], by: ['T-5'], says: "T-9 waits behind T-8 (HITL), which can't be worked yet: T-5 is still open" },
      ])('waits for $name', ({ tickets, by, says }) => {
        expect(planStep(end(mine), world(tickets))).toEqual({ kind: 'wait', pending: by, note: says ?? `T-9 was set aside, and waits behind ${by.join(', ')}, in progress or claimed: the run takes it up once that is finished` })
        // The run was paused on the answer that is in now: that pause comes off, and it asks nothing of the human.
        expect(planStep(end({ ...mine, paused: { reason: 'waiting-human', detail: 'T-9 waits behind T-8', at: AT } }), world(tickets))).toMatchObject({ kind: 'wait', pending: by, clearsPause: true })
      })

      it('waits for a set-aside ticket someone claimed', () => {
        expect(planStep(end(mine), world([H8, t('T-9', { claimed: true, frontier: false })]))).toMatchObject({ kind: 'wait', pending: ['T-9'], note: 'T-9 was set aside, and is being worked already: the run waits for it' })
      })

      it.each([
        { name: 'a ticket paused by hand', tickets: [H8, t('T-5', paused), r('T-5')], says: "T-9 was set aside, and waits behind T-5, paused by hand: unpause it first" },
        { name: 'its own HITL ticket, paused', tickets: [human('T-8', paused), r('T-8')], says: "T-9 was set aside, and waits behind T-8, paused by hand: unpause it first" },
        { name: "another project's ticket", tickets: [H8, r('X-1')], says: "T-9 was set aside, and waits behind X-1, which the run can't start: the run takes it up once that is finished" },
        { name: "the other side of a share's ticket", tickets: [H8, t('T-5', { frontier: false }), r('T-5')], says: "T-9 was set aside, and waits behind T-5, which the run can't start: the run takes it up once that is finished" },
        { name: 'tickets that block each other', tickets: [H8, t('T-5', { blockers: ['T-9', 'T-5'] }), r('T-5', 'T-9')], says: "T-9 was set aside, and can't be started: change what blocks it" },
        { name: 'one paused and one in progress', tickets: [H8, t('T-5', paused), busy('T-6'), r('T-5', 'T-6')], says: "T-9 was set aside, and waits behind T-5, paused by hand: unpause it first" },
      ])('pauses, and names it: $name', ({ tickets, says }) => {
        const pause = planStep(end(mine), world(tickets))
        expect(pause).toEqual({ kind: 'pause', reason: 'waiting-human', detail: `every step of the plan is done: ${says}` })
        if (pause.kind !== 'pause') return
        // The strip, the tab and the Running card say the same sentence (TICK-2154).
        expect(asideView(end({ ...mine, paused: { reason: pause.reason, detail: pause.detail, at: AT } }), tickets)!.text).toContain(says)
        // Written once: the next tick reads the same wait, and leaves the pause on.
        const again = planStep(end({ ...mine, paused: { reason: pause.reason, detail: pause.detail, at: AT } }), world(tickets))
        expect(again).toMatchObject({ kind: 'wait', note: pause.detail })
        expect(again).not.toHaveProperty('clearsPause')
      })

      it('names both a HITL ticket that holds work and a paused one, also while other set-aside work is in progress', () => {
        const other = t('T-6', { blockers: ['T-7'], blockedBy: ['T-7'] })
        const both = { aside: { ...mine.aside, 'T-6': ['T-7'] } }
        expect(planStep(end(both), world([H8, t('T-5', paused), r('T-5'), human('T-7'), other]))).toMatchObject({
          kind: 'pause',
          detail: 'every step of the plan is done: T-6 waits behind T-7 (HITL): work it and the run takes it up; T-9 was set aside, and waits behind T-5, paused by hand: unpause it first',
        })
        expect(planStep(end(both), world([H8, busy('T-9'), human('T-7'), other]))).toMatchObject({ kind: 'pause', detail: 'every step of the plan is done: T-6 waits behind T-7 (HITL): work it and the run takes it up' })
        // T-7 answered: the pause names what T-6 waits behind now, never the old answer.
        const stale = end({ ...both, paused: { reason: 'waiting-human', detail: 'T-6 waits behind T-7 (HITL)', at: AT } })
        expect(planStep(stale, world([H8, busy('T-9'), done('T-7', { hitl: true }), t('T-5', paused), t('T-6', { blockers: ['T-5'] })]))).toMatchObject({ kind: 'pause', detail: 'every step of the plan is done: T-6 was set aside, and waits behind T-5, paused by hand: unpause it first' })
      })

      it('records work behind a HITL ticket and something else once no step can hold it, so the answer never leaves it behind', () => {
        const inPlan: RunPlan = { steps: [step('s1', 'merge'), step('s2', 'implement', ['T-9'])] }
        for (const tickets of [[human('T-8'), t('T-5', paused), r('T-8', 'T-5')], [human('T-8'), r('T-8', 'X-1')]]) {
          // Past the last step, and before it when no step still to come holds it.
          expect(planStep(at(4), world(tickets))).toEqual({ kind: 'setAside', tickets: { 'T-9': ['T-8'] } })
          expect(heldWork({ plan, cursor: 0, aside: {}, runStartedAt: AT }, { tickets })).toEqual({ 'T-9': ['T-8'] })
          // A step still to come holds it: that step pauses over it.
          expect(heldWork({ plan: inPlan, cursor: 0, aside: {}, runStartedAt: AT }, { tickets })).toEqual({})
        }
      })

      // The answer comes while the plan still has steps to go (TICK-2157): the record made before it is what names the other blocker at the end.
      it.each([
        { name: 'a ticket paused by hand', five: [t('T-5', paused)], says: 'T-9 was set aside, and waits behind T-5, paused by hand: unpause it first' },
        { name: "another project's ticket", five: [], says: "T-9 was set aside, and waits behind T-5, which the run can't start: the run takes it up once that is finished" },
        { name: "the other side of a share's ticket", five: [t('T-5', { frontier: false })], says: "T-9 was set aside, and waits behind T-5, which the run can't start: the run takes it up once that is finished" },
      ])('answered before the last step ends, work in no step still ends the plan in the pause that names $name', ({ five, says }) => {
        const only: RunPlan = { steps: [step('s1', 'implement', ['T-1'])] }
        const before = planStep(loop({ plan: only, checkpoints: { start: 'sha-0' } }), world([human('T-8'), t('T-1'), ...five, r('T-8', 'T-5')]))
        const recorded = before.kind === 'setAside' ? before.tickets : {}
        // T-8 is answered while T-1 runs; then the last step ends.
        const past = loop({ plan: only, cursor: 1, checkpoints: { start: 'sha-0' }, aside: withAside({}, recorded) })
        expect(planStep(past, world([H8, done('T-1'), ...five, r('T-5')]))).toEqual({ kind: 'pause', reason: 'waiting-human', detail: `every step of the plan is done: ${says}` })
      })

      // Filed and answered inside the last step (TICK-2158): no look between steps saw the hold, but the answered ticket is still in the work's chain of blockers, finished after it was filed.
      describe('filed while the last step runs, its HITL ticket answered before that step ends', () => {
        const only: RunPlan = { steps: [step('s1', 'implement', ['T-1'])] }
        const DURING = '2026-12-30T10:05:00.000Z'
        const LATER = '2026-12-30T10:10:00.000Z'
        const answered = (at: string) => done('T-8', { hitl: true, completedAt: at })
        const A8 = answered(LATER)
        const past = (patch: Partial<AutoLoop> = {}) => loop({ plan: only, cursor: 1, checkpoints: { start: 'sha-0' }, ...patch })
        /** Filed during the run behind T-8, and still behind `open`. */
        const filed = (open: string[], patch: Partial<AutoWorldTicket> = {}) => t('T-9', { blockers: open, blockedBy: ['T-8', ...open], frontier: false, createdAt: DURING, ...patch })
        const T5 = t('T-5', paused)

        it.each([
          { name: 'a ticket paused by hand', five: [T5], says: 'T-9 was set aside, and waits behind T-5, paused by hand: unpause it first' },
          { name: "another project's ticket", five: [], says: "T-9 was set aside, and waits behind T-5, which the run can't start: the run takes it up once that is finished" },
          { name: "the other side of a share's ticket", five: [t('T-5', { frontier: false })], says: "T-9 was set aside, and waits behind T-5, which the run can't start: the run takes it up once that is finished" },
        ])('the plan ends in the pause that names $name', ({ five, says }) => {
          const board = world([A8, done('T-1'), ...five, filed(['T-5'])])
          const recorded = planStep(past(), board)
          expect(recorded).toEqual({ kind: 'setAside', tickets: { 'T-9': ['T-8'] } })
          const aside = recorded.kind === 'setAside' ? recorded.tickets : {}
          expect(planStep(past({ aside }), board)).toEqual({ kind: 'pause', reason: 'waiting-human', detail: `every step of the plan is done: ${says}` })
        })

        it('through a ticket filed with it, too', () => {
          const between = t('T-7', { blockers: ['T-5'], blockedBy: ['T-8', 'T-5'], frontier: false, createdAt: DURING })
          const last = filed(['T-7', 'T-5'], { blockedBy: ['T-7'] })
          expect(heldWork(past(), { tickets: [A8, T5, between, last] })).toEqual({ 'T-7': ['T-8'], 'T-9': ['T-8'] })
          // …finished itself by then.
          const over = done('T-7', { blockedBy: ['T-8'], completedAt: LATER })
          expect(heldWork(past(), { tickets: [A8, T5, over, filed(['T-5'], { blockedBy: ['T-7', 'T-5'] })] })).toEqual({ 'T-9': ['T-8'] })
        })

        it('as the run is turned off inside that step, for Continue plan', () => {
          expect(heldWork(past({ cursor: 0 }), { tickets: [A8, t('T-1', { status: 'in_progress' }), T5, filed(['T-5'])] })).toEqual({ 'T-9': ['T-8'] })
        })

        it.each([
          { name: 'no HITL ticket ever held', nine: filed(['T-5'], { blockedBy: ['T-5'] }) },
          { name: 'only a finished AFK ticket was in front of', nine: filed(['T-5'], { blockedBy: ['T-1', 'T-5'] }) },
          { name: 'is HITL itself', nine: filed(['T-5'], { hitl: true }) },
        ])('never work that $name: the plan ends as before', ({ nine }) => {
          const board = world([A8, done('T-1', { completedAt: LATER }), T5, nine])
          expect(heldWork(past(), board)).toEqual({})
          expect(['finishPlan', 'enterFinalReview']).toContain(planStep(past(), board).kind)
        })

        it('nor work whose HITL ticket was answered before it was filed, or before the run: that one never held it here', () => {
          const old = '2026-12-29T10:00:00.000Z'
          expect(planStep(past(), world([answered(old), done('T-1'), T5, filed(['T-5'])])).kind).toBe('finishPlan')
          expect(heldWork(past(), { tickets: [answered(DURING), T5, filed(['T-5'], { createdAt: LATER })] })).toEqual({})
          expect(heldWork(past(), { tickets: [answered(old), T5, filed(['T-5'], { createdAt: '2026-12-28T10:00:00.000Z' })] })).toEqual({})
          // Nor through a blocker that was finished before it was filed.
          const over = done('T-7', { blockedBy: ['T-8'], completedAt: old })
          expect(heldWork(past(), { tickets: [A8, T5, over, filed(['T-5'], { blockedBy: ['T-7', 'T-5'] })] })).toEqual({})
        })

        it('work the answer freed is a stray, as ever', () => {
          expect(planStep(past(), world([A8, done('T-1'), filed([], { frontier: true })]))).toEqual({ kind: 'pickUpStrays', tickets: ['T-9'] })
        })

        it('and a ticket of a step still to come is that step\'s', () => {
          const inPlan: RunPlan = { steps: [step('s1', 'merge'), step('s2', 'implement', ['T-9'])] }
          expect(heldWork(past({ plan: inPlan, cursor: 0 }), { tickets: [A8, T5, filed(['T-5'])] })).toEqual({})
        })
      })

      it('takes it up once that is finished, and a run asked to stop does not wait', () => {
        expect(planStep(end(mine), world([H8, done('T-5'), r()]))).toEqual({ kind: 'takeUp', tickets: ['T-9'] })
        expect(planStep(end({ ...mine, stopRequested: true }), world([H8, busy('T-5'), r('T-5')]))).toEqual({ kind: 'turnOff' })
      })
    })

    it('runs an AFK ticket a set-aside ticket waits behind that nobody else would — the HITL ticket handed to agents after all', () => {
      // H loses its HITL tag: it holds nothing by the rule any more, and no step names it.
      const tickets = [t('T-8', { createdAt: '2026-01-01T00:00:00.000Z' }), R, B, done('T-3')]
      expect(planStep(end(), world(tickets))).toEqual({ kind: 'takeUp', tickets: ['T-8'] })
    })

    it('with two HITL tickets, runs what the answered one freed and then waits for the other', () => {
      const other = [human('T-7'), t('T-6', { blockers: ['T-7'], blockedBy: ['T-7'], frontier: false })]
      const both = { ...aside, 'T-6': ['T-7'] }
      const freed = [done('T-8'), t('T-9'), t('T-2', { blockers: ['T-9'], blockedBy: ['T-9'], frontier: false }), done('T-3'), ...other]
      expect(planStep(end({ aside: both }), world(freed))).toEqual({ kind: 'takeUp', tickets: ['T-9'] })
      const rest = [done('T-8'), done('T-9'), done('T-2'), done('T-3'), ...other]
      expect(planStep(end({ aside: { 'T-6': ['T-7'] } }), world(rest))).toMatchObject({ kind: 'pause', reason: 'waiting-human', detail: 'every step of the plan is done: T-6 waits behind T-7 (HITL): work it and the run takes it up' })
    })

    it('runs a taken-up ticket as its step said', () => {
      const own: RunPlan = { steps: [{ ...step('s1', 'implement', ['T-2']), runners: { 'T-2': { model: 'sonnet', effort: 'low' } } }] }
      const round = takeUp(loop({ plan: own, cursor: 1, aside }), ['T-2', 'T-9'], AT)
      expect(runnerFor(round, 'T-2')).toEqual({ model: 'sonnet', effort: 'low' })
      expect(runnerFor(round, 'T-9')).toEqual({ model: round.orchestration.model, effort: round.orchestration.effort })
    })
  })
})

describe('Continue plan\'s check — the work the continued run holds (TICK-2143)', () => {
  const r = t('R', { blockers: ['H'] })

  it('holds what the stopped run set aside, while it is open and still the project\'s — its answer in or not', () => {
    expect(heldAtResume({ R: ['H'] }, [human('H'), r])).toEqual(['H', 'R'])
    expect(heldAtResume({ R: ['H'] }, [done('H'), t('R')])).toEqual(['R'])
    expect(heldAtResume({ R: ['H'] }, [done('H'), done('R')])).toEqual([])
    expect(heldAtResume({ R: ['H'] }, [t('X')])).toEqual([])
  })

  it('holds what waits behind an open HITL ticket, though the run had not recorded it — not what the answer alone would not free', () => {
    expect(heldAtResume({}, [human('H'), r, t('X')])).toEqual(['H', 'R'])
    // A HITL ticket with nothing behind it, another project's ticket in the chain, one paused by hand, one in work.
    expect(heldAtResume({}, [human('H'), t('X')])).toEqual([])
    expect(heldAtResume({}, [human('H'), t('R', { blockers: ['H', 'OTHER'] })])).toEqual(['H'])
    expect(heldAtResume({}, [human('H', { blockers: ['OTHER'] }), t('R', { blockers: ['H', 'OTHER'] })])).toEqual([])
    expect(heldAtResume({}, [human('H'), r, t('P', { hitl: true, paused: true, blockers: ['H'] })])).toEqual(['H', 'R'])
    expect(heldAtResume({}, [human('H'), r, t('W', { status: 'in_progress', blockers: ['H'] })])).toEqual(['H', 'R'])
  })

  it('takes a held blocker wherever the plan has it: in no step, in a finished one, or in one still to come', () => {
    const tickets = [{ key: 'R', status: 'todo' as const, blockedBy: [] }, { key: 'B', status: 'todo' as const, blockedBy: ['R'] }]
    const out: RunPlan = { steps: [step('s1', 'implement', ['A']), step('s2', 'implement', ['B'])] }
    expect(planProblems(out, tickets, { frozen: 1 })).toHaveLength(1)
    expect(planProblems(out, tickets, { frozen: 1, held: ['R'] })).toEqual([])
    // In a finished step, with no merge between: the run takes it up last, and B after it.
    const ran: RunPlan = { steps: [step('s1', 'implement', ['R']), step('s2', 'implement', ['B'])] }
    expect(planProblems(ran, tickets, { frozen: 1, held: ['R'] })).toEqual([])
    // In a step the run still walks: B is set aside behind it, whatever their order (TICK-2147) — held, or the order counts as ever.
    const late: RunPlan = { steps: [step('s1', 'implement', ['B']), step('s2', 'merge'), step('s3', 'implement', ['R'])] }
    const same: RunPlan = { steps: [step('s1', 'implement', ['R', 'B'])] }
    for (const [p, refusal] of [[ran, 'merge step between'], [same, 'same step'], [late, 'runs later']] as const) {
      expect(planProblems(p, tickets, { held: ['R'] })).toEqual([])
      expect(planProblems(p, tickets)[0]!.message).toContain(refusal)
    }
  })

  it('records held work of a step still to come only when that step is too late for a ticket it blocks (TICK-2147)', () => {
    const b = t('B', { blockers: ['R', 'H'], blockedBy: ['R'] })
    const recorded = (steps: RunPlan['steps'], tickets = [human('H'), r, b]) => heldWork({ plan: { steps }, cursor: 0, aside: {}, runStartedAt: AT }, { tickets })
    const [inR, inB, m] = [step('r', 'implement', ['R']), step('b', 'implement', ['B']), step('m', 'merge')]
    expect(recorded([inB, m, inR])).toEqual({ R: ['H'] })
    expect(recorded([step('rb', 'implement', ['R', 'B'])])).toEqual({ R: ['H'] })
    expect(recorded([inR, inB])).toEqual({ R: ['H'] })
    // In time: its own step sets it aside, or runs it when the answer is early.
    expect(recorded([inR, m, inB])).toEqual({})
    // What it blocks is finished, or its answer is in already: nothing to hold.
    expect(recorded([inB, m, inR], [human('H'), r, done('B', { blockedBy: ['R'] })])).toEqual({})
    expect(recorded([inB, m, inR], [done('H'), t('R'), t('B', { blockers: ['R'], blockedBy: ['R'] })])).toEqual({})
  })
})

describe('the docs say how a plan goes past a step that waits for the operator (TICK-2079)', () => {
  const root = join(__dirname, '../../..')
  const row = readFileSync(join(root, 'CLAUDE.md'), 'utf8').split('\n').find((r) => r.includes('| **Run setup** tab |'))
  const section = readFileSync(join(root, '.claude/skills/jsuite/reference/features.md'), 'utf8').split(/^## /m).find((x) => x.includes('**Run setup / run plans**'))

  it.each([
    ['CLAUDE.md, the Run setup row', row],
    ["the jsuite skill's reference, Run setup / run plans", section],
  ])('%s', (_name, text) => {
    const said = text?.replace(/\*\*/g, '').replace(/\s+/g, ' ') ?? ''
    // The step ends with its tickets set aside; the later steps go on; the run waits last, then takes the work up.
    expect(said).toMatch(/goes past a step that waits for the operator, and finishes that work last/i)
    expect(said).toMatch(/open tickets all wait behind an open HITL ticket/)
    expect(said).toMatch(/skipped with a reason naming the HITL ticket/)
    expect(said).toMatch(/Past the last step the run waits for you only while an open HITL ticket holds AFK work/i)
    expect(said).toMatch(/left out of the plan|the plan left out/)
    expect(said).toMatch(/Continue plan/)
    // …and where it is kept, said and shown.
    for (const name of ['setAsideOf', 'lastStretch', 'takeUp', 'holdersOf', 'auto.aside', 'tickets-set-aside', 'tickets-taken-up', 'asideView']) expect(said).toContain(name)
  })
})
