import { createError } from 'h3'
import { describe, expect, it, vi } from 'vitest'
import type { Graph, GraphNode } from '../app/utils/graphs'
import { planSendBack, SEND_BACK_RULES, SENT_BACK_LABEL, sendBackDraft, type SendBackSource } from '../app/utils/reviewHandoff'
import { sendBackFindings, sendBackPlace } from '../server/utils/reviewHandoff'
import type { Project, Store, Ticket } from '../server/utils/store'

vi.stubGlobal('createError', createError)

// Send back — a plan review's picked findings become decision tickets on its
// plan, once each. A PR review sends nothing to the build before it in a graph;
// what it sent while it did is left as it was.

const BASE = 'https://jticket.local'
const TS = '2026-11-12T10:00:00.000Z'

const node = (id: string, mode: string, projectId: string | null): GraphNode => ({
  id, mode, projectId, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null,
})
const graph = (nodes: GraphNode[], edges: Array<[string, string]>): Graph => ({
  id: 'g1', key: 'G-1', title: 'Checkout', description: '', repo: '/r', nodes, edges: edges.map(([from, to]) => ({ from, to })), createdAt: TS, updatedAt: TS,
})
const proj = (id: string, key: string, mode: string, integrationBranch = ''): Project =>
  ({ id, key, title: `${key} title`, mode, repo: '/r', integrationBranch, integrationBase: '', share: null, prReview: null }) as unknown as Project

const findingTicket = (key: string, over: Partial<SendBackSource> = {}): SendBackSource & Ticket =>
  ({
    id: `id-${key}`,
    key,
    title: `Finding ${key}`,
    description: '**Severity:** high · **Category:** correctness · **Where:** `src/a.ts:4`\n\nIt breaks.\n\n---\nA record, not work: every reviewer raised this in the plan review.',
    labels: ['hitl', 'jreview', 'review:finding', 'severity:high', 'category:correctness'],
    finding: { review: 'rv', id: 'f1', severity: 'high', category: 'correctness', file: 'src/a.ts', line: 4 },
    status: 'todo',
    projectId: 'pr',
    owner: '',
    origin: '',
    ...over,
  }) as SendBackSource & Ticket

describe('planSendBack', () => {
  it('sends findings, skips ones already sent, refuses the rest, once per key', () => {
    const tickets = [
      findingTicket('TICK-1'),
      findingTicket('TICK-2', { sentBack: { ticketId: 'fix-2', ticketKey: 'TICK-9', projectId: 'pb', at: TS } }),
      findingTicket('TICK-3', { sentBack: { ticketId: 'gone', ticketKey: 'TICK-8', projectId: 'pb', at: TS } }),
      findingTicket('TICK-4', { labels: ['hitl'], finding: undefined }),
    ]
    const plan = planSendBack({ keys: ['TICK-1', 'tick-1', 'TICK-2', 'TICK-3', 'TICK-4', 'TICK-77'], tickets, ticketExists: (id) => id === 'fix-2', projectKey: 'PROJ-3' })
    expect(plan.send.map((t) => t.key)).toEqual(['TICK-1', 'TICK-3'])
    expect(plan.already).toEqual([{ key: 'TICK-2', ticketKey: 'TICK-9' }])
    expect(plan.refused.map((r) => r.key)).toEqual(['TICK-4', 'TICK-77'])
  })

  it('treats a hand-labelled finding (no record) as a finding', () => {
    const plan = planSendBack({ keys: ['TICK-5'], tickets: [findingTicket('TICK-5', { finding: undefined })], ticketExists: () => false, projectKey: 'PROJ-3' })
    expect(plan.send).toHaveLength(1)
  })
})

describe('sendBackDraft', () => {
  const ctx = { rule: SEND_BACK_RULES.planreview!, review: { key: 'PROJ-3', title: 'Plan review · A' }, base: BASE }
  it('carries the title, the description without the record-only footer, and a link back', () => {
    const d = sendBackDraft(findingTicket('TICK-1'), ctx)
    expect(d.title).toBe('Finding TICK-1')
    expect(d.type).toBe('decision')
    expect(d.labels).toEqual(['hitl', SENT_BACK_LABEL, 'severity:high', 'category:correctness'])
    expect(d.description).toContain('`src/a.ts:4`')
    expect(d.description).toContain('It breaks.')
    expect(d.description).not.toMatch(/A record, not work/)
    expect(d.description).toContain(`[TICK-1](${BASE}/tickets/TICK-1)`)
    expect(d.description).toContain(`${BASE}/projects/PROJ-3?tab=review`)
    expect(d.acceptanceCriteria.length).toBe(1)
  })
  it('puts the location in front when the description does not name it', () => {
    const d = sendBackDraft(findingTicket('TICK-1', { description: 'Just words.' }), ctx)
    expect(d.description.startsWith('**Where:** `src/a.ts:4`')).toBe(true)
  })
})

