// One full sweep per loop (TICK-1311, the operator's decision D1 of
// 2026-12-04): the merge a review reads runs light, a review that files no
// fix tickets gets one full sweep on its tip before the run ships, and a
// merge of a red tip's fix tickets runs only the suites that failed plus
// check while a full sweep is still to come. Every shipped tip still has one
// green full sweep. Retros: PROJ-63, 74, 76, 89, 90, 93.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  coerceAutoLoop,
  coerceTipVerify,
  fullSweepAhead,
  newAutoLoop,
  owesGateSweep,
  planStep,
  shipBlocker,
  sweepVerify,
  tipGateAfter,
  ungatedAfter,
  type AutoLoop,
  type AutoMergeReport,
  type AutoWorld,
  type AutoWorldPr,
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
  const fixMerge = (patch: Partial<AutoLoop>) => running(p, { phase: 'merging-fixes', tipRounds: 1, ...patch })

  it('while a full sweep is still to come in the plan — a later merge, or a review', () => {
    expect(fullSweepAhead(p, 1)).toBe(true)
    expect(fullSweepAhead(p, 3)).toBe(true)
    expect(fullSweepAhead(p, 4)).toBe(false)
    // A mid-plan merge step's red tip, fixed: a later merge carries the gate.
    expect(sweepVerify(fixMerge({ cursor: 1 }))).toBe('failed')
    // The merge the review reads: the review's fix merge or its gate sweep carries it.
    expect(sweepVerify(fixMerge({ cursor: 3 }))).toBe('failed')
  })

  it('the run\'s last merge runs the full gate', () => {
    // The plan's last merge, nothing after it.
    expect(sweepVerify(running(plan(['implement', 'merge']), { phase: 'merging-fixes', tipRounds: 1, cursor: 1 }))).toBe('full')
    // A review step's own fix merge went red and nothing follows: its fix merge is the last one.
    expect(sweepVerify(fixMerge({ cursor: 4 }))).toBe('full')
    // The review's own fix merge (no red tip yet) stays full.
    expect(sweepVerify(fixMerge({ cursor: 4, tipRounds: 0 }))).toBe('full')
    // The plain loop never knows a later loop is coming: full.
    expect(sweepVerify(running(null, { phase: 'merging-fixes', tipRounds: 1 }))).toBe('full')
    // Stop after this step: the run ships this tip.
    expect(sweepVerify(fixMerge({ cursor: 1, stopRequested: true }))).toBe('full')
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
    const gate = tipGateAfter(null, { unmerged: [], verify: v }, 'sha-red', AT)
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
  // implement, merge (light: the review reads it), review
  const p = plan(['implement', 'merge', 'review'])
  const reviewed = (patch: Partial<AutoLoop> = {}) =>
    running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'], ...patch })
  const clean = world({ review: { status: 'ticketed', ticketKeys: [] } })

  it('the merge the review reads runs light, so its PRs are owed the gate', () => {
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging' }))).toBe('light')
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
    const findings = world({ review: { status: 'ticketed', ticketKeys: ['T-7'] }, tickets: [{ key: 'T-7', status: 'todo', frontier: true, hitl: false, claimed: false }] })
    expect(planStep(reviewed(), findings)).toEqual({ kind: 'enterFix', tickets: ['T-7'] })
    expect(sweepVerify(running(p, { cursor: 2, phase: 'merging-fixes' }))).toBe('full')
    // The architectural pass finding nothing goes on to the regular reviewers, as before.
    expect(planStep(reviewed({ phase: 'arch-reviewing' }), clean)).toEqual({ kind: 'enterReview' })
  })

  it('findings that leave nothing to merge — HITL only, or fixes closed with no PR — owe the gate sweep too', () => {
    const hitl = { key: 'T-7', status: 'todo', frontier: true, hitl: true, claimed: false }
    const fixing = running(p, { phase: 'fixing', cursor: 2, fixTickets: ['T-7'], ungated: ['PR-1'], prChecks: 2, prCheckAt: AT })
    expect(planStep(fixing, world({ tickets: [hitl], now: T0 + 60_000 }))).toEqual({ kind: 'gateSweep' })
    const closed = { ...hitl, status: 'done', hitl: false }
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
    expect(sweepVerify(gating)).toBe('full')
    const out = { ...gating, mergeDispatchedAt: AT, mergeVerify: 'full' as const }
    expect(planStep(out, world())).toMatchObject({ kind: 'wait' })
    const auto = recordMergeReport(project(out), { unmerged: [], verify: { status: 'green', summary: 'all five suites' } }, 'sha-tip')
    expect(auto.ungated).toEqual([])
    expect(planStep(auto, world())).toMatchObject({ kind: 'nextPlanStep' })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(out)))!.gateSweep).toBe(true)
  })

  it('a red gate sweep is fixed like any red tip, and that fix merge — the run\'s last — is full', () => {
    const out = running(p, { phase: 'merging-fixes', cursor: 2, prs: [], gateSweep: true, mergeDispatchedAt: AT, mergeVerify: 'full', ungated: ['PR-1'] })
    const auto = recordMergeReport(project(out), { unmerged: [], verify: { status: 'red', summary: 'e2e', tickets: ['T-9'], failed: ['e2e'] } }, 'sha-tip')
    const w = world({ tickets: [{ key: 'T-9', status: 'todo', frontier: true, hitl: false, claimed: false }] })
    expect(planStep(auto, w)).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    expect(sweepVerify({ ...auto, phase: 'merging-fixes', gateSweep: false, tipRounds: 1 })).toBe('full')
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
  const gate = (patch: Partial<TipGate> = {}): TipGate => ({ tip: 'sha-tip', status: 'green', scope: 'full', summary: '', failed: [], at: AT, sweepOut: '', ...patch })

  it('a green light or failed-suites check alone holds the push', () => {
    expect(shipBlocker(gate(), 'sha-tip')).toBeNull()
    expect(shipBlocker(gate({ scope: 'light' }), 'sha-tip')).toBe("the integration tip's last merge check is green on light check only — no full gate ran on it")
    expect(shipBlocker(gate({ scope: 'failed' }), 'sha-tip')).toContain('failed suites + check only')
    // Another tip (moved by hand) holds nothing, as before.
    expect(shipBlocker(gate({ scope: 'light' }), 'sha-moved')).toBeNull()
  })

  it('a narrower green check on a tip a full sweep already passed keeps the full pass', () => {
    const narrower = report('green', 'light')
    expect(tipGateAfter(gate(), narrower, 'sha-tip', AT)).toMatchObject({ scope: 'full', status: 'green' })
    expect(tipGateAfter(gate(), narrower, 'sha-new', AT)).toMatchObject({ scope: 'light', tip: 'sha-new' })
  })

  it('a plan whose last merge a review reads: light, then the gate sweep — the tip ships on the full one', () => {
    const p = plan(['implement', 'merge', 'review'])
    const prs: AutoWorldPr[] = [{ key: 'PR-1', ticketKey: 'T-1', status: 'merged' }]
    // The merge step: light.
    let auto = recordMergeReport(project(running(p, { phase: 'merging', cursor: 1, prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: sweepVerify(running(p, { cursor: 1 })) })), report('green', 'full'), 'sha-tip')
    expect(auto.tipGate).toMatchObject({ scope: 'light' })
    expect(shipBlocker(auto.tipGate, 'sha-tip')).toContain('no full gate')
    expect(planStep(auto, world({ prs }))).toMatchObject({ kind: 'nextPlanStep' })
    // The review files nothing: the gate sweep.
    const review = running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: auto.ungated, tipGate: auto.tipGate })
    expect(planStep(review, world({ prs, review: { status: 'ticketed', ticketKeys: [] } }))).toEqual({ kind: 'gateSweep' })
    const out = { ...review, phase: 'merging-fixes' as const, prs: [], gateSweep: true, mergeDispatchedAt: AT, mergeVerify: sweepVerify({ ...review, phase: 'merging-fixes', gateSweep: true }) }
    auto = recordMergeReport(project(out), report('green', 'light'), 'sha-tip')
    expect(auto.tipGate).toMatchObject({ scope: 'full', status: 'green' })
    expect(shipBlocker(auto.tipGate, 'sha-tip')).toBeNull()
  })
})
