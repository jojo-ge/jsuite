import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FIX_SESSIONS_MAX,
  fileHolds,
  fixesLeft,
  soloQueue,
  claimVerdict,
  coerceAutoLoop,
  coerceOrchestration,
  effectiveOrchestration,
  finishLoop,
  humanWait,
  hitlStandstill,
  hitlWaitAfter,
  isMergePhase,
  MERGE_PHASES,
  mergeReset,
  newAutoLoop,
  panesToClean,
  NO_PR_RECHECK_MS,
  ORCHESTRATOR_MAX_RUNS,
  newOrchestrator,
  planStep,
  retryStep,
  JOB_STALL_MS,
  STALL_NUDGE_MS,
  TIP_FIX_ROUNDS_MAX,
  type AutoLoop,
  type AutoWorld,
  type AutoWorldTicket,
  type HerdrPaneSeen,
  type PlanStepRecord,
  finishPlan,
  planResumePoint,
  resumePlanRun,
  withPlanHistory,
  splitShares,
  inFlightOf,
  slotTickets,} from '../app/utils/autoLoop'

import { STEP_SESSIONS_MAX, newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

const AT = '2026-09-24T00:00:00.000Z'

function loop(patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, ...patch }
}
function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch }
}
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  // base: null — no final review in these suites (tests/finalReview.test.ts has it).
  return { tickets: [], prs: [], tip: 'sha-base', base: null, review: null, now: Date.parse(AT), ...patch }
}

describe('mergeReset — one sweep\'s state, started afresh', () => {
  it('clears every merge field a sweep left behind, keeping the PRs and gate flag it is given', () => {
    const dirty = loop({
      prs: ['PR-1'],
      prChecks: 2,
      prCheckAt: AT,
      mergeDispatchedAt: AT,
      mergeReportedAt: AT,
      mergeReport: { unmerged: [] },
      resweep: true,
      gateSweep: true,
    })
    expect({ ...dirty, ...mergeReset(['PR-2']) }).toEqual({ ...newAutoLoop(AT), enabled: true, prs: ['PR-2'] })
    expect(mergeReset([], true)).toMatchObject({ prs: [], gateSweep: true, mergeReport: null, resweep: false })
  })
  it('resets exactly the fields a fresh run starts with', () => {
    const fresh = newAutoLoop(AT)
    for (const [k, v] of Object.entries(mergeReset())) expect(fresh[k as keyof AutoLoop]).toEqual(v)
  })
})

describe('planStep — idle', () => {
  it('starts a loop over the AFK frontier, in key order, based at the tip', () => {
    const step = planStep(loop(), world({ tickets: [t('T-10'), t('T-9'), t('T-3', { hitl: true }), t('T-4', { frontier: false })] }))
    expect(step).toEqual({ kind: 'startLoop', tickets: ['T-9', 'T-10'], baseSha: 'sha-base' })
  })

  it('pauses waiting on the human when the AFK work left is behind a HITL ticket', () => {
    const step = planStep(loop(), world({ tickets: [t('T-1', { hitl: true }), t('T-2', { frontier: false, blockers: ['T-1'] })] }))
    expect(step).toMatchObject({ kind: 'pause', reason: 'waiting-human' })
    expect((step as any).detail).toContain('T-1')
  })

  it('stays waiting (no re-pause) while the human pause holds, and resumes by itself', () => {
    const held = world({ tickets: [t('T-1', { hitl: true }), t('T-2', { frontier: false, blockers: ['T-1'] })] })
    const paused = loop({ paused: { reason: 'waiting-human', detail: (planStep(loop(), held) as any).detail, at: AT } })
    expect(planStep(paused, held).kind).toBe('wait')
    expect(planStep(paused, world({ tickets: [t('T-2')] }))).toMatchObject({ kind: 'startLoop', tickets: ['T-2'] })
  })

  it('moves on to the outcome report when no open work is left', () => {
    expect(planStep(loop(), world({ tickets: [t('T-1', { status: 'merged', frontier: false })] }))).toEqual({ kind: 'enterReport' })
  })

  it('writes the report even when a stop was requested, and with no branch to resolve', () => {
    const done = world({ tip: null, tickets: [t('T-1', { status: 'done', frontier: false })] })
    expect(planStep(loop({ stopRequested: true }), done)).toEqual({ kind: 'enterReport' })
  })

  it('completes with no report when the project has no tickets at all', () => {
    expect(planStep(loop(), world())).toEqual({ kind: 'complete' })
  })

  it('turns off straight away when a stop was requested between loops', () => {
    expect(planStep(loop({ stopRequested: true }), world({ tickets: [t('T-1')] }))).toEqual({ kind: 'turnOff' })
  })

  it('limits a one-loop run to its picked tickets', () => {
    const step = planStep(loop({ once: true, only: ['T-3', 'T-1'] }), world({ tickets: [t('T-1'), t('T-2'), t('T-3')] }))
    expect(step).toEqual({ kind: 'startLoop', tickets: ['T-1', 'T-3'], baseSha: 'sha-base' })
  })

  it('pauses when none of the picked tickets is on the AFK frontier any more', () => {
    const step = planStep(loop({ only: ['T-1'] }), world({ tickets: [t('T-1', { frontier: false, claimed: true }), t('T-2')] }))
    expect(step).toMatchObject({ kind: 'pause', reason: 'waiting-human' })
    expect((step as any).detail).toContain('T-1')
  })

  it('pauses when the integration branch does not resolve', () => {
    expect(planStep(loop(), world({ tip: null, tickets: [t('T-1')] }))).toMatchObject({ kind: 'pause', reason: 'no-branch' })
  })
})

