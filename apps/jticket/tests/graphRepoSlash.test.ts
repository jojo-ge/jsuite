import { createError } from 'h3'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// TICK-860: a graph made with a trailing slash on its repo (`/x/shop/`, what
// the add-node modal sends by default) is one codebase with its nodes, over
// the real store in the per-worker throwaway data root: the graph stores the
// path without the slash, a node sent the same path keeps no copy of it, and
// Move on makes the project in that one codebase — no second one remembered.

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

describe('a graph repo with a trailing slash', () => {
  it('is one codebase with its nodes and the project Move on makes', async () => {
    const store = storeMod.loadStore()
    store.graphs = []
    store.projects = []
    store.repos = []
    const graph = graphs.createGraph(store, { title: 'Shop', repo: '/x/shop/' })
    expect(graph.repo).toBe('/x/shop')

    const { node } = graphs.addGraphNode(store, graph, { mode: 'standard', title: 'Build A', repo: '/x/shop/' })
    expect(node.repo).toBeUndefined()
    storeMod.saveStore(store)

    const { project } = await graphs.createNodeProject(graph.key, node.id)
    expect(project.repo).toBe('/x/shop')
    expect(storeMod.loadStore().repos.map((r) => r.path)).toEqual(['/x/shop'])
  })

  it('makes Move on\'s project without the slash on a graph stored with one', async () => {
    const store = storeMod.loadStore()
    store.graphs = []
    store.projects = []
    store.repos = []
    const graph = graphs.createGraph(store, { title: 'Old shop', repo: '/x/shop' })
    graph.repo = '/x/shop/' // as stored before the repo was normalised
    const { node } = graphs.addGraphNode(store, graph, { mode: 'standard', title: 'Build A', repo: '/x/shop' })
    storeMod.saveStore(store)

    const { project } = await graphs.createNodeProject(graph.key, node.id)
    expect(project.repo).toBe('/x/shop')
  })
})
