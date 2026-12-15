// A build's final review as its recorded verdict (TICK-1226): the reading of
// `project.auto.finalReview` (app/utils/finalReview.ts) and what a graph
// briefing says about an upstream build's final review (assembleBriefing).
import { describe, expect, it } from 'vitest'
import { coerceAutoLoop, TIP_RED_LABEL, type FinalReviewRecord } from '../app/utils/autoLoop'
import { finalReviewChip, finalReviewFact, finalReviewSummary, finalVerdict, staleSentence, type FinalReviewFact } from '../app/utils/finalReview'
import { assembleBriefing, nodeRepo, type Graph, type GraphNode, type ProjectFacts } from '../app/utils/graphs'

const record = (patch: Partial<FinalReviewRecord> = {}): FinalReviewRecord => ({
  base: 'sha-base',
  tip: 'sha-tip',
  head: 'sha-head',
  reviewKey: 'R-2',
  archReviewKey: 'R-1',
  fixTickets: ['TICK-8', 'TICK-3'],
  startedAt: '2026-12-01T10:00:00.000Z',
  endedAt: '2026-12-01T11:00:00.000Z',
  ...patch,
})
const auto = (finalReview: FinalReviewRecord | null, final: { base: string } | null = null) => ({ finalReview, final: final ? { ...final, after: 'loop' as const, report: false, startedAt: '' } : null })
const t = (key: string, status: string) => ({ key, status })

describe('finalVerdict', () => {
  it('reads the verdict off the fix tickets it filed', () => {
    expect(finalVerdict([], () => undefined)).toEqual({ verdict: 'clean', findings: [], open: [] })
    expect(finalVerdict(['TICK-1', 'TICK-2'], (k) => t(k, 'done'))).toEqual({ verdict: 'fixed', findings: ['TICK-1', 'TICK-2'], open: [] })
    expect(finalVerdict(['TICK-10', 'TICK-2', 'TICK-3'], (k) => t(k, k === 'TICK-3' ? 'merged' : 'todo')).open).toEqual(['TICK-2', 'TICK-10'])
  })
  it('counts a deleted ticket as nothing left open', () => {
    expect(finalVerdict(['TICK-1'], () => undefined)).toEqual({ verdict: 'fixed', findings: ['TICK-1'], open: [] })
  })
  it('leaves out a red tip\'s fix tickets — the merge sweep filed them, not a reviewer', () => {
    const red = { key: 'TICK-5', status: 'todo', labels: [TIP_RED_LABEL] }
    expect(finalVerdict(['TICK-5'], () => red)).toEqual({ verdict: 'clean', findings: [], open: [] })
    expect(finalVerdict(['TICK-5', 'TICK-6'], (k) => (k === 'TICK-5' ? red : t(k, 'done')))).toEqual({ verdict: 'fixed', findings: ['TICK-6'], open: [] })
  })
})

describe('finalReviewFact', () => {
  it('a build with none yet says so', () => {
    expect(finalReviewFact({ auto: null, tickets: [] })).toEqual({ running: false, last: null, branchTip: null, stale: false })
    expect(finalReviewFact({ auto: auto(null, { base: 'b' }), tickets: [] })).toMatchObject({ running: true, last: null })
  })

  it('carries when it ran, the head it read, its verdict and the findings still open', () => {
    const f = finalReviewFact({ auto: auto(record()), tickets: [t('TICK-3', 'done'), t('TICK-8', 'in_progress')], branchTip: 'sha-tip' })
    expect(f.last).toEqual({
      startedAt: '2026-12-01T10:00:00.000Z',
      endedAt: '2026-12-01T11:00:00.000Z',
      head: 'sha-head',
      tip: 'sha-tip',
      base: 'sha-base',
      reviewKey: 'R-2',
      archReviewKey: 'R-1',
      verdict: 'findings-open',
      findings: 2,
      openFindings: ['TICK-8'],
    })
    expect(f.stale).toBe(false)
  })

  it('flags a branch that moved after it as reviewed at an older head — only when the tip is known', () => {
    const moved = finalReviewFact({ auto: auto(record()), tickets: [], branchTip: 'sha-later' })
    expect(moved.stale).toBe(true)
    expect(staleSentence(moved)).toBe('The branch has moved since — reviewed at an older head (sha-tip; the tip is now sha-lat).')
    expect(finalReviewFact({ auto: auto(record()), tickets: [], branchTip: null }).stale).toBe(false)
  })

  it('keeps the head across the disk, and reads an older record (no head) as unknown', () => {
    const raw = JSON.parse(JSON.stringify({ finalReview: record() }))
    expect(coerceAutoLoop(raw)!.finalReview!.head).toBe('sha-head')
    const { head: _, ...old } = record()
    expect(coerceAutoLoop({ finalReview: old })!.finalReview!.head).toBe('')
  })

  it('summarises and chips it', () => {
    const f = finalReviewFact({ auto: auto(record({ fixTickets: [] })), tickets: [], branchTip: 'sha-tip' })
    expect(finalReviewSummary(f.last!)).toBe('2026-12-01, read sha-hea: clean — no findings')
    expect(finalReviewChip(f)).toMatchObject({ text: 'final review: clean — no findings', tone: 'success' })
    const moved = finalReviewFact({ auto: auto(record()), tickets: [t('TICK-3', 'todo')], branchTip: 'sha-later' })
    expect(finalReviewChip(moved)).toMatchObject({ text: 'final review: findings open (1) · older head', tone: 'warning' })
    expect(finalReviewChip(finalReviewFact({ auto: null, tickets: [] }))).toMatchObject({ text: 'no final review yet', tone: 'warning' })
    expect(finalReviewChip(null)).toBeNull()
  })
})

