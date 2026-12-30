// Contracts, lanes and convergences — the rules (app/utils/contracts.ts and
// stackBase in app/utils/graphs.ts): what each build is, what it is cut from,
// which pull request its work goes out in and what holds it — and how a graph's
// run goes through them (app/utils/graphRun.ts).
import { describe, expect, it } from 'vitest'
import {
  buildRole,
  mayKeepStubs,
  pullRequestBase,
  releaseContents,
  releaseHolds,
  releaseOf,
  releaseSection,
  withReleaseSection,
  type ReleaseMember,
} from '../app/utils/contracts'
import { STUB_PATTERN } from '../app/utils/contractMarks'
import { alsoTakes, lanesInto, stackBase, stackChain, type CutReason, type Graph, type GraphNode } from '../app/utils/graphs'
import { graphRunNodes, graphRunTellings, mergeDownsOwed, newGraphRun, runNodeOf, takesIn, type GraphHoldTicket, type GraphRun, type RunBuildFact } from '../app/utils/graphRun'
import { withStillToWalk, stillToWalkSection } from '../app/utils/stillToWalk'

const node = (id: string, stackOn: string | null = null): GraphNode =>
  ({ id, mode: 'standard', projectId: `p-${id}`, title: id, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn })
type Edge = [string, string, CutReason?, string?]
const graph = (nodes: GraphNode[], edges: Edge[], run: GraphRun | null = null): Graph =>
  ({ id: 'g', key: 'G-1', title: 'G', description: '', repo: '/r', nodes, edges: edges.map(([from, to, reason, why]) => ({ from, to, reason: reason ?? 'depends', why: why ?? '' })), run, createdAt: '', updatedAt: '' })

// base → K1 → (a, b) → v1 → K2 → (c, d, e) → v2, where v2 stacks on c: c goes out by itself; own comes off v1.
const nodes = () => ['base', 'k1', 'a', 'b', 'v1', 'k2', 'c', 'd', 'e'].map((id) => node(id)).concat(node('v2', 'c'), node('own'))
const EDGES: Edge[] = [['base', 'k1'], ['k1', 'a'], ['k1', 'b'], ['a', 'v1'], ['b', 'v1'], ['v1', 'k2'], ['v1', 'own'], ['k2', 'c'], ['k2', 'd'], ['k2', 'e'], ['c', 'v2'], ['d', 'v2'], ['e', 'v2']]
const G = (run: GraphRun | null = null, edges = EDGES) => graph(nodes(), edges, run)
const isContract = (id: string) => id.startsWith('k')
const ids = (ns: GraphNode[]) => ns.map((n) => n.id)

