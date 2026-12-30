// A finished build's final review (app/utils/autoLoop.ts — finalReviewDue,
// enterFinalReview, finishFinalReview): when a run is about to end with
// nothing left on the build to do, the engine reviews the whole integration
// branch against its base first, fixes and merges what it finds, and only then
// pushes. The journal's side of it is in tests/runJournal.test.ts; the last
// suite here reads the base off real throwaway repos.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FINAL_REVIEW,
  FINAL_REVIEW_PHASES,
  coerceAutoLoop,
  enterFinalReview,
  finalReviewDue,
  finishFinalReview,
  newAutoLoop,
  planStep,
  shipsOnEnd,
  sweepVerify,
  type AutoLoop,
  type AutoStep,
  type AutoWorld,
  type AutoWorldTicket,
  type PlanStepRecord,
} from '../app/utils/autoLoop'
import { newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'

const AT = '2026-12-03T09:00:00.000Z'
const later = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()

function loop(patch: Partial<AutoLoop> = {}): AutoLoop {
  return { ...newAutoLoop(AT), enabled: true, ...patch }
}
function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch }
}
const done = (key: string) => t(key, { status: 'merged', frontier: false })
function world(patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets: [], prs: [], tip: 'sha-tip', base: 'sha-base', review: null, now: Date.parse(AT), ...patch }
}

const step = (id: string, kind: PlanStepKind, tickets: string[] = []): PlanStep => newPlanStep({ steps: [] }, kind, { id, tickets })
const PLAN: RunPlan = { steps: [step('s1', 'implement', ['T-1']), step('s2', 'merge')] }
const record = (stepId: string, kind: PlanStepKind, tickets: string[] = []): PlanStepRecord => ({ stepId, kind, tickets, fixTickets: [], prs: [], reviewKey: null, skipped: '', startedAt: AT, endedAt: AT })
/** A plan run past its last step, about to end. */
const planAtEnd = (patch: Partial<AutoLoop> = {}) =>
  loop({ plan: PLAN, cursor: 2, planLog: [record('s1', 'implement', ['T-1']), record('s2', 'merge')], checkpoints: { start: 'sha-0', s1: 'sha-1', s2: 'sha-tip' }, ...patch })

const ENTER: Extract<AutoStep, { kind: 'enterFinalReview' }> = { kind: 'enterFinalReview', base: 'sha-base', report: true }