describe('planStep — implementing / fixing', () => {
  const implementing = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'implementing', tickets: ['T-1', 'T-2'], baseSha: 'sha-base', ...patch })

  it('dispatches loop tickets not yet dispatched', () => {
    expect(planStep(implementing(), world({ tickets: [t('T-1'), t('T-2')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-1', 'T-2'] })
  })

  it('never re-dispatches a ticket already claimed in `dispatched`', () => {
    const step = planStep(implementing({ dispatched: { 'T-1': AT } }), world({ tickets: [t('T-1'), t('T-2')] }))
    expect(step).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
  })

  it('waits until every loop ticket is finished', () => {
    const step = planStep(
      implementing({ dispatched: { 'T-1': AT, 'T-2': AT } }),
      world({ tickets: [t('T-1', { status: 'done' }), t('T-2', { status: 'in_progress', claimed: true })] }),
    )
    expect(step).toEqual({ kind: 'wait', pending: ['T-2'] })
  })

  it("merges the loop tickets' open and conflicted PRs — and only theirs", () => {
    const step = planStep(
      implementing({ dispatched: { 'T-1': AT, 'T-2': AT } }),
      world({
        tickets: [t('T-1', { status: 'done' }), t('T-2', { status: 'done' })],
        prs: [
          { key: 'PR-4', ticketKey: 'T-2', status: 'conflicted' },
          { key: 'PR-3', ticketKey: 'T-1', status: 'open' },
          { key: 'PR-5', ticketKey: 'T-9', status: 'open' },
          { key: 'PR-1', ticketKey: 'T-1', status: 'closed' },
        ],
      }),
    )
    expect(step).toEqual({ kind: 'enterMerge', prs: ['PR-3', 'PR-4'] })
  })

  it('with no PRs, looks again twice 20s apart, then skips: implementing → review, fixing → finish', () => {
    const w = (ms: number) => world({ now: Date.parse(AT) + ms, tickets: [t('T-1', { status: 'done' }), t('T-2', { status: 'done' }), t('T-7', { status: 'done' })] })
    const impl = implementing({ dispatched: { 'T-1': AT, 'T-2': AT } })
    // First look: none — record it.
    expect(planStep(impl, w(0))).toEqual({ kind: 'recheckPrs' })
    // Inside the 20s window: wait.
    const once = { ...impl, prChecks: 1, prCheckAt: AT }
    expect(planStep(once, w(NO_PR_RECHECK_MS - 1)).kind).toBe('wait')
    // First retry at 20s: still none — record it.
    expect(planStep(once, w(NO_PR_RECHECK_MS))).toEqual({ kind: 'recheckPrs' })
    // Second retry at 40s: still none — skip.
    const twice = { ...impl, prChecks: 2, prCheckAt: new Date(Date.parse(AT) + NO_PR_RECHECK_MS).toISOString() }
    expect(planStep(twice, w(2 * NO_PR_RECHECK_MS - 1)).kind).toBe('wait')
    expect(planStep(twice, w(2 * NO_PR_RECHECK_MS))).toEqual({ kind: 'enterReview' })
    const fixing = loop({ phase: 'fixing', fixTickets: ['T-7'], dispatched: { 'T-7': AT }, prChecks: 2, prCheckAt: AT })
    expect(planStep(fixing, w(NO_PR_RECHECK_MS))).toEqual({ kind: 'finishLoop' })
  })

  it('merges a PR that shows up during the re-checks', () => {
    const once = implementing({ dispatched: { 'T-1': AT, 'T-2': AT }, prChecks: 1, prCheckAt: AT })
    const w = world({
      tickets: [t('T-1', { status: 'done' }), t('T-2', { status: 'done' })],
      prs: [{ key: 'PR-9', ticketKey: 'T-1', status: 'open' }],
    })
    expect(planStep(once, w)).toEqual({ kind: 'enterMerge', prs: ['PR-9'] })
  })

  it('treats a deleted ticket as finished rather than waiting forever', () => {
    const after = implementing({ dispatched: { 'T-1': AT, 'T-2': AT }, prChecks: 2, prCheckAt: AT })
    expect(planStep(after, world({ tickets: [], now: Date.parse(AT) + NO_PR_RECHECK_MS }))).toEqual({ kind: 'enterReview' })
  })
})

describe('planStep — merging', () => {
  const open = [{ key: 'PR-3', ticketKey: 'T-1', status: 'open' as const }, { key: 'PR-4', ticketKey: 'T-2', status: 'open' as const }]
  const landed = [{ key: 'PR-3', ticketKey: 'T-1', status: 'merged' as const }]

  it('dispatches the sweep once, then waits for its report — even once every PR landed', () => {
    const merging = loop({ phase: 'merging', prs: ['PR-3', 'PR-4'] })
    expect(planStep(merging, world({ prs: open }))).toEqual({ kind: 'dispatchMerge', prs: ['PR-3', 'PR-4'] })
    const dispatched = { ...merging, mergeDispatchedAt: AT }
    expect(planStep(dispatched, world({ prs: [landed[0]!, { key: 'PR-4', ticketKey: 'T-2', status: 'merged' }] }))).toMatchObject({
      kind: 'wait',
      pending: [],
    })
  })

  it('moves on once the sweep reported and all PRs landed: merging → review, merging-fixes → finish', () => {
    const reported = { prs: ['PR-3'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } }
    expect(planStep(loop({ phase: 'merging', ...reported }), world({ prs: landed }))).toEqual({ kind: 'enterReview' })
    expect(planStep(loop({ phase: 'merging-fixes', ...reported }), world({ prs: landed }))).toEqual({ kind: 'finishLoop' })
  })

  it('pauses when the sweep reported but a PR did not land, with its reason', () => {
    const state = loop({
      phase: 'merging',
      prs: ['PR-3', 'PR-4'],
      mergeDispatchedAt: AT,
      mergeReportedAt: AT,
      mergeReport: { unmerged: [{ pr: 'PR-4', reason: 'conflict in cart.ts' }] },
    })
    const step = planStep(state, world({ prs: [landed[0]!, { key: 'PR-4', ticketKey: 'T-2', status: 'conflicted' }] }))
    expect(step).toMatchObject({ kind: 'pause', reason: 'merge-incomplete' })
    expect((step as any).detail).toContain('PR-4: conflict in cart.ts')
  })

  it('skips the sweep when every PR already landed before it was dispatched', () => {
    expect(planStep(loop({ phase: 'merging', prs: ['PR-3'] }), world({ prs: landed }))).toEqual({ kind: 'enterReview' })
  })

  it('re-sweeps only the PRs still unmerged after a retry', () => {
    const state = loop({
      phase: 'merging',
      prs: ['PR-3', 'PR-4'],
      mergeDispatchedAt: AT,
      mergeReportedAt: AT,
      mergeReport: { unmerged: [{ pr: 'PR-4', reason: 'x' }] },
      paused: { reason: 'merge-incomplete', detail: 'x', at: AT },
    })
    const retried = retryStep(state, { tickets: [] })
    expect(retried).toMatchObject({ paused: null, mergeDispatchedAt: '', mergeReportedAt: '', mergeReport: null })
    expect(planStep(retried, world({ prs: [landed[0]!, { key: 'PR-4', ticketKey: 'T-2', status: 'conflicted' }] }))).toEqual({
      kind: 'dispatchMerge',
      prs: ['PR-4'],
    })
  })
})

describe('planStep — reviewing', () => {
  const reviewing = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'reviewing', baseSha: 'sha-base', ...patch })

  it('skips the review when nothing landed this loop', () => {
    expect(planStep(reviewing(), world({ tip: 'sha-base' }))).toEqual({ kind: 'finishLoop' })
  })

  it('asks jReview for a review of the new commits', () => {
    expect(planStep(reviewing(), world({ tip: 'sha-new' }))).toEqual({ kind: 'startReview' })
  })

  it('waits for the consensus session, then fixes what it filed', () => {
    const asked = reviewing({ reviewRequestedAt: AT, reviewKey: 'r1' })
    expect(planStep(asked, world({ tip: 'sha-new', review: { status: 'triaging', ticketKeys: [] } }))).toEqual({ kind: 'wait', pending: ['r1'] })
    expect(planStep(asked, world({ tip: 'sha-new', review: { status: 'ticketed', ticketKeys: ['T-12', 'T-11'] } }))).toEqual({
      kind: 'enterFix',
      tickets: ['T-11', 'T-12'],
    })
  })

  it('finishes the loop when the reviewers agreed on nothing', () => {
    const asked = reviewing({ reviewRequestedAt: AT, reviewKey: 'r1' })
    expect(planStep(asked, world({ tip: 'sha-new', review: { status: 'ticketed', ticketKeys: [] } }))).toEqual({ kind: 'finishLoop' })
  })

  it('pauses on a vanished review', () => {
    const asked = reviewing({ reviewRequestedAt: AT, reviewKey: 'r1' })
    expect(planStep(asked, world({ tip: 'sha-new', review: 'missing' }))).toMatchObject({ kind: 'pause', reason: 'review-failed' })
  })

  it('pauses when a review was requested but its key never recorded', () => {
    expect(planStep(reviewing({ reviewRequestedAt: AT }), world({ tip: 'sha-new' }))).toMatchObject({ kind: 'pause', reason: 'review-failed' })
  })
})

describe('phaseStall — the watchdog for phases that wait on one session', () => {
  const T0 = Date.parse(AT)
  const min = 60_000
  const at = (m: number) => T0 + m * min
  const open = [{ key: 'PR-3', ticketKey: 'T-1', status: 'open' as const }]

  it('pauses a merge sweep silent past MERGE_STALL_MS (it ends with the full gate on the tip); Retry step re-dispatches it with a fresh clock', () => {
    const merging = loop({ phase: 'merging', prs: ['PR-3'], mergeDispatchedAt: AT })
    expect(planStep(merging, world({ prs: open, now: at(46) }))).toMatchObject({ kind: 'wait' })
    expect(planStep(merging, world({ prs: open, now: at(89) }))).toMatchObject({ kind: 'wait' })
    const stalled = planStep(merging, world({ prs: open, now: at(91) }))
    expect(stalled).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
    expect((stalled as any).detail).toContain('merge sweep')
    const retryAt = new Date(at(91)).toISOString()
    const retried = retryStep({ ...merging, paused: { reason: 'phase-stalled', detail: 'x', at: retryAt } }, { tickets: [] }, retryAt)
    expect(retried.phaseStartedAt).toBe(retryAt)
    expect(planStep(retried, world({ prs: open, now: at(92) }))).toEqual({ kind: 'dispatchMerge', prs: ['PR-3'] })
    // A sweep that reported back is never stalled, however old the phase.
    const reported = { ...merging, mergeReportedAt: AT, mergeReport: { unmerged: [] } }
    expect(planStep(reported, world({ prs: [{ key: 'PR-3', ticketKey: 'T-1', status: 'merged' }], now: at(500) }))).toEqual({ kind: 'enterReview' })
  })

  it('pauses a review with no verdict past REVIEW_STALL_MS — the arch pass too — and Retry step asks again', () => {
    const asked = loop({ phase: 'reviewing', baseSha: 'sha-base', reviewRequestedAt: AT, reviewKey: 'r1' })
    const pending = (m: number) => world({ tip: 'sha-new', review: { status: 'triaging', ticketKeys: [] }, now: at(m) })
    expect(planStep(asked, pending(89))).toEqual({ kind: 'wait', pending: ['r1'] })
    expect(planStep(asked, pending(91))).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
    const arch = { ...asked, phase: 'arch-reviewing' as const, archReviewKey: 'r1' }
    expect(planStep(arch, pending(91))).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
    expect(retryStep({ ...arch, paused: { reason: 'phase-stalled', detail: 'x', at: AT } }, { tickets: [] })).toMatchObject({ paused: null, reviewRequestedAt: '', reviewKey: null, archReviewKey: null })
    // arch-merging retries like the other merges.
    expect(retryStep(loop({ phase: 'arch-merging', mergeDispatchedAt: AT, mergeReportedAt: AT, paused: { reason: 'merge-incomplete', detail: 'x', at: AT } }), { tickets: [] })).toMatchObject({ mergeDispatchedAt: '', mergeReportedAt: '' })
  })

  it('does not count the time the machine slept', () => {
    // The lid shut at minute 1 and opened at 300: each session has had a minute.
    const woke = (m: number, over = {}) => world({ now: at(m), wokeAt: at(300), ...over })
    const review = { review: { status: 'reviewing', ticketKeys: [] } }
    const merging = loop({ phase: 'merging', prs: ['PR-3'], mergeDispatchedAt: AT })
    const asked = loop({ phase: 'reviewing', baseSha: 'sha-base', reviewRequestedAt: AT, reviewKey: 'r1' })
    const slice = loop({ phase: 'slice-reporting', sliceDispatchedAt: AT, sliceFrom: 'sha-0' })
    const outcome = loop({ phase: 'reporting', reportDispatchedAt: AT })
    for (const [state, limit, over] of [[merging, 90, { prs: open }], [asked, 90, review], [slice, 10, {}], [outcome, 10, {}]] as const) {
      expect(planStep(state, woke(301, over)).kind, state.phase).toBe('wait')
      expect(planStep(state, woke(300 + limit, over)).kind, state.phase).toBe('wait')
      expect(planStep(state, woke(301 + limit, over)), state.phase).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
      // A sleep before the phase began changes nothing.
      expect(planStep(state, world({ now: at(limit + 1), wokeAt: at(-5), ...over })), state.phase).toMatchObject({ kind: 'pause' })
    }
  })

  it('pauses a slice or outcome report session silent past JOB_STALL_MS; nothing dispatched means no clock', () => {
    const slice = loop({ phase: 'slice-reporting', sliceDispatchedAt: AT, sliceFrom: 'sha-0' })
    expect(JOB_STALL_MS).toBe(10 * min)
    expect(planStep(slice, world({ now: at(10) })).kind).toBe('wait')
    expect(planStep(slice, world({ now: at(11) }))).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
    expect(retryStep({ ...slice, paused: { reason: 'phase-stalled', detail: 'x', at: AT } }, { tickets: [] })).toMatchObject({ sliceDispatchedAt: '', slicedAt: '' })
    expect(planStep(loop({ phase: 'reporting', reportDispatchedAt: AT }), world({ now: at(11) }))).toMatchObject({ kind: 'pause', reason: 'phase-stalled' })
    expect(planStep(loop({ phase: 'reporting' }), world({ now: at(500) }))).toEqual({ kind: 'dispatchReport' })
  })
})

describe('recordMergeReport — a merge sweep reports back in every merge phase', () => {
  // The server engine leans on Nuxt's auto-imports for h3's createError and the
  // store's now(); stand them in so the function runs in-process.
  let recordMergeReport: typeof import('../server/utils/autoLoop').recordMergeReport
  beforeAll(async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    vi.stubGlobal('now', () => AT)
    ;({ recordMergeReport } = await import('../server/utils/autoLoop'))
  })
  const project = (auto: AutoLoop) => ({ id: 'p1', key: 'PROJ-1', auto }) as any

  it.each(MERGE_PHASES)('records the report while the phase is %s', (phase) => {
    expect(isMergePhase(phase)).toBe(true)
    const auto = loop({ phase, prs: ['PR-3'], mergeDispatchedAt: AT })
    const recorded = recordMergeReport(project(auto), { unmerged: [{ pr: 'PR-3', reason: 'conflicts' }] })
    expect(recorded.mergeReportedAt).toBe(AT)
    expect(recorded.mergeReport).toEqual({ unmerged: [{ pr: 'PR-3', reason: 'conflicts' }], verify: null })
    // A repeat report is a no-op, not a 409.
    expect(recordMergeReport(project(recorded), { unmerged: [] }).mergeReport).toEqual({ unmerged: [{ pr: 'PR-3', reason: 'conflicts' }], verify: null })
  })

  it('keeps the sweep\'s tip check: status, summary, and a red tip\'s fix tickets', () => {
    const report = (verify: unknown) => recordMergeReport(project(loop({ phase: 'merging', mergeDispatchedAt: AT })), { unmerged: [], verify }).mergeReport!.verify
    expect(report({ status: 'green', summary: 'check + unit', tickets: ['T-9'] })).toEqual({ status: 'green', scope: 'full', summary: 'check + unit', tickets: [], failed: [] })
    expect(report({ status: 'RED', summary: 'unit: 2 failed', tickets: ['T-9', 'T-9', ' T-10 '] })).toEqual({ status: 'red', scope: 'full', summary: 'unit: 2 failed', tickets: ['T-9', 'T-10'], failed: [] })
    expect(report({ status: 'skipped', summary: 'nothing merged' })).toEqual({ status: 'skipped', scope: 'full', summary: 'nothing merged', tickets: [], failed: [] })
    expect(report({ status: 'maybe' })).toBeNull()
    expect(report(undefined)).toBeNull()
  })

  it('stamps what the sweep was asked to run, and keeps a light sweep\'s PRs until a full gate runs', () => {
    const sweep = (patch: Partial<AutoLoop>, verify: unknown, unmerged: unknown[] = []) =>
      recordMergeReport(project(loop({ phase: 'merging', prs: ['PR-3', 'PR-4'], mergeDispatchedAt: AT, ...patch })), { unmerged, verify })
    // The level is the one fixed at dispatch — never the session's word for it.
    const light = sweep({ mergeVerify: 'light', ungated: ['PR-1'] }, { status: 'green', scope: 'full', summary: 'check + 3 spec files' }, [{ pr: 'PR-4', reason: 'conflicts' }])
    expect(light.mergeReport!.verify).toMatchObject({ status: 'green', scope: 'light' })
    expect(light.ungated).toEqual(['PR-1', 'PR-3'])
    // The full gate that follows settles them all, green or red.
    expect(sweep({ mergeVerify: 'full', ungated: ['PR-1', 'PR-3'] }, { status: 'green', scope: 'light', summary: 'sweep' })).toMatchObject({ ungated: [], mergeReport: { verify: { scope: 'full' } } })
    expect(sweep({ mergeVerify: 'full', ungated: ['PR-1'] }, { status: 'red', summary: 'be', tickets: ['T-9'] }).ungated).toEqual([])
    // One that could not run settles nothing; a sweep from before levels counts as full.
    expect(sweep({ mergeVerify: 'full', ungated: ['PR-1'] }, { status: 'skipped', summary: 'no gate' }).ungated).toEqual(['PR-1'])
    expect(sweep({ mergeVerify: '', ungated: ['PR-1'] }, { status: 'green', summary: 'sweep' })).toMatchObject({ ungated: [], mergeReport: { verify: { scope: 'full' } } })
  })

  it('survives the disk: the sweep\'s level and the PRs owed a gate', () => {
    const back = coerceAutoLoop(JSON.parse(JSON.stringify(loop({ phase: 'merging', mergeVerify: 'light', ungated: ['PR-1'] }))))!
    expect(back).toMatchObject({ mergeVerify: 'light', ungated: ['PR-1'] })
    expect(coerceAutoLoop({ mergeVerify: 'nope', ungated: 'PR-1' })).toMatchObject({ mergeVerify: '', ungated: [] })
  })

  it('409s when no sweep is out: a non-merge phase, nothing dispatched, or auto off', () => {
    const owed = /no auto-loop merge sweep is waiting/
    expect(() => recordMergeReport(project(loop({ phase: 'arch-fixing', mergeDispatchedAt: AT })), { unmerged: [] })).toThrow(owed)
    expect(() => recordMergeReport(project(loop({ phase: 'arch-merging' })), { unmerged: [] })).toThrow(owed)
    expect(() => recordMergeReport(project(loop({ phase: 'arch-merging', mergeDispatchedAt: AT, enabled: false })), { unmerged: [] })).toThrow(owed)
    expect(isMergePhase('arch-fixing')).toBe(false)
  })
})