describe('what a build is and what it is cut from', () => {
  it('cuts a convergence from what its lanes share, and one that names a lane from that lane', () => {
    expect(stackBase(G(), 'v1')?.id).toBe('k1')
    expect(ids(lanesInto(G(), 'v1'))).toEqual(['a', 'b'])
    expect(stackBase(G(), 'v2')?.id).toBe('c')
    expect(ids(lanesInto(G(), 'v2'))).toEqual(['d', 'e'])
    expect(ids(stackChain(G(), 'v2'))).toEqual(['c', 'k2', 'v1', 'k1', 'base'])
    expect(stackBase(graph([node('x'), node('y'), node('z')], [['x', 'z'], ['y', 'z']]), 'z')).toBeNull()
  })
  it("takes the code of a build cut from elsewhere, and leaves its release its own", () => {
    // notice comes off the default branch; c stacks on its contract and needs notice's code too.
    const g = graph([node('notice'), ...nodes().map((n) => (n.id === 'c' ? node('c', 'k2') : n))], [['notice', 'c'], ...EDGES])
    expect([ids(lanesInto(g, 'c')), ids(alsoTakes(g, 'c'))]).toEqual([[], ['notice']])
    expect([buildRole(g, 'c', isContract), mayKeepStubs(g, 'c', isContract)]).toEqual(['lane', true])
    expect([releaseOf(g, 'notice', isContract), pullRequestBase(g, 'notice', isContract)]).toEqual(['notice', null])
    expect(ids(releaseContents(g, 'c', isContract))).toEqual(['k2', 'c'])
    expect(ids(lanesInto(g, 'v2'))).toEqual(['d', 'e'])
    expect(ids(takesIn(g, 'c'))).toEqual(['k2', 'notice'])
  })
  it('never loops on a graph drawn in a circle', () => {
    const g = graph([node('x'), node('y'), node('z')], [['x', 'z'], ['y', 'z'], ['z', 'x'], ['z', 'y']])
    expect(stackBase(g, 'z')).toBeNull()
    expect(ids(stackChain(graph([node('x'), node('y')], [['x', 'y'], ['y', 'x']]), 'x'))).toEqual(['y', 'x'])
  })
  it('names each role', () => {
    const roles = Object.fromEntries(nodes().map((n) => [n.id, buildRole(G(), n.id, isContract)]))
    expect(roles).toEqual({ base: 'build', k1: 'contract', a: 'lane', b: 'lane', v1: 'convergence', k2: 'contract', c: 'lane', d: 'lane', e: 'lane', v2: 'convergence', own: 'build' })
  })
  it('lets stubs stand in a contract and in lanes still to be brought together, and nowhere else', () => {
    expect(nodes().filter((n) => mayKeepStubs(G(), n.id, isContract)).map((n) => n.id)).toEqual(['k1', 'a', 'b', 'k2', 'c', 'd', 'e'])
    expect(new RegExp(STUB_PATTERN).test(`// ${['CONTRACT', 'STUB'].join('-')}(TICK-12): the lane fills this in`)).toBe(true)
    expect(new RegExp(STUB_PATTERN).test('marked CONTRACT-STUB(TICK-n)')).toBe(false)
  })
})

describe('the pull request a build goes out in', () => {
  it('carries a contract and the lanes merged in; a lane the convergence stacks on goes out by itself, with the contract under it', () => {
    const out = Object.fromEntries(nodes().map((n) => [n.id, releaseOf(G(), n.id, isContract)]))
    expect(out).toEqual({ base: 'base', k1: 'v1', a: 'v1', b: 'v1', v1: 'v1', k2: 'c', c: 'c', d: 'v2', e: 'v2', v2: 'v2', own: 'own' })
    expect(ids(releaseContents(G(), 'v1', isContract))).toEqual(['k1', 'a', 'b', 'v1'])
  })
  it('goes into the release before it, past the contracts it carries; what is carried goes into what it was cut from', () => {
    const base = (id: string) => pullRequestBase(G(), id, isContract)?.id ?? null
    expect(['base', 'v1', 'c', 'v2', 'own'].map(base)).toEqual([null, 'base', 'v1', 'c', 'v1'])
    expect(['k1', 'a', 'k2', 'd'].map(base)).toEqual(['base', 'k1', 'v1', 'k2'])
  })
  it('a contract nothing was built on goes out by itself', () => {
    expect(releaseOf(graph([node('k1')], []), 'k1', isContract)).toBe('k1')
  })
})

describe('what holds a release', () => {
  const member = (checks: Record<string, string[]> = {}) => (id: string): ReleaseMember => ({ key: `PROJ-${id}`, title: id, checks: (checks[id] ?? []).map((key) => ({ key, title: `Check ${key}` })) })
  const edges = EDGES.map((e): Edge => (e[1] === 'k1' ? ['base', 'k1', 'verify', 'the backfill'] : e[0] === 'k1' && e[1] === 'b' ? ['k1', 'b', 'risk'] : e))
  it('is a verify or risk cut into any build it carries from outside, and their open release checks — cleared one by one', () => {
    const g = G(null, edges)
    const of = (id: string, checked = {}) => releaseHolds(g, id, isContract, member({ b: ['TICK-7'] }), checked)
    expect(of('v1')).toEqual([
      { kind: 'verify', nodeId: 'k1', ticket: '', text: 'PROJ-base is verified on production — the backfill' },
      { kind: 'ticket', nodeId: 'b', ticket: 'TICK-7', text: 'TICK-7 Check TICK-7' },
    ])
    expect(of('v1', { k1: 't' }).map((h) => h.kind)).toEqual(['ticket'])
    expect(of('base')).toEqual([])
    expect(of('c')).toEqual([])
  })
  it('says so on the pull request, beside what else is written there, and takes it back', () => {
    const walk = stillToWalkSection([{ key: 'TICK-9', title: 'Walk it' }])
    const held = releaseSection({ goesOutIn: '', holds: [{ text: 'PROJ-1 is verified on production' }] })
    expect(held).toContain('## Do not merge yet')
    const body = withReleaseSection(withStillToWalk('Mine.', walk), held)
    expect(body).toBe(`Mine.\n\n${walk}\n\n${held}`)
    expect(withStillToWalk(body, walk)).toBe(body)
    expect(withReleaseSection(body, releaseSection({ goesOutIn: '', holds: [] }))).toBe(`Mine.\n\n${walk}`)
    expect(releaseSection({ goesOutIn: 'PROJ-9 All of it', holds: [] })).toContain("PROJ-9 All of it's pull request")
  })
})

