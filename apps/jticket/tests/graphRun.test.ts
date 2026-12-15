// A graph's run — the rules (app/utils/graphRun.ts): each build's state read
// off its project, where the run stops, how a slot is handed down, which fork
// is left unstarted, and which builds owe a merge-down.
import { describe, expect, it } from 'vitest'
import type { CutReason, Graph, GraphNode } from '../app/utils/graphs'
import {
  buildsBelow,
  stackableUpstreams,
  coerceGraphRun,
  graphRunBlocker,
  graphRunNodes,
  graphRunSummary,
  graphRunTellings,
  isMainLine,
  mergeDownsOwed,
  newGraphRun,
  newGraphRunNode,
  runNodeOf,
  type GraphRun,
  type RunBuildFact,
} from '../app/utils/graphRun'

const node = (id: string, mode = 'standard', extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId: `p-${id}`, title: id.toUpperCase(), note: '', enteredAt: 't0', enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})
type Edge = [string, string] | [string, string, CutReason, string?]
const graph = (nodes: GraphNode[], edges: Edge[], run: GraphRun | null = null): Graph => ({
  id: 'g1', key: 'G-1', title: 'G', description: '', repo: '/r', nodes,
  edges: edges.map(([from, to, reason, why]) => ({ from, to, reason: reason ?? '', why: why ?? '' })),
  run, createdAt: '', updatedAt: '',
})

/** A build ready to run: entered, tickets open, a branch, no run yet. */
const fact = (nodeId: string, extra: Partial<RunBuildFact> = {}): RunBuildFact => ({
  nodeId,
  key: `PROJ-${nodeId.toUpperCase()}`,
  title: `Build ${nodeId}`,
  entered: true,
  done: false,
  tickets: { total: 3, open: ['TICK-1', 'TICK-2', 'TICK-3'], afkOpen: 3 },
  auto: { enabled: false, paused: '', pausedDetail: '', waitingOnYou: false },
  shipped: null,
  ended: '',
  branch: `proj/${nodeId}`,
  repo: '/r',
  slotVar: '',
  slot: '',
  planReady: false,
  planBuilding: false,
  ...extra,
})
const shipped = (nodeId: string, at = '2026-12-08T10:00:00Z', extra: Partial<RunBuildFact> = {}) =>
  fact(nodeId, { tickets: { total: 3, open: [], afkOpen: 0 }, shipped: { at, ok: true, why: '', url: 'https://gh/pr/1' }, ended: 'plan-finished', planReady: true, ...extra })
const facts = (...fs: RunBuildFact[]) => new Map(fs.map((f) => [f.nodeId, f]))
const run = (over: Partial<GraphRun> = {}): GraphRun => ({ ...newGraphRun('2026-12-08T09:00:00Z', 'runplan'), ...over })
/** Every build's codebase reads its slot from `slotVar` (one codebase, the graph's). */
const withVar = (f: Map<string, RunBuildFact>, slotVar: string) => (slotVar ? new Map([...f].map(([k, v]) => [k, { ...v, slotVar }])) : f)
const stateOf = (g: Graph, f: Map<string, RunBuildFact>, slotVar = '') => Object.fromEntries(graphRunNodes(g, g.run, withVar(f, slotVar)).map((n) => [n.nodeId, n.state]))
const viewOf = (g: Graph, f: Map<string, RunBuildFact>, id: string, slotVar = '') => graphRunNodes(g, g.run, withVar(f, slotVar)).find((n) => n.nodeId === id)!

// plan → a → b → c, stacked
const chain = (r: GraphRun | null = run(), edges: Edge[] = [['plan', 'a'], ['a', 'b'], ['b', 'c']]) =>
  graph([node('plan', 'plan'), node('a'), node('b', 'standard', { stackOn: 'a' }), node('c', 'standard', { stackOn: 'b' })], edges, r)

