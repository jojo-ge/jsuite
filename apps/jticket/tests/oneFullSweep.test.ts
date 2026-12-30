// One full sweep per loop (TICK-1311, the operator's decision D1 of
// 2026-12-04): the merge a review reads runs light, a review that files no
// fix tickets gets one full sweep on its tip before the run ships, and a
// merge of a red tip's fix tickets runs only the suites that failed plus
// check while a full sweep is still to come. Every shipped tip still has one
// green full sweep. Retros: PROJ-63, 74, 76, 89, 90, 93. TICK-1846 counts the
// run's end as that sweep, so every earlier merge defers to it; whole runs,
// counted sweep by sweep, are in oneFullSweepRun.test.ts.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  advancePlan,
  coerceAutoLoop,
  enterFinalReview,
  loopOwesGate,
  gateWaitsForRunEnd,
  coerceTipVerify,
  enterGateSweep,
  fullSweepAhead,
  gateSwept,
  newAutoLoop,
  owesGateSweep,
  pickUpStrays,
  planStep,
  shipBlocker,
  sweepOutGate,
  sweepVerify,
  tipGateAfter,
  ungatedAfter,
  withPlanHistory,
  type AutoLoop,
  type AutoMergeReport,
  type AutoWorld,
  type AutoWorldPr,
  type AutoWorldTicket,
  type TipGate,
} from '../app/utils/autoLoop'
import { newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

const AT = '2026-12-04T02:00:00.000Z'
const T0 = Date.parse(AT)

function plan(kinds: PlanStepKind[]): RunPlan {
  return { steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? [`T-${i + 1}`] : [] })) } as RunPlan
}
function running(p: RunPlan | null, patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, plan: p, ...patch }
}
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets: [], prs: [], tip: 'sha-tip', base: null, review: null, now: T0, ...patch }
}
const report = (status: 'green' | 'red' | 'skipped', scope: 'full' | 'light' | 'failed', patch: Partial<NonNullable<AutoMergeReport['verify']>> = {}): AutoMergeReport => ({
  unmerged: [],
  verify: { status, scope, summary: '', tickets: [], failed: [], ...patch },
})

let recordMergeReport: typeof import('../server/utils/autoLoop').recordMergeReport
let mergeReportInstruction: typeof import('../server/utils/autoLoop').mergeReportInstruction
let gateSweepPrompt: typeof import('../server/utils/autoLoop').gateSweepPrompt
beforeAll(async () => {
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('now', () => AT)
  ;({ recordMergeReport, mergeReportInstruction, gateSweepPrompt } = await import('../server/utils/autoLoop'))
})
const project = (auto: AutoLoop) => ({ id: 'p1', key: 'PROJ-112', auto }) as any

