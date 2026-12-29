import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { newAutoLoop, type AutoLoop, type PlanStepRecord } from '../app/utils/autoLoop'
import { DEFAULT_DISPATCH, newPlanStep, type PlanStep, type RunPlan, type TicketPrediction } from '../app/utils/runPlan'
import { asideView } from '../app/utils/setAside'
import { asideTicketText, minutesBetween, minutesText, planRunState, runHolds, queueMinutes, runSetupView, type RunSetupInput, type RunSetupTicketInput } from '../app/utils/runSetupView'

const AT = '2026-11-28T10:00:00.000Z'
const NOW = new Date('2026-11-28T10:30:00.000Z').getTime()

const ticket = (key: string, patch: Partial<RunSetupTicketInput> = {}): RunSetupTicketInput => ({ key, title: `Title of ${key}`, status: 'todo', hitl: false, pickedUpAt: null, completedAt: null, blockers: [], ...patch })
const bet = (minutes: number, patch: Partial<TicketPrediction> = {}): TicketPrediction => ({ weight: 'medium', minutes, risk: 'low', why: 'because', ...patch })
function plan(...steps: Array<Partial<PlanStep> & Pick<PlanStep, 'kind'>>): RunPlan {
  const p: RunPlan = { steps: [] }
  for (const s of steps) p.steps.push(newPlanStep(p, s.kind, s))
  return p
}
const record = (step: PlanStep, patch: Partial<PlanStepRecord> = {}): PlanStepRecord => ({ stepId: step.id, kind: step.kind, tickets: step.tickets, fixTickets: [], prs: [], reviewKey: null, skipped: '', startedAt: AT, endedAt: '2026-11-28T10:12:00.000Z', ...patch })
const running = (p: RunPlan, patch: Partial<AutoLoop>): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, plan: p, stepStartedAt: AT, ...patch })
const view = (p: RunPlan, tickets: RunSetupTicketInput[], patch: Partial<RunSetupInput> = {}) => runSetupView({ plan: p, auto: null, tickets, problems: [], wait: null, runDefault: DEFAULT_DISPATCH, now: NOW, ...patch })

// implement(A,B) → merge → implement(C) → merge → review
const five = () =>
  plan(
    { kind: 'implement', tickets: ['T-1', 'T-2'], predictions: { 'T-1': bet(12), 'T-2': bet(5) } },
    { kind: 'merge', verify: 'light', verifyWhy: 'two small tickets' },
    { kind: 'implement', tickets: ['T-3'], predictions: { 'T-3': bet(20) } },
    { kind: 'merge', verify: 'light' },
    { kind: 'review' },
  )
const fiveTickets = () => [ticket('T-1'), ticket('T-2'), ticket('T-3')]

describe('minutes', () => {
  it('reads as minutes, then hours', () => {
    expect(minutesText(null)).toBe('—')
    expect(minutesText(45)).toBe('45m')
    expect(minutesText(60)).toBe('1h')
    expect(minutesText(131)).toBe('2h 11m')
  })
  it('between two stamps is at least one, and null when a stamp is missing or they are out of order', () => {
    expect(minutesBetween(AT, '2026-11-28T10:00:20.000Z')).toBe(1)
    expect(minutesBetween(AT, '2026-11-28T10:12:00.000Z')).toBe(12)
    expect(minutesBetween(AT, null)).toBeNull()
    expect(minutesBetween('2026-11-28T11:00:00.000Z', AT)).toBeNull()
  })
  it('a queue takes as long as its busiest session', () => {
    expect(queueMinutes([10, 10, 10, 10], 4)).toBe(10)
    // Two sessions: 10 and 4 start; 6 follows the 4, 5 follows the 10.
    expect(queueMinutes([10, 4, 6, 5], 2)).toBe(15)
    expect(queueMinutes([], 3)).toBe(0)
  })
})

