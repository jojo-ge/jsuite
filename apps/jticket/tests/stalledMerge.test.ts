// A merge sweep that went silent past its stall limit, and what Retry step
// does with it — plus the push at the run's end, which never ships a tip
// whose last merge report isn't green. PROJ-58 and PROJ-78's retros: a late
// red report was dropped on resume, and a resume with no report finished the
// step and shipped with no gate.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  MERGE_STALL_MS,
  coerceAutoLoop,
  coerceShipped,
  newAutoLoop,
  planStep,
  replacedSweepAction,
  retryStep,
  shipBlocker,
  sweepOutGate,
  tipGateAfter,
  type AutoLoop,
  type AutoWorld,
  type AutoWorldPr,
  type AutoWorldTicket,
  type TipGate,
} from '../app/utils/autoLoop'
import { journalEvents } from '../app/utils/runJournal'
import { newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import { outcomeReportPrompt } from '../server/utils/outcomeReport'

const AT = '2026-11-29T07:16:56.000Z'
const T0 = Date.parse(AT)
const min = (m: number) => T0 + m * 60_000
const iso = (m: number) => new Date(min(m)).toISOString()

function loop(patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, ...patch }
}
function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch }
}
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets: [], prs: [], tip: 'sha-merged', base: null, review: null, now: min(0), ...patch }
}
function plan(kinds: PlanStepKind[]): RunPlan {
  return { steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? ['T-1'] : [] })) } as RunPlan
}

const merged: AutoWorldPr[] = [
  { key: 'PR-478', ticketKey: 'T-1', status: 'merged' },
  { key: 'PR-479', ticketKey: 'T-2', status: 'merged' },
]
const fixTicket = t('T-9')
/** A plan's merge step, its sweep out since the phase began — PROJ-58's s6. */
const sweeping = () => loop({ phase: 'merging', plan: plan(['implement', 'merge', 'implement']), cursor: 1, prs: ['PR-478', 'PR-479'], mergeDispatchedAt: AT, mergeVerify: 'full' })

// The server's engine leans on Nuxt's auto-imports; stand them in so it runs in-process.
let recordMergeReport: typeof import('../server/utils/autoLoop').recordMergeReport
let mergeReportInstruction: typeof import('../server/utils/autoLoop').mergeReportInstruction
let clock = AT
beforeAll(async () => {
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('now', () => clock)
  ;({ recordMergeReport, mergeReportInstruction } = await import('../server/utils/autoLoop'))
})
const project = (auto: AutoLoop) => ({ id: 'p1', key: 'PROJ-58', auto }) as any

/** The sweep stalls: the tick past MERGE_STALL_MS pauses the run. */
function stall(state: AutoLoop): AutoLoop {
  const step = planStep(state, world({ prs: merged, now: T0 + MERGE_STALL_MS + 60_000 }))
  expect(step).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
  return { ...state, paused: { reason: 'phase-stalled', detail: (step as any).detail, at: iso(91) } }
}

/** The tick over a late report: it clears the pause, and the next one applies the report. */
function planLate(reported: AutoLoop, w: AutoWorld) {
  expect(planStep(reported, w)).toEqual({ kind: 'resumeStalled' })
  return planStep({ ...reported, paused: null }, w)
}