describe('the loop\'s implementing phase runs STEP_SESSIONS_MAX sessions at once', () => {
  const keys = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6']
  const implementing = loop({ phase: 'implementing', tickets: keys, baseSha: 'sha-base' })

  it('dispatches four tickets, queues the rest in key order, and sends the next as one finishes', () => {
    expect(STEP_SESSIONS_MAX).toBe(4)
    expect(planStep(implementing, world({ tickets: keys.map((k) => t(k)) }))).toEqual({ kind: 'dispatchTickets', keys: ['T-1', 'T-2', 'T-3', 'T-4'] })
    const four = { ...implementing, dispatched: { 'T-1': AT, 'T-2': AT, 'T-3': AT, 'T-4': AT } }
    const busy = world({ tickets: keys.map((k) => t(k, k <= 'T-4' ? { status: 'in_progress', claimed: true } : {})) })
    expect(planStep(four, busy)).toMatchObject({ kind: 'wait', note: 'T-5, T-6 queued — start as a session frees' })
    const oneDone = world({ tickets: keys.map((k) => t(k, k === 'T-2' ? { status: 'done' } : k <= 'T-4' ? { status: 'in_progress', claimed: true } : {})) })
    expect(planStep(four, oneDone)).toEqual({ kind: 'dispatchTickets', keys: ['T-5'] })
  })

  it('holds a hand-claimed ticket of the loop in the queue like any other', () => {
    // The loop's tickets were its frontier when it started: none waits on the frontier again.
    const q = soloQueue(implementing, world({ tickets: keys.map((k) => t(k, { frontier: false })) }), keys)
    expect(q).toEqual({ ready: ['T-1', 'T-2', 'T-3', 'T-4'], queued: ['T-5', 'T-6'] })
  })
})

describe('a PR review project — the loop fixes its findings and stops when no AFK one is left', () => {
  const review = (patch: Partial<AutoWorld> = {}) => world({ reviewProject: true, ...patch })

  it('starts a loop over the AFK findings like any other project', () => {
    const step = planStep(loop(), review({ tickets: [t('T-2'), t('T-1'), t('T-3', { hitl: true })] }))
    expect(step).toEqual({ kind: 'startLoop', tickets: ['T-1', 'T-2'], baseSha: 'sha-base' })
  })

  it('is finished — not waiting on the human — once only HITL findings are open', () => {
    // An out-of-scope finding stays HITL for the human to read; it is not work the loop waits for.
    const left = [t('T-1', { status: 'done', frontier: false }), t('T-3', { hitl: true })]
    expect(planStep(loop(), review({ tickets: left }))).toEqual({ kind: 'complete' })
    // A build ends past it too: with nothing to review (base: null here), it just ends.
    expect(planStep(loop(), world({ tickets: left }))).toEqual({ kind: 'complete' })
  })

  it('writes no outcome report when every ticket is finished', () => {
    const done = [t('T-1', { status: 'done', frontier: false })]
    expect(planStep(loop(), review({ tickets: done }))).toEqual({ kind: 'complete' })
    expect(planStep(loop(), world({ tickets: done }))).toEqual({ kind: 'enterReport' })
  })
})

describe('a fixing phase goes out in waves of FIX_SESSIONS_MAX', () => {
  it('dispatches three fix tickets, queues the rest, and sends the next as one finishes', () => {
    const fixes = ['T-11', 'T-12', 'T-13', 'T-14', 'T-15']
    const fixing = loop({ phase: 'fixing', fixTickets: fixes })
    expect(FIX_SESSIONS_MAX).toBe(3)
    expect(planStep(fixing, world({ tickets: fixes.map((k) => t(k)) }))).toEqual({ kind: 'dispatchTickets', keys: ['T-11', 'T-12', 'T-13'] })
    const three = { ...fixing, dispatched: { 'T-11': AT, 'T-12': AT, 'T-13': AT } }
    const busy = world({ tickets: fixes.map((k) => t(k, k <= 'T-13' ? { status: 'in_progress', claimed: true } : {})), agents: { 'T-11': 'working', 'T-12': 'working', 'T-13': 'working' } })
    expect(planStep(three, busy)).toMatchObject({ kind: 'wait', note: 'T-14, T-15 queued — start as a session frees' })
    const oneDone = world({ tickets: fixes.map((k) => t(k, k === 'T-12' ? { status: 'done' } : k <= 'T-13' ? { status: 'in_progress', claimed: true } : {})), agents: { 'T-11': 'working', 'T-13': 'working' } })
    expect(planStep(three, oneDone)).toEqual({ kind: 'dispatchTickets', keys: ['T-14'] })
  })
})

