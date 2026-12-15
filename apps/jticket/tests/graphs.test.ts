import { describe, expect, it } from 'vitest'
import {
  assembleBriefing,
  coerceGraph,
  findCycle,
  graphLayers,
  graphOfProject,
  graphProblems,
  graphRows,
  graphSummary,
  graphThumbnail,
  graphUrl,
  mergeGraphShape,
  nodeRepo,
  otherCodebase,
  sameCodebase,
  moveOnRefusal,
  newReviewNodeRefusal,
  nodeStates,
  outcomeDocOf,
  outcomeNodes,
  projectWorkFinished,
  resolveGraph,
  seedGraphsFromBlockers,
  sliceLabel,
  sliceDisplay,
  branchSharers,
  noteMarkdown,
  upstreamNodes,
  downstreamNodes,
  cleanEdges,
  edgeStops,
  type Graph,
  type GraphNode,
  type GraphNodeState,
  type ProjectFacts,
  type ResearchFact,
} from '../app/utils/graphs'

const node = (id: string, mode: string, projectId: string | null = null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id,
  mode,
  projectId,
  title: id.toUpperCase(),
  note: '',
  enteredAt: null,
  enteredNote: '',
  enteredBriefing: null,
  stackOn: null,
  ...extra,
})
const graph = (nodes: GraphNode[], edges: Array<[string, string]>, extra: Partial<Graph> = {}): Graph => ({
  id: 'g1',
  key: 'G-1',
  title: 'Big thing',
  description: '',
  repo: '/r',
  nodes,
  edges: edges.map(([from, to]) => ({ from, to, reason: '' as const, why: '' })),
  run: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
})
const proj = (id: string, key: string, mode = 'standard') => ({ id, key, title: `Project ${key}`, mode })

// plan → build A → review A, build A → build B (stacked)
const chain = () =>
  graph(
    [node('plan', 'plan', 'p0'), node('a', 'standard', 'p1'), node('ra', 'prreview'), node('b', 'standard', null, { stackOn: 'a' })],
    [['plan', 'a'], ['a', 'ra'], ['a', 'b']],
  )

describe('lookups', () => {
  it('walks upstream and downstream, by mode and transitively', () => {
    const g = chain()
    expect(upstreamNodes(g, 'b').map((n) => n.id)).toEqual(['a'])
    expect(upstreamNodes(g, 'b', { transitive: true }).map((n) => n.id)).toEqual(['a', 'plan'])
    expect(upstreamNodes(g, 'ra', { mode: 'standard' }).map((n) => n.id)).toEqual(['a'])
    expect(upstreamNodes(g, 'b', { transitive: true, mode: 'plan' }).map((n) => n.id)).toEqual(['plan'])
    expect(downstreamNodes(g, 'a').map((n) => n.id)).toEqual(['ra', 'b'])
  })

  it('resolves a graph by id, key (any case), member project key, and the old derived id', () => {
    const g = chain()
    const projects = [proj('p0', 'PROJ-1'), proj('p1', 'PROJ-2'), proj('px', 'PROJ-9')]
    expect(resolveGraph([g], projects, 'g1')).toBe(g)
    expect(resolveGraph([g], projects, 'g-1')).toBe(g)
    expect(resolveGraph([g], projects, 'PROJ-2')).toBe(g)
    expect(resolveGraph([g], projects, 'p0')).toBe(g)
    expect(resolveGraph([g], projects, 'G-PROJ-1')).toBe(g)
    expect(resolveGraph([g], projects, 'PROJ-9')).toBeNull()
    expect(graphOfProject([g], 'p1')?.node.id).toBe('a')
  })
})

// The node-codebase input the server builds from nodeRepoPath: the node's project's repo, else its own, else the graph's.
const withRepos = (g: Pick<Graph, 'repo'>, c: { projects: Array<ReturnType<typeof proj> & { repo?: string }>; otherGraphs: Graph[] }) =>
  ({ ...c, repoOf: (n: GraphNode) => nodeRepo(g, n, c.projects.find((p) => p.id === n.projectId)) })
const problemsWithRepos = (g: Graph, c: Parameters<typeof withRepos>[1]) => graphProblems(g, withRepos(g, c))

