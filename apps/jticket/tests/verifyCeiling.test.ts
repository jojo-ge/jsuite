// A codebase capped at light checks (`verifyCeiling: 'light'`, Codebase
// settings → Verification): no check jTicket asks for there runs a whole
// suite. Every merge is light whatever it or the floor says, no gate sweep is
// ever owed, a green light check lets the tip ship, and every hand-off says so.
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  advancePlan,
  enterFinalReview,
  loopOwesGate,
  newAutoLoop,
  owesGateSweep,
  planStep,
  shipBlocker,
  sweepVerify,
  ungatedAfter,
  type AutoLoop,
  type AutoMergeReport,
  type AutoWorld,
  type TipGate,
} from '../app/utils/autoLoop'
import { DEFAULT_DISPATCH, coerceVerifyCeiling, mergeSummary, mergeVerifyFloor, mergeVerifyFloorNote, mergeVerifyOf, newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import { runSetupView } from '../app/utils/runSetupView'
import { layoutRunPlan } from '../app/utils/runPlanGraph'
import { PROMPT_KIND_META, resolveTicketPrompt } from '../app/utils/prompts'

const AT = '2026-12-15T02:00:00.000Z'
const T0 = Date.parse(AT)

function plan(kinds: PlanStepKind[]): RunPlan {
  return { steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? [`T-${i + 1}`] : [] })) } as RunPlan
}
function running(p: RunPlan | null, patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, plan: p, ...patch }
}
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets: [], prs: [], tip: 'sha-tip', base: null, review: null, now: T0, verifyCeiling: 'light', ...patch }
}
const report = (status: 'green' | 'red' | 'skipped', scope: 'full' | 'light' | 'failed'): AutoMergeReport => ({
  unmerged: [],
  verify: { status, scope, summary: '', tickets: [], failed: [] },
})
const gate = (patch: Partial<TipGate> = {}): TipGate => ({ tip: 'sha-tip', status: 'green', scope: 'light', summary: '', failed: [], owed: true, at: AT, sweepOut: '', sweepOutTip: '', sweepOutLevel: '', ...patch })

let recordMergeReport: typeof import('../server/utils/autoLoop').recordMergeReport
let autoTicketInstruction: typeof import('../server/utils/autoLoop').autoTicketInstruction
let orchestratedTicketInstruction: typeof import('../server/utils/autoLoop').orchestratedTicketInstruction
let mergeDownSweepPrompt: typeof import('../server/utils/graphRun').mergeDownSweepPrompt
beforeAll(async () => {
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('now', () => AT)
  ;({ recordMergeReport, autoTicketInstruction, orchestratedTicketInstruction } = await import('../server/utils/autoLoop'))
  ;({ mergeDownSweepPrompt } = await import('../server/utils/graphRun'))
})
const project = (auto: AutoLoop) => ({ id: 'p1', key: 'PROJ-141', auto }) as any

describe('the setting', () => {
  it("is 'full' unless it says 'light'", () => {
    expect(coerceVerifyCeiling('light')).toBe('light')
    expect([undefined, null, '', 'full', 'none', 3].map(coerceVerifyCeiling)).toEqual(['full', 'full', 'full', 'full', 'full', 'full'])
  })
})