describe('each build starts when the one before it has shipped', () => {
  it('starts the first build and holds the rest behind it', () => {
    const g = chain()
    expect(stateOf(g, facts(fact('a'), fact('b'), fact('c')))).toEqual({ a: 'starting', b: 'waiting', c: 'waiting' })
    expect(viewOf(g, facts(fact('a'), fact('b'), fact('c')), 'b').why).toBe('waiting for PROJ-A (starting)')
  })
  it('reads a build whose own run is on as running, and the next one waits', () => {
    const g = chain()
    const f = facts(fact('a', { auto: { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false } }), fact('b'), fact('c'))
    expect(stateOf(g, f)).toEqual({ a: 'running', b: 'waiting', c: 'waiting' })
  })
  it('starts the next build once the one before it shipped — with no stop for a cut that only depends or improves', () => {
    for (const reason of ['depends', 'improvement'] as const) {
      const g = chain(run(), [['plan', 'a'], ['a', 'b', reason], ['b', 'c']])
      expect(stateOf(g, facts(shipped('a'), fact('b'), fact('c')))).toEqual({ a: 'shipped', b: 'starting', c: 'waiting' })
    }
  })
  it('counts a build marked done as shipped', () => {
    const g = chain()
    expect(stateOf(g, facts(fact('a', { done: true }), fact('b'), fact('c'))).a).toBe('shipped')
  })
  it('a build whose own run is paused or waiting on a HITL ticket needs the operator, on its own page', () => {
    const g = chain()
    const paused = viewOf(g, facts(fact('a', { auto: { enabled: true, paused: 'tip-red', pausedDetail: 'the tip is red', waitingOnYou: false } }), fact('b'), fact('c')), 'a')
    expect(paused).toMatchObject({ state: 'running', needsYou: true, why: 'the tip is red', action: null })
    // Waiting for its slot is the run's own business, not the operator's.
    expect(viewOf(g, facts(fact('a', { auto: { enabled: true, paused: 'waiting-slot', pausedDetail: 'waiting for the slot', waitingOnYou: false } }), fact('b'), fact('c')), 'a').needsYou).toBe(false)
    expect(viewOf(g, facts(fact('a', { auto: { enabled: true, paused: '', pausedDetail: '', waitingOnYou: true } }), fact('b'), fact('c')), 'a').needsYou).toBe(true)
  })
})

