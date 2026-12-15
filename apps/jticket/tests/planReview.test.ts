import { createError } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import { assembleBriefing, nodeRepo, type Graph, type GraphNode, type ProjectFacts } from '../app/utils/graphs'
import {
  coercePlanReview,
  PLAN_FINDING_ACCEPTANCE,
  planReviewApproveState,
  planReviewDone,
  planReviewerPrompt,
  planReviewStartProblem,
  planReviewVerdict,
  type PlanUnderReview,
} from '../app/utils/planReview'
import { isReviewProject, reviewNeedsPr, settleRun } from '../app/utils/prReview'
import { projectTypeLabel } from '../app/utils/projectType'
import { isRecordOnly } from '../app/utils/reviewFindings'
import { isPlanReview, reviewTargetLabel, type Finding, type Review } from '../app/utils/reviewTypes'
import { planFactOf, planReviewChangedAt, planReviewStateOf, planUnderReview } from '../server/utils/planReview'
import { reviewerPrompt, triagePrompt } from '../server/utils/reviewHerdr'
import { agreementTicketDescription, fileAgreementFindings } from '../server/utils/reviewTickets'
import type { Project, Store, Ticket } from '../server/utils/store'

vi.stubGlobal('createError', createError)

// A plan reviews its own spec and ticket plan before Approve: the review
// engine's agreement review with the subject set to the plan — no diff — and
// the plan as its project, so the agreed findings are filed on the plan as
// HITL decision tickets. Approve warns when no review read the drafts it
// moves, and approves all the same. Plan review projects (mode 'planreview')
// are retired: none is made any more, one stored before still loads.

const TS = '2026-11-12T10:00:00.000Z'
const LATER = '2026-11-12T11:00:00.000Z'
const BASE = 'https://jticket.local'

const proj = (id: string, key: string, mode: string, extra: Partial<Project> = {}): Project =>
  ({ id, key, title: `${key} title`, description: '', mode, repo: '/r', integrationBranch: '', integrationBase: '', share: null, prompts: {}, createdAt: TS, updatedAt: TS, ...extra }) as unknown as Project
const ticket = (id: string, key: string, projectId: string, extra: Partial<Ticket> = {}): Ticket =>
  ({ id, key, title: `${key} title`, description: '', acceptanceCriteria: [], type: 'task', status: 'todo', projectId, labels: [], blockedBy: [], comments: [], createdAt: TS, updatedAt: TS, ...extra }) as unknown as Ticket
const store = (projects: Project[], tickets: Ticket[] = [], extra: Partial<Store> = {}): Store =>
  ({ projects, tickets, docs: [], graphs: [], prs: [], counters: { project: 10, ticket: 50, doc: 5, pr: 0, graph: 2 }, repos: [], ...extra }) as unknown as Store
const node = (id: string, mode: string, projectId: string | null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})
const graph = (nodes: GraphNode[], edges: Array<[string, string]>): Graph => ({
  id: 'g1', key: 'G-1', title: 'G', description: '', repo: '/r', nodes, edges: edges.map(([from, to]) => ({ from, to, reason: '' as const, why: '' })), run: null, createdAt: TS, updatedAt: TS,
})
const specDoc = (updatedAt = TS) => ({ id: 'x', key: 'DOC-4', title: 'Spec', documentKey: 'k', projectId: 'pp', labels: ['spec'], status: 'draft', createdAt: TS, updatedAt })

const plan: PlanUnderReview = { key: 'PROJ-1', title: 'Cart', mode: 'plan', repo: '/r', share: null, drafts: 3, builds: 2, docs: 1, drafting: false }

describe('the plan review record', () => {
  it('coerces what is stored, and reads its state', () => {
    const r = coercePlanReview({ planProjectId: 'pp', runs: [{ n: 1, status: 'done', reviewKey: 'k1', verdict: 'approve', drafts: 3 }, { reviewKey: '' }, { n: 2, status: 'paused', reviewKey: 'k2' }] })!
    expect(r.runs.map((x) => [x.n, x.status, x.drafts, x.builds])).toEqual([[1, 'done', 3, 0], [2, 'stopped', 0, 0]])
    expect(planReviewVerdict(r)).toBe('approve')
    expect(planReviewDone(r)).toBe(false)
    expect(coercePlanReview(null)).toBeNull()
    expect(coercePlanReview({})).toEqual({ planProjectId: '', runs: [] })
  })

  it('settles a plan review run like a PR review run', () => {
    const runs = coercePlanReview({ planProjectId: 'pp', runs: [{ n: 1, status: 'running', reviewKey: 'k1', startedAt: TS }] })!.runs
    const done = settleRun(runs, 'k1', 'done', 'later', 'request-changes')
    expect(done[0]).toMatchObject({ status: 'done', verdict: 'request-changes', endedAt: 'later', drafts: 0 })
    expect(settleRun(done, 'k1', 'stopped', 'x')).toBe(done)
  })

  it('still loads a retired plan review project as a review project whose tickets are records', () => {
    expect(isReviewProject({ mode: 'planreview' })).toBe(true)
    expect(reviewNeedsPr({ mode: 'planreview', prReview: null })).toBe(false)
    expect(projectTypeLabel('planreview')).toBe('Plan review')
    expect(isRecordOnly({ key: 'TICK-8', labels: [] }, 'planreview')).toBe(true)
    // A plan's own finding tickets are decisions, not records.
    expect(isRecordOnly({ key: 'TICK-9', labels: ['hitl', 'review:finding'] }, 'plan')).toBe(false)
  })
})