describe('planRunState', () => {
  it('is nothing for a plan that never ran', () => {
    expect(planRunState(null, five())).toEqual({ planRunning: false, loopRunning: false, resumeStart: null, canResume: false, pastLast: false, cursor: -1, frozen: 0 })
  })
  it('a running plan freezes the steps it has started — the one in progress too, once it left idle', () => {
    const p = five()
    expect(planRunState(running(p, { cursor: 2, phase: 'idle' }), p)).toMatchObject({ planRunning: true, cursor: 2, frozen: 2 })
    expect(planRunState(running(p, { cursor: 2, phase: 'implementing' }), p)).toMatchObject({ planRunning: true, cursor: 2, frozen: 3 })
  })
  it('the jButton loop is not a plan run', () => {
    expect(planRunState({ ...newAutoLoop(AT), enabled: true }, five())).toMatchObject({ planRunning: false, loopRunning: true, cursor: -1 })
  })
  it('a stopped run continues where the plan still matches it', () => {
    const p = five()
    const stopped: AutoLoop = { ...newAutoLoop(AT), resume: { plan: p, cursor: 2, planLog: [record(p.steps[0]!), record(p.steps[1]!)], checkpoints: {}, lastSliceDoc: '', ungated: [], aside: {}, stoppedAt: AT } }
    expect(planRunState(stopped, p)).toMatchObject({ planRunning: false, canResume: true, cursor: 2, frozen: 2 })
    // The whole plan ran: nothing to continue.
    const whole: AutoLoop = { ...newAutoLoop(AT), resume: { plan: p, cursor: 5, planLog: p.steps.map((s) => record(s)), checkpoints: {}, lastSliceDoc: '', ungated: [], aside: {}, stoppedAt: AT } }
    expect(planRunState(whole, p)).toMatchObject({ canResume: false, cursor: -1, frozen: 0 })
  })
})