describe('the final review — when a finished build gets one', () => {
  it('the jButton, out of work, reviews the whole branch against its base before anything else', () => {
    expect(planStep(loop(), world({ tickets: [done('T-1'), done('T-2')] }))).toEqual(ENTER)
  })

  it('a run plan past its last step with no open AFK ticket does the same', () => {
    expect(planStep(planAtEnd(), world({ tickets: [done('T-1')] }))).toEqual(ENTER)
  })

  it('a plan\'s open HITL ticket is the human\'s — the review still runs, and no outcome report follows it', () => {
    const tickets = [done('T-1'), t('T-2', { hitl: true })]
    expect(planStep(planAtEnd(), world({ tickets }))).toEqual({ ...ENTER, report: false })
  })

  it('a plan that ends with an AFK ticket still open is not a finished build', () => {
    const tickets = [done('T-1'), t('T-2')]
    expect(planStep(planAtEnd(), world({ tickets }))).toEqual({ kind: 'finishPlan', report: false })
    // …blocked or claimed, it is still AFK work left on the build.
    expect(planStep(planAtEnd(), world({ tickets: [done('T-1'), t('T-2', { frontier: false, claimed: true })] })).kind).toBe('finishPlan')
  })

  it('a one-loop run and a run asked to stop end without it', () => {
    const tickets = [done('T-1')]
    // One loop, out of work once its loop is over (startLoop turned `once` into a stop request).
    expect(planStep(loop({ stopRequested: true }), world({ tickets }))).toEqual({ kind: 'enterReport' })
    expect(planStep(loop({ once: true }), world({ tickets }))).toEqual({ kind: 'enterReport' })
    // "Stop after this step", asked during the plan's last step.
    expect(planStep(planAtEnd({ stopRequested: true }), world({ tickets }))).toEqual({ kind: 'finishPlan', report: true })
    // Stopped partway: the plan has steps left, so it just turns off.
    expect(planStep(planAtEnd({ cursor: 1, stopRequested: true }), world({ tickets }))).toEqual({ kind: 'turnOff' })
  })

  it('is never a PR review project\'s, a research run\'s, or an empty project\'s', () => {
    const tickets = [done('T-1')]
    expect(planStep(loop(), world({ tickets, reviewProject: true }))).toEqual({ kind: 'complete' })
    expect(finalReviewDue(loop({ queue: 'research', phase: 'implementing' }), { tickets })).toBe(false)
    expect(planStep(loop(), world())).toEqual({ kind: 'complete' })
  })

  it('is skipped when there is nothing to read: no base, no commit of the build\'s own, or nothing landed since the last one', () => {
    const tickets = [done('T-1')]
    expect(planStep(loop(), world({ tickets, base: null }))).toEqual({ kind: 'enterReport' })
    expect(planStep(loop(), world({ tickets, base: 'sha-tip' }))).toEqual({ kind: 'enterReport' })
    expect(planStep(loop(), world({ tickets, tip: null }))).toEqual({ kind: 'enterReport' })
    const reviewed = { base: 'sha-base', tip: 'sha-tip', head: 'sha-tip', reviewKey: 'R-2', archReviewKey: 'R-1', fixTickets: [], startedAt: AT, endedAt: AT }
    expect(planStep(loop({ finalReview: reviewed }), world({ tickets }))).toEqual({ kind: 'enterReport' })
    // The branch moved since: the build is reviewed whole again.
    expect(planStep(loop({ finalReview: reviewed }), world({ tickets, tip: 'sha-newer' }))).toEqual(ENTER)
    expect(planStep(planAtEnd(), world({ tickets, base: null }))).toEqual({ kind: 'finishPlan', report: true })
  })

  it('waits a tick when the base was not gathered — a build that finished between the tick\'s reads is not ended unreviewed', () => {
    const tickets = [done('T-1')]
    expect(planStep(loop(), world({ tickets, base: undefined }))).toMatchObject({ kind: 'wait', pending: [] })
    expect(planStep(planAtEnd(), world({ tickets, base: undefined }))).toMatchObject({ kind: 'wait' })
    // Not due → nothing to wait for.
    expect(planStep(loop({ stopRequested: true }), world({ tickets, base: undefined }))).toEqual({ kind: 'enterReport' })
  })

  it('finalReviewDue is only true between phases — the server resolves the base only then', () => {
    const tickets = [done('T-1')]
    expect(finalReviewDue(loop(), { tickets })).toBe(true)
    expect(finalReviewDue(loop({ phase: 'merging-fixes' }), { tickets })).toBe(false)
    expect(finalReviewDue(loop({ enabled: false }), { tickets })).toBe(false)
    expect(finalReviewDue(loop(), { tickets: [done('T-1'), t('T-2', { hitl: true })] })).toBe(true)
    expect(finalReviewDue(loop(), { tickets: [done('T-1'), t('T-2', { hitl: true }), t('T-3', { frontier: false, blockers: ['T-2'] })] })).toBe(false)
    expect(finalReviewDue(planAtEnd(), { tickets: [done('T-1'), t('T-2', { hitl: true })] })).toBe(true)
    expect(finalReviewDue(planAtEnd({ cursor: 1 }), { tickets })).toBe(false)
  })
})