describe('before Approve — where the review stands against the drafts', () => {
  const run = (n: number, status: string, startedAt: string) => ({ n, status, reviewKey: `k${n}`, startedAt })
  const rec = (...runs: ReturnType<typeof run>[]) => coercePlanReview({ planProjectId: 'pp', runs })

  it('warns when no review has come back — none started, or every one stopped', () => {
    for (const r of [null, rec(), rec(run(1, 'stopped', TS))]) {
      const s = planReviewApproveState(r, TS)
      expect(s).toMatchObject({ status: 'none', run: null })
      expect(s.warning).toMatch(/hasn't been reviewed/)
    }
  })

  it('warns while one is still out, naming it', () => {
    const s = planReviewApproveState(rec(run(1, 'done', TS), run(2, 'running', LATER)), LATER)
    expect(s).toMatchObject({ status: 'running', runs: 2, run: { reviewKey: 'k2' } })
    expect(s.warning).toMatch(/k2 is still running/)
  })

  it('warns when the spec or a draft changed after the last review started', () => {
    const s = planReviewApproveState(rec(run(1, 'done', TS)), LATER)
    expect(s).toMatchObject({ status: 'stale', run: { reviewKey: 'k1' } })
    expect(s.warning).toMatch(/k1\) read an older draft/)
  })

  it('says nothing when the last review read the drafts as they are', () => {
    expect(planReviewApproveState(rec(run(1, 'done', LATER)), TS)).toEqual({ status: 'current', run: expect.objectContaining({ reviewKey: 'k1' }), runs: 1, warning: '' })
    expect(planReviewApproveState(rec(run(1, 'done', TS)), '').warning).toBe('')
  })

  it('reads the newest change from the plan\'s docs and the drafts it still holds', () => {
    const planP = proj('pp', 'PROJ-1', 'plan', { planReview: coercePlanReview({ planProjectId: 'pp', runs: [run(1, 'done', '2026-11-12T10:30:00.000Z')] }) })
    const s = store([planP], [
      ticket('d1', 'TICK-1', 'pp', { plannedFor: 'b1', updatedAt: TS }),
      ticket('q', 'TICK-3', 'pp', { updatedAt: LATER }), // a plan ticket, not a draft: not what Approve moves
      ticket('m', 'TICK-4', 'other', { updatedAt: LATER }), // approved already, moved out
    ], { docs: [specDoc(TS)] as any })
    expect(planReviewChangedAt(s, planP)).toBe(TS)
    expect(planReviewStateOf(s, planP).status).toBe('current')
    s.tickets[0]!.updatedAt = LATER
    expect(planReviewStateOf(s, planP).status).toBe('stale')
    s.tickets[0]!.updatedAt = TS
    ;(s.docs as any).push({ ...specDoc(LATER), id: 'y', key: 'DOC-5', labels: [] }) // a decision doc revised
    expect(planReviewStateOf(s, planP).status).toBe('stale')
    expect(planReviewChangedAt(store([proj('pp', 'PROJ-1', 'plan')]), planP)).toBe('')
  })
})