describe('graphProblems', () => {
  const ctx = { projects: [proj('p0', 'PROJ-1', 'plan'), proj('p1', 'PROJ-2')], otherGraphs: [] as Graph[] }

  it('passes a sound graph', () => {
    expect(problemsWithRepos(chain(), ctx)).toEqual([])
  })

  it('finds a cycle', () => {
    const g = chain()
    g.edges.push({ from: 'b', to: 'plan' })
    expect(findCycle(g)).toEqual(['plan', 'a', 'b', 'plan'])
    expect(problemsWithRepos(g, ctx).map((p) => p.message)).toEqual([expect.stringContaining('is a cycle')])
  })

  it('keeps a project to one node of one graph', () => {
    const g = chain()
    g.nodes.push(node('dup', 'standard', 'p1'))
    const other = graph([node('x', 'standard', 'p0')], [], { id: 'g2', key: 'G-2' })
    const msgs = problemsWithRepos(g, { ...ctx, otherGraphs: [other] }).map((p) => p.message)
    expect(msgs).toContainEqual(expect.stringContaining('PROJ-2 Project PROJ-2 is in this graph twice'))
    expect(msgs).toContainEqual(expect.stringContaining('already in graph G-2'))
  })

  it('wants stackOn to name a direct upstream build, on a build', () => {
    const g = graph(
      [node('plan', 'plan', 'p0'), node('a', 'standard', 'p1'), node('b', 'standard', null, { stackOn: 'plan' }), node('c', 'standard', null, { stackOn: 'x' }), node('r', 'prreview', null, { stackOn: 'a' })],
      [['plan', 'a'], ['plan', 'b'], ['a', 'r']],
    )
    const msgs = problemsWithRepos(g, ctx).map((p) => `${p.nodeId}: ${p.message}`)
    expect(msgs).toEqual([
      expect.stringMatching(/^b: .*which isn't a build/),
      expect.stringMatching(/^c: .*isn't directly before it/),
      expect.stringMatching(/^r: .*only a build stacks/),
    ])
  })

  it('flags a build stacked on a build in another codebase — by its project\'s repo or a proposed node\'s own (TICK-857)', () => {
    const shop = { ...proj('p2', 'PROJ-3'), repo: '/x/shop/' }
    // b is in /x/shop by its project; c by its own repo; d is in the graph's codebase, as a is.
    const g = graph(
      [node('a', 'standard', 'p1'), node('b', 'standard', 'p2', { stackOn: 'a' }), node('c', 'standard', null, { stackOn: 'a', repo: '/x/shop' }), node('d', 'standard', null, { stackOn: 'a', repo: '/r/' })],
      [['a', 'b'], ['a', 'c'], ['a', 'd']],
    )
    const msgs = problemsWithRepos(g, { ...ctx, projects: [...ctx.projects, shop] }).map((p) => `${p.nodeId}: ${p.message}`)
    expect(msgs).toEqual([
      // Both codebases named: the build's own, and the one it stacks on (TICK-856).
      expect.stringMatching(/^b: PROJ-3 .*, in shop, stacks on PROJ-2 .*, which is in another codebase \(r\) — its branch can't be cut or synced from there\.$/),
      expect.stringMatching(/^c: .*, in shop, stacks on .*which is in another codebase \(r\)/),
    ])
  })

  it('counts only builds in its own codebase toward a join (TICK-856)', () => {
    const g = graph([node('a', 'standard', 'p1'), node('b', 'standard', null, { repo: '/x/shop' }), node('c', 'standard', null, { stackOn: 'a' })], [['a', 'c'], ['b', 'c']])
    expect(problemsWithRepos(g, ctx)).toEqual([])
    const both = graph([node('a', 'standard', 'p1'), node('b', 'standard'), node('c', 'standard', null, { stackOn: 'a' })], [['a', 'c'], ['b', 'c']])
    expect(problemsWithRepos(both, ctx).map((p) => p.message)).toEqual([expect.stringContaining('2 builds leading into it')])
  })

  it('compares the codebases it is handed only through sameCodebase: one spelling, unknown counts as the same (TICK-869)', () => {
    const g = graph([node('a', 'standard'), node('b', 'standard'), node('c', 'standard', null, { stackOn: 'a' })], [['a', 'c'], ['b', 'c']])
    const repos: Record<string, string> = { a: '/r/', b: '', c: '/r' }
    const msgs = graphProblems(g, { ...ctx, repoOf: (n) => repos[n.id]! }).map((p) => `${p.nodeId}: ${p.message}`)
    // '/r/' is c's codebase (no cross-codebase stack), and b's unknown one is too — so two builds lead into c.
    expect(msgs).toEqual([expect.stringMatching(/^c: .*2 builds leading into it/)])
  })

  it('flags a missing project and an untitled proposed node', () => {
    const g = graph([node('a', 'standard', 'gone'), node('b', 'standard', null, { title: ' ' })], [])
    expect(problemsWithRepos(g, ctx).map((p) => p.message)).toEqual([expect.stringContaining('no longer exists'), expect.stringContaining('has no title')])
  })
})

describe('shape and layout', () => {
  it('lays nodes out by longest path, cycle-safe', () => {
    const g = chain()
    expect(graphLayers(g)).toEqual({ plan: 0, a: 1, ra: 2, b: 2 })
    expect(graphRows(g)).toEqual([['plan'], ['a'], ['ra', 'b']])
    g.edges.push({ from: 'b', to: 'plan' })
    expect(Object.keys(graphLayers(g))).toHaveLength(4)
  })

  it('merges a whole-shape save: new nodes minted, entered records kept unless the project changed', () => {
    const stored = graph([node('a', 'standard', 'p1', { enteredAt: 't', enteredNote: 'go', enteredBriefing: { x: 1 } }), node('b', 'standard', 'p2', { enteredAt: 't' })], [['a', 'b']])
    let n = 0
    const { nodes, edges, notes } = mergeGraphShape(
      stored,
      {
        nodes: [{ id: 'a', mode: 'standard', projectId: 'p1', title: 'A', enteredAt: 'forged' }, { id: 'b', projectId: 'p3' }, { mode: 'prreview', title: 'Review' }],
        edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }, { from: 'b', to: 'b' }, { from: 'b', to: 'nope' }],
      },
      () => `new${++n}`,
    )
    expect(nodes.map((x) => [x.id, x.projectId, x.enteredAt])).toEqual([['a', 'p1', 't'], ['b', 'p3', null], ['new1', null, null]])
    expect(nodes[0]!.enteredBriefing).toEqual({ x: 1 })
    expect(edges).toEqual([{ from: 'a', to: 'b', reason: '', why: '' }])
    expect(notes).toHaveLength(1)
  })

  it('coerces a stored graph with defaults and drops dangling edges', () => {
    const g = coerceGraph({ id: 'g', key: 'G-4', nodes: [{ id: 'a', mode: 'wayfinder' }, { mode: 'x' }], edges: [{ from: 'a', to: 'zz' }] })!
    expect(g.nodes).toEqual([node('a', 'plan', null, { title: '' })])
    expect(g.edges).toEqual([])
    expect(coerceGraph({})).toBeNull()
  })
})

describe('review nodes: read, never added', () => {
  // G-2's shape: builds each followed by a Review node, a plan review first.
  const g2 = () =>
    graph(
      [node('plan', 'plan', 'p0'), node('pr', 'planreview', 'p5'), node('a', 'standard', 'p1'), node('ra', 'prreview', 'p6'), node('b', 'standard'), node('rb', 'prreview')],
      [['plan', 'pr'], ['pr', 'a'], ['a', 'ra'], ['a', 'b'], ['ra', 'b'], ['b', 'rb']],
    )

  it('a graph that already holds review nodes saves unchanged', () => {
    const stored = g2()
    const { nodes } = mergeGraphShape(stored, { nodes: stored.nodes, edges: stored.edges }, () => 'minted')
    expect(nodes).toEqual(stored.nodes)
    expect(newReviewNodeRefusal(stored, nodes)).toBe('')
    // Its review nodes may be retitled, re-noted or dropped like any other.
    expect(newReviewNodeRefusal(stored, [...nodes.slice(0, 3), { ...nodes[3]!, title: 'Renamed' }])).toBe('')
    // …or have their project taken off (it was deleted, say).
    expect(newReviewNodeRefusal(stored, nodes.map((n) => (n.id === 'ra' ? { ...n, projectId: null } : n)))).toBe('')
  })

  it("refuses a save that gives a stored proposed review node a project, or swaps a review node's project", () => {
    const stored = g2()
    expect(newReviewNodeRefusal(stored, stored.nodes.map((n) => (n.id === 'rb' ? { ...n, projectId: 'p9' } : n)))).toMatch(/^Graphs take no new review/)
    expect(newReviewNodeRefusal(stored, stored.nodes.map((n) => (n.id === 'ra' ? { ...n, projectId: 'p9' } : n)))).toMatch(/^Graphs take no new review/)
  })

  it('refuses a shape that adds a review or plan-review node, naming each', () => {
    const stored = chain()
    const sent = [...stored.nodes, node('new-r', 'prreview', null, { title: 'Review: B' }), node('new-pr', 'planreview', null, { title: '' })]
    const why = newReviewNodeRefusal(stored, sent)!
    expect(why).toContain('Review: B (Review)')
    expect(why).toContain('Plan review (Plan review)')
    expect(why).toMatch(/Review tab/)
    // Plan, build and research nodes are added as before.
    expect(newReviewNodeRefusal(stored, [...stored.nodes, node('r', 'research'), node('c', 'standard')])).toBe('')
  })

  it("refuses a stored build turned into a review (the server reads each node's mode off its project first)", () => {
    const stored = chain()
    expect(newReviewNodeRefusal(stored, stored.nodes.map((n) => (n.id === 'b' ? { ...n, mode: 'prreview' } : n)))).toMatch(/^Graphs take no new review/)
  })

  it('offers Move on into every node but a proposed review or plan-review one', () => {
    expect(moveOnRefusal({ mode: 'prreview', proposed: true })).toMatch(/No Move on into a proposed Review node/)
    expect(moveOnRefusal({ mode: 'planreview', proposed: true })).toMatch(/proposed Plan review node/)
    expect(moveOnRefusal({ mode: 'prreview', proposed: false })).toBe('')
    expect(moveOnRefusal({ mode: 'standard', proposed: true })).toBe('')
    expect(moveOnRefusal({ mode: 'research', proposed: true })).toBe('')
  })
})

describe('node state', () => {
  it('reads proposed, finished, entered, waiting and ready', () => {
    const g = graph(
      [node('a', 'standard', 'p1'), node('b', 'standard', 'p2', { enteredAt: 't' }), node('c', 'prreview', 'p3'), node('d', 'standard', 'p4'), node('e', 'standard')],
      [['a', 'b'], ['b', 'c'], ['a', 'd'], ['c', 'e']],
    )
    const done = new Set(['p1'])
    expect(nodeStates(g, (n) => done.has(n.projectId!))).toEqual({ a: 'finished', b: 'entered', c: 'waiting', d: 'ready', e: 'proposed' })
  })

  it('calls a build finished when every ticket is and auto is off, a review when its latest review is back', () => {
    const t = (status: string) => ({ status })
    expect(projectWorkFinished({ mode: 'standard' }, [t('done'), t('merged')])).toBe(true)
    expect(projectWorkFinished({ mode: 'standard' }, [])).toBe(false)
    expect(projectWorkFinished({ mode: 'standard', auto: { enabled: true } }, [t('done')])).toBe(false)
    expect(projectWorkFinished({ mode: 'prreview', prReview: { runs: [{ status: 'done' }] } }, [t('todo')])).toBe(true)
    expect(projectWorkFinished({ mode: 'prreview', prReview: { runs: [{ status: 'done' }, { status: 'running' }] } }, [])).toBe(false)
  })

  it("picks a project's latest outcome-labelled doc", () => {
    const d = (key: string, projectId: string, labels: string[], updatedAt: string) => ({ key, projectId, labels, updatedAt })
    const docs = [d('DOC-1', 'a', ['outcome'], '2026-09-01'), d('DOC-2', 'a', ['outcome'], '2026-09-03'), d('DOC-3', 'a', ['spec'], '2026-09-09')]
    expect(outcomeDocOf(docs, 'a')?.key).toBe('DOC-2')
    expect(outcomeDocOf(docs, 'c')).toBeNull()
  })
})

describe('slice size', () => {
  it('labels a slice, and never judges its size', () => {
    expect(sliceLabel({ state: 'ok', files: 1, additions: 3, deletions: 0, base: 'main' })).toBe('1 file · +3 −0')
    expect(sliceLabel({ state: 'none', reason: 'x' })).toBe('no diff yet')
    // A build is one capability: 5,000 lines of it is shown like 50, with no flag.
    expect(sliceDisplay({ state: 'ok', files: 90, additions: 5000, deletions: 400, base: 'main' })).toEqual({ text: '90 files · +5000 −400', title: 'against main', shared: false })
  })
})

describe('a node note', () => {
  it('keeps its single line breaks as markdown hard breaks, paragraphs as they are', () => {
    expect(noteMarkdown('**Slice:** a\n**Size:** b\n\nmore')).toBe('**Slice:** a  \n**Size:** b\n\nmore')
  })
})

describe('a branch several builds share', () => {
  const ps = [
    { id: 'p1', key: 'PROJ-46', repo: '/r/kraken', integrationBranch: 'studio', mode: 'standard' },
    { id: 'p2', key: 'PROJ-47', repo: '/r/kraken/', integrationBranch: 'studio', mode: 'standard' },
    { id: 'p3', key: 'PROJ-48', repo: '/r/kraken', integrationBranch: 'other', mode: 'standard' },
    { id: 'p4', key: 'PROJ-49', repo: '/r/elsewhere', integrationBranch: 'studio', mode: 'standard' },
    { id: 'p5', key: 'PROJ-50', repo: '/r/kraken', integrationBranch: 'studio', mode: 'prreview' },
  ]
  it('names the other builds on the same branch in the same codebase', () => {
    expect(branchSharers(ps, ps[0]!)).toEqual(['PROJ-47'])
    expect(branchSharers(ps, ps[2]!)).toEqual([])
    expect(branchSharers(ps, { id: 'x', repo: '/r/kraken', integrationBranch: '' })).toEqual([])
  })
  it('shows a shared branch as shared, never as this build\'s slice', () => {
    const s = { state: 'ok' as const, files: 60, additions: 2000, deletions: 300, base: 'master' }
    expect(sliceDisplay(s)).toMatchObject({ text: '60 files · +2000 −300', shared: false })
    const d = sliceDisplay(s, ['PROJ-47', 'PROJ-48'])
    expect(d).toMatchObject({ text: 'branch shared with PROJ-47, PROJ-48', shared: true })
    expect(d.title).toContain('60 files · +2000 −300 against master')
  })
  it('flags it before a review as a shared branch', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('r', 'prreview', 'p2')], [['a', 'r']])
    const f = facts('p1', 'PROJ-46', 'standard', { sharedWith: ['PROJ-47'], slice: { state: 'ok', files: 60, additions: 2000, deletions: 300, base: 'master' } })
    const msgs = messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', f]]), at: 'now' }))
    expect(msgs).toContainEqual(expect.stringContaining('shares its integration branch proj-46-branch with PROJ-47 — it has no slice of its own'))
  })
})