describe('fix tickets on the same file run one after another (TICK-1309)', () => {
  const fixing = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'fixing', fixTickets: ['T-11', 'T-12', 'T-13'], ...patch })
  const onFile = (key: string, file: string | undefined, patch: Partial<AutoWorldTicket> = {}) => t(key, { ...(file ? { file } : {}), ...patch })

  it('sends out only the first fix on a file; another file and a fix with none go out beside it', () => {
    const tickets = [onFile('T-11', 'app/a.ts'), onFile('T-12', './app/a.ts'), onFile('T-13', 'app/b.ts'), onFile('T-14', undefined)]
    const st = fixing({ fixTickets: ['T-11', 'T-12', 'T-13', 'T-14'] })
    expect(fileHolds(st, world({ tickets }))).toEqual(new Map([['T-12', { holder: 'T-11', file: 'app/a.ts' }]]))
    expect(planStep(st, world({ tickets }))).toEqual({ kind: 'dispatchTickets', keys: ['T-11', 'T-13', 'T-14'] })
  })

  it('never holds two on one file at once, however many share it — and says why in the wait note', () => {
    const tickets = [onFile('T-11', 'app/a.ts', { status: 'in_progress', claimed: true }), onFile('T-12', 'app/a.ts'), onFile('T-13', 'app/a.ts')]
    const st = fixing({ dispatched: { 'T-11': AT } })
    const step = planStep(st, world({ tickets, agents: { 'T-11': 'working' } }))
    expect(step).toMatchObject({ kind: 'wait', pending: ['T-11', 'T-12', 'T-13'] })
    expect((step as { note: string }).note).toContain('T-12 after T-11 (app/a.ts), T-13 after T-11 (app/a.ts)')
  })

  it('holds the second while the first is done but its PR is still open — then merges the round without it', () => {
    const tickets = [onFile('T-11', 'app/a.ts', { status: 'done' }), onFile('T-12', 'app/a.ts')]
    const prs = [{ key: 'PR-1', ticketKey: 'T-11', status: 'open' as const }]
    const st = fixing({ fixTickets: ['T-11', 'T-12'], dispatched: { 'T-11': AT } })
    expect(fileHolds(st, world({ tickets, prs })).get('T-12')).toEqual({ holder: 'T-11', file: 'app/a.ts' })
    expect(planStep(st, world({ tickets, prs }))).toEqual({ kind: 'enterMerge', prs: ['PR-1'] })
  })

  it('after the merge sweep lands the first, the held fix goes out in a new round from the new tip', () => {
    const tickets = [onFile('T-11', 'app/a.ts', { status: 'merged' }), onFile('T-12', 'app/a.ts')]
    const prs = [{ key: 'PR-1', ticketKey: 'T-11', status: 'merged' as const }]
    const swept = loop({ phase: 'merging-fixes', fixTickets: ['T-11', 'T-12'], dispatched: { 'T-11': AT }, prs: ['PR-1'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } })
    expect(planStep(swept, world({ tickets, prs }))).toEqual({ kind: 'enterFix', tickets: ['T-12'] })
    // Back in fixing, nothing holds it any more.
    const again = { ...swept, phase: 'fixing' as const, ...mergeReset() }
    expect(fileHolds(again, world({ tickets, prs })).size).toBe(0)
    expect(planStep(again, world({ tickets, prs }))).toEqual({ kind: 'dispatchTickets', keys: ['T-12'] })
    // An architectural round goes back into arch-fixing the same way.
    expect(planStep({ ...swept, phase: 'arch-merging' }, world({ tickets, prs }))).toEqual({ kind: 'enterFix', tickets: ['T-12'] })
  })

  it('a HITL fix, one finished with no PR, and one already running hold nothing — and are never held', () => {
    const hitl = [onFile('T-11', 'app/a.ts', { hitl: true }), onFile('T-12', 'app/a.ts')]
    expect(fileHolds(fixing({ fixTickets: ['T-11', 'T-12'] }), world({ tickets: hitl })).size).toBe(0)
    const noPr = [onFile('T-11', 'app/a.ts', { status: 'done' }), onFile('T-12', 'app/a.ts')]
    expect(fileHolds(fixing({ fixTickets: ['T-11', 'T-12'] }), world({ tickets: noPr })).size).toBe(0)
    const running = [onFile('T-11', 'app/a.ts', { status: 'in_progress' }), onFile('T-12', 'app/a.ts', { status: 'in_progress' })]
    expect(fileHolds(fixing({ fixTickets: ['T-11', 'T-12'], dispatched: { 'T-11': AT, 'T-12': AT } }), world({ tickets: running })).size).toBe(0)
  })

  it('holds nothing outside a fixing phase, and a merge sweep with nothing held ends the loop as before', () => {
    const tickets = [onFile('T-11', 'app/a.ts'), onFile('T-12', 'app/a.ts')]
    expect(fileHolds(loop({ phase: 'implementing', tickets: ['T-11', 'T-12'], fixTickets: ['T-11', 'T-12'] }), world({ tickets })).size).toBe(0)
    expect(planStep(loop({ phase: 'implementing', tickets: ['T-11', 'T-12'] }), world({ tickets }))).toEqual({ kind: 'dispatchTickets', keys: ['T-11', 'T-12'] })
    const done = [onFile('T-11', 'app/a.ts', { status: 'merged' }), onFile('T-12', 'app/a.ts', { status: 'merged' })]
    const swept = loop({ phase: 'merging-fixes', fixTickets: ['T-11', 'T-12'], dispatched: { 'T-11': AT, 'T-12': AT }, prs: [], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } })
    expect(fixesLeft(swept, world({ tickets: done }))).toEqual([])
    expect(planStep(swept, world({ tickets: done }))).toEqual({ kind: 'finishLoop' })
  })

  it('a fix already running holds its file, even against a lower key made AFK mid-round', () => {
    // T-11 was HITL when the round started; T-12 went out. Made AFK now, T-11 waits for T-12.
    const tickets = [onFile('T-11', 'app/a.ts'), onFile('T-12', 'app/a.ts', { status: 'in_progress', claimed: true })]
    const st = fixing({ fixTickets: ['T-11', 'T-12'], dispatched: { 'T-12': AT } })
    expect(fileHolds(st, world({ tickets }))).toEqual(new Map([['T-11', { holder: 'T-12', file: 'app/a.ts' }]]))
    expect(planStep(st, world({ tickets, agents: { 'T-12': 'working' } }))).toMatchObject({ kind: 'wait', pending: ['T-11', 'T-12'] })
  })

  it('a red tip in the same sweep goes first, and its round carries the held fix along', () => {
    const tickets = [onFile('T-11', 'app/a.ts', { status: 'merged' }), onFile('T-12', 'app/a.ts'), t('T-9')]
    const prs = [{ key: 'PR-1', ticketKey: 'T-11', status: 'merged' as const }]
    const swept = loop({
      phase: 'merging-fixes',
      fixTickets: ['T-11', 'T-12'],
      dispatched: { 'T-11': AT },
      prs: ['PR-1'],
      mergeDispatchedAt: AT,
      mergeReportedAt: AT,
      mergeReport: { unmerged: [], verify: { status: 'red', summary: 'unit', tickets: ['T-9'] } as any },
    })
    expect(planStep(swept, world({ tickets, prs }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true, withHeld: true })
    // enterFix from a merge phase keeps the round's fix tickets, so the held one is still there to send.
    expect(fixesLeft({ ...swept, fixTickets: ['T-11', 'T-12', 'T-9'] }, world({ tickets }))).toEqual(['T-9', 'T-12'])
  })

  it('an orchestrator may not claim a held fix', () => {
    const orch = { mode: 'orchestrated' as const, model: 'opus' as const, effort: 'high' as const, budget: 2, orchestrators: 1 }
    const keys = ['T-11', 'T-12', 'T-13', 'T-14']
    const st = loop({ orchestration: orch, phase: 'fixing', fixTickets: keys })
    const tickets = [onFile('T-11', 'app/a.ts'), onFile('T-12', 'app/a.ts'), onFile('T-13', 'app/b.ts'), onFile('T-14', 'app/c.ts')]
    expect(claimVerdict(st, { tickets, prs: [] }, 'T-11')).toEqual({ ok: true, again: false })
    expect(claimVerdict(st, { tickets, prs: [] }, 'T-12')).toMatchObject({ ok: false, status: 409, wait: false })
  })
})

describe('pauses, retry, finish', () => {
  it('a failed-dispatch pause holds every step until Retry step', () => {
    const paused = loop({ phase: 'implementing', tickets: ['T-1'], paused: { reason: 'dispatch-failed', detail: 'boom', at: AT } })
    expect(planStep(paused, world({ tickets: [t('T-1')] })).kind).toBe('wait')
  })

  it('retry re-dispatches only tickets nobody claimed, and re-asks a sweep or review', () => {
    const state = loop({
      phase: 'implementing',
      tickets: ['T-1', 'T-2'],
      dispatched: { 'T-1': AT, 'T-2': AT },
      paused: { reason: 'dispatch-failed', detail: 'x', at: AT },
    })
    const next = retryStep(state, { tickets: [t('T-1'), t('T-2', { status: 'in_progress', claimed: true })] })
    expect(next.paused).toBeNull()
    expect(next.dispatched).toEqual({ 'T-2': AT })
    expect(retryStep(loop({ phase: 'merging', mergeDispatchedAt: AT }), { tickets: [] }).mergeDispatchedAt).toBe('')
    expect(retryStep(loop({ phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'r1' }), { tickets: [] })).toMatchObject({
      reviewRequestedAt: '',
      reviewKey: null,
    })
  })

  it('finishLoop records history and starts the next loop — or stops when asked', () => {
    const done = loop({ loop: 3, phase: 'merging-fixes', tickets: ['T-1'], fixTickets: ['T-5'], reviewKey: 'r1', loopStartedAt: AT })
    const next = finishLoop(done, '2026-09-24T01:00:00.000Z')
    expect(next).toMatchObject({ enabled: true, loop: 4, phase: 'idle', tickets: [], stopRequested: false })
    expect(next.history.at(-1)).toMatchObject({ loop: 3, tickets: ['T-1'], fixTickets: ['T-5'], reviewKey: 'r1' })

    // The stop carries into 'idle', which turns off — or reports first, if the project is done.
    const stopped = finishLoop({ ...done, stopRequested: true }, AT)
    expect(stopped).toMatchObject({ enabled: true, stopRequested: true, loop: 4, phase: 'idle' })
    expect(planStep(stopped, world({ tickets: [t('T-9')] }))).toEqual({ kind: 'turnOff' })
  })

  it('coerceAutoLoop survives junk and keeps what is usable', () => {
    expect(coerceAutoLoop(null)).toBeNull()
    const c = coerceAutoLoop({ enabled: true, phase: 'nonsense', loop: -1, tickets: ['T-1', 3], dispatched: { 'T-1': AT } })!
    expect(c).toMatchObject({ enabled: true, phase: 'idle', loop: 1, tickets: ['T-1'], dispatched: { 'T-1': AT } })
  })
})

describe('planStep — reporting', () => {
  const reporting = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'reporting', ...patch })

  it('dispatches the report session once', () => {
    expect(planStep(reporting(), world())).toEqual({ kind: 'dispatchReport' })
  })

  it('waits for the session to report back, then completes', () => {
    expect(planStep(reporting({ reportDispatchedAt: AT }), world())).toMatchObject({ kind: 'wait' })
    expect(planStep(reporting({ reportDispatchedAt: AT, reportedAt: AT, reportDoc: 'DOC-4' }), world())).toEqual({ kind: 'complete' })
  })

  it('holds on a failed dispatch until Retry step, which re-dispatches', () => {
    const failed = reporting({ paused: { reason: 'dispatch-failed', detail: 'x', at: AT } })
    expect(planStep(failed, world()).kind).toBe('wait')
    const retried = retryStep(reporting({ reportDispatchedAt: AT, paused: failed.paused }), { tickets: [] })
    expect(retried).toMatchObject({ paused: null, reportDispatchedAt: '', reportedAt: '' })
    expect(planStep(retried, world())).toEqual({ kind: 'dispatchReport' })
  })

  it('coerceAutoLoop keeps the reporting phase and its stamps', () => {
    const c = coerceAutoLoop({ enabled: true, phase: 'reporting', reportDispatchedAt: AT, reportDoc: 'DOC-2' })!
    expect(c).toMatchObject({ phase: 'reporting', reportDispatchedAt: AT, reportedAt: '', reportDoc: 'DOC-2' })
  })
})