describe('the final review — entering it', () => {
  it('starts on the architecture pass, reading from the build\'s base (the slice base for a stacked build)', () => {
    const s = enterFinalReview(loop({ history: [{ loop: 3, tickets: ['T-1'], fixTickets: [], reviewKey: 'R-9', startedAt: AT, endedAt: AT }] }), { ...ENTER, base: 'sha-slice-base' }, later(1))
    expect(s).toMatchObject({ enabled: true, phase: 'arch-reviewing', phaseStartedAt: later(1), baseSha: 'sha-slice-base', plan: null, reviewKey: null, fixTickets: [], ended: null })
    expect(s.final).toEqual({ base: 'sha-slice-base', after: 'loop', report: true, startedAt: later(1) })
    // The loops before it stay in history; the architecture pass is asked for next.
    expect(s.history).toHaveLength(1)
    expect(planStep(s, world())).toEqual({ kind: 'startReview' })
    expect(FINAL_REVIEW.arch).not.toBeNull()
  })

  it('a plan\'s record goes into history first, with nothing left to continue', () => {
    const s = enterFinalReview(planAtEnd({ lastSliceDoc: 'DOC-4' }), { ...ENTER, report: false }, later(1))
    expect(s.plan).toBeNull()
    expect(s.resume).toBeNull()
    expect(s.history.at(-1)!.plan!.map((r) => r.stepId)).toEqual(['s1', 's2'])
    expect(s.final).toMatchObject({ after: 'plan', report: false })
    expect(s.phase).toBe('arch-reviewing')
  })

  it('survives the disk', () => {
    const s = enterFinalReview(loop(), ENTER, later(1))
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(s)))!.final).toEqual(s.final)
    expect(coerceAutoLoop({ enabled: true, final: { nope: 1 } })!.final).toBeNull()
  })
})