const facts = (id: string, key: string, mode: string, extra: Partial<ProjectFacts> = {}): ProjectFacts => ({
  id,
  key,
  title: `T${key}`,
  mode,
  tickets: { total: 2, done: 2, open: 0, inProgress: [], hitlOpen: [] },
  auto: false,
  integrationBranch: `${key.toLowerCase()}-branch`,
  integrationBase: '',
  outcomeDoc: 'DOC-1',
  review: null,
  blockedOutside: [],
  rollup: { state: 'merged', number: 5, ci: 'passed' },
  branch: { known: true, base: 'main', behind: 0, ahead: 2, unpushed: 0, baseExists: true, upstreamMerged: false },
  slice: { state: 'ok', files: 4, additions: 120, deletions: 10, base: 'main' },
  ...extra,
})
const messages = (b: { flags: Array<{ message: string }> }) => b.flags.map((f) => f.message)

describe('assembleBriefing', () => {
  it('offers as a base only the upstream builds in the build\'s own codebase (TICK-856)', () => {
    const g = graph([node('a', 'standard', 'p1'), node('s', 'standard', 'p2'), node('b', 'standard', 'p3', { stackOn: 's' })], [['a', 'b'], ['s', 'b']])
    const f = new Map([['p1', facts('p1', 'PROJ-1', 'standard')], ['p2', facts('p2', 'PROJ-2', 'standard', { rollup: { state: 'open', number: 6, ci: 'passed' } })], ['p3', facts('p3', 'PROJ-3', 'standard')]])
    const repoOf = (n: GraphNode) => (n.id === 's' ? '/x/shop' : '/r')
    const b = assembleBriefing({ graph: g, nodeId: 'b', facts: f, repoOf, at: 'now' })
    expect(b.base!.options.map((o) => o.nodeId)).toEqual(['a'])
    // A stored stackOn across codebases is no base: the default branch, said so.
    expect(b.base).toMatchObject({ stackOn: null, label: 'the default branch' })
    expect(messages(b)).toContainEqual(expect.stringContaining('directly before it in its own codebase'))
    // And no "its work won't be there" for the build in another codebase.
    expect(messages(b).filter((m) => m.includes("PROJ-2 isn't merged"))).toEqual([])
    // A project in another codebase with no node.repo: resolved through its project, it is never a base.
    const shop = assembleBriefing({ graph: g, nodeId: 'b', facts: f, repoOf: (n) => nodeRepo(g, n, n.projectId === 'p2' ? { repo: '/x/shop' } : null), at: 'now' })
    expect(shop.base!.options.map((o) => o.nodeId)).toEqual(['a'])
    // repoOf is required: a build's briefing has no silent default that ignores the node's project (TICK-867).
    expect(() => assembleBriefing({ graph: g, nodeId: 'b', facts: f, at: 'now' } as unknown as Parameters<typeof assembleBriefing>[0])).toThrow()
    // Same codebase, the same graph offers both.
    expect(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: f, at: 'now' }).base!.options.map((o) => o.nodeId)).toEqual(['a', 's'])
  })
  it('is quiet before a review when the build is in order, and states the slice', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('r', 'prreview', 'p2')], [['a', 'r']])
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', facts('p1', 'PROJ-1', 'standard')]]), at: 'now' })
    expect(b.flags.filter((f) => f.level === 'warning')).toEqual([])
    expect(b.upstreams[0]!.project!.slice).toMatchObject({ files: 4 })
    expect(b.incomplete).toBe(false)
    expect(b.base).toBeNull()
  })

  it('warns before a review about open work, a lagging branch and a missing PR — and never about size', () => {
    const g = graph([node('a', 'standard', 'p1'), node('r', 'prreview')], [['a', 'r']])
    const f = facts('p1', 'PROJ-1', 'standard', {
      tickets: { total: 5, done: 3, open: 2, inProgress: ['TICK-9'], hitlOpen: [] },
      rollup: { state: 'none', ci: 'none' },
      branch: { known: true, base: 'main', behind: 3, ahead: 9, unpushed: 2, baseExists: true, upstreamMerged: false },
      slice: { state: 'ok', files: 60, additions: 2000, deletions: 300, base: 'main' },
      outcomeDoc: null,
    })
    const msgs = messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', f]]), at: 'now' }))
    for (const want of ['never moved on', 'TICK-9 in progress', '2 open tickets of 5', 'no roll-up PR open', '3 commits behind', '2 unpushed commits', 'no outcome report', 'Moving on creates the review project']) {
      expect(msgs).toContainEqual(expect.stringContaining(want))
    }
    expect(msgs.some((m) => /large|split/i.test(m))).toBe(false)
  })

  it('says GitHub could not be asked, and does not wait for it, when gh failed', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('r', 'prreview', 'p2')], [['a', 'r']])
    const f = facts('p1', 'PROJ-1', 'standard', { rollup: { state: 'unknown', ci: 'unknown', error: 'not a GitHub repo' } })
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', f]]), at: 'now' })
    expect(messages(b)).toContainEqual(expect.stringContaining("Couldn't ask GitHub about PROJ-1 TPROJ-1's roll-up PR: not a GitHub repo"))
    expect(b.incomplete).toBe(false)
  })

  it('says unknown rather than guessing, and marks the briefing incomplete', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('r', 'prreview', 'p2')], [['a', 'r']])
    const f = facts('p1', 'PROJ-1', 'standard', { rollup: { state: 'unknown', ci: 'unknown' }, slice: { state: 'unknown' } })
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', f]]), at: 'now' })
    expect(b.incomplete).toBe(true)
    expect(messages(b)).toContainEqual(expect.stringContaining("GitHub hasn't answered yet"))
    expect(messages(b)).toContainEqual(expect.stringContaining("slice size isn't known yet"))
    expect(messages(b).join(' ')).not.toContain('no roll-up PR')
  })

  it('says a build has no diff yet instead of showing zeros', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('r', 'prreview', 'p2')], [['a', 'r']])
    const f = facts('p1', 'PROJ-1', 'standard', { slice: { state: 'none', reason: 'no integration branch yet' } })
    expect(messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map([['p1', f]]), at: 'now' }))).toContainEqual(expect.stringContaining('has no diff yet (no integration branch yet)'))
  })

  it('before a build: offers the upstream builds as bases and flags stacking past an unmerged sibling', () => {
    const g = graph(
      [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2', { enteredAt: 't' }), node('rb', 'prreview', 'p3', { enteredAt: 't' }), node('c', 'standard', 'p4')],
      [['a', 'c'], ['b', 'c'], ['rb', 'c']],
    )
    const all = new Map([
      ['p1', facts('p1', 'PROJ-1', 'standard', { rollup: { state: 'open', number: 7, ci: 'failed' } })],
      ['p2', facts('p2', 'PROJ-2', 'standard', { rollup: { state: 'open', number: 8, ci: 'passed' } })],
      ['p3', facts('p3', 'PROJ-3', 'prreview', { review: { runs: 1, running: false, verdict: 'request-changes', openFindings: 2 }, tickets: { total: 2, done: 0, open: 2, inProgress: [], hitlOpen: [] } })],
      ['p4', facts('p4', 'PROJ-4', 'standard', { integrationBranch: '', tickets: { total: 3, done: 0, open: 3, inProgress: [], hitlOpen: ['TICK-5'] }, blockedOutside: [{ ticket: 'TICK-6', blocker: 'TICK-99' }] })],
    ])
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'c', facts: all, stackOn: 'a', at: 'now' })
    expect(b.base).toMatchObject({ stackOn: 'a', branch: 'proj-1-branch', options: [{ nodeId: 'a' }, { nodeId: 'b' }] })
    const msgs = messages(b)
    for (const want of ['#7 has failing checks', "stacks on PROJ-1 while PROJ-2 isn't merged", 'verdict: changes needed', '2 findings still open', 'base to proj-1-branch', 'TICK-5', 'TICK-6 is blocked by TICK-99, outside this graph']) {
      expect(msgs).toContainEqual(expect.stringContaining(want))
    }
    // No stack: every unmerged upstream build is missing from the default branch.
    const flat = messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'c', facts: all, stackOn: null, at: 'now' }))
    expect(flat.filter((m) => m.includes('starts from the default branch'))).toHaveLength(2)
  })

  it("flags a build that already has its branch from somewhere else", () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], [['a', 'b']])
    const all = new Map([
      ['p1', facts('p1', 'PROJ-1', 'standard', { rollup: { state: 'open', number: 3, ci: 'passed' } })],
      ['p2', facts('p2', 'PROJ-2', 'standard', { integrationBranch: 'own', integrationBase: '' })],
    ])
    expect(messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: all, stackOn: 'a', at: 'now' }))).toContainEqual(expect.stringContaining("already has its integration branch (from the default branch) — moving on won't change its base"))
  })
})