describe('planStep — the tip check after a merge sweep', () => {
  const landed = [{ key: 'PR-3', ticketKey: 'T-1', status: 'merged' as const }]
  const swept = (phase: AutoLoop['phase'], verify: unknown, patch: Partial<AutoLoop> = {}) =>
    loop({ phase, prs: ['PR-3'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [], verify: verify as any }, ...patch })
  const red = (tickets: string[], summary = 'unit: 2 failed') => ({ status: 'red', summary, tickets })
  const fix = [t('T-9', { frontier: true })]
  const plan = (kinds: PlanStepKind[]): RunPlan => ({ steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? ['T-1'] : [] })) }) as RunPlan

  it('moves on as before when the tip is green, skipped, or the sweep reported no check', () => {
    for (const verify of [{ status: 'green', summary: '', tickets: [] }, { status: 'skipped', summary: 'nothing merged', tickets: [] }, null]) {
      expect(planStep(swept('merging', verify), world({ prs: landed }))).toEqual({ kind: 'enterReview' })
      expect(planStep(swept('merging-fixes', verify), world({ prs: landed }))).toEqual({ kind: 'finishLoop' })
    }
  })

  it('a plain loop\'s own merge: red tip tickets ride into the review\'s fix phase', () => {
    // The review is next and has a fix phase of its own.
    expect(planStep(swept('merging', red(['T-9'])), world({ prs: landed, tickets: fix }))).toEqual({ kind: 'enterReview' })
    const reviewing = loop({ phase: 'reviewing', baseSha: 'sha-old', reviewRequestedAt: AT, reviewKey: 'r1', tipTickets: ['T-9'] })
    const ticketed = (keys: string[]) => world({ tickets: [...fix, t('T-5')], tip: 'sha-new', review: { status: 'ticketed', ticketKeys: keys } })
    expect(planStep(reviewing, ticketed(['T-5']))).toEqual({ kind: 'enterFix', tickets: ['T-5', 'T-9'], tip: true })
    // The review found nothing: the tip tickets are still fixed.
    expect(planStep(reviewing, ticketed([]))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    // A tip ticket someone already finished is not a round.
    const done = world({ tickets: [t('T-9', { status: 'done' })], tip: 'sha-new', review: { status: 'ticketed', ticketKeys: [] } })
    expect(planStep(reviewing, done)).toEqual({ kind: 'finishLoop' })
  })

  it('every other sweep goes back into its fix phase before the run builds on the tip', () => {
    expect(planStep(swept('merging-fixes', red(['T-9'])), world({ prs: landed, tickets: fix }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    // A run plan's merge step and a review step's own merges alike.
    const merge = swept('merging', red(['T-9']), { plan: plan(['implement', 'merge', 'implement']), cursor: 1 })
    expect(planStep(merge, world({ prs: landed, tickets: fix }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    const arch = swept('arch-merging', red(['T-9']), { plan: plan(['implement', 'merge', 'review']), cursor: 2 })
    expect(planStep(arch, world({ prs: landed, tickets: fix }))).toEqual({ kind: 'enterFix', tickets: ['T-9'], tip: true })
    // Fixed since: on to the next step.
    expect(planStep(merge, world({ prs: landed, tickets: [t('T-9', { status: 'merged' })] }))).toMatchObject({ kind: 'nextPlanStep' })
  })

  it('pauses once the fix rounds are spent, or when a red tip came with no ticket', () => {
    const spent = swept('merging-fixes', red(['T-9']), { tipRounds: TIP_FIX_ROUNDS_MAX })
    const paused = planStep(spent, world({ prs: landed, tickets: fix }))
    expect(paused).toMatchObject({ kind: 'pause', reason: 'tip-red' })
    expect((paused as any).detail).toContain('T-9')
    expect((paused as any).detail).toContain('unit: 2 failed')
    // The plain loop's own merge is bound by the same count: no review on a tip it has stopped fixing.
    expect(planStep(swept('merging', red(['T-9']), { tipRounds: TIP_FIX_ROUNDS_MAX }), world({ prs: landed, tickets: fix }))).toMatchObject({ kind: 'pause', reason: 'tip-red' })
    expect(planStep(swept('merging', red([])), world({ prs: landed }))).toMatchObject({ kind: 'pause', reason: 'tip-red' })
    // Retry step clears the report: the run carries on from the tip as it is.
    const retried = retryStep({ ...spent, paused: { reason: 'tip-red', detail: 'x', at: AT } }, { tickets: fix })
    expect(planStep(retried, world({ prs: landed, tickets: fix }))).toEqual({ kind: 'finishLoop' })
  })

  it('a fix phase never waits on a HITL finding: the AFK fixes merge and the decision stays open', () => {
    const fixing = loop({ phase: 'fixing', fixTickets: ['T-5', 'T-6'], dispatched: { 'T-5': AT } })
    const tickets = [t('T-5', { status: 'done', frontier: false }), t('T-6', { hitl: true })]
    const prs = [{ key: 'PR-7', ticketKey: 'T-5', status: 'open' as const }]
    expect(planStep(fixing, world({ tickets, prs }))).toEqual({ kind: 'enterMerge', prs: ['PR-7'] })
    // While an AFK fix is still out, it waits — and says the human has one too.
    const running = [t('T-5', { status: 'in_progress', frontier: false, claimed: true }), t('T-6', { hitl: true })]
    expect(planStep(fixing, world({ tickets: running, agents: { 'T-5': 'working' } }))).toMatchObject({ kind: 'wait', pending: ['T-5', 'T-6'] })
    // An implementing phase waits on one only while AFK work is blocked by it (hitlHoldsRun).
    const implementing = loop({ phase: 'implementing', tickets: ['T-5', 'T-6'], dispatched: { 'T-5': AT } })
    expect(planStep(implementing, world({ tickets, prs }))).toEqual({ kind: 'enterMerge', prs: ['PR-7'] })
    expect(planStep(implementing, world({ tickets: [...tickets, t('T-9', { frontier: false, blockers: ['T-6'] })], prs }))).toMatchObject({ kind: 'wait', pending: ['T-6'] })
  })
})

describe('planStep — the watchdog', () => {
  const T0 = Date.parse(AT)
  const min = 60_000
  const iso = (ms: number) => new Date(ms).toISOString()
  const implementing = (patch: Partial<AutoLoop> = {}) =>
    loop({ phase: 'implementing', tickets: ['T-1'], dispatched: { 'T-1': AT }, agents: { 'T-1': 't-1' }, ...patch })
  const open = [t('T-1', { status: 'in_progress', frontier: false, claimed: true })]

  it('leaves a working session alone', () => {
    expect(planStep(implementing(), world({ tickets: open, agents: { 'T-1': 'working' } }))).toMatchObject({ kind: 'wait', pending: ['T-1'] })
  })

  it('stands still when herdr has nothing to say about the session', () => {
    expect(planStep(implementing(), world({ tickets: open, agents: {} }))).toMatchObject({ kind: 'wait' })
  })

  it('notes when a session stops with its ticket open, and forgets it when it works again', () => {
    expect(planStep(implementing(), world({ tickets: open, agents: { 'T-1': 'stopped' } }))).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
    const stopped = implementing({ watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } })
    expect(planStep(stopped, world({ tickets: open, agents: { 'T-1': 'working' } }))).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: '' })
  })

  it('checks in after STALL_NUDGE_MS (10 minutes) stopped', () => {
    expect(STALL_NUDGE_MS).toBe(10 * min)
    const stopped = implementing({ watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } })
    expect(planStep(stopped, world({ tickets: open, agents: { 'T-1': 'stopped' }, now: T0 + 9 * min })).kind).toBe('wait')
    expect(planStep(stopped, world({ tickets: open, agents: { 'T-1': 'stopped' }, now: T0 + 10 * min }))).toEqual({ kind: 'nudge', key: 'T-1' })
  })

  it('never closes the ticket of a session that is still there: it checks in again every STALL_NUDGE_MS', () => {
    const nudged = implementing({ watch: { 'T-1': { stoppedSince: AT, nudgedAt: iso(T0 + 10 * min) } } })
    const at = (m: number) => planStep(nudged, world({ tickets: open, agents: { 'T-1': 'stopped' }, now: T0 + m * min }))
    expect(at(19).kind).toBe('wait')
    expect(at(20)).toEqual({ kind: 'nudge', key: 'T-1' })
    // Hours stopped, checked in with a minute ago: still its ticket, still open.
    const waiting = implementing({ watch: { 'T-1': { stoppedSince: AT, nudgedAt: iso(T0 + 299 * min) } } })
    expect(planStep(waiting, world({ tickets: open, agents: { 'T-1': 'stopped' }, now: T0 + 300 * min })).kind).toBe('wait')
  })

  it('gives a session that worked and stopped again a full STALL_NUDGE_MS before the next check-in', () => {
    const again = implementing({ watch: { 'T-1': { stoppedSince: iso(T0 + 30 * min), nudgedAt: iso(T0 + 10 * min) } } })
    const at = (m: number) => planStep(again, world({ tickets: open, agents: { 'T-1': 'stopped' }, now: T0 + m * min }))
    expect(at(39).kind).toBe('wait')
    expect(at(40)).toEqual({ kind: 'nudge', key: 'T-1' })
  })

  it('closes the ticket AGENT_GONE_MS after its session disappears', () => {
    const gone = implementing({ watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } })
    expect(planStep(gone, world({ tickets: open, agents: { 'T-1': 'gone' }, now: T0 + 30_000 })).kind).toBe('wait')
    expect(planStep(gone, world({ tickets: open, agents: { 'T-1': 'gone' }, now: T0 + min }))).toMatchObject({ kind: 'forceClose', key: 'T-1' })
  })

  it('watches fix tickets too, and never a finished ticket', () => {
    const fixing = loop({ phase: 'fixing', fixTickets: ['T-5'], dispatched: { 'T-5': AT }, watch: { 'T-5': { stoppedSince: AT, nudgedAt: '' } } })
    expect(planStep(fixing, world({ tickets: [t('T-5', { status: 'in_progress' })], agents: { 'T-5': 'stopped' }, now: T0 + 10 * min }))).toEqual({ kind: 'nudge', key: 'T-5' })
    const done = [t('T-5', { status: 'done', frontier: false })]
    expect(planStep(fixing, world({ tickets: done, agents: { 'T-5': 'stopped' }, now: T0 + 60 * min })).kind).not.toBe('forceClose')
  })

  it('records forced tickets in the loop history', () => {
    const next = finishLoop(loop({ loop: 2, phase: 'merging', forced: ['T-1'] }), AT)
    expect(next.history.at(-1)).toMatchObject({ loop: 2, forced: ['T-1'] })
    expect(next.forced).toEqual([])
  })
})