describe('where the run stops', () => {
  it('stops before a build cut for production verification or for risk, until continued', () => {
    for (const reason of ['verify', 'risk'] as const) {
      const g = chain(run(), [['plan', 'a'], ['a', 'b', reason, 'the username backfill'], ['b', 'c']])
      const f = facts(shipped('a'), fact('b'), fact('c'))
      const v = viewOf(g, f, 'b')
      expect(v).toMatchObject({ state: 'stopped', needsYou: true, action: 'continue' })
      expect(v.stops.map((s) => s.kind)).toEqual([reason])
      expect(v.why).toContain('the username backfill')
      g.run!.passed.b = 'now'
      expect(viewOf(g, f, 'b').state).toBe('starting')
    }
  })
  it('does not stop for the cut while the build before it is still running — it only waits', () => {
    const g = chain(run(), [['plan', 'a'], ['a', 'b', 'verify'], ['b', 'c']])
    expect(stateOf(g, facts(fact('a', { auto: { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false } }), fact('b'), fact('c'))).b).toBe('waiting')
  })
  it('stops when the build before it shipped with tickets still open — advisory ones are already left out of the fact', () => {
    const g = chain()
    const f = facts(shipped('a', undefined, { tickets: { total: 4, open: ['TICK-9'], afkOpen: 0 } }), fact('b'), fact('c'))
    const v = viewOf(g, f, 'b')
    expect(v.state).toBe('stopped')
    expect(v.stops).toEqual([{ kind: 'upstream-open', detail: 'PROJ-A still has a ticket open: TICK-9' }])
  })
  it('stops when the build before it ended without a push, naming why — and that build itself asks for Retry', () => {
    const g = chain(run())
    runNodeOf(g.run!, 'a').startedAt = '2026-12-08T09:01:00Z'
    const f = facts(fact('a', { tickets: { total: 3, open: [], afkOpen: 0 }, shipped: { at: 't', ok: false, why: "the integration tip's last merge check is red", url: '' }, ended: 'plan-finished' }), fact('b'), fact('c'))
    expect(viewOf(g, f, 'a')).toMatchObject({ state: 'unshipped', needsYou: true, action: 'retry', why: "the integration tip's last merge check is red" })
    const b = viewOf(g, f, 'b')
    expect(b.state).toBe('stopped')
    expect(b.stops[0]).toMatchObject({ kind: 'upstream-unshipped' })
    g.run!.passed.b = 'now'
    expect(viewOf(g, f, 'b').state).toBe('starting')
  })
  it('never starts a build two builds lead into: no joins', () => {
    const g = graph([node('a'), node('b'), node('c')], [['a', 'c'], ['b', 'c']], run())
    const v = viewOf(g, facts(shipped('a'), shipped('b'), fact('c')), 'c')
    expect(v).toMatchObject({ state: 'held', needsYou: true, action: null })
    expect(v.why).toContain('exactly one upstream build')
  })
  it('counts only builds in its own codebase toward a join, and still waits for the other (TICK-856)', () => {
    const g = graph([node('a'), node('b'), node('c')], [['a', 'c'], ['b', 'c']], run())
    expect(viewOf(g, facts(shipped('a'), fact('b', { repo: '/shop' }), fact('c')), 'c')).toMatchObject({ state: 'waiting', upstream: 'a' })
    expect(viewOf(g, facts(shipped('a'), shipped('b', undefined, { repo: '/shop' }), fact('c')), 'c')).toMatchObject({ state: 'starting', upstream: 'a', step: { kind: 'sync' } })
  })
})