describe('seedGraphsFromBlockers', () => {
  const p = (id: string, title: string, day: number, mode = 'standard') => ({ id, title, mode, repo: '/r', createdAt: `2026-09-0${day}T00:00:00.000Z` })
  const t = (id: string, projectId: string | null, blockedBy: string[] = []) => ({ id, projectId, blockedBy })

  it('turns each group of blocker-linked projects into a graph of entered nodes', () => {
    const projects = [p('a', 'Hollywood A', 1), p('b', 'Hollywood B', 2), p('c', 'Hollywood C', 3), p('solo', 'Solo', 4), p('r', 'Review', 5, 'prreview')]
    const tickets = [t('a1', 'a'), t('b1', 'b', ['a1']), t('b2', 'b', ['a1']), t('c1', 'c', ['b1']), t('s1', 'solo'), t('r1', 'r', ['c1'])]
    let n = 0
    const [g, ...rest] = seedGraphsFromBlockers(projects, tickets, () => `id${++n}`, 'now')
    expect(rest).toEqual([])
    expect(g!.title).toBe('Hollywood A → Hollywood C')
    expect(g!.nodes.map((x) => [x.projectId, x.enteredAt])).toEqual([['a', projects[0]!.createdAt], ['b', projects[1]!.createdAt], ['c', projects[2]!.createdAt]])
    const id = (pid: string) => g!.nodes.find((x) => x.projectId === pid)!.id
    expect(g!.edges.map(({ from, to }) => ({ from, to }))).toEqual([{ from: id('a'), to: id('b') }, { from: id('b'), to: id('c') }])
    expect(g!.repo).toBe('/r')
  })

  it('makes nothing when no blocker crosses projects', () => {
    expect(seedGraphsFromBlockers([p('a', 'A', 1)], [t('a1', 'a'), t('a2', 'a', ['a1'])], () => 'x', 'now')).toEqual([])
  })
})

