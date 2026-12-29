import { createError } from 'h3'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Graph, GraphNode } from '../app/utils/graphs'
import type { Project } from '../server/utils/store'

// New graphs take no review or plan-review nodes, on the server over the real
// store in the per-worker throwaway data root: adding one, saving a shape that
// adds one, and Move on into a proposed one are refused with nothing stored,
// while a graph that already holds review nodes (like G-2) loads and saves as
// it is. The rule itself is pure (tests/graphs.test.ts).

let storeMod: typeof import('../server/utils/store')
let graphs: typeof import('../server/utils/graphs')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('herdrAgents', async () => new Map())
  graphs = await import('../server/utils/graphs')
})

const node = (id: string, mode: string, projectId: string | null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})

/** A G-2-like graph: plan → plan review → build → review, the second review still proposed. */
function seed() {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const base = { description: '', repo: '/tmp/shop', integrationBranch: '', integrationBase: '', starred: false, position: null, hidden: false, share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts }
  store.projects = [
    { ...base, id: 'p1', key: 'PROJ-1', title: 'Plan', mode: 'plan' } as Project,
    { ...base, id: 'p2', key: 'PROJ-2', title: 'Plan review', mode: 'planreview', planReview: { planProjectId: 'p1', runs: [] } } as unknown as Project,
    { ...base, id: 'p3', key: 'PROJ-3', title: 'Build A', mode: 'standard' } as Project,
    { ...base, id: 'p4', key: 'PROJ-4', title: 'Review A', mode: 'prreview', prReview: null } as unknown as Project,
    { ...base, id: 'p5', key: 'PROJ-5', title: 'A stray review', mode: 'prreview', prReview: null } as unknown as Project,
    { ...base, id: 'p6', key: 'PROJ-6', title: 'Build B', mode: 'standard' } as Project,
  ]
  store.tickets = []
  const g: Graph = {
    id: 'g2', key: 'G-2', title: 'Cart', description: '', repo: '/tmp/shop',
    nodes: [
      node('plan', 'plan', 'p1', { enteredAt: ts }),
      node('pr', 'planreview', 'p2', { enteredAt: ts }),
      node('a', 'standard', 'p3', { enteredAt: ts }),
      node('ra', 'prreview', 'p4'),
      node('b', 'standard', null, { title: 'Build B' }),
      node('rb', 'prreview', null, { title: 'Review B' }),
    ],
    edges: [{ from: 'plan', to: 'pr', reason: '', why: '' }, { from: 'pr', to: 'a', reason: '', why: '' }, { from: 'a', to: 'ra', reason: '', why: '' }, { from: 'a', to: 'b', reason: '', why: '' }, { from: 'b', to: 'rb', reason: '', why: '' }],
    run: null, createdAt: ts, updatedAt: ts,
  }
  store.graphs = [g]
  storeMod.saveStore(store)
  return JSON.parse(JSON.stringify(g)) as Graph
}
const stored = () => storeMod.loadStore().graphs.find((g) => g.key === 'G-2')!
const shape = (g: Graph) => ({ nodes: g.nodes.map(({ id, mode, projectId, title, note, stackOn }) => ({ id, mode, projectId, title, note, stackOn })), edges: g.edges })

describe('a graph that already holds review nodes', () => {
  it('loads, draws and saves unchanged', () => {
    const before = seed()
    const store = storeMod.loadStore()
    const g = graphs.findGraph(store, 'G-2')
    expect(graphs.graphView(store, g).nodes.map((n) => [n.id, n.type])).toEqual([
      ['plan', 'Plan'], ['pr', 'Plan review'], ['a', 'Build'], ['ra', 'Review'], ['b', 'Build'], ['rb', 'Review'],
    ])
    graphs.saveGraphShape(store, g, shape(g))
    storeMod.saveStore(store)
    const after = stored()
    expect(after.nodes).toEqual(before.nodes)
    expect(after.edges).toEqual(before.edges)
  })
})

describe('refused: a new review or plan-review node', () => {
  it('POST …/nodes with a proposed review is a 400, and nothing is stored', () => {
    const before = seed()
    const store = storeMod.loadStore()
    expect(() => graphs.addGraphNode(store, graphs.findGraph(store, 'G-2'), { mode: 'prreview', title: 'Review: B', after: ['b'] })).toThrow(
      expect.objectContaining({ statusCode: 400, statusMessage: expect.stringContaining('Review: B (Review)') }),
    )
    expect(() => graphs.addGraphNode(store, graphs.findGraph(store, 'G-2'), { mode: 'planreview', title: 'Plan review', after: ['plan'] })).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
    expect(graphs.findGraph(store, 'G-2').nodes).toHaveLength(before.nodes.length)
  })

  it('POST …/nodes with an existing review project is refused too', () => {
    seed()
    const store = storeMod.loadStore()
    expect(() => graphs.addGraphNode(store, graphs.findGraph(store, 'G-2'), { projectId: 'PROJ-5' })).toThrow(expect.objectContaining({ statusCode: 400 }))
  })

  it('a whole-shape save that adds one, or points a build node at a review project, is refused whole', () => {
    seed()
    const store = storeMod.loadStore()
    const g = graphs.findGraph(store, 'G-2')
    const s = shape(g)
    expect(() => graphs.saveGraphShape(store, g, { ...s, nodes: [...s.nodes, { mode: 'prreview', title: 'Another review' }] })).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
    expect(() => graphs.saveGraphShape(store, g, { ...s, nodes: s.nodes.map((n) => (n.id === 'b' ? { ...n, projectId: 'p5' } : n)) })).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
    // Nor can a save hand the proposed review node a project — Move on by the back door.
    expect(() => graphs.saveGraphShape(store, g, { ...s, nodes: s.nodes.map((n) => (n.id === 'rb' ? { ...n, projectId: 'p5' } : n)) })).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
    expect(g.nodes.map((n) => [n.id, n.projectId])).toEqual([['plan', 'p1'], ['pr', 'p2'], ['a', 'p3'], ['ra', 'p4'], ['b', null], ['rb', null]])
  })

  it('build, plan and research nodes are still added', () => {
    seed()
    const store = storeMod.loadStore()
    const { node: added } = graphs.addGraphNode(store, graphs.findGraph(store, 'G-2'), { mode: 'standard', title: 'Build C', after: ['b'] })
    expect(added).toMatchObject({ mode: 'standard', projectId: null, title: 'Build C' })
  })
})

describe('Move on into a proposed review node', () => {
  it('is refused (409), and nothing is created or entered', async () => {
    seed()
    const projects = storeMod.loadStore().projects.length
    await expect(graphs.enterGraphNode('G-2', 'rb', {})).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('Review tab') })
    await expect(graphs.createNodeProject('G-2', 'rb')).rejects.toMatchObject({ statusCode: 409 })
    expect(storeMod.loadStore().projects).toHaveLength(projects)
    expect(stored().nodes.find((n) => n.id === 'rb')).toMatchObject({ projectId: null, enteredAt: null })
  })

  it('still works into a review node that has its project', async () => {
    seed()
    const res = await graphs.enterGraphNode('G-2', 'ra', { note: 'looked' })
    expect(res.created).toBe(false)
    expect(stored().nodes.find((n) => n.id === 'ra')).toMatchObject({ projectId: 'p4', enteredNote: 'looked' })
  })
})