describe('sendBackFindings on a store', () => {
  const setup = () => {
    const plan = proj('pp', 'PROJ-1', 'plan')
    const review = { ...proj('pr', 'PROJ-3', 'planreview'), planReview: { planProjectId: 'pp', runs: [] } } as Project
    return {
      projects: [plan, review],
      tickets: [findingTicket('TICK-1'), findingTicket('TICK-2')],
      docs: [],
      prs: [],
      graphs: [],
      counters: { project: 3, ticket: 10, doc: 0, pr: 0, graph: 1 },
    } as unknown as Store
  }

  it('files one ticket per finding on the plan and records it on the finding', () => {
    const store = setup()
    const res = sendBackFindings(store, 'PROJ-3', { ticketKeys: ['TICK-1', 'TICK-2'] }, TS, BASE)
    expect(res.target.key).toBe('PROJ-1')
    expect(res.sent.map((s) => s.key)).toEqual(['TICK-1', 'TICK-2'])
    const made = store.tickets.filter((t) => t.projectId === 'pp')
    expect(made).toHaveLength(2)
    expect(made[0]).toMatchObject({ type: 'decision', status: 'todo', title: 'Finding TICK-1' })
    expect(made[0]!.labels).not.toContain('review:finding')
    expect(made[0]!.finding).toBeUndefined()
    const f1 = store.tickets.find((t) => t.key === 'TICK-1')!
    expect(f1.sentBack).toEqual({ ticketId: made[0]!.id, ticketKey: made[0]!.key, projectId: 'pp', at: TS })
  })

  it('is idempotent: sending again files nothing', () => {
    const store = setup()
    sendBackFindings(store, 'PROJ-3', { ticketKeys: ['TICK-1'] }, TS, BASE)
    const again = sendBackFindings(store, 'PROJ-3', { ticketKeys: ['TICK-1'] }, TS, BASE)
    expect(again.sent).toEqual([])
    expect(again.already).toHaveLength(1)
    expect(store.tickets.filter((t) => t.projectId === 'pp')).toHaveLength(1)
  })

  it('is not offered for a project that is no plan review', () => {
    const store = setup()
    expect(sendBackPlace(store, store.projects[0]!).why).toMatch(/only a plan review sends findings back/)
  })

  it('refuses an empty pick', () => {
    expect(() => sendBackFindings(setup(), 'PROJ-3', { ticketKeys: [] }, TS, BASE)).toThrow(/ticketKeys/)
  })
})

describe('a PR review after a build in a graph', () => {
  // A review from before the rule went: one finding already sent back to the build, one not.
  const setup = () => {
    const build = proj('pb', 'PROJ-1', 'standard', 'proj/PROJ-1-a')
    const review = proj('pr', 'PROJ-3', 'prreview')
    const sentBack = { ticketId: 'fix-1', ticketKey: 'TICK-9', projectId: 'pb', at: TS }
    return {
      projects: [build, review],
      tickets: [
        findingTicket('TICK-1', { sentBack }),
        findingTicket('TICK-2'),
        { id: 'fix-1', key: 'TICK-9', projectId: 'pb', labels: ['afk', SENT_BACK_LABEL], status: 'todo' } as unknown as Ticket,
      ],
      docs: [],
      prs: [],
      graphs: [graph([node('b', 'standard', 'pb'), node('r', 'prreview', 'pr')], [['b', 'r']])],
      counters: { project: 3, ticket: 10, doc: 0, pr: 0, graph: 1 },
    } as unknown as Store
  }

  it('is not offered Send back to that build', () => {
    const store = setup()
    expect(sendBackPlace(store, store.projects[1]!)).toMatchObject({ offered: false, target: null, why: expect.stringMatching(/only a plan review sends findings back/) })
  })

  it('refuses a send, filing nothing and leaving what was sent before as it was', () => {
    const store = setup()
    const before = structuredClone(store)
    expect(() => sendBackFindings(store, 'PROJ-3', { ticketKeys: ['TICK-2'] }, TS, BASE)).toThrow(/only a plan review sends findings back/)
    expect(store).toEqual(before)
  })
})
