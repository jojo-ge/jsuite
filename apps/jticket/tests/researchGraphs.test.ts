import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Graph, GraphNode } from '../app/utils/graphs'
import type { Doc, Project, Ticket } from '../server/utils/store'

// Research in graphs, on the server, over the real store in the per-worker
// throwaway data root: Move on into a proposed research node, the facts a
// briefing reads off a research upstream, and an outcome's plan or build
// joining the graph after the research. The flags and the node rules are pure
// (tests/graphs.test.ts).

const dispatch = vi.fn()

let storeMod: typeof import('../server/utils/store')
let graphs: typeof import('../server/utils/graphs')
let outcome: typeof import('../server/utils/researchOutcome')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  // The modules read Nitro's auto-imports as globals.
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('herdrAgents', async () => new Map())
  vi.stubGlobal('dispatchProjectSession', dispatch)
  graphs = await import('../server/utils/graphs')
  outcome = await import('../server/utils/researchOutcome')
})

beforeEach(() => dispatch.mockReset())

const node = (id: string, mode: string, projectId: string | null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})

function seed(opts: { inGraph: boolean; nodes?: GraphNode[] } = { inGraph: true }) {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const base = { description: 'The brief', repo: '/tmp/shop', integrationBranch: '', integrationBase: '', starred: false, position: null, hidden: false, share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts }
  store.projects = [
    { ...base, id: 'p9', key: 'PROJ-9', title: 'Rate limits', mode: 'research', research: { outcome: 'Make a plan.' }, researchOutcomes: null } as Project,
    { ...base, id: 'p20', key: 'PROJ-20', title: 'Limiter plan', mode: 'plan' } as Project,
    { ...base, id: 'p21', key: 'PROJ-21', title: 'Limiter build', mode: 'standard' } as Project,
    { ...base, id: 'p22', key: 'PROJ-22', title: 'A TODO list', mode: 'todo' } as Project,
  ]
  store.docs = [{ id: 'd1', key: 'DOC-1', title: 'Token buckets', documentKey: 'doc-1-findings', projectId: 'p9', labels: [], status: 'ready', origin: '', owner: '', createdAt: ts, updatedAt: ts } as Doc]
  store.tickets = [
    { id: 't1', key: 'TICK-1', title: 'Q1', status: 'done', projectId: 'p9', pickedUpAt: ts, labels: [], blockedBy: [], findingsDoc: { docId: 'd1', docKey: 'DOC-1', documentKey: 'doc-1-findings', url: '/e/doc-1-findings' } },
    { id: 't2', key: 'TICK-2', title: 'Q2', status: 'todo', projectId: 'p9', pickedUpAt: null, labels: [], blockedBy: [], findingsDoc: null },
  ] as unknown as Ticket[]
  const g: Graph = {
    id: 'g1', key: 'G-1', title: 'Limits', description: '', repo: '/tmp/shop',
    nodes: opts.nodes ?? (opts.inGraph ? [node('r', 'research', 'p9', { enteredAt: ts })] : []),
    edges: [], run: null, createdAt: ts, updatedAt: ts,
  }
  store.graphs = [g]
  storeMod.saveStore(store)
}
const graph = () => storeMod.loadStore().graphs.find((g) => g.key === 'G-1')!