describe('orchestrated mode', () => {
  const T0 = Date.parse(AT)
  const min = 60_000
  const iso = (ms: number) => new Date(ms).toISOString()
  const orch = { mode: 'orchestrated' as const, model: 'opus' as const, effort: 'high' as const, budget: 2, orchestrators: 1 }
  const running = (patch: Partial<AutoLoop> = {}) =>
    loop({
      orchestration: orch,
      phase: 'implementing',
      tickets: ['T-1', 'T-2', 'T-3', 'T-4'],
      orchestrators: [{ ...newOrchestrator(1, ['T-1', 'T-2', 'T-3', 'T-4']), dispatchedAt: AT, agent: 'orchestrate-p-1' }],
      ...patch,
    })
  const open = [t('T-1', { status: 'in_progress', claimed: true }), t('T-2'), t('T-3'), t('T-4')]

  it('starts one orchestrator for the phase instead of a session per ticket', () => {
    const fresh = loop({ orchestration: orch, phase: 'implementing', tickets: ['T-1', 'T-2', 'T-3', 'T-4'] })
    expect(planStep(fresh, world({ tickets: [t('T-1'), t('T-2'), t('T-3'), t('T-4')] }))).toEqual({ kind: 'dispatchOrchestrators', shares: [['T-1', 'T-2', 'T-3', 'T-4']] })
    const fixing = loop({ orchestration: orch, phase: 'fixing', fixTickets: ['T-5', 'T-6', 'T-7', 'T-8'] })
    expect(planStep(fixing, world({ tickets: [t('T-5'), t('T-6'), t('T-7'), t('T-8')] }))).toEqual({ kind: 'dispatchOrchestrators', shares: [['T-5', 'T-6', 'T-7', 'T-8']] })
  })

  it('runs a phase of fewer than GROUP_MIN tickets as plain sessions — an orchestrator with nothing to run side by side is overhead', () => {
    const three = loop({ orchestration: orch, phase: 'implementing', tickets: ['T-1', 'T-2', 'T-3'] })
    expect(effectiveOrchestration(three)).toEqual({ ...orch, mode: 'sessions', orchestrators: 1 })
    expect(planStep(three, world({ tickets: [t('T-1'), t('T-2'), t('T-3')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-1', 'T-2', 'T-3'] })
    const oneFix = loop({ orchestration: orch, phase: 'fixing', fixTickets: ['T-5'] })
    expect(planStep(oneFix, world({ tickets: [t('T-5')] }))).toEqual({ kind: 'dispatchTickets', keys: ['T-5'] })
    // Between phases the setting stands as picked.
    expect(effectiveOrchestration(loop({ orchestration: orch }))).toEqual(orch)
    // Never more orchestrators than GROUP_MIN-ticket shares.
    const six = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6']
    expect(effectiveOrchestration(loop({ orchestration: { ...orch, orchestrators: 3 }, phase: 'implementing', tickets: six })).orchestrators).toBe(1)
  })

  it('waits on a working orchestrator — and on one herdr has nothing to say about', () => {
    expect(planStep(running(), world({ tickets: open, orchestrators: { 0: 'working' } }))).toMatchObject({ kind: 'wait', pending: ['T-1', 'T-2', 'T-3', 'T-4'] })
    expect(planStep(running(), world({ tickets: open }))).toMatchObject({ kind: 'wait' })
  })

  it('moves on to the merge like sessions mode once every ticket is finished', () => {
    const done = [t('T-1', { status: 'done' }), t('T-2', { status: 'done' }), t('T-3', { status: 'done' }), t('T-4', { status: 'done' })]
    const prs = [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' as const }]
    expect(planStep(running(), world({ tickets: done, prs, orchestrators: { 0: 'working' } }))).toEqual({ kind: 'enterMerge', prs: ['PR-1'] })
  })

  it('notes a stopped orchestrator, checks in after STALL_NUDGE_MS and again every STALL_NUDGE_MS — never replacing one that is still there', () => {
    const w = (state: AutoLoop, m: number, seen: 'stopped' | 'working' = 'stopped') =>
      planStep(state, world({ tickets: open, orchestrators: { 0: seen }, now: T0 + m * min }))
    const slot = (watch: { stoppedSince: string; nudgedAt: string }) => running({ orchestrators: [{ ...running().orchestrators[0]!, watch }] })
    expect(w(running(), 0)).toEqual({ kind: 'watchOrchestrator', index: 0, stoppedSince: AT })
    const stopped = slot({ stoppedSince: AT, nudgedAt: '' })
    expect(w(stopped, 0, 'working')).toEqual({ kind: 'watchOrchestrator', index: 0, stoppedSince: '' })
    expect(w(stopped, 9).kind).toBe('wait')
    expect(w(stopped, 10)).toEqual({ kind: 'nudgeOrchestrator', index: 0 })
    const nudged = slot({ stoppedSince: AT, nudgedAt: iso(T0 + 10 * min) })
    expect(w(nudged, 19).kind).toBe('wait')
    expect(w(nudged, 20)).toEqual({ kind: 'nudgeOrchestrator', index: 0 })
    expect(w(slot({ stoppedSince: AT, nudgedAt: iso(T0 + 299 * min) }), 300).kind).toBe('wait')
  })

  it('replaces a vanished orchestrator after AGENT_GONE_MS', () => {
    const gone = running({ orchestrators: [{ ...running().orchestrators[0]!, watch: { stoppedSince: AT, nudgedAt: '' } }] })
    expect(planStep(gone, world({ tickets: open, orchestrators: { 0: 'gone' }, now: T0 + 30_000 })).kind).toBe('wait')
    expect(planStep(gone, world({ tickets: open, orchestrators: { 0: 'gone' }, now: T0 + min }))).toMatchObject({ kind: 'restartOrchestrator', index: 0 })
  })

  it(`pauses once ${ORCHESTRATOR_MAX_RUNS} orchestrators stopped short; Retry step starts a fresh one and frees their tickets`, () => {
    const spent = running({ orchestrators: [newOrchestrator(ORCHESTRATOR_MAX_RUNS, ['T-1', 'T-2', 'T-3', 'T-4'])], dispatched: { 'T-1': AT } })
    expect(planStep(spent, world({ tickets: open }))).toMatchObject({ kind: 'pause', reason: 'orchestrator-failed' })
    const next = retryStep({ ...spent, paused: { reason: 'orchestrator-failed', detail: 'x', at: AT } }, { tickets: open })
    expect(next.orchestrators[0]!.runs).toBe(0)
    expect(next.dispatched).toEqual({})
    expect(planStep(next, world({ tickets: open }))).toEqual({ kind: 'dispatchOrchestrator', index: 0 })
  })

  describe('several orchestrators side by side', () => {
    const two = { ...orch, orchestrators: 2, budget: 1 }
    // Two orchestrators need two GROUP_MIN-ticket shares.
    const keys = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8']
    const all = keys.map((k) => t(k))
    const shares = [['T-1', 'T-3', 'T-5', 'T-7'], ['T-2', 'T-4', 'T-6', 'T-8']]
    const both = (patch: Partial<AutoLoop> = {}) =>
      loop({
        orchestration: two,
        phase: 'implementing',
        tickets: keys,
        orchestrators: shares.map((share, i) => ({ ...newOrchestrator(1, share), dispatchedAt: AT, agent: `o-${i}` })),
        ...patch,
      })

    it('shares the phase out round-robin — never more orchestrators than tickets', () => {
      expect(splitShares(['T-3', 'T-1', 'T-2', 'T-10'], 2)).toEqual([['T-1', 'T-3'], ['T-2', 'T-10']])
      expect(splitShares(['T-1'], 3)).toEqual([['T-1']])
      expect(splitShares([], 2)).toEqual([[]])
      const fresh = loop({ orchestration: two, phase: 'implementing', tickets: keys })
      expect(planStep(fresh, world({ tickets: all }))).toEqual({ kind: 'dispatchOrchestrators', shares })
      // A HITL ticket in the phase is nobody's share.
      const withHuman = loop({ orchestration: two, phase: 'implementing', tickets: [...keys, 'T-9'] })
      expect(planStep(withHuman, world({ tickets: [...all, t('T-9', { hitl: true })] }))).toEqual({ kind: 'dispatchOrchestrators', shares })
    })

    it('each orchestrator has its own budget, and only its own tickets', () => {
      const st = both({ dispatched: { 'T-1': AT } })
      // Orchestrator 1 is full (budget 1); orchestrator 2 is free.
      expect(claimVerdict(st, { tickets: all, prs: [] }, 'T-3')).toMatchObject({ ok: false, wait: true })
      expect(claimVerdict(st, { tickets: all, prs: [] }, 'T-2')).toEqual({ ok: true, again: false })
      // Claiming as the wrong orchestrator is refused outright.
      expect(claimVerdict(st, { tickets: all, prs: [] }, 'T-2', 0)).toMatchObject({ ok: false, status: 409, wait: false })
      expect(claimVerdict(st, { tickets: all, prs: [] }, 'T-2', 1)).toEqual({ ok: true, again: false })
      expect(inFlightOf(st, { tickets: all }, 0)).toEqual(['T-1'])
      expect(inFlightOf(st, { tickets: all }, 1)).toEqual([])
      expect(slotTickets(st, 1, keys)).toEqual(['T-2', 'T-4', 'T-6', 'T-8'])
    })

    it('watches each one on its own: the second stalling is the step, the first working is left alone', () => {
      const w = (state: AutoLoop, seen: Record<number, 'working' | 'stopped' | 'gone'>, m = 0) =>
        planStep(state, world({ tickets: all, orchestrators: seen, now: T0 + m * min }))
      expect(w(both(), { 0: 'working', 1: 'working' })).toMatchObject({ kind: 'wait' })
      expect(w(both(), { 0: 'working', 1: 'stopped' })).toEqual({ kind: 'watchOrchestrator', index: 1, stoppedSince: AT })
      const stalled = both({ orchestrators: both().orchestrators.with(1, { ...both().orchestrators[1]!, watch: { stoppedSince: AT, nudgedAt: '' } }) })
      expect(w(stalled, { 0: 'working', 1: 'stopped' }, 10)).toEqual({ kind: 'nudgeOrchestrator', index: 1 })
      expect(w(stalled, { 0: 'working', 1: 'gone' }, 1)).toMatchObject({ kind: 'restartOrchestrator', index: 1 })
      // A slot whose share is all finished needs nothing, whatever herdr says.
      const halfDone = keys.map((k) => t(k, Number(k.slice(2)) % 2 ? { status: 'done' } : {}))
      expect(planStep(both(), world({ tickets: halfDone, orchestrators: { 0: 'gone', 1: 'working' }, now: T0 + 60 * min }))).toMatchObject({ kind: 'wait', pending: ['T-2', 'T-4', 'T-6', 'T-8'] })
    })

    it('a replaced slot is re-dispatched alone, with its share; Retry step frees only slots without a session', () => {
      const replaced = both({ orchestrators: both().orchestrators.with(1, newOrchestrator(1, shares[1]!)), dispatched: { 'T-1': AT, 'T-2': AT } })
      expect(planStep(replaced, world({ tickets: all, orchestrators: { 0: 'working' } }))).toEqual({ kind: 'dispatchOrchestrator', index: 1 })
      // T-1 is being worked under orchestrator 1 (kept); T-2 was orchestrator 2's, which has no session (freed).
      const working = [t('T-1', { status: 'in_progress', claimed: true }), t('T-2', { status: 'in_progress', claimed: true }), t('T-3'), t('T-4')]
      const next = retryStep({ ...replaced, paused: { reason: 'orchestrator-failed', detail: 'x', at: AT } }, { tickets: working })
      expect(next.dispatched).toEqual({ 'T-1': AT })
      expect(next.orchestrators.map((o) => o.runs)).toEqual([0, 0])
    })
  })

  it('claims hold the budget: phase tickets only, never past `budget` in flight, a repeat claim handed back', () => {
    const state = running({ dispatched: { 'T-1': AT } })
    expect(claimVerdict(state, { tickets: open, prs: [] }, 'T-2')).toEqual({ ok: true, again: false })
    expect(claimVerdict(state, { tickets: open, prs: [] }, 'T-1')).toEqual({ ok: true, again: true })
    const full = running({ dispatched: { 'T-1': AT, 'T-2': AT } })
    expect(claimVerdict(full, { tickets: open, prs: [] }, 'T-3')).toMatchObject({ ok: false, status: 409, wait: true })
    // A finished ticket frees its place.
    const oneDone = [t('T-1', { status: 'done' }), t('T-2'), t('T-3')]
    expect(claimVerdict(full, { tickets: oneDone, prs: [] }, 'T-3')).toEqual({ ok: true, again: false })
    expect(claimVerdict(full, { tickets: oneDone, prs: [] }, 'T-1')).toMatchObject({ ok: false, wait: false })
    expect(claimVerdict(state, { tickets: open, prs: [] }, 'T-9')).toMatchObject({ ok: false, status: 404 })
    expect(claimVerdict(loop({ phase: 'implementing', tickets: ['T-1'] }), { tickets: open, prs: [] }, 'T-1')).toMatchObject({ ok: false, status: 409 })
    expect(claimVerdict(running({ phase: 'merging' }), { tickets: open, prs: [] }, 'T-2')).toMatchObject({ ok: false, status: 409 })
    // The human's: refused by the hold rule's words, and one merely paused by its own.
    const human = (patch: Partial<AutoWorldTicket>) => open.map((t) => (t.key === 'T-2' ? { ...t, hitl: true, ...patch } : t))
    expect(claimVerdict(state, { tickets: human({}), prs: [] }, 'T-2')).toEqual({ ok: false, status: 409, wait: false, message: 'T-2 is HITL — the human works it, so never claim it; the run waits on it only while AFK work is blocked by it' })
    expect(claimVerdict(state, { tickets: human({ paused: true, pausedAfk: true }), prs: [] }, 'T-2')).toEqual({ ok: false, status: 409, wait: false, message: 'T-2 is paused by hand — not yours to claim until it is unpaused' })
    // HITL and paused both: still the human's once unpaused.
    expect(claimVerdict(state, { tickets: human({ paused: true }), prs: [] }, 'T-2')).toMatchObject({ ok: false, message: expect.stringMatching(/^T-2 is HITL — /) })
  })

  it('the setting survives loops and restarts, and is coerced into range', () => {
    const next = finishLoop(running({ loop: 2 }), AT)
    expect(next.orchestration).toEqual(orch)
    expect(next.orchestrators).toEqual([])
    expect(next.history.at(-1)).toMatchObject({ loop: 2, orchestrated: true })
    expect(coerceAutoLoop({ enabled: true, orchestration: orch })!.orchestration).toEqual(orch)
    expect(coerceAutoLoop({ enabled: true })!.orchestration).toEqual({ mode: 'sessions', model: 'opus', effort: 'high', budget: 2, orchestrators: 1 })
    expect(coerceOrchestration({ mode: 'orchestrated', model: 'sonnet', effort: 'low', budget: 99, orchestrators: 9 })).toEqual({ mode: 'orchestrated', model: 'sonnet', effort: 'low', budget: 4, orchestrators: 4 })
    // A budget under BUDGET_MIN is lifted: one subagent at a time is pure overhead.
    expect(coerceOrchestration({ mode: 'weird', model: 'gpt', effort: 'extreme', budget: 0 })).toEqual({ mode: 'sessions', model: 'opus', effort: 'high', budget: 2, orchestrators: 1 })
    expect(coerceOrchestration({ mode: 'orchestrated', model: 'opus', effort: 'high', budget: 1, orchestrators: 1 })!.budget).toBe(2)
    // A run from before orchestrators ran side by side keeps its one orchestrator, with the whole phase.
    const legacy = coerceAutoLoop({ enabled: true, phase: 'implementing', tickets: ['T-1', 'T-2'], orchestrator: { dispatchedAt: AT, agent: 'o', paneId: 'p', runs: 1 } })!
    expect(legacy.orchestrators).toEqual([{ ...newOrchestrator(1, ['T-1', 'T-2']), dispatchedAt: AT, agent: 'o', paneId: 'p' }])
    expect(coerceAutoLoop({ enabled: true, orchestrator: { dispatchedAt: '' } })!.orchestrators).toEqual([])
    expect(coerceOrchestration(null)).toBeNull()
  })

  it("closes a finished phase's orchestrator pane like the loop's other jobs", () => {
    const panes: HerdrPaneSeen[] = [{ paneId: 'p1', tabLabel: 'P-1 · orchestrate', paneLabel: 'P-1 · orchestrate', agentStatus: 'idle' }]
    expect(panesToClean(panes, { projectKey: 'P-1', doneTickets: new Set() })).toEqual(['p1'])
  })
})

describe('panesToClean', () => {
  const pane = (paneId: string, tabLabel: string, paneLabel: string, agentStatus = 'unknown'): HerdrPaneSeen => ({
    paneId,
    tabLabel,
    paneLabel,
    agentStatus,
  })
  const ctx = { projectKey: 'PROJ-4', doneTickets: new Set(['T-1', 'T-2']) }

  it("closes a done ticket's pane and the loop's job panes in the project's tabs", () => {
    const panes = [
      pane('p1', 'PROJ-4', 'T-1 · Add the thing'),
      pane('p2', 'PROJ-4 · 2', 'T-2 · Other', 'idle'),
      pane('p3', 'PROJ-4 · merge 3', 'PROJ-4 · merge', 'done'),
      pane('p4', 'PROJ-4 · outcome report', 'PROJ-4 · outcome report'),
    ]
    expect(panesToClean(panes, ctx)).toEqual(['p1', 'p2', 'p3', 'p4'])
  })

  it('keeps working/blocked agents, open tickets, unlabelled panes and jobs the loop does not run', () => {
    const panes = [
      pane('p1', 'PROJ-4', 'T-1 · still wrapping up', 'working'),
      pane('p2', 'PROJ-4', 'T-2 · asking permission', 'blocked'),
      pane('p3', 'PROJ-4 · T-3', 'T-3 · HITL, waiting on the human', 'idle'),
      pane('p4', 'PROJ-4 · merge 7', '', 'idle'),
      pane('p5', 'PROJ-4 · worktree', 'PROJ-4 · worktree', 'idle'),
    ]
    expect(panesToClean(panes, ctx)).toEqual([])
  })

  it("never touches another project's tabs, even with a matching ticket key", () => {
    const panes = [pane('p1', 'PROJ-40', 'T-1 · x'), pane('p2', 'PROJ-40 · merge', 'PROJ-4 · merge'), pane('p3', 'notes', 'T-1 · x')]
    expect(panesToClean(panes, ctx)).toEqual([])
  })

  it("leaves every review's reviewer and triage tabs to the review watcher — the one sweep that closes them", () => {
    const panes = [
      pane('p1', 'review proj-4-auto-loop-1-app', 'reviewer 1 · x', 'done'),
      pane('p2', 'review proj-4-auto-loop-1-app · 2', 'reviewer 3 · x'),
      pane('p3', 'triage proj-4-auto-loop-1-app 2', 'consensus · x', 'idle'),
    ]
    expect(panesToClean(panes, ctx)).toEqual([])
  })
})

describe('run plan — continuing a stopped run', () => {
  const step = (id: string, kind: PlanStepKind, tickets: string[] = []): PlanStep => newPlanStep({ steps: [] }, kind, { id, tickets })
  const plan = (...steps: PlanStep[]): RunPlan => ({ steps })
  const THREE = plan(step('s1', 'implement', ['T-1']), step('s2', 'merge'), step('s3', 'implement', ['T-2']), step('s4', 'review'))
  const record = (stepId: string, kind: PlanStepKind, tickets: string[] = []): PlanStepRecord => ({ stepId, kind, tickets, fixTickets: [], prs: [], reviewKey: null, skipped: '', startedAt: AT, endedAt: AT })
  // Stopped while step 3 was implementing: steps 1–2 finished, checkpoints recorded.
  const midRun = (): AutoLoop =>
    loop({
      plan: THREE,
      cursor: 2,
      phase: 'implementing',
      tickets: ['T-2'],
      planLog: [record('s1', 'implement', ['T-1']), record('s2', 'merge')],
      checkpoints: { start: 'sha-0', s1: 'sha-1', s2: 'sha-2' },
      lastSliceDoc: 'DOC-9',
    })

  it('stopping leaves where it got to — the step it was in, the finished steps and the checkpoints', () => {
    const stopped = withPlanHistory(midRun(), AT)
    expect(stopped.resume).toMatchObject({ cursor: 2, checkpoints: { start: 'sha-0', s1: 'sha-1', s2: 'sha-2' }, lastSliceDoc: 'DOC-9', stoppedAt: AT })
    expect(stopped.resume!.planLog.map((r) => r.stepId)).toEqual(['s1', 's2'])
    expect(stopped.resume!.plan).toEqual(THREE)
    // The history record still counts the abandoned step as far as it got.
    expect(stopped.history.at(-1)!.plan!.map((r) => r.stepId)).toEqual(['s1', 's2', 's3'])
  })

  it('a run that never entered a step, or ran to the end, leaves nothing to continue', () => {
    expect(planResumePoint(loop({ plan: THREE, cursor: 0 }), AT)).toBeNull()
    expect(planResumePoint(loop({ plan: THREE, cursor: 4, checkpoints: { start: 'sha-0' } }), AT)).toBeNull()
    expect(finishPlan(midRun(), AT, false).resume).toBeNull()
  })

  it('the resume point outlives a plain loop in between, and survives the disk', () => {
    const stopped = withPlanHistory(midRun(), AT)
    expect(newAutoLoop(AT, stopped).resume).toEqual(stopped.resume)
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(stopped)))!.resume).toEqual(stopped.resume)
  })

  it('an unedited plan continues at the step it stopped in, with the finished steps done', () => {
    const resume = withPlanHistory(midRun(), AT).resume!
    const start = resumePlanRun(resume, THREE)
    expect(start.cursor).toBe(2)
    expect(start.planLog.map((r) => r.stepId)).toEqual(['s1', 's2'])
    expect(start.checkpoints).toEqual({ start: 'sha-0', s1: 'sha-1', s2: 'sha-2' })
    expect(start.lastSliceDoc).toBe('DOC-9')
  })

  it('an edited plan is matched by step id — finished steps stay finished wherever they sit', () => {
    const resume = withPlanHistory(midRun(), AT).resume!
    // The merge step was taken out: the run continues at what is now step 2.
    const shorter = plan(step('s1', 'implement', ['T-1']), step('s3', 'implement', ['T-2']), step('s4', 'review'))
    expect(resumePlanRun(resume, shorter)).toMatchObject({ cursor: 1 })
    expect(resumePlanRun(resume, shorter).planLog.map((r) => r.stepId)).toEqual(['s1'])
    // A new step slotted in before the stopped one runs first; the finished steps before it stay done.
    const inserted = plan(step('s1', 'implement', ['T-1']), step('s2', 'merge'), step('s5', 'gate'), step('s3', 'implement', ['T-2']))
    expect(resumePlanRun(resume, inserted).cursor).toBe(2)
    // A finished step edited since (a ticket added) is new work: the run continues from it.
    const edited = plan(step('s1', 'implement', ['T-1', 'T-9']), step('s2', 'merge'), step('s3', 'implement', ['T-2']))
    expect(resumePlanRun(resume, edited)).toMatchObject({ cursor: 0, planLog: [] })
    // Every step the stopped run finished was removed: it starts over, but keeps the plan's start checkpoint.
    const fresh = plan(step('s9', 'implement', ['T-3']))
    expect(resumePlanRun(resume, fresh)).toMatchObject({ cursor: 0, planLog: [], checkpoints: { start: 'sha-0', s1: 'sha-1', s2: 'sha-2' } })
  })
})

describe('hitlStandstill — a run that can move nothing but HITL tickets', () => {
  it('names the HITL tickets once nothing else of the step is in flight or able to start', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1', 'T-2', 'T-3'] })
    // T-3 is blocked behind T-1: nothing an agent can start, so the step stands still on the human.
    const tickets = [t('T-1', { hitl: true }), t('T-2', { status: 'done' }), t('T-3', { frontier: false, blockers: ['T-1'] })]
    expect(hitlStandstill(state, tickets)).toEqual(['T-1'])
    // Only HITL tickets left in the step, with AFK work outside it behind them — and none.
    const only = [t('T-3', { hitl: true }), t('T-1', { hitl: true }), t('T-2', { status: 'merged' })]
    expect(hitlStandstill(state, [...only, t('T-9', { frontier: false, blockers: ['T-1', 'T-3'] })])).toEqual(['T-1', 'T-3'])
    expect(hitlStandstill(state, only)).toEqual([])
  })

  it('is empty while anything else can move', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1', 'T-2'] })
    // On the frontier (queued, about to go out), dispatched, in progress by hand.
    expect(hitlStandstill(state, [t('T-1', { hitl: true }), t('T-2')])).toEqual([])
    expect(hitlStandstill({ ...state, dispatched: { 'T-2': '2026-01-01' } }, [t('T-1', { hitl: true }), t('T-2', { frontier: false })])).toEqual([])
    expect(hitlStandstill(state, [t('T-1', { hitl: true }), t('T-2', { frontier: false, status: 'in_progress' })])).toEqual([])
    // No HITL ticket open.
    expect(hitlStandstill(state, [t('T-1', { frontier: false }), t('T-2', { frontier: false })])).toEqual([])
  })

  it('never names a ticket that is only paused — Unpause is its way on — nor counts it as moving', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1', 'T-2'] })
    // The world reads a paused ticket as held from agents (hitl), with its paused flag.
    expect(hitlStandstill(state, [t('T-1', { hitl: true, paused: true }), t('T-2', { frontier: false })])).toEqual([])
    expect(hitlStandstill(state, [t('T-1', { hitl: true }), t('T-2', { hitl: true, paused: true }), t('T-3', { frontier: false, blockers: ['T-1'] })])).toEqual(['T-1'])
  })

  it('never reads a fix phase, a queue run, a paused phase or auto off', () => {
    const hitl = [t('T-1', { hitl: true })]
    expect(hitlStandstill(loop({ phase: 'fixing', tickets: ['T-1'], fixTickets: ['T-1'] }), hitl)).toEqual([])
    expect(hitlStandstill(loop({ phase: 'implementing', tickets: ['T-1'], queue: 'research' }), hitl)).toEqual([])
    expect(hitlStandstill(loop({ phase: 'implementing', tickets: ['T-1'], paused: { reason: 'dispatch-failed', detail: 'x', at: '' } }), hitl)).toEqual([])
    expect(hitlStandstill(loop({ enabled: false, phase: 'implementing', tickets: ['T-1'] }), hitl)).toEqual([])
  })

  it('reads the plain loop between loops, paused because the AFK work left is behind HITL tickets', () => {
    const paused = loop({ phase: 'idle', paused: { reason: 'waiting-human', detail: 'only HITL tickets are on the frontier (T-4)', at: '' } })
    const tickets = [t('T-4', { hitl: true }), t('T-2', { frontier: false, blockers: ['T-4'] }), t('T-1', { status: 'done', hitl: true })]
    expect(hitlStandstill(paused, tickets)).toEqual(['T-4'])
    expect(hitlStandstill(loop({ phase: 'idle' }), tickets)).toEqual([])
    // Picked tickets that left the frontier are not the HITL ones' fault.
    expect(hitlStandstill({ ...paused, only: ['T-2'] }, tickets)).toEqual([])
  })
})