describe('the steps that start a build, in the order the operator did them', () => {
  const g = chain()
  const step = (b: Partial<RunBuildFact>, slotVar = '', mutate?: (r: GraphRun) => void) => {
    const gg = chain(run())
    mutate?.(gg.run!)
    return graphRunNodes(gg, gg.run, withVar(facts(shipped('a', undefined, { slot: '2' }), fact('b', b), fact('c')), slotVar)).find((n) => n.nodeId === 'b')!.step
  }
  it('moves on into a node not entered yet, stacked on the build before it', () => {
    expect(step({ entered: false })).toEqual({ kind: 'enter', stackOn: 'a' })
    expect(graphRunNodes(g, g.run, facts(fact('a', { entered: false }), fact('b'), fact('c')))[0]!.step).toEqual({ kind: 'enter', stackOn: null })
  })
  it('holds a build with no tickets', () => {
    expect(step({ tickets: { total: 0, open: [], afkOpen: 0 } })).toMatchObject({ kind: 'hold', reason: 'no-tickets' })
  })
  it('cuts a missing integration branch from the upstream\'s', () => {
    expect(step({ branch: '' })).toEqual({ kind: 'cut', base: 'proj/a', stackOn: 'a' })
  })
  it('cuts a build whose upstream build is in another codebase from its own default branch, stacked on nothing — once that build shipped (TICK-856)', () => {
    const gg = chain(run())
    const other = (a: RunBuildFact) => facts(a, fact('b', { branch: '', repo: '/shop' }), fact('c'))
    // Still waits for the build before it, whatever its codebase.
    expect(viewOf(gg, other(fact('a')), 'b')).toMatchObject({ state: 'waiting', why: 'waiting for PROJ-A (starting)' })
    const v = viewOf(gg, other(shipped('a')), 'b')
    expect(v).toMatchObject({ state: 'starting', upstream: null })
    expect(v.step).toEqual({ kind: 'cut', base: '', stackOn: null })
    // Not entered yet: it is moved on into with no base either.
    expect(viewOf(gg, facts(shipped('a'), fact('b', { entered: false, repo: '/shop' }), fact('c')), 'b').step).toEqual({ kind: 'enter', stackOn: null })
    // Cut already: nothing to take in from another codebase.
    expect(viewOf(gg, facts(shipped('a'), fact('b', { repo: '/shop' }), fact('c')), 'b').step).toEqual({ kind: 'plan' })
  })
  it('takes the upstream in before anything else, once', () => {
    expect(step({})).toEqual({ kind: 'sync' })
    expect(step({}, '', (r) => { runNodeOf(r, 'b').syncedAt = 't' })).toEqual({ kind: 'plan' })
  })
  it('hands the upstream\'s slot down the main line — only in a codebase with slots, only to a build with none', () => {
    const synced = (r: GraphRun) => { runNodeOf(r, 'b').syncedAt = 't' }
    expect(step({}, 'slot_environment', synced)).toEqual({ kind: 'slot', inherit: '2', mainLine: true })
    expect(step({ slot: '3' }, 'slot_environment', synced)).toEqual({ kind: 'plan' })
    expect(step({}, '', synced)).toEqual({ kind: 'plan' })
  })
  it('sends a run-plan session, waits for it, and holds when it left no plan', () => {
    const ready = (r: GraphRun) => { Object.assign(runNodeOf(r, 'b'), { syncedAt: 't', slotChecked: true }) }
    expect(step({}, '', ready)).toEqual({ kind: 'plan' })
    expect(step({ planBuilding: true }, '', ready)).toEqual({ kind: 'wait-plan' })
    expect(step({}, '', (r) => { ready(r); runNodeOf(r, 'b').planning = { agent: 'x', since: 't' } })).toMatchObject({ kind: 'hold', reason: 'plan' })
    expect(step({ planReady: true }, '', ready)).toEqual({ kind: 'start', plan: true })
  })
  it('starts the plain loop when the run was started that way, or when only the human\'s tickets are open', () => {
    const gg = chain(run({ planner: 'loop' }))
    runNodeOf(gg.run!, 'b').syncedAt = 't'
    expect(graphRunNodes(gg, gg.run, facts(shipped('a'), fact('b'), fact('c')))[1]!.step).toEqual({ kind: 'start', plan: false })
    expect(step({ tickets: { total: 2, open: ['TICK-7'], afkOpen: 0 } }, '', (r) => { runNodeOf(r, 'b').syncedAt = 't' })).toEqual({ kind: 'start', plan: false })
  })
})