describe('the menu', () => {
  // A view-shaped node: what GET /api/graphs answers.
  const vn = (id: string, mode: string, state: GraphNodeState, extra: { running?: boolean; enteredAt?: string | null; project?: { key: string } | null } = {}) => ({
    id,
    mode,
    title: `T ${id}`,
    state,
    running: extra.running ?? false,
    enteredAt: extra.enteredAt ?? null,
    project: extra.project === undefined ? (state === 'proposed' ? null : { key: `PROJ-${id}` }) : extra.project,
  })
  const view = (nodes: ReturnType<typeof vn>[], edges: Array<[string, string]>) => ({
    nodes,
    edges: edges.map(([from, to]) => ({ from, to })),
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
  })

  it('links to a graph by key, with ?node= for a briefing', () => {
    expect(graphUrl('G-2')).toBe('/graphs/G-2')
    expect(graphUrl('G-2', 'n 1')).toBe('/graphs/G-2?node=n%201')
  })

  it('chains the types in flow order, folding a run of one type', () => {
    // plan → plan review → three stacked builds, each with its review
    const g = view(
      [
        vn('p', 'plan', 'finished'),
        vn('pr', 'planreview', 'finished'),
        vn('b1', 'standard', 'entered'),
        vn('b2', 'standard', 'proposed'),
        vn('b3', 'standard', 'proposed'),
        vn('r1', 'prreview', 'proposed'),
        vn('r2', 'prreview', 'proposed'),
        vn('r3', 'prreview', 'proposed'),
      ],
      [['p', 'pr'], ['pr', 'b1'], ['b1', 'b2'], ['b2', 'b3'], ['b3', 'r1'], ['b3', 'r2'], ['b3', 'r3']],
    )
    expect(graphSummary(g).chainLabel).toBe('Plan → Plan review → Build ×3 → Review ×3')
    // A layer of mixed types stays one step.
    const mixed = view([vn('b', 'standard', 'finished'), vn('r', 'prreview', 'ready'), vn('c', 'standard', 'ready')], [['b', 'r'], ['b', 'c']])
    expect(graphSummary(mixed).chainLabel).toBe('Build → Review + Build')
  })

  it('counts progress and says where the graph is now', () => {
    const g = view(
      [
        vn('a', 'standard', 'finished', { enteredAt: '2026-11-03T00:00:00.000Z' }),
        vn('b', 'standard', 'entered', { enteredAt: '2026-11-04T00:00:00.000Z', running: true }),
        vn('r', 'prreview', 'ready'),
        vn('c', 'standard', 'proposed'),
      ],
      [['a', 'b'], ['a', 'r'], ['b', 'c']],
    )
    const s = graphSummary(g, ['2026-11-05T00:00:00.000Z', ''])
    expect(s).toMatchObject({ total: 4, finished: 1, entered: 2, proposed: 1, running: 1, done: false, lastChanged: '2026-11-05T00:00:00.000Z' })
    expect(s.states).toEqual({ proposed: 1, waiting: 0, ready: 1, entered: 1, finished: 1 })
    // Flow order: b and r are both one layer down from a.
    expect(s.now.map((n) => [n.nodeId, n.state, n.projectKey])).toEqual([['b', 'entered', 'PROJ-b'], ['r', 'ready', 'PROJ-r']])
  })

  it('points at the next proposed node when nothing is under way', () => {
    const g = view([vn('a', 'standard', 'finished'), vn('b', 'prreview', 'proposed'), vn('c', 'standard', 'proposed')], [['a', 'b'], ['b', 'c']])
    const s = graphSummary(g)
    expect(s.now.map((n) => [n.nodeId, n.projectKey])).toEqual([['b', null]])
    expect(s.lastChanged).toBe('2026-11-02T00:00:00.000Z')
    const done = graphSummary(view([vn('a', 'plan', 'finished')], []))
    expect(done.done).toBe(true)
    expect(done.now).toEqual([])
    expect(graphSummary(view([], [])).done).toBe(false)
  })

  it('lays the thumbnail out a column per layer, each column centred', () => {
    const t = graphThumbnail(graph([node('a', 'standard'), node('b', 'standard'), node('c', 'prreview')], [['a', 'b'], ['a', 'c']]))
    expect([t.cols, t.rows]).toEqual([2, 2])
    expect(t.nodes).toEqual([{ id: 'a', x: 0.5, y: 1 }, { id: 'b', x: 1.5, y: 0.5 }, { id: 'c', x: 1.5, y: 1.5 }])
    expect(t.edges[0]).toEqual({ from: 'a', to: 'b', x1: 0.5, y1: 1, x2: 1.5, y2: 0.5 })
    expect(graphThumbnail(graph([], []))).toEqual({ cols: 1, rows: 1, nodes: [], edges: [] })
  })
})