describe('runSetupView — a draft', () => {
  it('names each step and says what it is', () => {
    const v = view(five(), fiveTickets())
    expect(v.steps.map((s) => s.title)).toEqual(['Implement · 2 tickets', 'Merge · light check', 'Implement · 1 ticket', 'Merge · light check', 'Review · 2 reviewers'])
    expect(v.steps.every((s) => s.state === 'todo' && s.stateLabel === '')).toBe(true)
    expect(v.cursor).toBe(-1)
    // A merge lands the tickets implemented since the merge before it.
    expect(v.steps[1]!.merge).toMatchObject({ level: 'light', asked: 'light', why: 'two small tickets', lands: ['T-1', 'T-2'] })
    // The merge a review reads runs light (the review's fix merge, or its gate sweep, carries the gate).
    expect(v.steps[3]!.merge).toMatchObject({ level: 'light', asked: 'light', lands: ['T-3'] })
    expect(v.steps[3]!.merge!.floorNote).toMatch(/review/)
    // With no review after it, the last merge is light all the same, and its note says why.
    const bare = view({ steps: five().steps.slice(0, 4).map((s) => (s.kind === 'merge' ? { ...s, verify: 'full' as const } : s)) }, fiveTickets())
    expect(bare.steps.filter((s) => s.merge).map((s) => s.merge!.level)).toEqual(['full', 'light'])
    expect(bare.steps[3]!.merge!.floorNote).toBe("Light check: this is the plan's last merge — the run's end runs the full gate, in the final review's fix merge or in one gate sweep before it ships.")
    expect(v.steps[4]!.review).toMatchObject({ reviewers: 2, fromStep: -1, reviewKey: null })
    expect(v.steps[0]!.readsSlice).toBe(false)
    expect(v.steps[2]!.readsSlice).toBe(true)
  })

  it('predicts a step by its queue, and the plan by its steps', () => {
    const v = view(five(), fiveTickets())
    // Two own agents side by side: as long as the longer one.
    expect(v.steps[0]!.est).toBe(12)
    expect(v.steps[0]!.sessions).toBe(2)
    expect(v.steps[2]!.est).toBe(20)
    expect(v.steps[1]!.est).toBeNull()
    expect(v.totals).toEqual({ tickets: 3, done: 0, est: 32, estLeft: 32, unpredicted: 0 })
    expect(v.status).toBe('Draft · 5 steps · 3 tickets · ≈32m of ticket work')
  })

  it('past the free sessions, own agents wait — and the wait counts', () => {
    const keys = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6']
    const p = plan({ kind: 'implement', tickets: keys, predictions: Object.fromEntries(keys.map((k) => [k, bet(10)])) })
    const s = view(p, keys.map((k) => ticket(k))).steps[0]!
    expect(s.soloSlots).toBe(4)
    expect(s.solo.map((t) => t.waits)).toEqual([false, false, false, false, true, true])
    expect(s.solo.map((t) => t.place)).toEqual([1, 2, 3, 4, 5, 6])
    expect(s.est).toBe(20)
  })

  it('an orchestrator works its group a budget at a time, beside the own agents', () => {
    const group = ['T-1', 'T-2', 'T-3', 'T-4']
    const p = plan({
      kind: 'implement',
      tickets: [...group, 'T-5'],
      groups: [group],
      dispatch: { ...DEFAULT_DISPATCH, mode: 'orchestrated', budget: 2 },
      predictions: Object.fromEntries([...group, 'T-5'].map((k) => [k, bet(10)])),
    })
    const s = view(p, [...group, 'T-5'].map((k) => ticket(k))).steps[0]!
    expect(s.solo.map((t) => t.key)).toEqual(['T-5'])
    expect(s.groups).toHaveLength(1)
    expect(s.groups[0]).toMatchObject({ n: 1, budget: 2 })
    expect(s.groups[0]!.tickets.map((t) => t.group)).toEqual([1, 1, 1, 1])
    // Four tickets two at a time: 20 minutes, longer than the own agent's 10.
    expect(s.est).toBe(20)
    expect(s.sessions).toBe(2)
  })

  it('has no prediction to give when a ticket has none', () => {
    const p = plan({ kind: 'implement', tickets: ['T-1', 'T-2'], predictions: { 'T-1': bet(12) } })
    const v = view(p, [ticket('T-1'), ticket('T-2')])
    expect(v.steps[0]!.est).toBeNull()
    expect(v.totals).toMatchObject({ est: null, estLeft: null, unpredicted: 1 })
    expect(v.status).toBe('Draft · 1 step · 2 tickets')
  })

  it('counts only open tickets as work left', () => {
    const v = view(five(), [ticket('T-1', { status: 'done', pickedUpAt: AT, completedAt: '2026-11-28T10:09:00.000Z' }), ticket('T-2'), ticket('T-3', { status: 'merged' })])
    expect(v.steps[0]!.tickets.map((t) => [t.state, t.actual])).toEqual([['done', 9], ['todo', null]])
    expect(v.totals).toMatchObject({ done: 2, est: 32, estLeft: 5 })
    expect(v.status).toBe('Draft · 5 steps · 3 tickets (2 done) · ≈5m of ticket work left')
    const all = view(five(), fiveTickets().map((t) => ({ ...t, status: 'done' as const })))
    expect(all.status).toBe('Draft · 5 steps · 3 tickets (3 done) · nothing left to run')
  })

  it('hangs each problem on its step or its ticket', () => {
    const p = five()
    const v = view(p, fiveTickets(), { problems: [{ stepId: p.steps[2]!.id, message: 'T-3 is blocked by T-9, which is not in the plan.' }, { stepId: '', message: 'Nothing merges the last step.' }] })
    expect(v.steps[2]!.problems).toEqual(['T-3 is blocked by T-9, which is not in the plan.'])
    expect(v.steps[2]!.tickets[0]!.problems).toEqual(['T-3 is blocked by T-9, which is not in the plan.'])
    expect(v.steps[0]!.problems).toEqual([])
  })

  it('keeps a ticket the plan names and nobody has', () => {
    const t = view(plan({ kind: 'implement', tickets: ['T-404'] }), []).steps[0]!.tickets[0]!
    expect(t).toMatchObject({ key: 'T-404', known: false, title: '(unknown ticket)', state: 'todo' })
  })
})