describe('Move on into a proposed research node', () => {
  it('creates an empty research project in the graph\'s codebase, the note as its brief, and starts nothing', async () => {
    seed({ inGraph: false, nodes: [node('q', 'research', null, { title: 'Ask around', note: 'Which limiter fits?' })] })
    const res = await graphs.enterGraphNode('G-1', 'q', {})
    expect(res.created).toBe(true)
    expect(res.project).toMatchObject({ mode: 'research', repo: '/tmp/shop', title: 'Ask around', description: 'Which limiter fits?', research: { outcome: '' } })
    expect(res.project.auto ?? null).toBeNull()
    const n = graph().nodes[0]!
    expect(n).toMatchObject({ mode: 'research', projectId: res.project.id })
    expect(n.enteredAt).toBeTruthy()
    expect(storeMod.loadStore().tickets.filter((t) => t.projectId === res.project.id)).toEqual([])
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('a research node survives a reload as research', async () => {
    seed()
    expect(graph().nodes[0]!.mode).toBe('research')
    expect(graphs.graphView(storeMod.loadStore(), graph()).nodes[0]).toMatchObject({ type: 'Research', tickets: { total: 2, done: 1 } })
  })
})

describe('the briefing after research', () => {
  it('reads the research\'s findings, outcomes and missing tickets', async () => {
    seed({ inGraph: true, nodes: [node('r', 'research', 'p9', { enteredAt: 't' }), node('p', 'plan', 'p20')] })
    const store = storeMod.loadStore()
    store.graphs[0]!.edges = [{ from: 'r', to: 'p', reason: '', why: '' }]
    storeMod.saveStore(store)
    const b = await graphs.graphBriefing(storeMod.loadStore(), graph(), 'p')
    expect(b.upstreams[0]!.project!.research).toMatchObject({
      instruction: 'Make a plan.',
      findings: [{ docKey: 'DOC-1', title: 'Token buckets', tickets: ['TICK-1'] }],
      outcomes: [],
      missing: [{ key: 'TICK-2', why: 'open' }],
      runOn: false,
      outcomeRunning: false,
    })
    expect(b.flags.filter((f) => f.level === 'warning').map((f) => f.message)).toEqual(expect.arrayContaining([
      expect.stringContaining('has produced no outcome yet'),
      expect.stringContaining('still open: TICK-2'),
    ]))
  })
})

describe('an outcome\'s projects join the graph', () => {
  /** Mark an outcome session out on PROJ-9, started at `startedAt`. */
  function markOut(startedAt: string, sessionId = 's') {
    const store = storeMod.loadStore()
    store.projects.find((p) => p.key === 'PROJ-9')!.researchOutcomes = { running: { agent: 'a', paneId: 'p', sessionId, startedAt }, records: [] }
    storeMod.saveStore(store)
  }

  it('puts each plan or build the outcome made directly after the research node', async () => {
    seed()
    markOut('2000-01-01T00:00:00.000Z')
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 's', summary: 'A plan and a build.', documents: ['DOC-1'], projects: ['PROJ-20', 'PROJ-21', 'PROJ-22'] })
    expect(res.linked.map((l) => l.project)).toEqual(['PROJ-20', 'PROJ-21'])
    const g = graph()
    const after = g.nodes.filter((n) => n.projectId === 'p20' || n.projectId === 'p21')
    expect(after.map((n) => [n.mode, n.enteredAt])).toEqual([['plan', null], ['standard', null]])
    expect(g.edges).toEqual(after.map((n) => ({ from: 'r', to: n.id, reason: '', why: '' })))
    // A second report naming the same projects adds nothing: a project sits in one node.
    markOut('2000-01-01T00:00:00.000Z')
    expect((await outcome.recordResearchOutcome('PROJ-9', { session: 's', projects: ['PROJ-20'] })).linked).toEqual([])
    expect(graph().nodes).toHaveLength(3)
  })

  it('links only what the session made since it started — not a project that already existed', async () => {
    seed()
    const store = storeMod.loadStore()
    const research = store.projects.find((p) => p.key === 'PROJ-9')!
    research.researchOutcomes = { running: { agent: 'a', paneId: 'p', sessionId: 's', startedAt: '2099-01-01T00:00:00.000Z' }, records: [] }
    const old = store.projects.find((p) => p.key === 'PROJ-21')!
    store.projects.push({ ...old, id: 'p23', key: 'PROJ-23', title: 'Fresh build', createdAt: '2099-01-01T00:01:00.000Z' })
    storeMod.saveStore(store)
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 's', projects: ['PROJ-21', 'PROJ-23'] })
    expect(res.linked.map((l) => l.project)).toEqual(['PROJ-23'])
  })

  it('links nothing for a report with no session out — naming a project is not proof of making it', async () => {
    seed()
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 'cancelled', projects: ['PROJ-20', 'PROJ-21'] })
    expect(res).toMatchObject({ wasRunning: false, linked: [] })
    expect(res.record.products.map((p) => p.key)).toEqual(['PROJ-20', 'PROJ-21'])
    expect(graph().nodes.map((n) => n.id)).toEqual(['r'])
  })

  it('links nothing for a report from a session other than the one out', async () => {
    seed()
    markOut('2000-01-01T00:00:00.000Z', 'live')
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 'cancelled', projects: ['PROJ-20'] })
    expect(res).toMatchObject({ wasRunning: false, linked: [] })
    expect(graph().nodes.map((n) => n.id)).toEqual(['r'])
    expect(storeMod.loadStore().projects.find((p) => p.key === 'PROJ-9')!.researchOutcomes?.running?.sessionId).toBe('live')
  })

  it('makes a graph around research in no graph, the outcome\'s project its next node, briefed on what the research delivered', async () => {
    seed({ inGraph: false })
    markOut('2000-01-01T00:00:00.000Z')
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 's', summary: 'A plan.', projects: ['PROJ-20', 'PROJ-22'] })
    const store = storeMod.loadStore()
    expect(store.graphs).toHaveLength(2)
    const made = store.graphs.find((g) => g.id !== 'g1')!
    expect(made).toMatchObject({ title: 'Rate limits', repo: '/tmp/shop' })
    const [r, p, ...rest] = made.nodes
    expect(rest).toEqual([])
    // The research is the graph's start and already worked: it counts as moved on into.
    expect(r).toMatchObject({ mode: 'research', projectId: 'p9' })
    expect(r!.enteredAt).toBeTruthy()
    expect(p).toMatchObject({ mode: 'plan', projectId: 'p20', enteredAt: null })
    expect(made.edges).toEqual([{ from: r!.id, to: p!.id, reason: '', why: '' }])
    expect(res.linked).toEqual([{ graph: made.key, nodeId: p!.id, project: 'PROJ-20' }])
    // The graph the research wasn't in is left as it was.
    expect(store.graphs.find((g) => g.id === 'g1')!.nodes).toEqual([])

    const b = await graphs.graphBriefing(store, made, p!.id)
    expect(b.upstreams[0]!.project!.research).toMatchObject({
      instruction: 'Make a plan.',
      findings: [{ docKey: 'DOC-1' }],
      outcomes: [expect.objectContaining({ summary: 'A plan.' })],
    })
  })

  it('makes no graph around research in no graph when the outcome made no plan or build to join it', async () => {
    seed({ inGraph: false })
    markOut('2000-01-01T00:00:00.000Z')
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 's', projects: ['PROJ-22'] })
    expect(res.linked).toEqual([])
    expect(storeMod.loadStore().graphs).toHaveLength(1)
  })

  it('makes no graph when the plan the outcome names already sits in another graph', async () => {
    seed({ inGraph: false, nodes: [node('x', 'plan', 'p20')] })
    markOut('2000-01-01T00:00:00.000Z')
    const res = await outcome.recordResearchOutcome('PROJ-9', { session: 's', projects: ['PROJ-20'] })
    expect(res.linked).toEqual([])
    expect(storeMod.loadStore().graphs).toHaveLength(1)
  })
})