// ── Research in graphs ──────────────────────────────────────────────────────

const research = (extra: Partial<ResearchFact> = {}): ResearchFact => ({
  instruction: 'Write a plan project.',
  findings: [{ docKey: 'DOC-7', title: 'Token buckets', documentKey: 'doc-7', url: '/e/doc-7', tickets: ['TICK-1'] }],
  outcomes: [{ reportedAt: '2026-11-30T10:00:00.000Z', summary: 'A plan.', products: [{ kind: 'project', key: 'PROJ-30', title: 'Limiter plan', url: '/projects/PROJ-30' }] }],
  missing: [],
  runOn: false,
  outcomeRunning: false,
  ...extra,
})
const researchFacts = (r: ResearchFact, extra: Partial<ProjectFacts> = {}) =>
  facts('p0', 'PROJ-9', 'research', { integrationBranch: '', outcomeDoc: null, rollup: { state: 'no-branch', ci: 'none' }, branch: { known: false }, slice: { state: 'unknown' }, research: r, ...extra })

describe('a research node', () => {
  it('is a node mode: kept on load, proposed or real, and the shape has no problem with it', () => {
    const g = coerceGraph({ id: 'g1', key: 'G-1', nodes: [{ id: 'r', mode: 'research', projectId: 'p0' }, { id: 'q', mode: 'research', title: 'Ask around' }, { id: 'b', mode: 'standard', projectId: 'p1' }], edges: [{ from: 'r', to: 'b' }, { from: 'q', to: 'b' }] })!
    expect(g.nodes.map((n) => n.mode)).toEqual(['research', 'research', 'standard'])
    expect(problemsWithRepos(g, { projects: [proj('p0', 'PROJ-9', 'research'), proj('p1', 'PROJ-1')], otherGraphs: [] })).toEqual([])
    expect(mergeGraphShape(g, { nodes: [{ mode: 'research', title: 'More' }] }, () => 'n').nodes[0]!.mode).toBe('research')
  })

  it('is not finished while its outcome session is out', () => {
    const done = [{ status: 'done' }]
    expect(projectWorkFinished({ mode: 'research' }, done)).toBe(true)
    expect(projectWorkFinished({ mode: 'research', researchOutcomes: { running: { agent: 'a' } } }, done)).toBe(false)
    expect(projectWorkFinished({ mode: 'research', auto: { enabled: true } }, done)).toBe(false)
  })

  it('the briefing after finished research names its findings and outcome, with no warning', () => {
    const g = graph([node('r', 'research', 'p0', { enteredAt: 't' }), node('p', 'plan', 'p1')], [['r', 'p']])
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'p', facts: new Map([['p0', researchFacts(research())]]), at: 'now' })
    expect(b.flags.filter((f) => f.level === 'warning')).toEqual([])
    expect(b.upstreams[0]).toMatchObject({ mode: 'research', type: 'Research', project: { research: { instruction: 'Write a plan project.' } } })
    expect(messages(b)).toContainEqual("PROJ-9 TPROJ-9's findings: DOC-7.")
    expect(messages(b)).toContainEqual(expect.stringContaining("PROJ-9 TPROJ-9's outcome, 2026-11-30: made PROJ-30."))
  })

  it('warns — never blocks — on research still running, with no outcome, or with tickets open or never run', () => {
    const g = graph([node('r', 'research', 'p0', { enteredAt: 't' }), node('b', 'standard', 'p1')], [['r', 'b']])
    const r = research({
      runOn: true,
      outcomes: [],
      findings: [],
      missing: [
        { key: 'TICK-2', title: 'Q2', why: 'open' },
        { key: 'TICK-5', title: 'Q5', why: 'open' },
        { key: 'TICK-3', title: 'Q3', why: 'never-run' },
        { key: 'TICK-4', title: 'Q4', why: 'no-findings' },
      ],
    })
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map([['p0', researchFacts(r, { auto: true, tickets: { total: 4, done: 2, open: 1, inProgress: ['TICK-2'], hitlOpen: [] } })]]), at: 'now' })
    const warnings = b.flags.filter((f) => f.level === 'warning').map((f) => f.message)
    expect(warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('research run is still on'),
      expect.stringContaining('has produced no outcome yet'),
      expect.stringContaining('TICK-2 in progress'),
      expect.stringContaining('1 research ticket still open and not started: TICK-5'),
      expect.stringContaining('without running it: TICK-3'),
      expect.stringContaining('no findings recorded: TICK-4'),
      expect.stringContaining('no findings documents yet'),
    ]))
    // The research run is said once, as a research run — not as "auto mode";
    // a ticket in progress once, as work running — not again as "still open".
    expect(warnings.some((m) => m.includes('auto mode'))).toBe(false)
    expect(warnings.filter((m) => m.includes('TICK-2'))).toHaveLength(1)
    expect(b.base).not.toBeNull()
  })

  it('warns while the outcome session is out, instead of "no outcome yet"', () => {
    const g = graph([node('r', 'research', 'p0', { enteredAt: 't' }), node('p', 'plan', 'p1')], [['r', 'p']])
    const msgs = messages(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'p', facts: new Map([['p0', researchFacts(research({ outcomes: [], outcomeRunning: true }))]]), at: 'now' }))
    expect(msgs).toContainEqual(expect.stringContaining('outcome session is still out'))
    expect(msgs.some((m) => m.includes('no outcome yet'))).toBe(false)
  })

  it('the briefing before a proposed research node says moving on creates it', () => {
    const g = graph([node('r', 'research', null, { title: 'Rate limits' })], [])
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'r', facts: new Map(), at: 'now' })
    expect(b.node).toMatchObject({ mode: 'research', type: 'Research', proposed: true })
    expect(messages(b)).toContainEqual('Moving on creates the research project.')
    expect(b.base).toBeNull()
  })
})