describe('runSetupView — a run', () => {
  it('shows the steps behind it done, the one it is in by its phase, and each ticket by its session', () => {
    const p = five()
    const keys = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5']
    p.steps[2] = { ...p.steps[2]!, tickets: ['T-3', 'T-4', 'T-5'], predictions: { 'T-3': bet(20), 'T-4': bet(8), 'T-5': bet(8) } }
    const auto = running(p, {
      cursor: 2,
      phase: 'implementing',
      tickets: ['T-3', 'T-4', 'T-5'],
      dispatched: { 'T-3': '2026-11-28T10:20:00.000Z', 'T-4': '2026-11-28T10:20:00.000Z' },
      watch: { 'T-4': { stoppedSince: '2026-11-28T10:25:00.000Z', nudgedAt: '' } },
      stepStartedAt: '2026-11-28T10:20:00.000Z',
      lastSliceDoc: 'DOC-7',
      planLog: [record(p.steps[0]!), record(p.steps[1]!, { startedAt: '2026-11-28T10:12:00.000Z', endedAt: '2026-11-28T10:14:00.000Z', tip: { scope: 'light', status: 'green' } })],
    })
    const tickets = keys.map((k) => ticket(k, k === 'T-1' || k === 'T-2' ? { status: 'done' } : k === 'T-3' ? { status: 'in_progress' } : {}))
    const v = view(p, tickets, { auto })
    expect(v.cursor).toBe(2)
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'running', 'todo', 'todo'])
    expect(v.steps[2]!.stateLabel).toBe('implementing')
    expect(v.steps[0]!.took).toBe(12)
    expect(v.steps[1]!.merge!.tip).toEqual({ scope: 'light', status: 'green' })
    expect(v.steps[2]!.took).toBe(10)
    expect(v.steps[2]!.sliceDoc).toBe('DOC-7')
    expect(v.steps[2]!.tickets.map((t) => [t.key, t.state, t.elapsed])).toEqual([
      ['T-3', 'running', 10],
      ['T-4', 'stalled', 10],
      ['T-5', 'queued', null],
    ])
    expect(v.totals).toMatchObject({ done: 2, estLeft: 20 })
    expect(v.status).toBe('Running · step 3 of 5 · implementing · ≈20m of ticket work left')
  })

  it('a step between phases is next; a paused one says so', () => {
    const p = five()
    expect(view(p, fiveTickets(), { auto: running(p, { cursor: 1, phase: 'idle' }) }).steps[1]).toMatchObject({ state: 'next', stateLabel: 'next' })
    const paused = view(p, fiveTickets(), { auto: running(p, { cursor: 1, phase: 'merging', paused: { reason: 'merge-failed' as never, detail: 'PR-3 would not land', at: AT } }) })
    expect(paused.steps[1]).toMatchObject({ state: 'paused', stateLabel: 'paused' })
  })

  it('waits on the human where its HITL tickets are', () => {
    const p = five()
    const auto = running(p, { cursor: 0, phase: 'implementing', tickets: ['T-1', 'T-2'], dispatched: { 'T-1': AT } })
    const tickets = [ticket('T-1', { status: 'in_progress' }), ticket('T-2', { hitl: true }), ticket('T-3')]
    const some = view(p, tickets, { auto, wait: { tickets: ['T-2'], only: false } })
    expect(some.steps[0]).toMatchObject({ state: 'you', stateLabel: 'running · needs you' })
    expect(some.steps[0]!.tickets.map((t) => t.state)).toEqual(['running', 'you'])
    const only = view(p, [ticket('T-1', { status: 'done' }), tickets[1]!, tickets[2]!], { auto, wait: { tickets: ['T-2'], only: true } })
    expect(only.steps[0]!.stateLabel).toBe('waiting on you')
  })

  it('a review in progress carries its review and its fixes', () => {
    const p = five()
    const auto = running(p, { cursor: 4, phase: 'fixing', reviewKey: 'REV-9', fixTickets: ['T-8'], planLog: p.steps.slice(0, 4).map((s) => record(s)) })
    const v = view(p, fiveTickets().map((t) => ({ ...t, status: 'done' as const })), { auto })
    expect(v.steps[4]).toMatchObject({ state: 'running', stateLabel: 'fixing findings' })
    expect(v.steps[4]!.review).toMatchObject({ reviewKey: 'REV-9', fixTickets: ['T-8'] })
  })

  it('a stopped run shows what it finished and where it continues — with no clock', () => {
    const p = five()
    const stopped: AutoLoop = { ...newAutoLoop(AT), resume: { plan: p, cursor: 2, planLog: [record(p.steps[0]!), record(p.steps[1]!, { skipped: 'no open PR' })], checkpoints: {}, lastSliceDoc: '', ungated: [], aside: {}, stoppedAt: AT } }
    const v = view(p, [ticket('T-1', { status: 'done' }), ticket('T-2', { status: 'done' }), ticket('T-3', { status: 'in_progress', pickedUpAt: '2026-11-01T10:00:00.000Z' })], { auto: stopped })
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'skipped', 'resume', 'todo', 'todo'])
    expect(v.steps[1]!.stateLabel).toBe('skipped — no open PR')
    expect(v.steps[2]!.stateLabel).toBe('continues here')
    // Left in progress weeks ago: in progress, but not "running for 27 days".
    expect(v.steps[2]!.tickets[0]).toMatchObject({ state: 'running', elapsed: null })
    expect(v.status).toBe('Stopped · continues at step 3 of 5 · ≈20m of ticket work left')
  })
})