describe('a merge report that lands during a stall pause resumes the run', () => {
  it('is kept as it is recorded, clears the pause on the next tick, and survives a Retry step pressed all the same', () => {
    const paused = stall(sweeping())
    clock = iso(99)
    const reported = recordMergeReport(project(paused), { unmerged: [], verify: { status: 'red', summary: 'unit: 2 failed', tickets: ['T-9'] } }, 'sha-merged')
    expect(reported).toMatchObject({ paused: paused.paused, mergeReportedAt: iso(99), mergeReport: { verify: { status: 'red', tickets: ['T-9'] } } })
    expect(planLate(reported, world({ prs: merged, tickets: [fixTicket], now: min(99) }))).toMatchObject({ kind: 'enterFix' })

    const resumed = retryStep(reported, { tickets: [fixTicket] }, iso(220))
    expect(resumed).toMatchObject({ paused: null, mergeDispatchedAt: AT, mergeReportedAt: iso(99), resweep: false })
    expect(resumed.mergeReport?.verify?.status).toBe('red')
  })

  it('a red one starts a fix round — the step is not finished', () => {
    clock = iso(99)
    const reported = recordMergeReport(project(stall(sweeping())), { unmerged: [], verify: { status: 'red', summary: 'unit: 2 failed', tickets: ['T-9'] } }, 'sha-merged')
    expect(planLate(reported, world({ prs: merged, tickets: [fixTicket], now: min(99) }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    // A plain loop's merge of a review's fixes goes back into its fix phase the same way.
    const plain = loop({ phase: 'merging-fixes', prs: ['PR-478'], mergeDispatchedAt: AT })
    const plainReported = recordMergeReport(project(stall(plain)), { unmerged: [], verify: { status: 'red', summary: 'e2e', tickets: ['T-9'] } }, 'sha-merged')
    expect(planLate(plainReported, world({ prs: merged, tickets: [fixTicket], now: min(99) }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
  })

  it('a green one finishes the step as it would have on time; one with a PR left pauses as merge-incomplete', () => {
    clock = iso(99)
    const green = recordMergeReport(project(stall(sweeping())), { unmerged: [], verify: { status: 'green', summary: 'gate', tickets: [] } }, 'sha-merged')
    expect(planLate(green, world({ prs: merged, now: min(99) }))).toMatchObject({ kind: 'nextPlanStep' })

    const stuck = recordMergeReport(project(stall(sweeping())), { unmerged: [{ pr: 'PR-479', reason: 'conflict' }], verify: { status: 'green', summary: 'gate', tickets: [] } }, 'sha-merged')
    const prs: AutoWorldPr[] = [merged[0]!, { key: 'PR-479', ticketKey: 'T-2', status: 'conflicted' }]
    expect(planLate(stuck, world({ prs, now: min(99) }))).toMatchObject({ kind: 'pause', reason: 'merge-incomplete' })
  })

  it('a report already in when the pause came is a merge-incomplete or tip-red pause: Retry step still clears it', () => {
    const reported = { ...sweeping(), mergeReportedAt: AT, mergeReport: { unmerged: [], verify: { status: 'red' as const, scope: 'full' as const, summary: 'x', tickets: [], failed: [] } } }
    const tipRed = retryStep({ ...reported, paused: { reason: 'tip-red', detail: 'x', at: AT } }, { tickets: [] }, iso(5))
    expect(tipRed).toMatchObject({ mergeDispatchedAt: '', mergeReportedAt: '', mergeReport: null, resweep: false })
    // …and carries on from the tip as it is.
    expect(planStep(tipRed, world({ prs: merged, now: min(6) }))).toMatchObject({ kind: 'nextPlanStep' })
  })
})

describe('a resume with no merge report reruns the merge step', () => {
  it('sweeps again even though every PR landed, and does not finish the step', () => {
    const resumed = retryStep(stall(sweeping()), { tickets: [] }, iso(400))
    expect(resumed).toMatchObject({ paused: null, mergeDispatchedAt: '', mergeReportedAt: '', resweep: true, phase: 'merging' })
    // PROJ-78: the sweep had merged everything but never reported its gate.
    const step = planStep(resumed, world({ prs: merged, now: min(401) }))
    expect(step).toEqual({ kind: 'dispatchMerge', prs: ['PR-478', 'PR-479'] })
    expect(step.kind).not.toBe('nextPlanStep')
  })

  it('then waits for the new sweep, and moves on only on its report — which settles the resweep', () => {
    const resumed = retryStep(stall(sweeping()), { tickets: [] }, iso(400))
    const out = { ...resumed, mergeDispatchedAt: iso(401) }
    expect(planStep(out, world({ prs: merged, now: min(402) }))).toMatchObject({ kind: 'wait', note: 'waiting for the merge sweep to report back' })
    clock = iso(450)
    const reported = recordMergeReport(project(out), { unmerged: [], verify: { status: 'green', summary: 'gate', tickets: [] } }, 'sha-merged')
    expect(reported.resweep).toBe(false)
    expect(planStep(reported, world({ prs: merged, now: min(451) }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('keeps owing the sweep through a failed re-dispatch and its Retry', () => {
    const resumed = retryStep(stall(sweeping()), { tickets: [] }, iso(400))
    // The dispatch failed: no sweep out, paused for it.
    const failed = { ...resumed, paused: { reason: 'dispatch-failed' as const, detail: 'herdr down', at: iso(401) } }
    expect(planStep(retryStep(failed, { tickets: [] }, iso(410)), world({ prs: merged, now: min(411) }))).toEqual({ kind: 'dispatchMerge', prs: ['PR-478', 'PR-479'] })
  })

  it('a sweep never dispatched owes nothing: PRs merged by hand still skip it', () => {
    expect(planStep(loop({ phase: 'merging', prs: ['PR-478'] }), world({ prs: merged }))).toEqual({ kind: 'enterReview' })
    expect(retryStep(loop({ phase: 'merging', prs: ['PR-478'] }), { tickets: [] }).resweep).toBe(false)
  })

  it('tells the new sweep that its PRs may have landed already — and that merging nothing is no reason to skip the check', () => {
    for (const level of ['full', 'light'] as const) {
      const again = mergeReportInstruction('PROJ-78', { level, resweep: true })
      expect(again).toContain('An earlier sweep of these PRs went silent')
      expect(again).toContain('do not merge it again')
      expect(again).toContain('even if you merge nothing')
      expect(again).not.toContain('If nothing merged')
      expect(again).not.toContain('\n')
      const first = mergeReportInstruction('PROJ-78', { level })
      expect(first).not.toContain('went silent')
      expect(first).toContain('If nothing merged')
    }
  })

  it('survives the disk', () => {
    const back = coerceAutoLoop(JSON.parse(JSON.stringify(retryStep(stall(sweeping()), { tickets: [] }, iso(400)))))!
    expect(back.resweep).toBe(true)
    expect(coerceAutoLoop({ resweep: 'yes' })!.resweep).toBe(false)
  })
})

describe('the run does not ship while the tip\'s last merge report is not green', () => {
  const gate = (patch: Partial<TipGate> = {}): TipGate => ({ tip: 'sha-tip', status: 'red', scope: 'full', summary: 'unit: 2 failed', failed: [], owed: false, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '', ...patch })

  it('shipBlocker: red, skipped or no check on this tip holds the push; green, another tip or no report does not', () => {
    expect(shipBlocker(gate(), 'sha-tip')).toBe("the integration tip's last merge check is red (unit: 2 failed)")
    expect(shipBlocker(gate({ status: 'skipped', summary: '' }), 'sha-tip')).toContain('skipped')
    expect(shipBlocker(gate({ status: 'none', summary: '' }), 'sha-tip')).toContain('no tip check')
    // A tip that could not be read at either end still holds.
    expect(shipBlocker(gate({ tip: '' }), 'sha-tip')).toContain('red')
    expect(shipBlocker(gate(), null)).toContain('red')
    expect(shipBlocker(gate({ status: 'green' }), 'sha-tip')).toBeNull()
    expect(shipBlocker(gate(), 'sha-moved-by-hand')).toBeNull()
    expect(shipBlocker(null, 'sha-tip')).toBeNull()
  })

  it('a sweep that went out and never reported holds the push — on any tip, however the run got past it', () => {
    // PROJ-78 by another road: stalled, then Unlock & stop and Continue plan, whose merge step finds no open PR and is skipped.
    const out = sweepOutGate(gate({ status: 'green', tip: 'sha-before' }), iso(5))
    expect(out).toMatchObject({ status: 'green', tip: 'sha-before', sweepOut: iso(5) })
    expect(shipBlocker(out, 'sha-after-the-sweep-merged')).toBe(`a merge sweep went out at ${iso(5)} and never reported its tip check, and the tip has moved since — the next merge sweep's report clears this, or the Pull requests tab pushes it anyway`)
    expect(shipBlocker(sweepOutGate(null, iso(5)), null)).toContain('never reported')
    // Its report settles it.
    const settled = tipGateAfter(out, { unmerged: [], verify: { status: 'green', scope: 'full', summary: 'gate', tickets: [], failed: [] } }, 'sha-after-the-sweep-merged', iso(50), 'full')
    expect(settled.sweepOut).toBe('')
    expect(shipBlocker(settled, 'sha-after-the-sweep-merged')).toBeNull()
  })

  // PROJ-114's review: nothing cleared sweepOut once its run was off — its late
  // report was a 409 — so every later run that sent no sweep of its own
  // refused to push, whatever had happened to the tip since.
  it('a sweep left out holds only a tip it may have moved: on the tip it went out from, the report before it stands', () => {
    const out = sweepOutGate(gate({ status: 'green', tip: 'sha-before' }), iso(5), 'sha-before', 'full')
    expect(out).toMatchObject({ sweepOut: iso(5), sweepOutTip: 'sha-before', sweepOutLevel: 'full' })
    // It merged nothing: the green full report on that tip ships it.
    expect(shipBlocker(out, 'sha-before')).toBeNull()
    // A red report on that tip still holds it, as any red report does.
    expect(shipBlocker(sweepOutGate(gate({ tip: 'sha-before' }), iso(5), 'sha-before'), 'sha-before')).toContain('red')
    // It may have merged: held (PROJ-78), and an unread start tip holds whatever the tip.
    expect(shipBlocker(out, 'sha-after')).toContain('never reported')
    expect(shipBlocker(sweepOutGate(gate({ status: 'green', tip: 'sha-before' }), iso(5)), 'sha-before')).toContain('never reported')
    // …and a new run carries it, through the disk.
    const back = coerceAutoLoop(JSON.parse(JSON.stringify(newAutoLoop(iso(20), { ...newAutoLoop(AT), tipGate: out }))))!
    expect(back.tipGate).toMatchObject(out)
  })

  it('a late report from a sweep whose run is over is kept as the tip\'s gate, which clears its mark', () => {
    clock = iso(60)
    const off = { ...newAutoLoop(AT), enabled: false, tipGate: sweepOutGate(gate({ status: 'green', tip: 'sha-before' }), iso(5), 'sha-before', 'light') }
    // By its id — or with none, since the run is off.
    for (const body of [{ sweep: iso(5) }, {}]) {
      const auto = recordMergeReport(project(structuredClone(off)), { ...body, unmerged: [], verify: { status: 'green', scope: 'full', summary: 'lint, typecheck', tickets: [] } }, 'sha-after')
      // Stamped with the level it was asked for, not the session's word.
      expect(auto.tipGate).toMatchObject({ tip: 'sha-after', status: 'green', scope: 'light', sweepOut: '', sweepOutTip: '' })
      expect(auto.enabled).toBe(false)
    }
    // Another sweep's id is not this one's.
    expect(() => recordMergeReport(project(structuredClone(off)), { sweep: iso(4), unmerged: [] }, 'sha-after')).toThrow(/no auto-loop merge sweep/)
    // A later run that is on and sweeping waits for its own sweep: the old id is refused.
    const later = { ...sweeping(), tipGate: sweepOutGate(null, AT, 'sha-x') }
    expect(() => recordMergeReport(project(later), { sweep: iso(5), unmerged: [] }, 'sha-after')).toThrow(/replaced/)
    // A later run that is on but not sweeping takes the old sweep's report by its id.
    const implementing = { ...loop({ phase: 'implementing' }), tipGate: off.tipGate }
    expect(recordMergeReport(project(structuredClone(implementing)), { sweep: iso(5), unmerged: [], verify: { status: 'red', summary: 'x', tickets: [] } }, 'sha-after').tipGate).toMatchObject({ status: 'red', sweepOut: '' })
    expect(() => recordMergeReport(project(structuredClone(implementing)), { unmerged: [] }, 'sha-after')).toThrow(/no auto-loop merge sweep/)
  })

  it('a sweep that ran no check on a tip already seen green leaves it green; on a new tip, or after red, it holds', () => {
    const green = gate({ status: 'green', summary: 'gate' })
    const skipped = { unmerged: [], verify: { status: 'skipped' as const, scope: 'full' as const, summary: 'nothing merged', tickets: [], failed: [] } }
    expect(tipGateAfter(green, skipped, 'sha-tip', iso(9), 'full')).toMatchObject({ status: 'green', summary: 'gate', sweepOut: '' })
    expect(tipGateAfter(green, { unmerged: [] }, 'sha-tip', iso(9), 'full')).toMatchObject({ status: 'green' })
    expect(tipGateAfter(green, skipped, 'sha-new', iso(9), 'full')).toMatchObject({ status: 'skipped', tip: 'sha-new' })
    expect(tipGateAfter(gate(), skipped, 'sha-tip', iso(9), 'full')).toMatchObject({ status: 'skipped' })
    expect(tipGateAfter(green, { unmerged: [], verify: { status: 'red', scope: 'full', summary: 'e2e', tickets: ['T-9'], failed: ['e2e'] } }, 'sha-tip', iso(9), 'full')).toMatchObject({ status: 'red' })
  })

  it('the merge report is kept as the tip\'s gate — past its phase, and into the next run', () => {
    clock = iso(10)
    const reported = recordMergeReport(project(sweeping()), { unmerged: [], verify: { status: 'red', summary: 'unit: 2 failed', tickets: ['T-9'] } }, 'sha-tip')
    expect(reported.tipGate).toEqual({ tip: 'sha-tip', status: 'red', scope: 'full', summary: 'unit: 2 failed', failed: [], owed: false, at: iso(10), sweepOut: '', sweepOutTip: '', sweepOutLevel: '' })
    // A report with no tip check is no check.
    expect(recordMergeReport(project(sweeping()), { unmerged: [] }, 'sha-tip').tipGate).toMatchObject({ status: 'none' })
    // The next run on the same branch starts from it, and it survives the disk.
    expect(newAutoLoop(iso(20), reported).tipGate).toEqual(reported.tipGate)
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(reported)))!.tipGate).toEqual(reported.tipGate)
  })

  it('shipRun refuses, naming why — and pushes as before when the tip is green', async () => {
    const red = { ...newAutoLoop(AT), tipGate: gate() }
    const store = { projects: [{ id: 'p1', key: 'PROJ-78', mode: 'standard', repo: '~/code/tnt', integrationBranch: 'proj/x', auto: red }], repos: [] }
    vi.stubGlobal('loadStore', () => store)
    vi.stubGlobal('findByRef', (list: any[], ref: string) => list.find((x) => x.id === ref || x.key === ref))
    vi.stubGlobal('integrationTip', async () => 'sha-tip')
    // Past the gate, the push itself: stood in by a repo that can't be resolved.
    vi.stubGlobal('resolveRepoDir', () => {
      throw new Error('no such repo')
    })
    const { shipRun } = await import('../server/utils/rollupPr')
    const refused = await shipRun('p1', 'complete')
    expect(refused).toMatchObject({ ok: false, refused: true, branch: 'proj/x', url: '' })
    expect(refused!.why).toContain("the integration tip's last merge check is red (unit: 2 failed)")
    expect(refused!.why).toContain('roll-up PR button')

    store.projects[0]!.auto = { ...red, tipGate: gate({ status: 'green' }) }
    const tried = await shipRun('p1', 'complete')
    expect(tried).toMatchObject({ ok: false, why: 'no such repo' })
    expect(tried!.refused).toBeUndefined()
  })

  it('the journal names why in place of run-shipped', () => {
    const running = loop({ phase: 'reporting', tipGate: gate() })
    const why = "the integration tip's last merge check is red (unit: 2 failed) — fix the tip and run again, or push it anyway with the Pull requests tab's roll-up PR button"
    const off: AutoLoop = { ...newAutoLoop(iso(60), running), ended: { reason: 'complete', at: iso(60) }, shipped: { at: iso(60), ok: false, branch: 'proj/x', base: '', url: '', created: false, why, refused: true } }
    const evs = journalEvents(running, off, iso(60))
    expect(evs.map((e) => e.kind)).toEqual(['ship-refused', 'run-ended'])
    expect(evs[0]).toMatchObject({ detail: why, data: { branch: 'proj/x', why, tipGate: { status: 'red', tip: 'sha-tip' } } })
    // The record round-trips; one that pushed carries no refusal.
    expect(coerceShipped(JSON.parse(JSON.stringify(off.shipped)))).toMatchObject({ refused: true })
    expect(coerceShipped({ at: AT, ok: true })!.refused).toBeUndefined()
  })

  it('the outcome report says the tip is not green, so whoever ships it anyway knows', () => {
    const proj = { key: 'PROJ-78', title: 'Footer', repo: '~/code/tnt', integrationBranch: 'proj/x' }
    const prompt = outcomeReportPrompt({ project: proj, existingDoc: null, merged: [], tipNotGreen: shipBlocker(gate(), 'sha-tip') })
    expect(prompt).toContain("The branch is not ready to ship: the integration tip's last merge check is red (unit: 2 failed), so the run will not push proj/x.")
    expect(prompt).toContain('whoever ships it anyway')
    expect(prompt).not.toContain('\n')
    expect(outcomeReportPrompt({ project: proj, existingDoc: null, merged: [] })).not.toContain('not ready to ship')
  })

  it('a tip-red pause says the run\'s end won\'t push it', () => {
    const red = loop({ phase: 'merging-fixes', prs: ['PR-478'], mergeDispatchedAt: AT, mergeReportedAt: AT, tipRounds: 2, mergeReport: { unmerged: [], verify: { status: 'red', scope: 'full', summary: 'x', tickets: ['T-9'], failed: [] } } })
    expect((planStep(red, world({ prs: merged, tickets: [fixTicket] })) as any).detail).toContain("the run's end won't push a red tip")
  })
})

// TICK-1327: Retry step on a stalled sweep sent a new one and never looked at
// the old, so two full gates could run on one branch at once, and whichever
// report landed first was taken as the new sweep's.
describe('a re-dispatched sweep and the silent one it replaces', () => {
  it('the old sweep: closed when stopped or gone, flagged to the new one while working, left alone when unknown', () => {
    for (const status of ['idle', 'done', 'blocked', 'gone']) expect(replacedSweepAction(status)).toBe('close')
    expect(replacedSweepAction('working')).toBe('warn')
    // Stopped, but waiting on a background task of its own: its gate may be running.
    for (const status of ['idle', 'done', 'blocked']) expect(replacedSweepAction(status, 1)).toBe('warn')
    expect(replacedSweepAction('gone', 1)).toBe('close')
    expect(replacedSweepAction(null, 1)).toBe('none')
    expect(replacedSweepAction(undefined)).toBe('none')
    expect(replacedSweepAction(null)).toBe('none')
  })

  it('Retry keeps who the old sweep ran as, for the re-sweep to look at; a new phase forgets it', () => {
    const paused = stall({ ...sweeping(), mergeAgent: 'merge-proj-58', mergePane: 'p-7' })
    const resumed = retryStep(paused, { tickets: [] }, iso(220))
    expect(resumed).toMatchObject({ resweep: true, mergeDispatchedAt: '', mergeAgent: 'merge-proj-58', mergePane: 'p-7' })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(resumed)))).toMatchObject({ mergeAgent: 'merge-proj-58', mergePane: 'p-7' })
    expect(newAutoLoop(AT, resumed)).toMatchObject({ mergeAgent: '', mergePane: '' })
  })

  it('the hand-off carries the sweep\'s id for its report, and names an old sweep still working', () => {
    const text = mergeReportInstruction('PROJ-58', { level: 'full', resweep: true, sweep: iso(220), earlierSweep: 'merge-proj-58' })
    expect(text).toContain(`{"sweep": "${iso(220)}", "unmerged": [`)
    expect(text).toContain('herdr agent merge-proj-58) is still working')
    expect(text).toContain('wait for it to finish rather than start a second one beside it')
    expect(text).not.toContain('\n')
    // No old sweep working, no id: neither is said.
    const plain = mergeReportInstruction('PROJ-58', { level: 'full' })
    expect(plain).not.toContain('"sweep"')
    expect(plain).not.toContain('still working')
  })

  it('a report from the replaced sweep is refused, the new sweep\'s is taken, and one with no id as before', () => {
    clock = iso(300)
    const resent = { ...sweeping(), mergeDispatchedAt: iso(220), resweep: true }
    expect(() => recordMergeReport(project(structuredClone(resent)), { sweep: AT, unmerged: [], verify: { status: 'green', summary: 'gate', tickets: [] } }, 'sha-merged')).toThrow(/replaced/)
    expect(resent.mergeReportedAt).toBe('')
    const taken = recordMergeReport(project(structuredClone(resent)), { sweep: iso(220), unmerged: [], verify: { status: 'red', summary: 'e2e', tickets: ['T-9'] } }, 'sha-merged')
    expect(taken).toMatchObject({ mergeReportedAt: iso(300), mergeReport: { verify: { status: 'red' } }, resweep: false })
    expect(recordMergeReport(project(structuredClone(resent)), { unmerged: [] }, 'sha-merged').mergeReportedAt).toBe(iso(300))
  })
})