describe('outcomeNodes', () => {
  const g = () => graph([node('r', 'research', 'p0'), node('x', 'standard', 'p5')], [['r', 'x']])
  let n = 0
  const mint = () => `new${++n}`

  it('puts each plan or build the outcome made directly after the research node, not moved on into', () => {
    n = 0
    const made = [
      { id: 'p30', mode: 'plan', title: 'Limiter plan' },
      { id: 'p31', mode: 'standard', title: 'Limiter build' },
    ]
    const out = outcomeNodes(g(), { id: 'p0', key: 'PROJ-9' }, made, new Set(), mint)
    expect(out.nodes).toEqual([
      expect.objectContaining({ id: 'new1', mode: 'plan', projectId: 'p30', title: 'Limiter plan', enteredAt: null, note: "Made by PROJ-9's outcome." }),
      expect.objectContaining({ id: 'new2', mode: 'standard', projectId: 'p31', enteredAt: null }),
    ])
    expect(out.edges.map(({ from, to }) => ({ from, to }))).toEqual([{ from: 'r', to: 'new1' }, { from: 'r', to: 'new2' }])
  })

  it('leaves out other types and projects already in a graph, and makes nothing outside one', () => {
    const made = [
      { id: 'p30', mode: 'research', title: 'More research' },
      { id: 'p31', mode: 'standard', title: 'Placed' },
      { id: 'p32', mode: 'plan', title: 'Twice' },
      { id: 'p32', mode: 'plan', title: 'Twice' },
    ]
    const out = outcomeNodes(g(), { id: 'p0', key: 'PROJ-9' }, made, new Set(['p31']), mint)
    expect(out.nodes.map((x) => x.projectId)).toEqual(['p32'])
    expect(outcomeNodes(g(), { id: 'p-elsewhere', key: 'PROJ-8' }, made, new Set(), mint)).toEqual({ nodes: [], edges: [] })
  })
})