describe('the final review after the last step', () => {
  it('a plan that implements anything shows the engine\'s whole-branch review after its last step', () => {
    const v = view(five(), fiveTickets())
    expect(v.final).toMatchObject({ state: 'todo', stateLabel: '', title: 'Final review · whole branch', reviewers: 2, runnerText: 'Opus 5.6 medium', archText: 'Opus 5.6 high' })
    expect(v.final!.line).toMatch(/engine, not the plan/)
  })
  it('a plan with no implement step has none', () => {
    expect(view(plan({ kind: 'gate' }), []).final).toBeNull()
  })
  it('reads running while the engine reviews this plan\'s build — auto.plan is gone by then', () => {
    const p = five()
    const auto: AutoLoop = { ...newAutoLoop(AT), enabled: true, plan: null, phase: 'arch-reviewing', final: { base: 'sha-base', after: 'plan', report: false, startedAt: AT } }
    const v = view(p, fiveTickets(), { auto })
    expect(v.final).toMatchObject({ state: 'running', stateLabel: 'architectural review' })
    expect(v.status).toBe('Running · final review · architectural review')
  })
  it('a final review after the jButton\'s loop is not this plan\'s', () => {
    const auto: AutoLoop = { ...newAutoLoop(AT), enabled: true, plan: null, phase: 'reviewing', final: { base: 'sha-base', after: 'loop', report: false, startedAt: AT } }
    expect(view(five(), fiveTickets(), { auto }).final).toMatchObject({ state: 'todo', stateLabel: '' })
  })
})