describe('forks', () => {
  // a → b (main line) → d ; a → c (fork) → e
  const fork = (r: GraphRun | null = run()) =>
    graph([node('a'), node('b'), node('c'), node('d'), node('e')], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'e']], r)
  it('keeps the slot down the first build after a fork; every other needs one of its own', () => {
    const g = fork()
    expect(['a', 'b', 'c', 'd', 'e'].map((id) => isMainLine(g, id, facts(...['a', 'b', 'c', 'd', 'e'].map((n) => fact(n)))))).toEqual([true, true, false, true, true])
  })
  it('reads the main line within one codebase: a build in another neither takes the slot nor makes a fork of the next (TICK-866)', () => {
    // a(/r) → b(/shop, earlier in node order) and a → c(/r): c is a's only build in /r, so it keeps a's slot.
    const g1 = graph([node('a'), node('b'), node('c')], [['a', 'b'], ['a', 'c']], run())
    for (const id of ['b', 'c']) runNodeOf(g1.run!, id).syncedAt = 't'
    const f1 = facts(shipped('a', undefined, { slot: '1' }), fact('b', { repo: '/shop' }), fact('c'))
    expect(['b', 'c'].map((id) => isMainLine(g1, id, f1))).toEqual([true, true])
    expect(viewOf(g1, f1, 'c', 'slot_environment').step).toEqual({ kind: 'slot', inherit: '1', mainLine: true })
    // [a1(/shop), a2, d, b], a1 → b, a2 → d, a2 → b: b is a2's second build in /r — a fork, so d alone keeps a2's slot.
    const g2 = graph([node('a1'), node('a2'), node('d'), node('b')], [['a1', 'b'], ['a2', 'd'], ['a2', 'b']], run())
    for (const id of ['d', 'b']) runNodeOf(g2.run!, id).syncedAt = 't'
    const f2 = facts(shipped('a1', undefined, { repo: '/shop' }), shipped('a2', undefined, { slot: '2' }), fact('d'), fact('b'))
    expect(['a1', 'a2', 'd', 'b'].map((id) => isMainLine(g2, id, f2))).toEqual([true, true, true, false])
    expect(viewOf(g2, f2, 'd', 'slot_environment').step).toEqual({ kind: 'slot', inherit: '2', mainLine: true })
    expect(viewOf(g2, f2, 'b', 'slot_environment').step).toEqual({ kind: 'slot', inherit: '', mainLine: false })
  })
  it('compares codebases only through sameCodebase: one spelling, an unknown codebase counts as the same (TICK-869)', () => {
    // a(/r) → b(/r/, first in node order) and a → c(/r): b is the same codebase, spelled otherwise — so it keeps the slot and c forks.
    const g1 = graph([node('a'), node('b'), node('c')], [['a', 'b'], ['a', 'c']], run())
    expect(['b', 'c'].map((id) => isMainLine(g1, id, facts(fact('a'), fact('b', { repo: '/r/' }), fact('c'))))).toEqual([true, false])
    // Two roots, x(/r) then y(unknown): y is in x's codebase, so x alone is the main line.
    const g2 = graph([node('x'), node('y')], [], run())
    expect(['x', 'y'].map((id) => isMainLine(g2, id, facts(fact('x'), fact('y', { repo: '' }))))).toEqual([true, false])
  })
  it('asks the fleet for a fork\'s slot instead of handing the upstream\'s down', () => {
    const g = fork()
    for (const id of ['b', 'c']) runNodeOf(g.run!, id).syncedAt = 't'
    const f = facts(shipped('a', undefined, { slot: '1' }), fact('b'), fact('c'), fact('d'), fact('e'))
    expect(viewOf(g, f, 'b', 'slot_environment').step).toEqual({ kind: 'slot', inherit: '1', mainLine: true })
    expect(viewOf(g, f, 'c', 'slot_environment').step).toEqual({ kind: 'slot', inherit: '', mainLine: false })
  })
  it('leaves a fork with no slot unstarted without holding the main line, and nothing waits on it', () => {
    const g = fork()
    runNodeOf(g.run!, 'c').skipped = { why: 'not started: no slot is free or idle', at: 't' }
    const f = facts(shipped('a'), fact('b', { auto: { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false } }), fact('c'), fact('d'), fact('e'))
    const nodes = graphRunNodes(g, g.run, f)
    expect(Object.fromEntries(nodes.map((n) => [n.nodeId, n.state]))).toEqual({ a: 'shipped', b: 'running', c: 'skipped', d: 'waiting', e: 'waiting' })
    expect(nodes.find((n) => n.nodeId === 'c')).toMatchObject({ needsYou: false, action: 'retry' })
    expect(graphRunSummary(nodes).needsYou).toBe(0)
  })
  it('never hands a slot across codebases: a build in another codebase asks its own fleet, under its own slot variable (TICK-857)', () => {
    const g = fork()
    for (const id of ['b', 'c']) runNodeOf(g.run!, id).syncedAt = 't'
    // a in /r (slot 1 of slot_environment); b in /shop, whose guide names env_slot.
    const f = facts(shipped('a', undefined, { slot: '1', slotVar: 'slot_environment' }), fact('b', { repo: '/shop', slotVar: 'env_slot' }), fact('c', { slotVar: 'slot_environment' }), fact('d'), fact('e'))
    expect(viewOf(g, f, 'b').step).toEqual({ kind: 'slot', inherit: '', mainLine: true })
    // A build whose own codebase has no slots takes none, whatever the graph's codebase has.
    const noSlots = facts(shipped('a', undefined, { slot: '1', slotVar: 'slot_environment' }), fact('b', { repo: '/shop' }), fact('c'), fact('d'), fact('e'))
    expect(viewOf(g, noSlots, 'b').step).not.toMatchObject({ kind: 'slot' })
    // Its slot is read under its own variable: set there, the slot step is done.
    expect(viewOf(g, facts(shipped('a', undefined, { slot: '1', slotVar: 'slot_environment' }), fact('b', { repo: '/shop', slotVar: 'env_slot', slot: '4' }), fact('c'), fact('d'), fact('e')), 'b').step).not.toMatchObject({ kind: 'slot' })
  })
  it('starts both sides of a fork at once in a codebase with no slots', () => {
    const g = fork()
    expect(stateOf(g, facts(shipped('a'), fact('b'), fact('c'), fact('d'), fact('e')))).toMatchObject({ b: 'starting', c: 'starting' })
  })
})