// ── The run ─────────────────────────────────────────────────────────────────

const fact = (id: string, extra: Partial<RunBuildFact> = {}): RunBuildFact => ({
  nodeId: id, key: `PROJ-${id}`, title: id, entered: true, done: false, tickets: { total: 1, open: ['TICK-1'], afkOpen: 1 },
  auto: { enabled: false, paused: '', pausedDetail: '', waitingOnYou: false }, shipped: null, ended: '', branch: `proj/${id}`, slot: '', planReady: false, planBuilding: false, ...extra,
})
const shipped = (id: string, extra: Partial<RunBuildFact> = {}) => fact(id, { tickets: { total: 1, open: [], afkOpen: 0 }, shipped: { at: '2026-12-30T10:00:00Z', ok: true, why: '', url: 'u' }, ended: 'complete', ...extra })
const run = () => newGraphRun('2026-12-30T09:00:00Z', 'loop')
const views = (g: Graph, done: string[], extra: Record<string, Partial<RunBuildFact>> = {}) =>
  graphRunNodes(g, g.run, new Map(g.nodes.map((n) => [n.id, done.includes(n.id) ? shipped(n.id, extra[n.id]) : fact(n.id, extra[n.id])])))
const states = (g: Graph, done: string[], extra: Record<string, Partial<RunBuildFact>> = {}) => Object.fromEntries(views(g, done, extra).map((n) => [n.nodeId, n.state]))