describe('the start decision', () => {
  it('starts a plan with a ticket plan, or with docs to read', () => {
    expect(planReviewStartProblem({ plan })).toBeNull()
    expect(planReviewStartProblem({ plan: { ...plan, drafts: 0, builds: 0 } })).toBeNull()
  })

  it('refuses what has nothing to review, or no one to review it', () => {
    const msg = (input: Parameters<typeof planReviewStartProblem>[0]) => planReviewStartProblem(input)?.message ?? ''
    expect(msg({ plan: { ...plan, mode: 'standard' } })).toMatch(/not a plan project/)
    expect(msg({ plan: { ...plan, mode: 'planreview' } })).toMatch(/not a plan project/)
    expect(msg({ plan: { ...plan, repo: '' } })).toMatch(/no repo/)
    expect(msg({ plan: { ...plan, drafting: true } })).toMatch(/still drafting/)
    expect(msg({ plan: { ...plan, drafts: 0, builds: 0, docs: 0 } })).toMatch(/no ticket plan and no docs/)
    expect(planReviewStartProblem({ plan, reviewers: 1 })).toMatchObject({ status: 400 })
    expect(msg({ plan: { ...plan, share: { side: 'joiner' } } })).toMatch(/shared with you/)
  })

  it('reads the plan: its drafts, builds and spec, drafts left out of its tickets', () => {
    const planP = proj('pp', 'PROJ-1', 'plan')
    const g = graph([node('n0', 'plan', 'pp'), node('b1', 'standard', null), node('b2', 'standard', null)], [['n0', 'b1'], ['b1', 'b2']])
    const s = store([planP], [ticket('d1', 'TICK-1', 'pp', { plannedFor: 'b1' }), ticket('d2', 'TICK-2', 'pp', { plannedFor: 'b2' }), ticket('q', 'TICK-3', 'pp')], {
      graphs: [g],
      docs: [specDoc()] as any,
    })
    expect(planFactOf(s, planP)).toEqual({ drafts: 2, builds: 2, proposedBuilds: 2, specDoc: 'DOC-4', drafting: false })
    expect(planUnderReview(s, planP)).toMatchObject({ key: 'PROJ-1', mode: 'plan', drafts: 2, builds: 2, docs: 1, share: null })
  })
})

const planReview = (extra: Partial<Review> = {}): Review =>
  ({
    format: 'j-review', version: 1, key: 'plan-cart', title: 'PROJ-1 · plan review 1 · r', repoPath: '/r', branch: '', base: '', pr: null,
    subject: { kind: 'plan', projectKey: 'PROJ-1', title: 'Cart\nplan' }, workdir: '/r', worktree: false, status: 'reviewing',
    reviewers: [{ n: 1, docKey: 'jreview-plan-cart-r1', status: 'queued' }, { n: 2, docKey: 'jreview-plan-cart-r2', status: 'queued' }],
    triage: { docKey: 'jreview-plan-cart-triage', status: 'waiting' }, findings: [], tickets: null, agreement: { loop: 1 }, verify: true, project: 'PROJ-1',
    createdAt: TS, updatedAt: TS, ...extra,
  }) as Review

describe('the reviewer and consensus prompts', () => {
  it('hands a reviewer the plan, not a diff, on one line starting with /jplan-review', () => {
    const p = planReviewerPrompt(planReview(), 2, '/suite/jreview-report/SKILL.md')
    expect(p.startsWith('/jplan-review PROJ-1 ')).toBe(true)
    expect(p).not.toMatch(/\n/)
    expect(p).toContain('GET http://localhost:43000/api/projects/PROJ-1/ticket-plan')
    expect(p).toContain('labelled spec')
    expect(p).toMatch(/read-only/)
    expect(p).toMatch(/files the agreed findings on PROJ-1 as decision tickets/)
    expect(p).not.toMatch(/git diff|fixed point|send.*back/i)
    expect(p).toContain('read /suite/jreview-report/SKILL.md and follow it with review=plan-cart reviewer=2 doc=jreview-plan-cart-r2')
    expect(p).toMatch(/APPROVAL line/)
  })

  it('is what the engine dispatches for a plan review, and the consensus session is the usual one', () => {
    const p = reviewerPrompt(planReview(), 1)
    expect(p.startsWith('/jplan-review PROJ-1 ')).toBe(true)
    expect(p).toMatch(/apps\/jticket\/\.claude\/skills\/jreview-report\/SKILL\.md/)
    expect(triagePrompt(planReview())).toBe('/jreview-consensus plan-cart')
    // A diff review is untouched.
    const diff = reviewerPrompt(planReview({ subject: undefined, branch: 'jreview/pr-3', base: 'origin/main' }), 1)
    expect(diff.startsWith('/code-review')).toBe(true)
  })

  it('labels a plan review by its plan', () => {
    expect(isPlanReview(planReview())).toBe(true)
    expect(reviewTargetLabel(planReview())).toBe('plan PROJ-1')
    expect(reviewTargetLabel({ base: 'origin/main', branch: 'b' })).toBe('origin/main...b')
  })
})