describe('the final review — its phases', () => {
  const final = (patch: Partial<AutoLoop> = {}) => ({ ...enterFinalReview(loop(), ENTER, AT), ...patch })
  const reviewed = (ticketKeys: string[]): AutoWorld['review'] => ({ status: 'ticketed', ticketKeys })
  const END: AutoStep = { kind: 'finishFinalReview', tip: 'sha-tip', then: 'report' }

  it('the architecture pass runs first; its findings are fixed and merged before the regular reviewers read', () => {
    const asked = final({ reviewRequestedAt: AT, reviewKey: 'R-1' })
    expect(planStep(asked, world({ review: { status: 'reviewing', ticketKeys: [] } }))).toEqual({ kind: 'wait', pending: ['R-1'] })
    expect(planStep(asked, world({ review: reviewed(['T-7']), tickets: [t('T-7')] }))).toEqual({ kind: 'enterFix', tickets: ['T-7'] })
    const fixing = final({ phase: 'arch-fixing', fixTickets: ['T-7'], archTickets: ['T-7'], archReviewKey: 'R-1', dispatched: { 'T-7': AT } })
    expect(planStep(fixing, world({ tickets: [done('T-7')], prs: [{ key: 'PR-1', ticketKey: 'T-7', status: 'open' }] }))).toEqual({ kind: 'enterMerge', prs: ['PR-1'] })
    const merged = final({ phase: 'arch-merging', prs: ['PR-1'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] }, archReviewKey: 'R-1' })
    expect(planStep(merged, world({ prs: [{ key: 'PR-1', ticketKey: 'T-7', status: 'merged' }] }))).toEqual({ kind: 'enterReview' })
    // Nothing architectural to fix: straight on to the regular reviewers.
    expect(planStep(asked, world({ review: reviewed([]) }))).toEqual({ kind: 'enterReview' })
  })

  it('its AFK findings are fixed and merged before the run ends; a HITL finding stays open and holds nothing', () => {
    const tickets = [t('T-8', { status: 'in_progress', frontier: false, claimed: true }), t('T-9', { hitl: true })]
    const fixing = final({ phase: 'fixing', fixTickets: ['T-8', 'T-9'], reviewKey: 'R-2', dispatched: { 'T-8': AT } })
    // The AFK fix is still out: wait for it.
    expect(planStep(fixing, world({ tickets }))).toMatchObject({ kind: 'wait', pending: ['T-8', 'T-9'] })
    // Fixed: its PR is merged, the HITL finding still open.
    const fixed = [t('T-8', { status: 'done', frontier: false }), t('T-9', { hitl: true })]
    expect(planStep(fixing, world({ tickets: fixed, prs: [{ key: 'PR-2', ticketKey: 'T-8', status: 'open' }] }))).toEqual({ kind: 'enterMerge', prs: ['PR-2'] })
    const merged = final({ phase: 'merging-fixes', fixTickets: ['T-8', 'T-9'], prs: ['PR-2'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } })
    expect(planStep(merged, world({ tickets: fixed, prs: [{ key: 'PR-2', ticketKey: 'T-8', status: 'merged' }] }))).toEqual(END)
  })

  it('ends at once when the reviewers agree on nothing, and its fix merges run the full gate', () => {
    const asked = final({ phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-2', archReviewKey: 'R-1' })
    expect(planStep(asked, world({ review: reviewed([]) }))).toEqual(END)
    expect(sweepVerify(final({ phase: 'merging-fixes' }), { tickets: [] })).toBe('full')
  })

  it('a red tip after its fix merge goes back into the fix phase, like any review\'s', () => {
    const red = final({ phase: 'merging-fixes', fixTickets: ['T-8'], prs: ['PR-2'], mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [], verify: { status: 'red', scope: 'full', summary: 'unit', tickets: ['T-12'], failed: ['unit'] } } })
    const w = world({ tickets: [done('T-8'), t('T-12')], prs: [{ key: 'PR-2', ticketKey: 'T-8', status: 'merged' }] })
    expect(planStep(red, w)).toEqual({ kind: 'enterFix', tickets: ['T-12'], tip: true })
  })

  it('a plan that had a ticket left open ends "plan-finished", as it would have; a finished one writes its report', () => {
    const open = { ...enterFinalReview(planAtEnd(), { ...ENTER, report: false }, AT), phase: 'reviewing' as const, reviewRequestedAt: AT, reviewKey: 'R-2' }
    expect(planStep(open, world({ review: reviewed([]) }))).toEqual({ ...END, then: 'plan-finished' })
    const noReport = final({ phase: 'reviewing', reviewRequestedAt: AT, reviewKey: 'R-2', final: { base: 'sha-base', after: 'loop', report: false, startedAt: AT } })
    expect(planStep(noReport, world({ review: reviewed([]) }))).toEqual({ ...END, then: 'complete' })
  })

  it('has six phases of its own to show', () => {
    expect(FINAL_REVIEW_PHASES.map((p) => p.phase)).toEqual(['arch-reviewing', 'arch-fixing', 'arch-merging', 'reviewing', 'fixing', 'merging-fixes'])
  })
})

