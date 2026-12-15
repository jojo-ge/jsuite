import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// TICK-854: GET /api/graphs?repo= and GET /api/graph-runs?repo= list a graph
// under every codebase it spans — its own, a proposed node's `repo`, a node
// project's repo — and under no other.

const A = mkdtempSync(join(tmpdir(), 'graphs-a-'))
const B = mkdtempSync(join(tmpdir(), 'graphs-b-'))

let storeMod: typeof import('../server/utils/store')
let graphs: typeof import('../server/utils/graphs')
let listGraphs: (event: unknown) => { key: string }[]
let listRuns: (event: unknown) => { graphId: string }[]

const ask = (repo: string) => ({ query: { repo } })

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  const github = await import('../server/utils/github')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getQuery', (event: { query: unknown }) => event.query)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('resolveRepoDir', github.resolveRepoDir)
  vi.stubGlobal('herdrAgents', async () => new Map())
  graphs = await import('../server/utils/graphs')
  const run = await import('../server/utils/graphRun')
  vi.stubGlobal('graphSpansRepo', graphs.graphSpansRepo)
  vi.stubGlobal('graphView', graphs.graphView)
  vi.stubGlobal('graphsToAdvance', run.graphsToAdvance)
  vi.stubGlobal('graphRunView', (_s: unknown, g: { id: string }) => ({ graphId: g.id }))
  listGraphs = (await import('../server/api/graphs/index.get')).default as never
  listRuns = (await import('../server/api/graph-runs.get')).default as never
})

let mixed: string, proposedMixed: string, onlyA: string

beforeEach(() => {
  const store = storeMod.loadStore()
  store.graphs = []
  store.projects = []
  store.repos = []
  // A graph in A whose node's project lives in B.
  const g1 = graphs.createGraph(store, { title: 'Mixed', repo: A })
  const inB = graphs.newPlainProject(store, { title: 'Build in B', description: '', mode: 'standard', repo: B })
  graphs.addGraphNode(store, g1, { projectId: inB.id })
  // A graph in A with a proposed node in B (trailing slash: one codebase all the same).
  const g2 = graphs.createGraph(store, { title: 'Proposed mixed', repo: A })
  graphs.addGraphNode(store, g2, { mode: 'standard', title: 'Later in B', repo: `${B}/` })
  // A graph entirely in A.
  const g3 = graphs.createGraph(store, { title: 'Only A', repo: A })
  graphs.addGraphNode(store, g3, { mode: 'standard', title: 'In A' })
  for (const g of [g1, g2, g3]) g.run = { enabled: true, startedAt: '', planner: 'runplan', passed: {}, nodes: {}, ended: null, told: {}, log: [] }
  ;[mixed, proposedMixed, onlyA] = [g1.key, g2.key, g3.key]
  storeMod.saveStore(store)
})

describe('GET /api/graphs?repo=', () => {
  it('lists a graph under its own codebase and every node\'s', () => {
    expect(listGraphs(ask(A)).map((g) => g.key).sort()).toEqual([mixed, proposedMixed, onlyA].sort())
    expect(listGraphs(ask(B)).map((g) => g.key).sort()).toEqual([mixed, proposedMixed].sort())
  })

  it('leaves out a graph entirely in another codebase', () => {
    expect(listGraphs(ask(B)).map((g) => g.key)).not.toContain(onlyA)
  })
})

describe('GET /api/graph-runs?repo=', () => {
  const keyOf = (id: string) => storeMod.loadStore().graphs.find((g) => g.id === id)!.key

  it('filters the same way', () => {
    expect(listRuns(ask(A)).map((r) => keyOf(r.graphId)).sort()).toEqual([mixed, proposedMixed, onlyA].sort())
    expect(listRuns(ask(B)).map((r) => keyOf(r.graphId)).sort()).toEqual([mixed, proposedMixed].sort())
  })
})

// TICK-864: the Graphs list and the graph run read a node's codebase by one
// rule (nodeRepoPath), so they can't disagree about where a build lives.
describe('a node\'s codebase', () => {
  it('is the same to the graph run as to the list — a blank project repo falls back to the graph\'s', async () => {
    const run = await import('../server/utils/graphRun')
    const store = storeMod.loadStore()
    const g = graphs.createGraph(store, { title: 'Blank repo', repo: A })
    const p = graphs.newPlainProject(store, { title: 'Blank', description: '', mode: 'standard', repo: A })
    const { node } = graphs.addGraphNode(store, g, { projectId: p.id })
    p.repo = '  '
    expect(graphs.graphSpansRepo(store, g, A)).toBe(true)
    expect(run.runBuildFacts(store, g).get(node.id)?.repo).toBe(A)
  })
})