describe('the run as a whole', () => {
  it('is complete once every build shipped and nothing is being merged down', () => {
    const g = chain()
    const f = facts(shipped('a'), shipped('b'), shipped('c'))
    expect(graphRunSummary(graphRunNodes(g, g.run, f))).toMatchObject({ total: 3, shipped: 3, complete: true })
    runNodeOf(g.run!, 'c').mergeDown = { from: 'PROJ-B', at: 't', step: 'checking', sweep: 't' }
    expect(graphRunSummary(graphRunNodes(g, g.run, f)).complete).toBe(false)
  })
  it('refuses to start with no builds, no codebase, already on, or everything shipped', () => {
    const off = chain(null)
    const nodes = (g: Graph, f: Map<string, RunBuildFact>) => graphRunNodes(g, g.run, f)
    expect(graphRunBlocker(off, nodes(off, facts(fact('a'), fact('b'), fact('c'))))).toBe('')
    expect(graphRunBlocker(off, nodes(off, facts(shipped('a'), shipped('b'), shipped('c'))))).toContain('every build of G-1 has shipped')
    expect(graphRunBlocker({ ...off, repo: '' }, nodes(off, facts(fact('a'))))).toContain('no codebase')
    const on = chain()
    expect(graphRunBlocker(on, nodes(on, facts(fact('a'))))).toContain('already on')
    const plans = graph([node('plan', 'plan')], [], null)
    expect(graphRunBlocker(plans, nodes(plans, facts()))).toContain('no builds')
  })
  it('reads a stored run back with its defaults, and a new run keeps only what still means something', () => {
    expect(coerceGraphRun(null)).toBeNull()
    const r = coerceGraphRun({ enabled: true, startedAt: 't', planner: 'nope', passed: { b: 't1', c: 7 }, nodes: { b: { startedAt: 't2', hold: { reason: 'sync', detail: 'x', at: 't' }, mergeDown: { from: 'PROJ-A', step: 'odd' } } }, log: [{ at: 't', kind: 'started' }, null] })!
    expect(r).toMatchObject({ enabled: true, planner: 'runplan', passed: { b: 't1' }, ended: null })
    expect(r.nodes.b).toMatchObject({ startedAt: 't2', hold: { reason: 'sync' }, mergeDown: { from: 'PROJ-A', step: 'owed' }, slot: null })
    expect(r.log).toHaveLength(1)
    const again = newGraphRun('t9', 'loop', { ...r, nodes: { b: { ...newGraphRunNode(), startedAt: 't2', mergedDownAt: 't5' }, c: { ...newGraphRunNode(), startedAt: 't3' } } })
    expect(again).toMatchObject({ enabled: true, startedAt: 't9', planner: 'loop', passed: {} })
    expect(again.nodes).toEqual({ b: { ...newGraphRunNode(), mergedDownAt: 't5' } })
  })
})