describe('the findings land on the plan', () => {
  const f: Finding = { id: 'f1', title: 'Build "Cart UI" needs the session store from "Auth API"', severity: 'high', category: 'ordering', summary: 'S.', detail: 'D.', reviewers: [1, 2], verdict: 'confirmed' }

  it('describes a plan finding as a decision on the plan, without a file it has none of', () => {
    const d = agreementTicketDescription(planReview(), f, BASE)
    expect(d).not.toMatch(/Where:|PR #|pull request|A record, not work|Send back/)
    expect(d).toMatch(/A review finding: every reviewer \(1, 2\) raised this in the review/)
    expect(d).toContain(`[PROJ-1](${BASE}/projects/PROJ-1)`)
    expect(d).toMatch(/Decide it on this plan.*rerun the review from the Ticket plan tab/)
  })

  it('files each finding on the plan as a HITL decision ticket — and a rerun updates it instead of filing another', () => {
    const planP = proj('pp', 'PROJ-1', 'plan')
    const s = store([planP])
    const first = fileAgreementFindings(s, planP, planReview(), [f], TS, BASE)
    expect(first.created).toHaveLength(1)
    const t = s.tickets[0]!
    expect(t).toMatchObject({ projectId: 'pp', type: 'decision', status: 'todo', acceptanceCriteria: [PLAN_FINDING_ACCEPTANCE] })
    expect(t.labels).toEqual(expect.arrayContaining(['hitl', 'review:finding', 'severity:high', 'category:ordering', 'verdict:confirmed']))
    expect(t.labels).not.toContain('afk')
    expect(t.plannedFor ?? null).toBeNull() // a decision on the plan, never a draft

    const again = fileAgreementFindings(s, planP, planReview({ key: 'plan-cart-2', agreement: { loop: 2 } }), [{ ...f, ticketKey: t.key }], LATER, BASE)
    expect(again).toMatchObject({ created: [], matched: [t.key] })
    expect(s.tickets).toHaveLength(1)
    expect(s.tickets[0]).toMatchObject({ type: 'decision', acceptanceCriteria: [PLAN_FINDING_ACCEPTANCE] })

    // The human rewords the decision while settling it; a rerun keeps their words.
    t.description = 'Reworded by the human.'
    fileAgreementFindings(s, planP, planReview({ key: 'plan-cart-3', agreement: { loop: 3 } }), [{ ...f, summary: 'New.', ticketKey: t.key }], LATER, BASE)
    expect(s.tickets[0]!.description).toBe('Reworded by the human.')
  })
})

const facts = (id: string, key: string, mode: string, extra: Partial<ProjectFacts> = {}): ProjectFacts => ({
  id, key, title: `T${key}`, mode,
  tickets: { total: 2, done: 2, open: 0, inProgress: [], hitlOpen: [] },
  auto: false, integrationBranch: '', integrationBase: '', outcomeDoc: null, review: null, blockedOutside: [],
  rollup: { state: 'no-branch', ci: 'none' }, branch: { known: false }, slice: { state: 'none', reason: 'x' },
  ...extra,
})
const messages = (b: { flags: Array<{ message: string }> }) => b.flags.map((f) => f.message)

// Graphs made before plan review projects were retired keep their nodes; the briefing still reads them.
describe('the briefing around a plan review node an older graph kept', () => {
  const g = graph([node('p', 'plan', 'pp', { enteredAt: 't' }), node('pr', 'planreview', 'prv', { enteredAt: 't' }), node('b', 'standard', null)], [['p', 'pr'], ['pr', 'b']])

  it('before a plan review: the ticket plan, its builds and the spec', () => {
    const ok = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'pr', facts: new Map([['pp', facts('pp', 'PROJ-1', 'plan', { plan: { drafts: 5, builds: 2, proposedBuilds: 2, specDoc: 'DOC-4', drafting: false } })]]), at: 'now' })
    expect(messages(ok)).toEqual(expect.arrayContaining(["PROJ-1 TPROJ-1's ticket plan: 5 drafts across 2 builds (2 still proposed).", "PROJ-1 TPROJ-1's spec is DOC-4."]))
    expect(ok.flags.filter((f) => f.level === 'warning')).toEqual([])
  })

  it("before a build after a plan review: that review's verdict and open findings", () => {
    const review = facts('prv', 'PROJ-2', 'planreview', { tickets: { total: 3, done: 1, open: 2, inProgress: [], hitlOpen: [] }, review: { runs: 1, running: false, verdict: 'request-changes', openFindings: 2 } })
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map([['prv', review]]), at: 'now' })
    expect(messages(b)).toEqual(expect.arrayContaining(["PROJ-2 TPROJ-2's verdict: changes needed.", 'PROJ-2 TPROJ-2 has 2 findings still open.']))
  })
})