describe('a run plan on a light-capped codebase', () => {
  // implement, merge (asks full), implement, merge (the last: light on the floor)
  const p = plan(['implement', 'merge', 'implement', 'merge'])

  it('runs every merge light, the last one included, whatever it asked', () => {
    expect([1, 3].map((i) => mergeVerifyOf(p, i))).toEqual(['full', 'light'])
    expect([1, 3].map((i) => mergeVerifyOf(p, i, 'light'))).toEqual(['light', 'light'])
    expect([1, 3].map((i) => mergeVerifyFloor(p, i, 'light'))).toEqual(['codebase', 'codebase'])
    expect(mergeVerifyFloor(p, 0, 'light')).toBe('')
    expect(mergeVerifyFloorNote('codebase')).toContain('never runs a whole suite')
    expect(mergeSummary(p, 3, 'light')).toContain('light check on the merged tip')
  })

  it('the Run setup view and the graph show them light', () => {
    const view = runSetupView({ plan: p, auto: null, tickets: [], problems: [], wait: null, runDefault: DEFAULT_DISPATCH, now: T0, ceiling: 'light' })
    expect(view.steps.filter((s) => s.merge).map((s) => s.merge!.level)).toEqual(['light', 'light'])
    expect(view.steps[3]!.merge!.floorNote).toContain('never runs a whole suite')
    const layout = layoutRunPlan(p, {}, DEFAULT_DISPATCH, 'light')
    expect(layout.nodes.filter((n) => n.kind === 'merge').map((n) => n.verify)).toEqual(['light', 'light'])
  })

  it('every sweep the engine sends is light — a stop, a gate sweep, a review\'s fixes, the plain loop', () => {
    expect(sweepVerify(running(p, { cursor: 3, phase: 'merging' }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging', stopRequested: true }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging-fixes', gateSweep: true }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    expect(sweepVerify(running(plan(['implement', 'merge', 'review']), { cursor: 2, phase: 'merging-fixes' }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    expect(sweepVerify(running(null, { phase: 'merging' }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    expect(sweepVerify(running(null, { phase: 'merging-fixes' }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
    // Uncapped, those that nothing later covers run full.
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging', stopRequested: true }), { tickets: [] })).toBe('full')
    expect(sweepVerify(running(p, { cursor: 1, phase: 'merging-fixes', gateSweep: true }), { tickets: [] })).toBe('full')
    expect(sweepVerify(running(null, { phase: 'merging-fixes' }), { tickets: [] })).toBe('full')
  })

  it('a red tip\'s named failures are run again on their fix merge', () => {
    const red = gate({ status: 'red', failed: ['SpotlightTest'] })
    expect(sweepVerify(running(p, { cursor: 3, phase: 'merging-fixes', tipRounds: 1, tipRound: true, tipGate: red }), { tickets: [], verifyCeiling: 'light' })).toBe('failed')
    expect(sweepVerify(running(p, { cursor: 3, phase: 'merging-fixes', tipRounds: 1, tipRound: true, tipGate: gate({ status: 'red' }) }), { tickets: [], verifyCeiling: 'light' })).toBe('light')
  })
})

describe('nothing is ever owed a fuller gate', () => {
  const p = plan(['implement', 'merge', 'review'])

  it('a light sweep that ran leaves nothing ungated; one that could not run keeps what was', () => {
    const state = { ungated: ['PR-1'], prs: ['PR-2'] }
    expect(ungatedAfter(state, 'light', report('green', 'light'), 'light')).toEqual([])
    expect(ungatedAfter(state, 'failed', report('red', 'failed'), 'light')).toEqual([])
    expect(ungatedAfter(state, 'light', report('skipped', 'light'), 'light')).toEqual(['PR-1'])
    // Uncapped, a light sweep's PRs are owed the gate, as before.
    expect(ungatedAfter(state, 'light', report('green', 'light'))).toEqual(['PR-1', 'PR-2'])
  })

  it('recording a report under the cap clears the list', () => {
    const out = running(p, { phase: 'merging', cursor: 1, prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: 'light' })
    expect(recordMergeReport(project(structuredClone(out)), report('green', 'light'), 'sha-tip', 'light').ungated).toEqual([])
    expect(recordMergeReport(project(structuredClone(out)), report('green', 'light'), 'sha-tip').ungated).toEqual(['PR-1'])
  })

  it('no gate sweep — not after a clean review, a stop, or at the run\'s end — even with PRs left over from before the cap', () => {
    const reviewed = running(plan(['implement', 'merge', 'review', 'gate']), { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'] })
    const clean = { review: { status: 'ticketed', ticketKeys: [] as string[] } }
    expect(owesGateSweep(reviewed, { verifyCeiling: 'light' })).toBe(false)
    expect(planStep(reviewed, world(clean))).toMatchObject({ kind: 'nextPlanStep' })
    expect(planStep({ ...reviewed, stopRequested: true }, world(clean))).toMatchObject({ kind: 'nextPlanStep' })
    // Uncapped, the same tick sends one.
    expect(planStep(reviewed, world({ ...clean, verifyCeiling: undefined }))).toEqual({ kind: 'gateSweep' })
  })

  it('a final review that files nothing ends without a gate sweep', () => {
    const last = running(p, { phase: 'reviewing', cursor: 2, reviewRequestedAt: AT, reviewKey: 'R-1', baseSha: 'sha-base', ungated: ['PR-1'], checkpoints: { start: 'sha-0' } })
    const final: AutoLoop = { ...enterFinalReview(advancePlan(last, AT, 'sha-tip'), { kind: 'enterFinalReview', base: 'sha-base', report: true }, AT), phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-final' }
    const done = { key: 'T-1', status: 'done', frontier: false, hitl: false, blockers: [], claimed: false } as const
    expect(loopOwesGate(final, { verifyCeiling: 'light' })).toBe(false)
    expect(planStep(final, world({ tickets: [done], review: { status: 'ticketed', ticketKeys: [] } }))).toMatchObject({ kind: 'finishFinalReview', then: 'report' })
    expect(loopOwesGate(final)).toBe(true)
  })
})

describe('the push', () => {
  it('ships a tip green on a light or failed-suites check — the codebase\'s gate', () => {
    expect(shipBlocker(gate(), 'sha-tip', 'light')).toBeNull()
    expect(shipBlocker(gate({ scope: 'failed' }), 'sha-tip', 'light')).toBeNull()
    expect(shipBlocker(gate(), 'sha-tip')).toContain('no full gate')
  })

  it('still holds a red, skipped or unreported tip', () => {
    expect(shipBlocker(gate({ status: 'red' }), 'sha-tip', 'light')).toContain('red')
    expect(shipBlocker(gate({ status: 'skipped' }), 'sha-tip', 'light')).toContain('skipped')
    expect(shipBlocker(gate({ sweepOut: AT }), 'sha-moved', 'light')).toContain('never reported')
  })
})

describe('the hand-offs', () => {
  it('tell a ticket no whole suite runs anywhere, whatever its criteria ask', () => {
    for (const text of [autoTicketInstruction('TICK-1', 'PROJ-141', 'light'), orchestratedTicketInstruction('TICK-1', 'PROJ-141', 'light')]) {
      expect(text).toContain('never runs a whole test suite')
      expect(text).toContain("even if TICK-1's acceptance criteria")
      expect(text).not.toContain('full gate runs')
      expect(text).not.toContain('\n')
    }
  })

  // The merge that lands a ticket's PR is usually light (sweepVerify): a session
  // told the gate runs there expects whole-suite failures sooner than they come.
  it('tell a ticket the full gate runs later in the run, before it ships — not at the merge that lands its PR', () => {
    for (const text of [autoTicketInstruction('TICK-1', 'PROJ-141'), orchestratedTicketInstruction('TICK-1', 'PROJ-141')]) {
      expect(text).toContain("the codebase's full gate runs on the integration branch later in the run, before it ships")
      expect(text).toContain("the merge that lands this ticket's PR usually runs only a light check")
      expect(text).not.toContain('after its merge sweep')
      expect(text).toContain('unless TICK-1')
      expect(text).not.toContain('\n')
    }
  })

  it('/jimplement says the same to a ticket the loop dispatched', () => {
    const skill = readFileSync(new URL('../.claude/skills/jimplement/SKILL.md', import.meta.url), 'utf8')
    const rule = skill.split(/\n(?=- \*\*)/).find((b) => b.startsWith("- **Dispatched by jTicket's auto loop** (the hand-off says so): skip the full gate"))?.replace(/\s+/g, ' ')
    expect(rule).toContain('The full gate runs on the integration branch later in the run, before it ships')
    expect(rule).not.toContain('merge sweep runs it once')
  })

  it('a graph\'s merge-down asks for a light check of what the merge brought in', () => {
    const light = mergeDownSweepPrompt('PROJ-141', 'demo', '/repo', 'PROJ-140', 'light')
    expect(light).toContain('Run a light check')
    expect(light).toContain('never runs a whole test suite')
    expect(light).not.toContain('full gate')
    expect(mergeDownSweepPrompt('PROJ-141', 'demo', '/repo', 'PROJ-140')).toContain('Run the full gate')
  })
})

describe('a /jimplement hand-off, by hand or by the loop', () => {
  const handoff = (verifyCeiling?: 'full' | 'light') =>
    resolveTicketPrompt({
      ticket: { key: 'TICK-7', title: 'Report tab', labels: ['afk'], acceptanceCriteria: ['the full suite passes'] },
      project: { key: 'PROJ-141', title: 'Robotics', repo: '~/code/kraken', integrationBranch: 'demo', prompts: {} },
      mode: 'standard',
      target: 'local',
      defaults: {},
      codebase: { prompts: {}, verifyCeiling },
    }).text

  it('says no whole suite runs on a light-capped codebase, criteria included', () => {
    // One sentence: /jimplement's "never runs a whole suite" rule says what it means for criteria that ask for a full run.
    expect(handoff('light')).toContain('This codebase never runs a whole test suite')
    expect(handoff('light')).not.toContain('\n')
  })

  it('says nothing of it otherwise', () => {
    expect(handoff()).not.toContain('whole test suite')
    expect(handoff('full')).not.toContain('whole test suite')
  })
})

describe('the worktree kickoff — the codebase\'s setup', () => {
  it('asks whether a whole suite may ever run, and records the answer as the ceiling', () => {
    const t = PROMPT_KIND_META['worktree:kickoff'].template
    expect(t).toContain('may ever run a whole test suite')
    expect(t).toContain('{"verifyCeiling": "light"}')
    expect(t).toContain('the light check')
    expect(t).not.toContain('\n')
  })
})