describe('a node in another codebase (TICK-853)', () => {
  it.each(['research', 'standard'])('Move on into a proposed %s node with its own repo creates the project there', async (mode) => {
    seed({ inGraph: false, nodes: [node('q', mode, null, { title: 'Elsewhere', repo: '/tmp/other' })] })
    const res = await graphs.enterGraphNode('G-1', 'q', {})
    expect(res.project).toMatchObject({ mode, repo: '/tmp/other' })
    expect(res.node.repo).toBe('/tmp/other')
  })

  it.each(['research', 'standard'])('a proposed %s node with no repo still lands in the graph\'s codebase', async (mode) => {
    seed({ inGraph: false, nodes: [node('q', mode, null, { title: 'Here' })] })
    const res = await graphs.enterGraphNode('G-1', 'q', {})
    expect(res.project).toMatchObject({ mode, repo: '/tmp/shop' })
    expect(graph().nodes[0]!.repo).toBeUndefined()
  })

  it('POST nodes keeps the repo on a proposed node, expanded; the graph\'s own is not copied', () => {
    seed({ inGraph: false, nodes: [] })
    const store = storeMod.loadStore()
    const g = store.graphs[0]!
    const a = graphs.addGraphNode(store, g, { mode: 'standard', title: 'A', repo: '~/other' }).node
    const b = graphs.addGraphNode(store, g, { mode: 'standard', title: 'B', repo: '/tmp/shop/' }).node
    expect(a.repo).toBe(`${process.env.HOME}/other`)
    expect(b.repo).toBeUndefined()
  })

  it('PUT keeps a node\'s repo, sent or left out', () => {
    seed({ inGraph: false, nodes: [node('q', 'standard', null, { repo: '/tmp/other' }), node('s', 'standard', null)] })
    const store = storeMod.loadStore()
    const g = store.graphs[0]!
    graphs.saveGraphShape(store, g, { nodes: [{ id: 'q', mode: 'standard', title: 'Q' }, { id: 's', mode: 'standard', title: 'S', repo: '/tmp/third' }], edges: [] })
    expect(g.nodes.map((n) => n.repo)).toEqual(['/tmp/other', '/tmp/third'])
  })

  it('an existing project from another codebase joins by projectId and its node reports that project\'s repo', () => {
    seed({ inGraph: false, nodes: [] })
    const store = storeMod.loadStore()
    store.projects.find((p) => p.key === 'PROJ-21')!.repo = '/tmp/other'
    const g = store.graphs[0]!
    const { node: added } = graphs.addGraphNode(store, g, { projectId: 'PROJ-21' })
    expect(added.projectId).toBe('p21')
    expect(graphs.graphView(store, g).nodes[0]!.repo).toBe('/tmp/other')
  })

  it('a GET → PUT round trip stores no repo on a node with a project; deleting the project leaves the node in its codebase', () => {
    seed({ inGraph: false, nodes: [node('b', 'standard', 'p21'), node('q', 'standard', null, { repo: '/tmp/b' })] })
    const store = storeMod.loadStore()
    store.projects.find((p) => p.key === 'PROJ-21')!.repo = '/tmp/other'
    const g = store.graphs[0]!
    // The view's repo is each node's effective codebase; sent back whole, and the proposed node switched to a project.
    const sent = graphs.graphView(store, g).nodes.map((n) => ({ id: n.id, mode: n.mode, title: n.title, repo: n.repo, projectId: n.id === 'q' ? 'p20' : n.projectId }))
    graphs.saveGraphShape(store, g, { nodes: sent, edges: [] })
    expect(g.nodes.map((n) => n.repo)).toEqual([undefined, undefined])
    expect(graphs.graphView(store, g).nodes.map((n) => n.repo)).toEqual(['/tmp/other', '/tmp/shop'])
    // The project's codebase is what the node falls back to once the project is gone.
    graphs.detachProjectFromGraphs(store, store.projects.find((p) => p.key === 'PROJ-21')!)
    expect(g.nodes[0]).toMatchObject({ projectId: null, repo: '/tmp/other' })
    graphs.detachProjectFromGraphs(store, store.projects.find((p) => p.key === 'PROJ-20')!)
    expect(g.nodes[1]!.repo).toBeUndefined()
  })

  it('a PUT naming a project that doesn\'t exist keeps the node\'s repo', () => {
    seed({ inGraph: false, nodes: [] })
    const store = storeMod.loadStore()
    const g = store.graphs[0]!
    graphs.saveGraphShape(store, g, { nodes: [{ id: 'q', mode: 'standard', title: 'Q', projectId: 'PROJ-404', repo: '/tmp/other' }], edges: [] })
    expect(g.nodes[0]!.repo).toBe('/tmp/other')
  })
})