describe('a tip-red fix merge asks for only the failed suites plus check', () => {
  // implement, merge, implement, merge, review
  const p = plan(['implement', 'merge', 'implement', 'merge', 'review'])
  const redTip: TipGate = { tip: 'sha-red', status: 'red', scope: 'full', summary: 'e2e: 1 failed', failed: ['e2e'], owed: false, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '' }
  const fixMerge = (patch: Partial<AutoLoop>) => running(p, { phase: 'merging-fixes', tipRounds: 1, tipRound: true, tipGate: redTip, ...patch })

  it('while a full sweep is still to come — for a plan or a final review, at the latest at the run\'s end', () => {
    expect(fullSweepAhead(running(p, { cursor: 1 }))).toBe(true)
    expect(fullSweepAhead(running(p, { cursor: 4 }))).toBe(true)
    // Not once the run ends on this tip, this is the gate sweep, or its last one has gone out.
    expect(fullSweepAhead(running(p, { cursor: 1, stopRequested: true }))).toBe(false)
    expect(fullSweepAhead(running(p, { cursor: 4, gateSweep: true }))).toBe(false)
    expect(fullSweepAhead(running(p, { cursor: 4, endSweep: true }))).toBe(false)
    expect(fullSweepAhead(running(null))).toBe(false)
    // A mid-plan merge step's red tip, fixed: a later sweep carries the gate.
    expect(sweepVerify(fixMerge({ cursor: 1 }), { tickets: [] })).toBe('failed')
    // The merge the review reads: the review's fix merge or its gate sweep carries it.
    expect(sweepVerify(fixMerge({ cursor: 3 }), { tickets: [] })).toBe('failed')
    // A review step's own fix merge went red and nothing follows: the run's end carries it.
    expect(sweepVerify(fixMerge({ cursor: 4 }), { tickets: [] })).toBe('failed')
  })

  it('a red light check on the plan\'s last merge: its fix merge is failed, not full', () => {
    const last = running(plan(['implement', 'merge']), { cursor: 1, phase: 'merging', prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: 'light' })
    const red = recordMergeReport(project(last), report('red', 'light', { tickets: ['T-9'], failed: ['typecheck'] }), 'sha-red')
    const w = world({ tickets: [{ key: 'T-9', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false }], prs: [{ key: 'PR-1', ticketKey: 'T-1', status: 'merged' }] })
    expect(planStep(red, w)).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    expect(sweepVerify({ ...red, phase: 'merging-fixes', tipRound: true }, { tickets: [] })).toBe('failed')
  })

  it('the sweeps a run ends on stay full', () => {
    // The review's own fix merge (no red tip yet) stays full.
    expect(sweepVerify(fixMerge({ cursor: 4, tipRounds: 0, tipRound: false }), { tickets: [] })).toBe('full')
    // The plain loop never knows a later loop is coming: full.
    expect(sweepVerify(running(null, { phase: 'merging-fixes', tipRounds: 1, tipRound: true, tipGate: redTip }), { tickets: [] })).toBe('full')
    // Stop after this step: the run ships this tip.
    expect(sweepVerify(fixMerge({ cursor: 1, stopRequested: true }), { tickets: [] })).toBe('full')
  })

  // PROJ-114's review: the level came from the step-wide tipRounds, so once a
  // step had one tip-red round every later fix merge in it — the review's own
  // held same-file fixes, a strays round — ran 'failed' with no suite named.
  it('decides from what this sweep merges, not from the rounds the step went through', () => {
    const review = plan(['implement', 'merge', 'review', 'merge'])
    const after = (patch: Partial<AutoLoop>) => running(review, { phase: 'merging-fixes', cursor: 2, tipRounds: 1, ...patch })
    // The tip-red round's own merge: failed, a later merge carries the gate.
    expect(sweepVerify(after({ tipRound: true, tipGate: redTip }), { tickets: [] })).toBe('failed')
    // The tip went green; then the held review fixes go out in a round of their own → full.
    const green: TipGate = { ...redTip, status: 'green', failed: [] }
    expect(sweepVerify(after({ tipRound: false, tipGate: green }), { tickets: [] })).toBe('full')
    // A tip round whose red report named no suite has nothing to narrow to → full.
    expect(sweepVerify(after({ tipRound: true, tipGate: { ...redTip, failed: [] } }), { tickets: [] })).toBe('full')
    // Strays joining a tip round: their PRs are no tip fix → full.
    expect(sweepVerify(after({ ...pickUpStrays(running(review, { phase: 'fixing', cursor: 2, tipRound: true, tipGate: redTip }), ['T-50'], AT), phase: 'merging-fixes' }), { tickets: [] })).toBe('full')
    // …and it survives the disk.
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(after({ tipRound: true }))))!.tipRound).toBe(true)
  })

  it('the instruction names the failed suites and the check, and no other suite', () => {
    const text = mergeReportInstruction('PROJ-112', { level: 'failed', failed: ['backend', 'e2e'], failedSummary: 'be: 2 failed; e2e: 1 failed' })
    expect(text).toContain('only the suites that failed — the ones the last check named — backend, e2e — plus the codebase\'s check')
    expect(text).toContain('--only <failed>,check')
    expect(text).toContain('no other suite')
    expect(text).not.toContain("run the codebase's full pre-PR gate")
    expect(text).not.toContain('\n')
    // With no names reported, the last report's words stand in.
    expect(mergeReportInstruction('PROJ-112', { level: 'failed', failedSummary: 'unit: 3 failed' })).toContain('(it said: unit: 3 failed)')
  })

  it('every red report is asked to name what failed — and keeps it, on the report and the tip\'s gate', () => {
    expect(mergeReportInstruction('PROJ-112', { level: 'full' })).toContain('"failed": [')
    const v = coerceTipVerify({ status: 'red', summary: 'x', tickets: ['T-9'], failed: [' backend ', 'backend', 'e2e', ''] })
    expect(v).toMatchObject({ status: 'red', failed: ['backend', 'e2e'] })
    expect(coerceTipVerify({ status: 'green', failed: ['backend'] })!.failed).toEqual([])
    const gate = tipGateAfter(null, { unmerged: [], verify: v }, 'sha-red', AT, 'full')
    expect(gate).toMatchObject({ status: 'red', failed: ['backend', 'e2e'] })
  })

  it('its PRs are owed the full gate, like a light merge\'s', () => {
    const swept = running(p, { cursor: 1, phase: 'merging-fixes', prs: ['PR-9'], ungated: ['PR-1'] })
    expect(ungatedAfter(swept, 'failed', report('green', 'failed'))).toEqual(['PR-1', 'PR-9'])
  })

  it('the server stamps the level it asked for, whatever the session says', () => {
    const out = fixMerge({ cursor: 1, prs: ['PR-9'], mergeDispatchedAt: AT, mergeVerify: 'failed' })
    const auto = recordMergeReport(project(out), { unmerged: [], verify: { status: 'green', scope: 'full', summary: 'be, e2e, check' } }, 'sha-fixed')
    expect(auto.mergeReport?.verify?.scope).toBe('failed')
    expect(auto.ungated).toEqual(['PR-9'])
    expect(auto.tipGate).toMatchObject({ status: 'green', scope: 'failed' })
    // …and it survives the disk.
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(auto)))!).toMatchObject({ mergeVerify: 'failed', tipGate: { scope: 'failed' }, mergeReport: { verify: { scope: 'failed' } } })
  })
})