describe('merge-down: a fix lands where it was reviewed, then goes into every build below', () => {
  const started = '2026-12-08T09:00:00Z'
  it('owes one to a build whose upstream shipped again after it took the upstream in', () => {
    const g = chain(run({ startedAt: started }))
    runNodeOf(g.run!, 'b').syncedAt = '2026-12-08T10:30:00Z'
    const before = facts(shipped('a', '2026-12-08T10:00:00Z'), shipped('b', '2026-12-08T11:00:00Z'), fact('c'))
    expect(mergeDownsOwed(g, g.run!, before)).toEqual([])
    const after = facts(shipped('a', '2026-12-08T12:00:00Z'), shipped('b', '2026-12-08T11:00:00Z'), fact('c'))
    // b has work of its own and is behind; c was never started, so its start will take b in anyway.
    expect(mergeDownsOwed(g, g.run!, after)).toEqual([{ nodeId: 'b', from: 'PROJ-A' }])
  })
  it('measures a build the run never synced from the run\'s start, not from the beginning of time', () => {
    const g = chain(run({ startedAt: started }))
    expect(mergeDownsOwed(g, g.run!, facts(shipped('a', '2026-12-07T10:00:00Z'), shipped('b', '2026-12-07T11:00:00Z'), fact('c')))).toEqual([])
    expect(mergeDownsOwed(g, g.run!, facts(shipped('a', '2026-12-08T09:30:00Z'), shipped('b', '2026-12-07T11:00:00Z'), fact('c')))).toEqual([{ nodeId: 'b', from: 'PROJ-A' }])
  })
  it('never moves a branch under a live run, and goes top down', () => {
    const g = chain(run({ startedAt: started }))
    const live = { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false }
    const a = shipped('a', '2026-12-08T12:00:00Z')
    expect(mergeDownsOwed(g, g.run!, facts(a, shipped('b', '2026-12-08T11:00:00Z', { auto: live }), fact('c')))).toEqual([])
    expect(mergeDownsOwed(g, g.run!, facts({ ...a, auto: live }, shipped('b', '2026-12-08T11:00:00Z'), fact('c')))).toEqual([])
    // b is mid merge-down: c waits for b to have moved, then owes its own.
    runNodeOf(g.run!, 'b').mergeDown = { from: 'PROJ-A', at: 't', step: 'checking', sweep: 't' }
    const f = facts(a, shipped('b', '2026-12-08T11:00:00Z'), shipped('c', '2026-12-08T11:30:00Z'))
    expect(mergeDownsOwed(g, g.run!, f)).toEqual([])
    Object.assign(runNodeOf(g.run!, 'b'), { mergeDown: null, mergedDownAt: '2026-12-08T13:00:00Z', syncedAt: '2026-12-08T13:00:00Z' })
    expect(mergeDownsOwed(g, g.run!, f)).toEqual([{ nodeId: 'c', from: 'PROJ-B' }])
  })
  it('shows a shipped build held on its merge-down as held, with Retry', () => {
    const g = chain()
    Object.assign(runNodeOf(g.run!, 'b'), { mergeDown: { from: 'PROJ-A', at: 't', step: 'checking', sweep: 't' }, hold: { reason: 'checks', detail: 'the merged tip is red', at: 't' } })
    expect(viewOf(g, facts(shipped('a'), shipped('b'), fact('c')), 'b')).toMatchObject({ state: 'held', needsYou: true, action: 'retry', why: 'the merged tip is red' })
  })
  it('lists every build below a node in the order a merge-down reaches them', () => {
    const g = graph([node('a'), node('b'), node('c'), node('d'), node('r', 'prreview')], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['a', 'r']])
    const f = facts(fact('a'), fact('b'), fact('c'), fact('d'))
    expect(buildsBelow(g, 'a', f).map((n) => n.id)).toEqual(['b', 'c', 'd'])
    expect(buildsBelow(g, 'd', f)).toEqual([])
  })
  it('never reaches a build in another codebase, nor the builds below it (TICK-856)', () => {
    const g = graph([node('a'), node('b'), node('c'), node('d')], [['a', 'b'], ['a', 'c'], ['b', 'd']])
    const f = facts(fact('a'), fact('b', { repo: '/shop' }), fact('c'), fact('d', { repo: '/shop' }))
    expect(buildsBelow(g, 'a', f).map((n) => n.id)).toEqual(['c'])
    // One spelling of a codebase is one codebase: a trailing slash is not another (TICK-867).
    const slash = facts(fact('a'), fact('b', { repo: '/shop' }), fact('c', { repo: `${fact('a').repo}/` }), fact('d', { repo: '/shop' }))
    expect(buildsBelow(g, 'a', slash).map((n) => n.id)).toEqual(['c'])
    expect(stackableUpstreams(g, 'c', slash).map((n) => n.id)).toEqual(['a'])
    // A build in another codebase that shipped again owes nothing below it.
    const c = graph([node('a'), node('b', 'standard', { stackOn: null })], [['a', 'b']], run({ startedAt: started }))
    expect(mergeDownsOwed(c, c.run!, facts(shipped('a', '2026-12-08T12:00:00Z'), shipped('b', '2026-12-08T11:00:00Z', { repo: '/shop' })))).toEqual([])
    expect(mergeDownsOwed(c, c.run!, facts(shipped('a', '2026-12-08T12:00:00Z'), shipped('b', '2026-12-08T11:00:00Z')))).toEqual([{ nodeId: 'b', from: 'PROJ-A' }])
  })
})

