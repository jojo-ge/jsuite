// What a run plan has set aside, as the strip, the Run setup tab and the
// Running card say it (app/utils/setAside.ts).
import { describe, expect, it } from 'vitest'
import { humanWait, newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
import type { HoldTicket } from '../app/utils/hitlHold'
import { newPlanStep, type RunPlan } from '../app/utils/runPlan'
import { asideView, pastLastStepText } from '../app/utils/setAside'

const AT = '2026-12-30T10:00:00.000Z'
const plan: RunPlan = { steps: [newPlanStep({ steps: [] }, 'implement', { id: 's1', tickets: ['T-2'] }), newPlanStep({ steps: [] }, 'merge', { id: 's2' })] }
const run = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, plan, ...patch })
const t = (key: string, patch: Partial<HoldTicket> = {}): HoldTicket => ({ key, status: 'todo', hitl: false, blockers: [], ...patch })
// T-2 waits for T-9, which waits for the HITL ticket T-8.
const held = [t('T-8', { hitl: true }), t('T-9', { blockers: ['T-8'] }), t('T-2', { blockers: ['T-9', 'T-8'] })]
const answered = [t('T-8', { hitl: true, status: 'done' }), t('T-9'), t('T-2', { blockers: ['T-9'] })]
const aside = { 'T-2': ['T-8'], 'T-9': ['T-8'] }
const resume = { plan, cursor: 2, planLog: [], checkpoints: { start: 'sha-0' }, lastSliceDoc: '', ungated: [], aside, stoppedAt: AT }