describe('hitlWaitAfter — the standstill the run records', () => {
  it('starts, keeps its since while it only shrinks, restarts when a ticket joins, and ends', () => {
    expect(hitlWaitAfter(null, [], 'a')).toBeUndefined()
    const w = hitlWaitAfter(null, ['T-1', 'T-2'], 'a')!
    expect(w).toEqual({ tickets: ['T-1', 'T-2'], since: 'a' })
    expect(hitlWaitAfter(w, ['T-2', 'T-1'], 'b')).toBeUndefined()
    expect(hitlWaitAfter(w, ['T-2'], 'b')).toEqual({ tickets: ['T-2'], since: 'a' })
    expect(hitlWaitAfter(w, ['T-2', 'T-3'], 'b')).toEqual({ tickets: ['T-2', 'T-3'], since: 'b' })
    expect(hitlWaitAfter(w, [], 'b')).toBeNull()
  })
})

describe('humanWait — what the phase in progress is waiting on the human for', () => {
  it('counts a standstill the engine recorded as waiting only on the human', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1', 'T-2'] })
    const tickets = [t('T-1', { hitl: true }), t('T-2', { frontier: false, blockers: ['T-1'] })]
    expect(humanWait(state, tickets)).toEqual({ tickets: ['T-1'], only: false })
    expect(humanWait({ ...state, hitlWait: { tickets: ['T-1'], since: '' } }, tickets)).toEqual({ tickets: ['T-1'], only: true })
  })

  /** AFK work outside the phase, behind T-1 and T-8: what makes the run wait on them. */
  const behind = t('T-20', { frontier: false, blockers: ['T-1', 'T-8'] })

  it('names the open HITL tickets of an implementing step, and whether anything else is still open', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1', 'T-2', 'T-3'] })
    const tickets = [t('T-1', { hitl: true }), t('T-2', { status: 'in_progress' }), t('T-3', { hitl: true, status: 'done' }), behind]
    expect(humanWait(state, tickets)).toEqual({ tickets: ['T-1'], only: false })
    // The AFK ticket lands: only the human's is left, and the step stands still on it.
    expect(humanWait(state, [tickets[0]!, t('T-2', { status: 'merged' }), tickets[2]!, behind])).toEqual({ tickets: ['T-1'], only: true })
  })

  it('reads the fix tickets while a review step is fixing', () => {
    const state = loop({ phase: 'arch-fixing', tickets: ['T-1'], fixTickets: ['T-8', 'T-9'] })
    expect(humanWait(state, [t('T-1', { hitl: true }), t('T-8', { hitl: true }), t('T-9'), behind])).toEqual({ tickets: ['T-8'], only: false })
  })

  it('is null when nothing waits on the human', () => {
    const hitl = [t('T-1', { hitl: true })]
    // Auto off, no state, a phase with no tickets of its own, every HITL ticket finished, a ticket that is gone.
    expect(humanWait(loop({ enabled: false, phase: 'implementing', tickets: ['T-1'] }), hitl)).toBeNull()
    expect(humanWait(null, hitl)).toBeNull()
    expect(humanWait(loop({ phase: 'merging', tickets: ['T-1'] }), hitl)).toBeNull()
    expect(humanWait(loop({ phase: 'implementing', tickets: ['T-1'] }), [t('T-1', { hitl: true, status: 'done' })])).toBeNull()
    expect(humanWait(loop({ phase: 'implementing', tickets: ['T-1', 'T-2'] }), [t('T-2')])).toBeNull()
  })

  it('agrees with the engine: the step it reports is the one planStep waits in', () => {
    const state = loop({ phase: 'implementing', tickets: ['T-1'] })
    const w = world({ tickets: [t('T-1', { hitl: true }), behind] })
    expect(planStep(state, w)).toMatchObject({ kind: 'wait', pending: ['T-1'], note: 'waiting on you for T-1 (HITL)' })
    expect(humanWait(state, w.tickets)).toEqual({ tickets: ['T-1'], only: true })
  })
})