describe('a run through a contract', () => {
  it('waits for the operator to approve it, asks once, and then starts every lane', () => {
    const g = G(run())
    const open = views(g, ['base', 'k1'], { k1: { contract: ['TICK-5'] } }).filter((n) => ['a', 'b'].includes(n.nodeId))
    expect(open.map((n) => [n.state, n.needsYou, n.step])).toEqual([['waiting', true, null], ['waiting', false, null]])
    expect(open[0]!.approve).toEqual({ projectKey: 'PROJ-k1', tickets: ['TICK-5'] })
    const { tell, told } = graphRunTellings('G-1', open, {})
    expect(tell.map((t) => t.title)).toEqual(["Approve PROJ-k1's contract"])
    expect(graphRunTellings('G-1', open, told).tell).toEqual([])
    expect(states(g, ['base', 'k1'], { k1: { contract: [] } })).toMatchObject({ a: 'starting', b: 'starting', v1: 'waiting' })
  })
  it('has the contract decided before it takes a slot or gets a plan, and holds nobody else up', () => {
    const g = G({ ...run(), planner: 'runplan' })
    const deciding = (needsYou: boolean) => ({ k1: { deciding: { text: 'its contract waits', needsYou } } })
    const at = (extra: Record<string, Partial<RunBuildFact>>) => {
      const nodes = views(g, ['base'], extra)
      return nodes.find((n) => n.nodeId === 'k1')!
    }
    // Its branch first: the decisions are about the code it builds on.
    expect(at({ k1: { ...deciding(false).k1, branch: '' } }).step).toMatchObject({ kind: 'cut' })
    expect(at(deciding(false)).step).toEqual({ kind: 'sync' })
    runNodeOf(g.run!, 'k1').syncedAt = 't'
    expect(at(deciding(false))).toMatchObject({ state: 'starting', step: { kind: 'decide' }, needsYou: false, decide: false, why: 'its contract waits' })
    expect(at(deciding(true))).toMatchObject({ step: { kind: 'decide' }, needsYou: true, decide: true })
    expect(at({}).step).toEqual({ kind: 'plan' })
    // Its own notice tells the operator: the graph's run adds none.
    expect(graphRunTellings('G-1', views(g, ['base'], deciding(true)), {}).tell).toEqual([])
  })
  it('counts neither its approval nor a release check as a ticket left open that stops the run', () => {
    const left = (label: string): GraphHoldTicket => ({ key: 'TICK-5', project: 'PROJ-b', status: 'todo', hitl: true, blockers: [], title: 'x', labels: ['hitl', label] })
    expect(states(G(run()), ['base', 'k1', 'a', 'b'], { b: { openTickets: [left('release:check')] }, k1: { contract: [], openTickets: [left('contract:approval')] } }).v1).toBe('starting')
  })
  it('starts a convergence only once every lane has shipped, and stops when one ended without a push', () => {
    const g = G(run())
    expect(states(g, ['base', 'k1', 'a']).v1).toBe('waiting')
    expect(views(g, ['base', 'k1', 'a']).find((n) => n.nodeId === 'v1')!.why).toBe('waiting for PROJ-b (starting)')
    expect(states(g, ['base', 'k1', 'a', 'b']).v1).toBe('starting')
    runNodeOf(g.run!, 'b').startedAt = '2026-12-30T09:30:00Z'
    const red = { b: { shipped: { at: 't', ok: false, why: 'the tip is red', url: '' }, ended: 'complete', tickets: { total: 1, open: [], afkOpen: 0 } } }
    expect(views(g, ['base', 'k1', 'a'], red).find((n) => n.nodeId === 'v1')).toMatchObject({ state: 'stopped', stops: [{ kind: 'upstream-unshipped' }] })
  })
  it('cuts it from the contract, takes that in, then merges lane after lane before its own work', () => {
    const g = G(run())
    const done = ['base', 'k1', 'a', 'b']
    const step = (over: Partial<RunBuildFact> = {}) => views(g, done, { v1: over }).find((n) => n.nodeId === 'v1')!.step
    expect(step({ entered: false })).toEqual({ kind: 'enter', stackOn: null })
    expect(step({ branch: '' })).toEqual({ kind: 'cut', base: 'proj/k1' })
    expect(step()).toEqual({ kind: 'sync' })
    const rn = runNodeOf(g.run!, 'v1')
    rn.syncedAt = 't'
    expect(step()).toEqual({ kind: 'converge', lane: 'a' })
    rn.converged.a = 't'
    expect(step()).toEqual({ kind: 'converge', lane: 'b' })
    rn.converged.b = 't'
    expect(step()).toEqual({ kind: 'start', plan: false })
  })
  it('merges a late fix on a lane down into the convergence, and a fix on the contract into the lanes first', () => {
    const g = G(run())
    const all = new Map(g.nodes.map((n) => [n.id, shipped(n.id)]))
    for (const n of g.nodes) runNodeOf(g.run!, n.id).syncedAt = '2026-12-30T11:00:00Z'
    expect(ids(takesIn(g, 'v1'))).toEqual(['k1', 'a', 'b'])
    expect(mergeDownsOwed(g, g.run!, all)).toEqual([])
    all.set('b', shipped('b', { shipped: { at: '2026-12-30T12:00:00Z', ok: true, why: '', url: 'u' } }))
    expect(mergeDownsOwed(g, g.run!, all)).toEqual([{ nodeId: 'v1', from: 'PROJ-b' }])
    runNodeOf(g.run!, 'a').mergeDown = { from: 'PROJ-k1', at: 't', step: 'owed', sweep: '' }
    expect(mergeDownsOwed(g, g.run!, all)).toEqual([])
  })
})