describe('asideView', () => {
  it('is nothing for a run that set nothing aside, a plain loop, or a run that is off', () => {
    expect(asideView(run(), [t('T-2')])).toBeNull()
    // A HITL ticket that holds nothing is nothing to name.
    expect(asideView(run(), [t('T-8', { hitl: true }), t('T-2')])).toBeNull()
    expect(asideView({ ...run({ aside }), plan: null }, held)).toBeNull()
    expect(asideView({ ...run({ aside }), enabled: false }, held)).toBeNull()
    expect(asideView({ ...newAutoLoop(AT), resume: { ...resume, aside: {} } }, held)).toBeNull()
    expect(asideView(null, held)).toBeNull()
    // Every set-aside ticket finished.
    expect(asideView(run({ aside, cursor: 2 }), held.map((x) => ({ ...x, status: 'done' as const })))).toBeNull()
  })

  it('names the HITL ticket and the tickets that wait behind it while the plan still has steps', () => {
    expect(asideView(run({ aside }), held)).toEqual({
      holders: [{ key: 'T-8', behind: ['T-2', 'T-9'] }],
      held: ['T-2', 'T-9'],
      left: ['T-2', 'T-9'],
      running: [],
      state: 'steps',
      text: 'T-2, T-9 wait behind T-8 (HITL): the run does everything else first, and waits for it after its last step.',
    })
    // Held work the run has not recorded yet is named all the same — and never called set aside: its step may still hold it.
    const early = asideView(run(), held)!
    expect(early).toMatchObject({ holders: [{ key: 'T-8', behind: ['T-2', 'T-9'] }], left: [], state: 'steps' })
    expect(early.text).not.toContain('set aside')
  })

  it('does not call a ticket its own step will run work for after the last step (TICK-2147)', () => {
    // T-4 is recorded because its step comes too late for T-2, which it blocks.
    const late: RunPlan = { steps: [...plan.steps, newPlanStep({ steps: [] }, 'implement', { id: 's3', tickets: ['T-4'] })] }
    const world = (h: 'todo' | 'done') => [t('T-8', { hitl: true, status: h }), t('T-4', { blockers: h === 'todo' ? ['T-8'] : [] }), t('T-2', { blockers: h === 'todo' ? ['T-4', 'T-8'] : ['T-4'] })]
    const record = { 'T-4': ['T-8'] }
    const off = (a: Record<string, string[]>): AutoLoop => ({ ...newAutoLoop(AT), resume: { ...resume, plan: late, cursor: 0, aside: a } })
    expect(asideView(run({ plan: late, aside: record }), world('todo'))).toMatchObject({ left: ['T-4'], holders: [{ key: 'T-8', behind: ['T-2', 'T-4'] }] })
    expect(asideView(off(record), world('todo'))).toMatchObject({ left: ['T-4'] })
    // Answered: its step runs it, and only T-2 is left for after the last one.
    expect(asideView(run({ plan: late, aside: record }), world('done'))).toBeNull()
    expect(asideView(off(record), world('done'))).toBeNull()
    const both = { ...record, 'T-2': ['T-4'] }
    expect(asideView(run({ plan: late, cursor: 1, aside: both }), world('done'))).toMatchObject({ left: ['T-2'], text: expect.stringMatching(/^T-2 was set aside/) })
  })

  it('past the last step with nothing in flight, says what the run is finishing', () => {
    expect(pastLastStepText(asideView(run({ aside, cursor: 2 }), held))).toBe('Every step is done — finishing what was set aside, then the final review and the push.')
    // A plan that set nothing aside is only ending.
    expect(pastLastStepText(null)).toBe('Every step is done — finishing up: the final review and the push.')
  })

  it('past the last step: waiting, the round that takes work up, and what comes next', () => {
    const waiting = run({ aside, cursor: 2, paused: { reason: 'waiting-human', detail: '', at: AT } })
    expect(asideView(waiting, held)).toMatchObject({ state: 'waiting', text: 'T-2, T-9 wait behind T-8 (HITL): work it and the run takes them up.' })
    expect(asideView(run({ aside, cursor: 2 }), answered)).toMatchObject({ state: 'next', holders: [], text: 'T-2, T-9 were set aside, and the answer is in: the run takes them up next.' })
    const round = run({ aside, cursor: 2, phase: 'fixing', strayRound: true, fixTickets: ['T-9'], takenUp: ['T-9'] })
    expect(asideView(round, answered)).toMatchObject({ state: 'running', running: ['T-9'], text: 'After the last step: a round of its own over T-9, taken up again — run, then merged.' })
    // An answer that came early: the freed work still waits for the end of the plan.
    expect(asideView(run({ aside }), answered)).toMatchObject({ state: 'steps', text: 'T-2, T-9 were set aside, and the answer is in: the run takes them up after its last step.' })
  })

  it('a round over one HITL ticket\'s work says which other one the run waits for next', () => {
    const two = [...answered, t('T-7', { hitl: true }), t('T-6', { blockers: ['T-7'] })]
    const round = run({ aside: { ...aside, 'T-6': ['T-7'] }, cursor: 2, phase: 'fixing', strayRound: true, fixTickets: ['T-9'], takenUp: ['T-9'] })
    expect(asideView(round, two)!.text).toBe('After the last step: a round of its own over T-9, taken up again — run, then merged. T-6 waits behind T-7 (HITL): the run waits for it once this round is merged.')
  })

  it('a stopped run that set work aside says what Continue plan would do — also for a ticket the plan never named', () => {
    const stopped: AutoLoop = { ...newAutoLoop(AT), resume }
    expect(asideView(stopped, held)).toEqual({
      holders: [{ key: 'T-8', behind: ['T-2', 'T-9'] }],
      held: ['T-2', 'T-9'],
      left: ['T-2', 'T-9'],
      running: [],
      state: 'stopped',
      text: 'T-2, T-9 wait behind T-8 (HITL): Continue plan waits for the answer after the last step, then runs what it freed.',
    })
    expect(asideView(stopped, answered)).toMatchObject({ state: 'stopped', holders: [], text: 'T-2, T-9 were set aside, and the answer is in: Continue plan takes them up after the last step.' })
    // Another HITL ticket's work, never this run's: not named.
    expect(asideView(stopped, [...held, t('T-7', { hitl: true }), t('T-6', { blockers: ['T-7'] })])!.holders).toEqual([{ key: 'T-8', behind: ['T-2', 'T-9'] }])
    // Everything it set aside is finished: nothing to say.
    expect(asideView(stopped, held.map((x) => ({ ...x, status: 'done' as const })))).toBeNull()
  })
  // The HITL ticket T-7 blocks the HITL ticket T-8, which blocks T-2.
  const chain = [t('T-7', { hitl: true }), t('T-8', { hitl: true, blockers: ['T-7'] }), t('T-2', { blockers: ['T-8', 'T-7'] })]
  const waiting = { cursor: 2, paused: { reason: 'waiting-human' as const, detail: '', at: AT } }

  it('of a chain of HITL tickets names only the one that can be worked now, as the pause and the Launch button do', () => {
    const auto = run({ aside: { 'T-2': ['T-8', 'T-7'] }, ...waiting })
    const v = asideView(auto, chain)!
    expect(v.text).toBe('T-2 waits behind T-7 (HITL): work it and the run takes it up.')
    expect(v.holders).toEqual([{ key: 'T-7', behind: ['T-2'] }])
    expect(v.holders.map((h) => h.key)).toEqual(humanWait(auto, chain)!.tickets)
    // Answered, the next one is named.
    const next = [t('T-7', { hitl: true, status: 'done' }), t('T-8', { hitl: true }), t('T-2', { blockers: ['T-8'] })]
    expect(asideView(auto, next)!.text).toBe('T-2 waits behind T-8 (HITL): work it and the run takes it up.')
    // A stopped run says it the same way.
    const stopped: AutoLoop = { ...newAutoLoop(AT), resume: { ...resume, aside: { 'T-2': ['T-8', 'T-7'] } } }
    expect(asideView(stopped, chain)!.text).toBe('T-2 waits behind T-7 (HITL): Continue plan waits for the answer after the last step, then runs what it freed.')
  })

  it('work behind a HITL ticket that other work still blocks is not called answered, nor the HITL ticket ready to work', () => {
    // T-5 is AFK work (or another project's ticket): T-8 can't be launched before it is finished.
    const blocked = [t('T-5'), t('T-8', { hitl: true, blockers: ['T-5'] }), t('T-2', { blockers: ['T-8', 'T-5'] })]
    const mine = { 'T-2': ['T-8'] }
    const text = 'T-2 waits behind T-8 (HITL), which can\'t be worked yet: T-5 is still open.'
    expect(asideView(run({ aside: mine }), blocked)).toMatchObject({ holders: [], held: ['T-2'], left: ['T-2'], text })
    expect(asideView({ ...newAutoLoop(AT), resume: { ...resume, aside: mine } }, blocked)).toMatchObject({ holders: [], held: ['T-2'], text })
    // Not recorded as set aside yet, it is named all the same.
    expect(asideView(run(), blocked)).toMatchObject({ holders: [], held: ['T-2'], left: [], text })
    // Beside a HITL ticket that can be worked, each is said for what it is.
    const both = [...blocked, t('T-6', { hitl: true }), t('T-3', { blockers: ['T-6'] })]
    expect(asideView(run({ aside: { ...mine, 'T-3': ['T-6'] }, ...waiting }), both)!.text).toBe(`T-3 waits behind T-6 (HITL): work it and the run takes it up. ${text}`)
  })

  it('names what else the work whose answer is in still waits behind, and never says the run takes it up next (TICK-2142)', () => {
    const mine = { 'T-2': ['T-8'] }
    const H = t('T-8', { hitl: true, status: 'done' })
    const last = (tickets: HoldTicket[]) => asideView(run({ aside: mine, cursor: 2 }), tickets)!.text
    const r = (by: string) => t('T-2', { blockers: [by] })
    const working = [H, t('T-5', { status: 'in_progress' }), r('T-5')]
    expect(last(working)).toBe('T-2 was set aside, and waits behind T-5, in progress or claimed: the run takes it up once that is finished.')
    expect(last([H, t('T-5', { claimed: true }), r('T-5')])).toBe(last(working))
    expect(last([H, t('T-5', { hitl: true, paused: true }), r('T-5')])).toBe('T-2 was set aside, and waits behind T-5, paused by hand: unpause it first.')
    expect(last([H, r('X-1')])).toBe("T-2 was set aside, and waits behind X-1, which the run can't start: the run takes it up once that is finished.")
    expect(last([H, t('T-2', { status: 'in_progress' })])).toBe('T-2 was set aside, and is being worked already: the run waits for it.')
    expect(last([H, t('T-5', { frontier: false }), r('T-5')])).toContain("waits behind T-5, which the run can't start")
    expect(last([H, t('T-2', { frontier: false })])).toBe("T-2 was set aside, and can't be started: change what blocks it.")
    // Its HITL ticket still open, behind one paused by hand: Unpause is the way on.
    expect(last([t('T-5', { hitl: true, paused: true }), t('T-8', { hitl: true, blockers: ['T-5'] }), t('T-2', { blockers: ['T-8', 'T-5'] })])).toBe("T-2 waits behind T-8 (HITL), which can't be worked yet: T-5 is paused by hand.")
    // Its HITL ticket only paused: nothing was answered.
    expect(last([t('T-8', { hitl: true, paused: true }), r('T-8')])).toBe('T-2 was set aside, and waits behind T-8, paused by hand: unpause it first.')
    // While the plan has steps, and stopped.
    expect(asideView(run({ aside: mine, cursor: 1 }), working)!.text).toBe('T-2 was set aside, and waits behind T-5, in progress or claimed: the run takes it up once that is finished, after its last step.')
    expect(asideView({ ...newAutoLoop(AT), resume: { ...resume, aside: mine } }, working)!.text).toBe('T-2 was set aside, and waits behind T-5, in progress or claimed: Continue plan takes it up once that is finished, after the last step.')
    // In a round, what is in progress is the round's own.
    const round = run({ aside: { ...mine, 'T-5': ['T-8'] }, cursor: 2, phase: 'fixing', strayRound: true, fixTickets: ['T-5'], takenUp: ['T-5'] })
    expect(asideView(round, working)!.text).toBe('After the last step: a round of its own over T-5, taken up again — run, then merged.')
  })

  it('says of a set-aside ticket behind nothing whether the run waits for it, as the engine does', () => {
    const paused = [t('T-2', { hitl: true, paused: true })]
    const mine = { 'T-2': ['T-8'] }
    expect(asideView(run({ aside: mine }), paused)!.text).toBe('T-2 was set aside, and is paused by hand: unpause it and the run takes it up after its last step.')
    expect(asideView(run({ aside: mine, ...waiting }), paused)!.text).toBe('T-2 was set aside, and is paused by hand: unpause it and the run takes it up.')
    // A HITL ticket with no work left behind it: the run goes past it, and never says it waits.
    const past = [t('T-8', { hitl: true }), t('T-2', { status: 'done', blockers: ['T-8'] })]
    const text = 'T-8 (HITL) was set aside, and no work waits behind it: the run ends without it.'
    expect(asideView(run({ aside: { 'T-8': [] }, cursor: 2 }), past)!.text).toBe(text)
    expect(asideView({ ...newAutoLoop(AT), resume: { ...resume, aside: { 'T-8': [] } } }, past)!.text).toBe(text)
  })
})
