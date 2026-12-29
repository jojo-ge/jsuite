// What a run plan has set aside, as the strip, the Run setup tab and the
// Running card say it (app/utils/setAside.ts).
import { describe, expect, it } from 'vitest'
import { newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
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
})