describe('the work a plan set aside behind a HITL ticket (TICK-2079)', () => {
  // implement(T-1) → merge → implement(T-2) → merge. T-2 waits for T-9, which waits for the HITL ticket T-8.
  const p = () => plan({ kind: 'implement', tickets: ['T-1'] }, { kind: 'merge' }, { kind: 'implement', tickets: ['T-2'] }, { kind: 'merge' })
  const tix = (h: 'todo' | 'done' = 'todo') => [ticket('T-1', { status: 'done' }), ticket('T-2', { blockers: h === 'todo' ? ['T-9', 'T-8'] : ['T-9'] }), ticket('T-8', { hitl: true, status: h }), ticket('T-9', { blockers: h === 'todo' ? ['T-8'] : [] })]
  const hold = (h: 'todo' | 'done' = 'todo') => tix(h).map((t) => ({ key: t.key, status: t.status, hitl: t.hitl, blockers: t.blockers }))
  const aside = { 'T-2': ['T-8'], 'T-9': ['T-8'] }
  const log = (pl: RunPlan) => pl.steps.map((s, i) => record(s, i >= 2 ? { skipped: 'T-2 waits behind T-8 (HITL)', aside: i === 2 ? ['T-2'] : [] } : {}))

  it('while the plan still has steps: the row after the last step names the HITL ticket and what waits behind it', () => {
    const pl = p()
    const auto = running(pl, { cursor: 3, phase: 'idle', aside, planLog: log(pl).slice(0, 3) })
    const v = view(pl, tix(), { auto, aside: asideView(auto, hold()) })
    expect(v.aside).toEqual({
      state: 'steps',
      stateLabel: 'after the last step',
      title: 'Set aside · 2 tickets',
      line: 'T-2, T-9 wait behind T-8 (HITL): the run does everything else first, and waits for it after its last step.',
      tickets: ['T-2', 'T-9'],
    })
    // Held, but not recorded as set aside (a step still to come holds it): the row does not say it was.
    const early = running(pl, { cursor: 1, phase: 'merging', planLog: log(pl).slice(0, 1) })
    expect(view(pl, tix(), { auto: early, aside: asideView(early, hold()) }).aside).toMatchObject({ title: 'Behind a HITL ticket · 2 tickets', tickets: ['T-2', 'T-9'] })
    // Counted too while other work still blocks the HITL ticket itself.
    const later = hold().map((t) => (t.key === 'T-8' ? { ...t, blockers: ['T-5'] } : t))
    expect(view(pl, tix(), { auto: early, aside: asideView(early, later) }).aside).toMatchObject({ title: 'Behind a HITL ticket · 2 tickets', tickets: ['T-2', 'T-9'] })
    // Its step reads skipped, and the ticket as set aside — not as work still to do there.
    expect(v.steps[2]).toMatchObject({ state: 'skipped', stateLabel: 'skipped — T-2 waits behind T-8 (HITL)' })
    expect(v.steps[2]!.tickets[0]).toMatchObject({ key: 'T-2', state: 'aside' })
  })

  it('says a set-aside HITL ticket is yours to work, and only the AFK work behind it runs after the last step', () => {
    // One step holds both: the HITL ticket T-8 and T-9, which it blocks.
    const pl = plan({ kind: 'implement', tickets: ['T-8', 'T-9'] }, { kind: 'merge' })
    const auto = running(pl, { cursor: 1, phase: 'idle', aside: { 'T-8': [], 'T-9': ['T-8'] }, planLog: [record(pl.steps[0]!)] })
    const [human, afk] = view(pl, tix(), { auto, aside: asideView(auto, hold()) }).steps[0]!.tickets
    expect([human, afk]).toMatchObject([{ key: 'T-8', state: 'aside', hitl: true }, { key: 'T-9', state: 'aside', hitl: false }])
    expect(asideTicketText(human!)).toBe('set aside — yours to work: after its last step the run waits on it while AFK work is blocked by it')
    expect(asideTicketText(afk!)).toBe('set aside — runs after the last step, once what it waits behind is done')
    // AFK work paused by hand since it was set aside: Unpause, not an answer.
    expect(asideTicketText({ hitl: true }, true)).toBe('set aside — paused by hand: once unpaused and free, it runs after the last step')
    // The tab says it with these words, on the icon and in the line.
    const tab = readFileSync(join(__dirname, '../app/components/RunSetup.vue'), 'utf8')
    expect(tab.match(/ticketStateText\(t\)/g)).toHaveLength(2)
    expect(tab).toContain("t.state === 'aside' ? asideTicketText(t, pausedOnly(t.key))")
  })

  it('a recorded ticket whose own step will run it, its answer in, reads as that step\'s work (TICK-2147)', () => {
    // T-9 comes too late for T-2, which it blocks: recorded, though a step still to come runs it.
    const pl = plan({ kind: 'implement', tickets: ['T-2'] }, { kind: 'merge' }, { kind: 'implement', tickets: ['T-9'] })
    const auto = running(pl, { cursor: 0, phase: 'idle', aside: { 'T-9': ['T-8'] } })
    const at = (h: 'todo' | 'done') => view(pl, tix(h), { auto, aside: asideView(auto, hold(h)) })
    expect(at('todo').steps[2]!.tickets[0]).toMatchObject({ key: 'T-9', state: 'aside' })
    expect(at('done').steps[2]!.tickets[0]).toMatchObject({ key: 'T-9', state: 'todo' })
    expect(at('done').aside).toBeNull()
    // What the graph draws in no wrong order: the work the run holds, walking or stopped.
    expect(runHolds(auto, planRunState(auto, pl), hold('done'))).toEqual(['T-9'])
    expect(runHolds(null, planRunState(null, pl), hold())).toEqual([])
  })

  it('past the last step: waiting on the HITL ticket, then running what the answer freed', () => {
    const pl = p()
    const waiting = running(pl, { cursor: 4, phase: 'idle', aside, planLog: log(pl), paused: { reason: 'waiting-human', detail: 'd', at: AT } })
    const v = view(pl, tix(), { auto: waiting, aside: asideView(waiting, hold()), wait: { tickets: ['T-8'], only: true } })
    expect(v.status).toBe('Running · after the last step · waiting on you')
    expect(v.aside).toMatchObject({ state: 'waiting', stateLabel: 'waiting on you', line: 'T-2, T-9 wait behind T-8 (HITL): work it and the run takes them up.' })
    expect(planRunState(waiting, pl)).toMatchObject({ pastLast: true, cursor: 4, frozen: 4 })

    const round = running(pl, { cursor: 4, phase: 'fixing', strayRound: true, fixTickets: ['T-9'], takenUp: ['T-9'], aside, planLog: log(pl) })
    const r = view(pl, tix('done'), { auto: round, aside: asideView(round, hold('done')) })
    expect(r.status).toBe('Running · after the last step · taken up again')
    expect(r.aside).toMatchObject({ state: 'running', line: 'After the last step: a round of its own over T-9, taken up again — run, then merged.' })
  })

  it('a run with nothing set aside has no such row, and past its last step says it is finishing up', () => {
    const pl = p()
    expect(view(pl, tix('done'), { auto: running(pl, { cursor: 1 }), aside: null }).aside).toBeNull()
    expect(view(pl, tix('done'), { auto: running(pl, { cursor: 4, phase: 'idle', planLog: log(pl) }), aside: null }).status).toBe('Running · after the last step · finishing up')
  })

  it('a run stopped past its last step can be continued while it still holds set-aside tickets', () => {
    const pl = p()
    const stopped = (a: Record<string, string[]>): AutoLoop => ({ ...newAutoLoop(AT), resume: { plan: pl, cursor: 4, planLog: log(pl), checkpoints: {}, lastSliceDoc: '', ungated: [], aside: a, stoppedAt: AT } })
    expect(planRunState(stopped(aside), pl)).toMatchObject({ canResume: true, pastLast: true, cursor: 4, frozen: 4 })
    const v = view(pl, tix(), { auto: stopped(aside), aside: asideView(stopped(aside), hold()) })
    expect(v.status).toBe('Stopped · every step is done — Continue plan finishes what was set aside')
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'skipped', 'skipped'])
    expect(v.aside).toEqual({
      state: 'stopped',
      stateLabel: 'continues here',
      title: 'Set aside · 2 tickets',
      line: 'T-2, T-9 wait behind T-8 (HITL): Continue plan waits for the answer after the last step, then runs what it freed.',
      tickets: ['T-2', 'T-9'],
    })
    // Answered while it was stopped.
    expect(view(pl, tix('done'), { auto: stopped(aside), aside: asideView(stopped(aside), hold('done')) }).aside!.line).toBe('T-2, T-9 were set aside, and the answer is in: Continue plan takes them up after the last step.')
    // Nothing set aside: the whole plan ran, and there is nothing to continue.
    expect(planRunState(stopped({}), pl)).toMatchObject({ canResume: false, pastLast: false, cursor: -1 })
  })
})