describe('a run whose review files no fix tickets gets one full sweep on the reviewed tip before it ships', () => {
  // implement, merge (light: the review reads it), review, gate — the review is
  // not the plan's last step, so its gate sweep goes out in the step (a last
  // review's waits for the run's end: TICK-1331, below).
  const p = plan(['implement', 'merge', 'review', 'gate'])
  const reviewed = (patch: Partial<AutoLoop> = {}) =>
    running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'], ...patch })
  const clean = world({ review: { status: 'ticketed', ticketKeys: [] } })

  it('the merge the review reads runs light, so its PRs are owed the gate', () => {
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging' }), { tickets: [] })).toBe('light')
  })

  it('no fix tickets, no merge after it, PRs owed the gate → a gate sweep', () => {
    expect(owesGateSweep(reviewed())).toBe(true)
    expect(planStep(reviewed(), clean)).toEqual({ kind: 'gateSweep' })
  })

  it('nothing owed, a later merge, or fix tickets filed → no gate sweep', () => {
    expect(planStep(reviewed({ ungated: [] }), clean)).toMatchObject({ kind: 'nextPlanStep' })
    const later = plan(['implement', 'merge', 'review', 'implement', 'merge'])
    expect(owesGateSweep(running(later, { cursor: 2, ungated: ['PR-1'] }))).toBe(false)
    expect(planStep(reviewed({ plan: later }), clean)).toMatchObject({ kind: 'nextPlanStep' })
    // Fix tickets: the review's fix merge is full.
    const findings = world({ review: { status: 'ticketed', ticketKeys: ['T-7'] }, tickets: [{ key: 'T-7', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false }] })
    expect(planStep(reviewed(), findings)).toEqual({ kind: 'enterFix', tickets: ['T-7'] })
    expect(sweepVerify(running(p, { cursor: 2, phase: 'merging-fixes' }), { tickets: [] })).toBe('full')
    // The architectural pass finding nothing goes on to the regular reviewers, as before.
    expect(planStep(reviewed({ phase: 'arch-reviewing' }), clean)).toEqual({ kind: 'enterReview' })
  })

  it('findings that leave nothing to merge — HITL only, or fixes closed with no PR — owe the gate sweep too', () => {
    const hitl: AutoWorldTicket = { key: 'T-7', status: 'todo', frontier: true, hitl: true, blockers: [], claimed: false }
    const fixing = running(p, { phase: 'fixing', cursor: 2, fixTickets: ['T-7'], ungated: ['PR-1'], prChecks: 2, prCheckAt: AT })
    expect(planStep(fixing, world({ tickets: [hitl], now: T0 + 60_000 }))).toEqual({ kind: 'gateSweep' })
    const closed: AutoWorldTicket = { ...hitl, status: 'done', hitl: false }
    expect(planStep(fixing, world({ tickets: [closed], now: T0 + 60_000 }))).toEqual({ kind: 'gateSweep' })
    // Nothing owed: on as before.
    expect(planStep({ ...fixing, ungated: [] }, world({ tickets: [closed], now: T0 + 60_000 }))).toMatchObject({ kind: 'nextPlanStep' })
    // A merge step's red-tip fix phase with no PR is not a review's: on as before.
    const mergeFix = running(plan(['implement', 'merge']), { phase: 'fixing', cursor: 1, fixTickets: ['T-7'], ungated: ['PR-1'], prChecks: 2, prCheckAt: AT })
    expect(planStep(mergeFix, world({ tickets: [closed], now: T0 + 60_000 }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('a run asked to stop ends on a fully gated tip — after a clean review with merges still to come, or a light merge already out', () => {
    const later = plan(['implement', 'merge', 'review', 'implement', 'merge'])
    expect(planStep(reviewed({ plan: later, stopRequested: true }), clean)).toEqual({ kind: 'gateSweep' })
    // The stop came while the light sweep the floor chose was out: it reported light, so the step owes the gate.
    const out = running(p, { phase: 'merging', cursor: 1, prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: 'light', stopRequested: true })
    const auto = recordMergeReport(project(out), report('green', 'light'), 'sha-tip')
    const prs: AutoWorldPr[] = [{ key: 'PR-1', ticketKey: 'T-1', status: 'merged' }]
    expect(planStep(auto, world({ prs }))).toEqual({ kind: 'gateSweep' })
    // Once only: a gate sweep that reported (even skipped) moves on.
    const gated = recordMergeReport(project({ ...auto, phase: 'merging-fixes', gateSweep: true, mergeDispatchedAt: AT, mergeReportedAt: '', mergeReport: null, mergeVerify: 'full' }), report('skipped', 'full'), 'sha-tip')
    expect(planStep(gated, world({ prs }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('the gate sweep goes out with nothing to merge, runs the full gate, and moves on once green', () => {
    const gating = running(p, { phase: 'merging-fixes', cursor: 2, prs: [], gateSweep: true, ungated: ['PR-1'] })
    expect(planStep(gating, world())).toEqual({ kind: 'dispatchMerge', prs: [] })
    expect(sweepVerify(gating, { tickets: [] })).toBe('full')
    const out = { ...gating, mergeDispatchedAt: AT, mergeVerify: 'full' as const }
    expect(planStep(out, world())).toMatchObject({ kind: 'wait' })
    const auto = recordMergeReport(project(out), { unmerged: [], verify: { status: 'green', summary: 'all five suites' } }, 'sha-tip')
    expect(auto.ungated).toEqual([])
    expect(planStep(auto, world())).toMatchObject({ kind: 'nextPlanStep' })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(out)))!.gateSweep).toBe(true)
  })

  it('a red gate sweep is fixed like any red tip: failed while the run\'s end is ahead, full once its last gate sweep is out', () => {
    const out = running(p, { phase: 'merging-fixes', cursor: 2, prs: [], gateSweep: true, mergeDispatchedAt: AT, mergeVerify: 'full', ungated: ['PR-1'] })
    const auto = recordMergeReport(project(out), { unmerged: [], verify: { status: 'red', summary: 'e2e', tickets: ['T-9'], failed: ['e2e'] } }, 'sha-tip')
    const w = world({ tickets: [{ key: 'T-9', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false }] })
    expect(planStep(auto, w)).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    expect(sweepVerify({ ...auto, phase: 'merging-fixes', gateSweep: false, tipRound: true }, { tickets: [] })).toBe('failed')
    expect(sweepVerify({ ...auto, phase: 'merging-fixes', gateSweep: false, tipRound: true, endSweep: true }, { tickets: [] })).toBe('full')
  })

  it('the sweep is told there is nothing to merge, and that merging nothing is no reason to skip', () => {
    const prompt = gateSweepPrompt('PROJ-112', 'proj/PROJ-112-x', '/repo')
    expect(prompt).toContain('nothing to merge')
    expect(prompt).toContain('Do not merge')
    const text = mergeReportInstruction('PROJ-112', { level: 'full', gateSweep: true, ungated: ['PR-1', 'PR-2'] })
    expect(text).toContain("Check the tip, once, run the codebase's full pre-PR gate")
    expect(text).toContain('PR-1, PR-2')
    expect(text).not.toContain('If nothing merged')
    expect(text).not.toContain('the ones you just merged')
    expect(`${prompt} ${text}`).not.toContain('\n')
  })
})

describe('every shipped tip has one green full sweep in its merge reports', () => {
  const gate = (patch: Partial<TipGate> = {}): TipGate => ({ tip: 'sha-tip', status: 'green', scope: 'full', summary: '', failed: [], owed: false, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '', ...patch })

  it('a green light or failed-suites check alone holds the push', () => {
    expect(shipBlocker(gate(), 'sha-tip')).toBeNull()
    expect(shipBlocker(gate({ scope: 'light' }), 'sha-tip')).toBe("the integration tip's last merge check is green on light check only — no full gate ran on it")
    expect(shipBlocker(gate({ scope: 'failed' }), 'sha-tip')).toContain('failed suites + check only')
    // Another tip (moved by hand, or a sync) still holds those PRs: held until a full sweep runs.
    expect(shipBlocker(gate({ scope: 'light', owed: true }), 'sha-moved')).toContain('no full gate run on it since')
    // …with nothing owed, or in a codebase with no fuller gate, it holds nothing.
    expect(shipBlocker(gate({ status: 'red' }), 'sha-moved')).toBeNull()
    expect(shipBlocker(gate({ scope: 'light', owed: true }), 'sha-moved', 'light')).toBeNull()
  })

  it('the debt outlives the sweep that left it: only a full sweep that ran clears it', () => {
    const after = (prev: TipGate | null, status: 'green' | 'red' | 'skipped', scope: 'full' | 'light' | 'failed') => tipGateAfter(prev, report(status, scope), 'sha-new', AT, scope).owed
    const owing = gate({ scope: 'light', owed: true })
    expect([after(null, 'green', 'light'), after(gate(), 'red', 'light'), after(gate(), 'skipped', 'light'), after(gate(), 'green', 'failed')]).toEqual([true, true, true, true])
    expect([after(owing, 'green', 'full'), after(owing, 'red', 'full')]).toEqual([false, false])
    // A full one that could not run leaves it as it was.
    expect([after(owing, 'skipped', 'full'), after(gate(), 'skipped', 'full')]).toEqual([true, false])
    // A light sweep that reported no check landed its PRs all the same.
    expect(tipGateAfter(gate(), { unmerged: [], verify: null }, 'sha-new', AT, 'light').owed).toBe(true)
    // Nothing landed on a tip a full sweep passed: still nothing owed.
    expect(tipGateAfter(gate(), report('green', 'light'), 'sha-tip', AT, 'light').owed).toBe(false)
  })

  it('a full sweep that landed PRs and could not run its gate leaves them owed', () => {
    const skippedOn = (tip: string) => tipGateAfter(sweepOutGate(gate(), AT, 'sha-tip', 'full'), report('skipped', 'full'), tip, AT, 'full')
    expect(skippedOn('sha-merged')).toMatchObject({ status: 'skipped', owed: true })
    expect(shipBlocker(skippedOn('sha-merged'), 'sha-synced')).toContain('no full gate run on it since')
    // It merged nothing: the full pass before it stands.
    expect(skippedOn('sha-tip')).toMatchObject({ status: 'green', owed: false })
  })

  it('a sweep that moved the tip and never reported is owed for once the next one goes out', () => {
    const silent = sweepOutGate(gate(), AT, 'sha-tip', 'light')
    expect(silent.owed).toBe(false)
    expect(sweepOutGate(silent, AT, 'sha-merged', 'full').owed).toBe(true)
    expect(sweepOutGate(silent, AT, 'sha-tip', 'full').owed).toBe(false)
  })

  it('it survives the disk, and a gate stored before it was kept reads it off its level', () => {
    const stored = (tipGate: object) => coerceAutoLoop(JSON.parse(JSON.stringify(running(null, { tipGate: tipGate as TipGate }))))!.tipGate!.owed
    expect(stored(gate({ status: 'skipped', owed: true }))).toBe(true)
    expect(stored({ ...gate({ scope: 'light' }), owed: undefined })).toBe(true)
    expect(stored({ ...gate(), owed: undefined })).toBe(false)
  })

  it('a light sweep that reports once its run is off leaves the debt too', () => {
    const off = { ...newAutoLoop(AT), tipGate: { ...gate(), sweepOut: AT, sweepOutTip: 'sha-tip', sweepOutLevel: 'light' as const } }
    const auto = recordMergeReport(project(off), { sweep: AT, unmerged: [] }, 'sha-merged')
    expect(auto.tipGate).toMatchObject({ status: 'none', owed: true, sweepOut: '' })
  })

  it('a narrower green check on a tip a full sweep already passed keeps the full pass', () => {
    const narrower = report('green', 'light')
    expect(tipGateAfter(gate(), narrower, 'sha-tip', AT, 'light')).toMatchObject({ scope: 'full', status: 'green' })
    expect(tipGateAfter(gate(), narrower, 'sha-new', AT, 'light')).toMatchObject({ scope: 'light', tip: 'sha-new' })
  })

  it('a plan whose last merge a review reads: light, then the gate sweep — the tip ships on the full one', () => {
    const p = plan(['implement', 'merge', 'review', 'gate'])
    const prs: AutoWorldPr[] = [{ key: 'PR-1', ticketKey: 'T-1', status: 'merged' }]
    // The merge step: light.
    let auto = recordMergeReport(project(running(p, { phase: 'merging', cursor: 1, prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: sweepVerify(running(p, { cursor: 1 }), { tickets: [] }) })), report('green', 'full'), 'sha-tip')
    expect(auto.tipGate).toMatchObject({ scope: 'light' })
    expect(shipBlocker(auto.tipGate, 'sha-tip')).toContain('no full gate')
    expect(planStep(auto, world({ prs }))).toMatchObject({ kind: 'nextPlanStep' })
    // The review files nothing: the gate sweep.
    const review = running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: auto.ungated, tipGate: auto.tipGate })
    expect(planStep(review, world({ prs, review: { status: 'ticketed', ticketKeys: [] } }))).toEqual({ kind: 'gateSweep' })
    const out = { ...review, phase: 'merging-fixes' as const, prs: [], gateSweep: true, mergeDispatchedAt: AT, mergeVerify: sweepVerify({ ...review, phase: 'merging-fixes', gateSweep: true }, { tickets: [] }) }
    auto = recordMergeReport(project(out), report('green', 'light'), 'sha-tip')
    expect(auto.tipGate).toMatchObject({ scope: 'full', status: 'green' })
    expect(shipBlocker(auto.tipGate, 'sha-tip')).toBeNull()
  })
})

describe('a plan run that ends between steps on a light-checked tip gets one gate sweep first (TICK-1333)', () => {
  // implement, merge (light), implement, merge
  const p = plan(['implement', 'merge', 'implement', 'merge'])
  p.steps[1]!.verify = 'light'
  const sweep = { kind: 'gateSweep', end: true } as const
  // The sweep goes out from idle and reports — green, red or skipped — on the tip.
  const swept = (from: AutoLoop, r: AutoMergeReport) => {
    const out = { ...enterGateSweep(from, sweep, AT), mergeDispatchedAt: AT, mergeVerify: sweepVerify(enterGateSweep(from, sweep, AT), { tickets: [] }) }
    expect(out.mergeVerify).toBe('full')
    expect(planStep({ ...out, mergeDispatchedAt: '' }, world())).toEqual({ kind: 'dispatchMerge', prs: [] })
    return recordMergeReport(project(out), r, 'sha-tip')
  }

  it('a stop that takes effect between steps: the gate sweep, then the run turns off — cursor unmoved', () => {
    // I2 finished with the stop asked: between I2 and M2, M1's light PRs still owed the gate.
    const between = running(p, { phase: 'idle', cursor: 3, stopRequested: true, ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
    expect(planStep(between, world())).toEqual(sweep)
    const auto = swept(between, report('green', 'full'))
    expect(auto.ungated).toEqual([])
    expect(shipBlocker(auto.tipGate, 'sha-tip')).toBeNull()
    expect(planStep(auto, world())).toEqual({ kind: 'gateSwept' })
    const idle = gateSwept(auto, AT)
    expect(idle).toMatchObject({ phase: 'idle', cursor: 3, gateSweep: false, endSweep: true, planLog: between.planLog })
    expect(planStep(idle, world())).toEqual({ kind: 'turnOff' })
    // Nothing owed: the stop takes effect at once, as before.
    expect(planStep({ ...between, ungated: [] }, world())).toEqual({ kind: 'turnOff' })
  })

  it('past the last step — its merge skipped with nothing to merge: the gate sweep, then the plan ends', () => {
    // I1, M1 (light, read by R1), R1 (clean, M2 follows: no gate sweep), I2 (closed with no PR), M2.
    const q = plan(['implement', 'merge', 'review', 'implement', 'merge'])
    const atM2 = running(q, { phase: 'idle', cursor: 4, ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
    const done = { key: 'T-4', status: 'done', frontier: false, hitl: false, blockers: [], claimed: false } as const
    expect(planStep(atM2, world({ tickets: [done] }))).toMatchObject({ kind: 'skipPlanStep', reason: 'no open PR to merge' })
    const past = advancePlan(atM2, AT, 'sha-tip', 'no open PR to merge')
    expect(past.cursor).toBe(5)
    expect(planStep(past, world({ tickets: [done] }))).toEqual(sweep)
    const auto = swept(past, report('green', 'full'))
    expect(planStep(auto, world())).toEqual({ kind: 'gateSwept' })
    const idle = gateSwept(auto, AT)
    expect(planStep(idle, world({ tickets: [done] }))).toEqual({ kind: 'finishPlan', report: true })
    // Nothing owed: the plan ends at once, as before.
    expect(planStep({ ...past, ungated: [] }, world({ tickets: [done] }))).toEqual({ kind: 'finishPlan', report: true })
  })

  it('once only: a gate sweep that could not run is not sent again — the run carries on to its end', () => {
    const between = running(p, { phase: 'idle', cursor: 3, stopRequested: true, ungated: ['PR-1'] })
    const auto = swept(between, report('skipped', 'full'))
    expect(auto.ungated).toEqual(['PR-1'])
    expect(owesGateSweep(auto)).toBe(false)
    expect(planStep(auto, world())).toEqual({ kind: 'gateSwept' })
    expect(planStep(gateSwept(auto, AT), world())).toEqual({ kind: 'turnOff' })
    // …and it survives the disk.
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(auto)))!.endSweep).toBe(true)
  })

  it('a red end-of-run sweep is fixed with a full merge, then the run ends where it was', () => {
    const past = running(p, { phase: 'idle', cursor: 4, ungated: ['PR-1'] })
    const auto = swept(past, { unmerged: [], verify: { status: 'red', scope: 'full', summary: 'e2e', tickets: ['T-9'], failed: ['e2e'] } })
    const todo = { key: 'T-9', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false } as const
    expect(planStep(auto, world({ tickets: [todo] }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    // The fix merge: full, and it goes back between steps rather than on to a step.
    const fixMerge: AutoLoop = { ...auto, phase: 'merging-fixes', gateSweep: false, tipRounds: 1, prs: ['PR-9'], mergeDispatchedAt: AT, mergeReportedAt: '', mergeReport: null }
    expect(sweepVerify(fixMerge, { tickets: [] })).toBe('full')
    const merged = recordMergeReport(project({ ...fixMerge, mergeVerify: 'full' }), report('green', 'full'), 'sha-fixed')
    expect(planStep(merged, world({ prs: [{ key: 'PR-9', ticketKey: 'T-9', status: 'merged' }] }))).toEqual({ kind: 'gateSwept' })
    // A fix that closed with no PR goes back between steps too.
    const fixing: AutoLoop = { ...auto, phase: 'fixing', fixTickets: ['T-9'], prChecks: 2, prCheckAt: AT }
    expect(planStep(fixing, world({ tickets: [{ ...todo, status: 'done' }], now: T0 + 60_000 }))).toEqual({ kind: 'gateSwept' })
  })

  it('a stop taken back while the sweep is out: the run carries on from the step at the cursor, and steps advance again', () => {
    const between = running(p, { phase: 'idle', cursor: 3, stopRequested: true, ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
    const auto = { ...swept(between, report('green', 'full')), stopRequested: false }
    const idle = gateSwept(auto, AT)
    expect(idle).toMatchObject({ phase: 'idle', cursor: 3, endSweep: false })
    // M2 runs as usual, and its sweep moves the cursor on.
    const prs: AutoWorldPr[] = [{ key: 'PR-3', ticketKey: 'T-3', status: 'open' }]
    expect(planStep(idle, world({ prs }))).toMatchObject({ kind: 'enterPlanStep', phase: 'merging', prs: ['PR-3'] })
    const merged = running(p, { ...idle, phase: 'merging', prs: ['PR-3'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: report('green', 'full') })
    expect(planStep(merged, world({ prs: [{ ...prs[0]!, status: 'merged' }] }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('turned off by hand while the stop\'s sweep is out: no record for the step that never started', () => {
    const between = running(p, { phase: 'idle', cursor: 3, stopRequested: true, ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
    const out = { ...enterGateSweep(between, sweep, AT), mergeDispatchedAt: AT }
    const closed = withPlanHistory(out, AT)
    expect(closed.history.at(-1)!.plan!.map((r) => r.stepId)).not.toContain('s4')
    expect(closed.resume).toMatchObject({ cursor: 3 })
  })

  it('mid-plan, with no stop, nothing changes: the next step runs', () => {
    expect(planStep(running(p, { phase: 'idle', cursor: 2, ungated: ['PR-1'] }), world({ tickets: [{ key: 'T-3', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false }] }))).toMatchObject({ kind: 'enterSlice' })
  })
})

// TICK-1331: a plan ending on a review that leaves nothing to merge ran its
// gate sweep on the reviewed tip, and then the whole-build final review began —
// whose fix merge ran a second full sweep. The gate now waits for the run's end
// and rides into the final review.
describe('a plan\'s last review defers its gate sweep past the final review', () => {
  const p = plan(['implement', 'merge', 'review'])
  const done = { key: 'T-1', status: 'done', frontier: false, hitl: false, blockers: [], claimed: false } as const
  const clean = world({ tickets: [done], review: { status: 'ticketed', ticketKeys: [] } })
  const reviewed = running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
  const past = () => advancePlan(reviewed, AT, 'sha-tip')
  const finalRun = () => enterFinalReview(past(), { kind: 'enterFinalReview', base: 'sha-base', report: true }, AT)
  const green = report('green', 'full')

  it('the last review files nothing: no gate sweep in the step — the run\'s end decides, the gate still owed', () => {
    expect(gateWaitsForRunEnd(reviewed)).toBe(true)
    expect(planStep(reviewed, clean)).toMatchObject({ kind: 'nextPlanStep' })
    // …and HITL-only findings, the same.
    const fixing = running(p, { phase: 'fixing', cursor: 2, fixTickets: ['T-7'], ungated: ['PR-1'], prChecks: 2, prCheckAt: AT })
    expect(planStep(fixing, world({ tickets: [{ key: 'T-7', status: 'todo', frontier: true, hitl: true, blockers: [], claimed: false }], now: T0 + 60_000 }))).toMatchObject({ kind: 'nextPlanStep' })
    expect(past()).toMatchObject({ cursor: 3, ungated: ['PR-1'] })
  })

  it('past the last step, the final review starts first and carries the owed gate', () => {
    expect(planStep(past(), world({ tickets: [done], base: 'sha-base' }))).toEqual({ kind: 'enterFinalReview', base: 'sha-base', report: true })
    expect(finalRun()).toMatchObject({ phase: 'arch-reviewing', plan: null, ungated: ['PR-1'], endSweep: false })
  })

  it('a final review that files fixes runs exactly one full sweep: its fix merge', () => {
    const merging: AutoLoop = { ...finalRun(), phase: 'merging-fixes', fixTickets: ['T-7'], prs: ['PR-7'], mergeDispatchedAt: AT }
    expect(sweepVerify(merging, { tickets: [] })).toBe('full')
    const reported = recordMergeReport(project({ ...merging, mergeVerify: 'full' }), green, 'sha-fixed')
    expect(reported.ungated).toEqual([])
    const after = world({ tickets: [done, { ...done, key: 'T-7' }], prs: [{ key: 'PR-7', ticketKey: 'T-7', status: 'merged' }] })
    expect(planStep(reported, after)).toMatchObject({ kind: 'finishFinalReview' })
    expect(shipBlocker(reported.tipGate, 'sha-fixed')).toBeNull()
  })

  it('a final review that files nothing gets one gate sweep before the outcome report and push, and shipBlocker lets it through', () => {
    const reviewing: AutoLoop = { ...finalRun(), phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-final', tipGate: { tip: 'sha-tip', status: 'green', scope: 'light', summary: '', failed: [], owed: true, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '' } }
    expect(loopOwesGate(reviewing)).toBe(true)
    expect(planStep(reviewing, clean)).toEqual({ kind: 'gateSweep', end: true })
    expect(shipBlocker(reviewing.tipGate, 'sha-tip')).toContain('no full gate')
    const out = { ...enterGateSweep(reviewing, { kind: 'gateSweep', end: true }, AT), mergeDispatchedAt: AT }
    expect(sweepVerify(out, { tickets: [] })).toBe('full')
    expect(planStep({ ...out, mergeDispatchedAt: '' }, clean)).toEqual({ kind: 'dispatchMerge', prs: [] })
    const reported = recordMergeReport(project({ ...out, mergeVerify: 'full' }), green, 'sha-tip')
    // Once: the report is in, and the review ends — on to the outcome report.
    expect(planStep(reported, clean)).toMatchObject({ kind: 'finishFinalReview', then: 'report' })
    expect(shipBlocker(reported.tipGate, 'sha-tip')).toBeNull()
  })

  it('with no final review to follow, the gate sweep runs between steps at the run\'s end, as before', () => {
    // An open AFK ticket left: no final review is due.
    const open = { key: 'T-9', status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false } as const
    expect(planStep(past(), world({ tickets: [done, open], base: 'sha-base' }))).toEqual({ kind: 'gateSweep', end: true })
    // A stop after the review: its gate sweep goes out in the step, as before.
    expect(planStep({ ...reviewed, stopRequested: true }, clean)).toEqual({ kind: 'gateSweep' })
  })
})

// TICK-1846: 34 full sweeps in 15 plan runs were covered again by a later full
// one. One case per place they came from; the last two are what must not move.
describe('a merge the run\'s end still covers does not run the full gate', () => {
  const p = plan(['implement', 'merge', 'implement', 'merge'])
  const final = (patch: Partial<AutoLoop> = {}): AutoLoop => ({
    ...enterFinalReview(running(p, { cursor: 4, ungated: ['PR-1'], checkpoints: { start: 'sha-0' } }), { kind: 'enterFinalReview', base: 'sha-base', report: true }, AT),
    ...patch,
  })
  const redTip: TipGate = { tip: 'sha-red', status: 'red', scope: 'light', summary: 'be: 1 failed', failed: ['be'], owed: true, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '' }
  const todo = (key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket => ({ key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch })
  // T-7 went out in this round and is done; T-8, on the same file, was held for the next.
  const held: Partial<AutoLoop> = { phase: 'merging-fixes', fixTickets: ['T-7', 'T-8'], dispatched: { 'T-7': AT } }
  const board = [todo('T-7', { status: 'done' }), todo('T-8')]

  it('the plan\'s last merge step is light, whatever it asked', () => {
    expect(p.steps[3]!.verify).toBe('full')
    expect(sweepVerify(running(p, { cursor: 3, phase: 'merging' }), { tickets: [] })).toBe('light')
  })

  it('the final review\'s architectural fix merge is light', () => {
    expect(sweepVerify(final({ phase: 'arch-merging' }), { tickets: [] })).toBe('light')
    // Its last fix merge is the full one.
    expect(sweepVerify(final({ phase: 'merging-fixes' }), { tickets: [] })).toBe('full')
  })

  it('a fix round that leaves a held same-file ticket for the next is light', () => {
    expect(sweepVerify(final(held), { tickets: board })).toBe('light')
    expect(sweepVerify(running(plan(['implement', 'merge', 'review']), { ...held, cursor: 2 }), { tickets: board })).toBe('light')
    // The round that lands the held one is the last: full. So is one that left only a HITL finding.
    expect(sweepVerify(final({ ...held, dispatched: { 'T-7': AT, 'T-8': AT } }), { tickets: board })).toBe('full')
    expect(sweepVerify(final(held), { tickets: [board[0]!, todo('T-8', { hitl: true })] })).toBe('full')
    // A caller that leaves the tickets out would get the wrong level: the typecheck refuses it (TICK-2136).
    // @ts-expect-error — the world's tickets are required
    expect(() => sweepVerify(final(held))).toThrow()
    // @ts-expect-error — the ceiling alone is not enough
    expect(() => sweepVerify(final(held), { verifyCeiling: 'full' })).toThrow()
  })

  it('the strays round before the final review is light', () => {
    const round = { ...pickUpStrays(running(p, { cursor: 4, phase: 'idle' }), ['T-50'], AT), phase: 'merging-fixes' as const }
    expect(round.strayRound).toBe(true)
    expect(sweepVerify(round, { tickets: [] })).toBe('light')
    // With a stop asked the run ends on this tip.
    expect(sweepVerify({ ...round, stopRequested: true }, { tickets: [] })).toBe('full')
  })

  it('a red tip\'s fix merge in the final review runs only what failed', () => {
    const fixes = { tipRounds: 1, tipRound: true, tipGate: redTip }
    expect(sweepVerify(final({ phase: 'arch-merging', ...fixes }), { tickets: [] })).toBe('failed')
    expect(sweepVerify(final({ phase: 'merging-fixes', ...fixes }), { tickets: [] })).toBe('failed')
    // After the review's own last gate sweep nothing is left to carry it.
    expect(sweepVerify(final({ phase: 'merging-fixes', ...fixes, endSweep: true }), { tickets: [] })).toBe('full')
  })

  it('a review step\'s architectural fix merge is light; asked to stop, it is full', () => {
    const arch = running(plan(['implement', 'merge', 'review']), { cursor: 2, phase: 'arch-merging' })
    expect(sweepVerify(arch, { tickets: [] })).toBe('light')
    expect(sweepVerify({ ...arch, stopRequested: true }, { tickets: [] })).toBe('full')
  })

  it('a plain loop round with held same-file tickets still sweeps in full', () => {
    expect(sweepVerify(running(null, held), { tickets: board })).toBe('full')
  })

  it('a plain loop\'s own merge is light, and the gate it owes goes out before the loop ends — once', () => {
    expect(sweepVerify(running(null, { phase: 'merging' }), { tickets: [] })).toBe('light')
    const reviewed = running(null, { phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'] })
    const clean = world({ review: { status: 'ticketed', ticketKeys: [] } })
    expect(planStep(reviewed, clean)).toEqual({ kind: 'gateSweep', end: true })
    // A gate sweep that could not run is not sent again: the loop ends, and the push is refused for it.
    const out = { ...enterGateSweep(reviewed, { kind: 'gateSweep', end: true }, AT), mergeDispatchedAt: AT, mergeVerify: 'full' as const }
    expect(sweepVerify(out, { tickets: [] })).toBe('full')
    const skipped = recordMergeReport(project(out), report('skipped', 'full'), 'sha-tip')
    expect(planStep(skipped, clean)).toEqual({ kind: 'finishLoop' })
    expect(shipBlocker(skipped.tipGate, 'sha-tip')).not.toBeNull()
    // Its PRs changed nothing, on a tip a full sweep already passed: nothing is owed.
    const passed: TipGate = { ...redTip, tip: 'sha-tip', status: 'green', scope: 'full', failed: [], owed: false }
    const unmoved = { ...reviewed, reviewRequestedAt: '', reviewKey: null, baseSha: 'sha-tip' }
    expect(planStep({ ...unmoved, tipGate: passed }, world())).toEqual({ kind: 'finishLoop' })
    // …on one that never had one, it is, or the push would be refused.
    expect(planStep({ ...unmoved, tipGate: { ...passed, scope: 'light', owed: true } }, world())).toEqual({ kind: 'gateSweep', end: true })
  })

  it('a branch an earlier run left with only a light check owes the gate, wherever its tip is — off the tip\'s gate, not the run\'s list', () => {
    const light: TipGate = { ...redTip, tip: 'sha-tip', status: 'green', scope: 'light', failed: [] }
    const past = running(p, { cursor: 4, tipGate: light, checkpoints: { start: 'sha-0' } })
    expect(owesGateSweep(past, { tip: 'sha-tip' })).toBe(true)
    // The tip moved outside a sweep (a sync, a commit by hand): the PRs are in it all the same.
    expect(owesGateSweep(past, { tip: 'sha-moved' })).toBe(true)
    expect(owesGateSweep(past, { tip: 'sha-tip', verifyCeiling: 'light' })).toBe(false)
    expect(owesGateSweep({ ...past, tipGate: { ...light, scope: 'full', owed: false } }, { tip: 'sha-tip' })).toBe(false)
    // A red light check landed its PRs too; a red full one was the gate, and its fix tickets carry on from there.
    expect(owesGateSweep({ ...past, tipGate: { ...light, status: 'red' } }, { tip: 'sha-tip' })).toBe(true)
    expect(owesGateSweep({ ...past, tipGate: { ...light, status: 'red', scope: 'full', owed: false } }, { tip: 'sha-tip' })).toBe(false)
    // The jButton with nothing open and nothing left to review: the gate, then the end. A review project never pushes.
    expect(planStep(running(null, { tipGate: light }), world())).toEqual({ kind: 'gateSweep', end: true })
    expect(planStep(running(null, { tipGate: light }), world({ reviewProject: true }))).toEqual({ kind: 'complete' })
    // Asked to stop between loops, with work still open: the gate first, once, then off.
    const stopping = running(null, { tipGate: light, stopRequested: true })
    const open = world({ tickets: [todo('T-9', { hitl: true })] })
    expect(planStep(stopping, open)).toEqual({ kind: 'gateSweep', end: true })
    expect(planStep({ ...stopping, endSweep: true }, open)).toEqual({ kind: 'turnOff' })
  })

  it('a red tip\'s round that also sends out a held fix says so — its merge is no failed-suites one', () => {
    const red = { ...final(held), mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: report('red', 'light', { tickets: ['T-20'], failed: ['be'] }) }
    expect(planStep(red, world({ tickets: [...board, todo('T-20')] }))).toEqual({ kind: 'enterFix', tickets: ['T-20'], tip: true, withHeld: true })
    expect(planStep(red, world({ tickets: [board[0]!, todo('T-20')] }))).toEqual({ kind: 'enterFix', tickets: ['T-20'], tip: true })
  })
})