describe('the final review — ending it', () => {
  const running = (patch: Partial<AutoLoop> = {}) => ({
    ...enterFinalReview(loop(), ENTER, AT),
    phase: 'merging-fixes' as const,
    reviewKey: 'R-2',
    archReviewKey: 'R-1',
    archTickets: ['T-7'],
    fixTickets: ['T-8', 'T-9'],
    ...patch,
  })

  it('becomes the build\'s finalReview and a history record of its own, then the outcome report runs — and the push after it', () => {
    const s = finishFinalReview(running(), 'sha-fixed', later(30), 'sha-read')
    expect(s.finalReview).toEqual({ base: 'sha-base', tip: 'sha-fixed', head: 'sha-read', reviewKey: 'R-2', archReviewKey: 'R-1', fixTickets: ['T-7', 'T-8', 'T-9'], startedAt: AT, endedAt: later(30) })
    expect(s.history.at(-1)).toMatchObject({ final: true, tickets: [], fixTickets: ['T-7', 'T-8', 'T-9'], reviewKey: 'R-2', archReviewKey: 'R-1', startedAt: AT, endedAt: later(30) })
    expect(s).toMatchObject({ enabled: true, phase: 'reporting', final: null, ended: null })
    // The report is in → the run completes, and a run that completes is pushed.
    expect(planStep({ ...s, reportDispatchedAt: AT, reportedAt: AT }, world())).toEqual({ kind: 'complete' })
    expect(shipsOnEnd('complete')).toBe(true)
  })

  it('with no report to write the run ends there — the caller pushes — and keeps what it reviewed', () => {
    const s = finishFinalReview(running({ final: { base: 'sha-base', after: 'plan', report: false, startedAt: AT } }), 'sha-fixed', later(30))
    expect(s).toMatchObject({ enabled: false, phase: 'idle', final: null, ended: { reason: 'plan-finished', at: later(30) } })
    expect(s.finalReview!.tip).toBe('sha-fixed')
    expect(shipsOnEnd('plan-finished')).toBe(true)
  })

  it('the next run carries it: nothing landed since → no second review; survives the disk', () => {
    const ended = finishFinalReview(running(), 'sha-fixed', later(30))
    const next = { ...newAutoLoop(later(60), ended), enabled: true }
    expect(next.finalReview).toEqual(ended.finalReview)
    expect(planStep(next, world({ tickets: [done('T-1')], tip: 'sha-fixed' }))).toEqual({ kind: 'enterReport' })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(next)))!.finalReview).toEqual(ended.finalReview)
  })
})

// ── The base, off real repos: where the branch's own work starts ────────────

describe('the final review\'s base — integrationBaseSha', () => {
  let root: string
  let repo: string
  let integrationBaseSha: typeof import('../server/utils/autoLoop').integrationBaseSha
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (file: string, text: string) => {
    writeFileSync(join(repo, file), text)
    git('add', file)
    git('commit', '-q', '-m', `${file}: ${text.trim()}`)
  }
  const project = (patch: Record<string, unknown>) => ({ id: 'p1', key: 'PROJ-1', repo, integrationBranch: '', integrationBase: '', ...patch }) as any
  const store = { projects: [], prs: [], tickets: [] } as any

  beforeAll(async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    ;({ integrationBaseSha } = await import('../server/utils/autoLoop'))
    root = realpathSync(mkdtempSync(join(tmpdir(), 'final-review-')))
    const origin = join(root, 'origin.git')
    repo = join(root, 'clone')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' })
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('config', 'commit.gpgsign', 'false')
    git('checkout', '-q', '-b', 'main')
    commit('app.txt', 'init\n')
    git('push', '-q', '-u', 'origin', 'main')
    git('remote', 'set-head', 'origin', 'main')
    // The upstream build, then the build stacked on it — each with work of its own.
    git('checkout', '-q', '-b', 'proj/up')
    commit('up.txt', 'upstream work\n')
    git('push', '-q', '-u', 'origin', 'proj/up')
    git('checkout', '-q', '-b', 'proj/stack')
    commit('stack.txt', 'stacked work\n')
    git('checkout', '-q', 'main')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('a build off the default branch is read from where it left it', async () => {
    expect(await integrationBaseSha(store, project({ integrationBranch: 'proj/up' }))).toBe(git('rev-parse', 'main'))
  })

  it('a stacked build is read from its slice base, not the default branch', async () => {
    const base = await integrationBaseSha(store, project({ integrationBranch: 'proj/stack', integrationBase: 'proj/up' }))
    expect(base).toBe(git('rev-parse', 'proj/up'))
    expect(base).not.toBe(git('rev-parse', 'main'))
  })

  it('is null when the repo is not there — the run then ends without the review', async () => {
    expect(await integrationBaseSha(store, project({ repo: join(root, 'nope'), integrationBranch: 'proj/up' }))).toBeNull()
  })
})