describe('telling the operator: each standstill once', () => {
  const stoppedChain = () => {
    const g = chain(run(), [['plan', 'a'], ['a', 'b', 'verify', 'the username backfill'], ['b', 'c']])
    return { g, nodes: graphRunNodes(g, g.run, facts(shipped('a'), fact('b'), fact('c'))) }
  }
  it('tells a stop when the run reaches it, and not again while it stands', () => {
    const { nodes } = stoppedChain()
    const first = graphRunTellings('G-1', nodes, {})
    expect(first.tell).toHaveLength(1)
    expect(first.tell[0]).toMatchObject({ nodeId: 'b', title: 'G-1 stopped before PROJ-B' })
    expect(first.tell[0]!.body).toContain('the username backfill')
    expect(graphRunTellings('G-1', nodes, first.told).tell).toEqual([])
  })
  it('forgets a build that moved on, so its next standstill is told again', () => {
    const { g, nodes } = stoppedChain()
    const told = graphRunTellings('G-1', nodes, {}).told
    g.run!.passed.b = 'now'
    const after = graphRunNodes(g, g.run, facts(shipped('a'), fact('b'), fact('c')))
    expect(graphRunTellings('G-1', after, told)).toEqual({ tell: [], told: {} })
  })
  it('leaves a build whose own run is paused to that run\'s notifications', () => {
    const g = chain()
    const nodes = graphRunNodes(g, g.run, facts(fact('a', { auto: { enabled: true, paused: 'tip-red', pausedDetail: 'the tip is red', waitingOnYou: false } }), fact('b'), fact('c')))
    expect(nodes.find((n) => n.nodeId === 'a')).toMatchObject({ state: 'running', needsYou: true })
    expect(graphRunTellings('G-1', nodes, {}).tell).toEqual([])
  })
  it('tells a build that ended without a push by its own name', () => {
    const g = chain(run())
    runNodeOf(g.run!, 'a').startedAt = '2026-12-08T09:01:00Z'
    const nodes = graphRunNodes(g, g.run, facts(fact('a', { tickets: { total: 3, open: [], afkOpen: 0 }, shipped: { at: 't', ok: false, why: 'the tip is red', url: '' }, ended: 'plan-finished' }), fact('b'), fact('c')))
    const titles = graphRunTellings('G-1', nodes, {}).tell.map((t) => t.title)
    expect(titles).toContain('PROJ-A ended without a push')
    expect(titles).toContain('G-1 stopped before PROJ-B')
  })
  it('a stored run without the record loads with an empty one', () => {
    expect(coerceGraphRun({ enabled: true, startedAt: 't', planner: 'loop' })!.told).toEqual({})
  })
})