describe('why a build is cut from the one before it', () => {
  it('keeps an edge\'s reason and why, and drops a reason it does not know', () => {
    const ids = new Set(['a', 'b', 'c'])
    expect(cleanEdges([{ from: 'a', to: 'b', reason: 'verify', why: 'the username migration' }, { from: 'b', to: 'c', reason: 'lines' }], ids)).toEqual([
      { from: 'a', to: 'b', reason: 'verify', why: 'the username migration' },
      { from: 'b', to: 'c', reason: '', why: '' },
    ])
  })
  it('keeps the stored reason when a save sends the edge bare, and replaces it when one is sent', () => {
    const ids = new Set(['a', 'b'])
    const stored = [{ from: 'a', to: 'b', reason: 'risk' as const, why: 'seasons architecture' }]
    expect(cleanEdges([{ from: 'a', to: 'b' }], ids, stored)).toEqual(stored)
    expect(cleanEdges([{ from: 'a', to: 'b', reason: '' }], ids, stored)).toEqual([{ from: 'a', to: 'b', reason: '', why: 'seasons architecture' }])
    const g = graph([node('a', 'standard'), node('b', 'standard')], [['a', 'b']])
    g.edges[0] = stored[0]!
    expect(mergeGraphShape(g, { nodes: [{ id: 'b' }, { id: 'a' }], edges: [{ from: 'a', to: 'b' }] }, () => 'x').edges).toEqual(stored)
  })
  it('stops a run only on verify and risk', () => {
    expect((['depends', 'improvement', 'verify', 'risk', ''] as const).map((reason) => edgeStops({ reason }))).toEqual([false, false, true, true, false])
  })
  it('says the cut in the briefing — a stop as a warning, the others as info', () => {
    const g = graph([node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], [['a', 'b']])
    g.edges[0] = { from: 'a', to: 'b', reason: 'verify', why: 'the username backfill must be seen on production' }
    const b = assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map(), at: 'now' })
    expect(b.upstreams[0]!.cut).toEqual({ reason: 'verify', why: 'the username backfill must be seen on production', stops: true })
    expect(b.flags.find((f) => f.message.startsWith('Cut from'))).toMatchObject({ level: 'warning' })
    g.edges[0] = { from: 'a', to: 'b', reason: 'improvement', why: '' }
    expect(assembleBriefing({ graph: g, repoOf: (n) => nodeRepo(g, n), nodeId: 'b', facts: new Map(), at: 'now' }).flags.find((f) => f.message.startsWith('Cut from'))).toMatchObject({ level: 'info' })
  })
  it('calls a build two builds lead into a problem: no joins', () => {
    const g = graph([node('a', 'standard'), node('b', 'standard'), node('c', 'standard')], [['a', 'c'], ['b', 'c']])
    expect(problemsWithRepos(g, { projects: [], otherGraphs: [] }).some((p) => p.nodeId === 'c' && p.message.includes('exactly one upstream build'))).toBe(true)
  })
})

describe('a node\'s codebase (TICK-853)', () => {
  it('nodeRepo: the project\'s repo, else the node\'s, else the graph\'s', () => {
    expect(nodeRepo({ repo: '/g' }, {}, null)).toBe('/g')
    expect(nodeRepo({ repo: '/g' }, { repo: '/n' })).toBe('/n')
    expect(nodeRepo({ repo: '/g' }, { repo: '/n' }, { repo: '/p' })).toBe('/p')
    expect(nodeRepo({ repo: '/g' }, {}, { repo: '' })).toBe('/g')
  })

  it('sameCodebase is the one same-codebase rule: one spelling, unknown counts as the same (TICK-867)', () => {
    expect(sameCodebase('/r', '/r/')).toBe(true)
    expect(sameCodebase(' /r', '/r')).toBe(true)
    expect(sameCodebase('/r', '/shop')).toBe(false)
    expect(sameCodebase('/r', '')).toBe(true)
    expect(sameCodebase(undefined, '/r')).toBe(true)
  })
  it('otherCodebase names the folder only when it isn\'t the graph\'s', () => {
    expect(otherCodebase('/r', '/r')).toBe('')
    expect(otherCodebase('/r', '/r/')).toBe('')
    expect(otherCodebase('/r', '')).toBe('')
    expect(otherCodebase('/r', undefined)).toBe('')
    expect(otherCodebase('', '/x/shop')).toBe('')
    expect(otherCodebase('/r', '/x/shop')).toBe('shop')
  })

  it('otherCodebase names a known codebase the way the add-node picker does (TICK-863)', () => {
    const codebases = [{ path: '/x/shop', slug: 'acme/storefront' }, { path: '/x/plain', slug: '' }]
    expect(otherCodebase('/r', '/x/shop', codebases)).toBe('acme/storefront')
    expect(otherCodebase('/r', '/x/shop/', codebases)).toBe('acme/storefront')
    expect(otherCodebase('/r', '/x/plain', codebases)).toBe('plain')
    expect(otherCodebase('/x/shop', '/x/shop', codebases)).toBe('')
  })

  it('a node stored without repo loads as before; one with repo keeps it', () => {
    const raw = { id: 'g', nodes: [{ id: 'a', mode: 'standard', projectId: null, title: 'A' }, { id: 'b', mode: 'standard', title: 'B', repo: '/x' }] }
    const [a, b] = coerceGraph(raw)!.nodes
    expect(a).toEqual(node('a', 'standard', null, { title: 'A' }))
    expect(b!.repo).toBe('/x')
  })

  it('a whole-shape save keeps a node\'s repo when the node is sent without it', () => {
    const stored = graph([node('a', 'standard', null, { repo: '/x' })], [])
    expect(mergeGraphShape(stored, { nodes: [{ id: 'a', title: 'A' }] }, () => 'new').nodes[0]!.repo).toBe('/x')
    expect(mergeGraphShape(stored, { nodes: [{ id: 'a', repo: '' }] }, () => 'new').nodes[0]!.repo).toBeUndefined()
  })
})