// ── The briefing ──

const node = (id: string, mode: string, projectId: string | null = null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId, title: id.toUpperCase(), note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})
const graph = (nodes: GraphNode[], edges: Array<[string, string]>): Graph => ({
  id: 'g1', key: 'G-1', title: 'Big thing', description: '', repo: '/r', nodes, edges: edges.map(([from, to]) => ({ from, to, reason: '' as const, why: '' })), run: null, createdAt: '', updatedAt: '',
})
const facts = (id: string, key: string, finalReview: FinalReviewFact | null): ProjectFacts => ({
  id,
  key,
  title: `T${key}`,
  mode: 'standard',
  tickets: { total: 2, done: 2, open: 0, inProgress: [], hitlOpen: [] },
  auto: false,
  integrationBranch: `${key.toLowerCase()}-branch`,
  integrationBase: '',
  outcomeDoc: 'DOC-1',
  review: null,
  finalReview,
  blockedOutside: [],
  rollup: { state: 'merged', number: 5, ci: 'passed' },
  branch: { known: false },
  slice: { state: 'unknown' },
})
const brief = (f: FinalReviewFact | null) => {
  const g = graph([node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], [['a', 'b']])
  return assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map([['p1', facts('p1', 'PROJ-1', f)]]), at: 'now' }).flags.filter((x) => x.nodeId === 'a')
}
const said = (flags: Array<{ level: string; message: string }>, level: string) => flags.filter((f) => f.level === level).map((f) => f.message)

describe('the briefing reads each upstream build\'s final review', () => {
  it('says when a build has none yet', () => {
    expect(said(brief(finalReviewFact({ auto: null, tickets: [] })), 'warning')).toContainEqual("PROJ-1 TPROJ-1 has no final review yet — its work hasn't been reviewed whole.")
  })

  it('says one is still running', () => {
    expect(said(brief(finalReviewFact({ auto: auto(null, { base: 'b' }), tickets: [] })), 'warning')).toContainEqual("PROJ-1 TPROJ-1's final review is still running.")
  })

  it('shows a clean one as info, and warns nothing', () => {
    const flags = brief(finalReviewFact({ auto: auto(record({ fixTickets: [] })), tickets: [], branchTip: 'sha-tip' }))
    expect(said(flags, 'info')).toContainEqual("PROJ-1 TPROJ-1's final review, 2026-12-01, read sha-hea: clean — no findings.")
    expect(said(flags, 'warning')).toEqual([])
  })

  it('warns about the findings it left open and a head that moved since', () => {
    const flags = brief(finalReviewFact({ auto: auto(record()), tickets: [t('TICK-3', 'todo'), t('TICK-8', 'done')], branchTip: 'sha-later' }))
    expect(said(flags, 'warning')).toEqual([
      "PROJ-1 TPROJ-1's final review left 1 finding open: TICK-3.",
      'PROJ-1 TPROJ-1: its branch has moved since — reviewed at an older head (sha-tip; the tip is now sha-lat).',
    ])
  })

  it('says nothing of a final review for a project that is no build', () => {
    const g = graph([node('a', 'plan', 'p1'), node('b', 'standard', 'p2')], [['a', 'b']])
    const f = { ...facts('p1', 'PROJ-1', null), mode: 'plan' }
    const msgs = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map([['p1', f]]), at: 'now' }).flags.map((x) => x.message)
    expect(msgs.some((m) => m.includes('final review'))).toBe(false)
  })
})
