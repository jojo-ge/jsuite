// A graph's run — the rules (app/utils/graphRun.ts): each build's state read
// off its project, where the run stops, how many builds run at once, and which
// builds owe a merge-down. Its slots are tests/graphSlots.test.ts.
import { describe, expect, it } from 'vitest'
import { newGraphRunSlots } from '../app/utils/graphSlots'
import type { CutReason, Graph, GraphNode } from '../app/utils/graphs'
import {
  buildsBelow,
  coerceGraphRun,
  graphForks,
  graphRunBlocker,
  graphRunNodes,
  graphRunSummary,
  graphRunTellings,
  mergeDownsOwed,
  newGraphRun,
  newGraphRunNode,
  ownSlotBuilds,
  replacedSlotsText,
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
  slot: '',
  planReady: false,
  planBuilding: false,
  ...extra,
})
const shipped = (nodeId: string, at = '2026-12-08T10:00:00Z', extra: Partial<RunBuildFact> = {}) =>
  fact(nodeId, { tickets: { total: 3, open: [], afkOpen: 0 }, shipped: { at, ok: true, why: '', url: 'https://gh/pr/1' }, ended: 'plan-finished', planReady: true, ...extra })
const facts = (...fs: RunBuildFact[]) => new Map(fs.map((f) => [f.nodeId, f]))
const run = (over: Partial<GraphRun> = {}): GraphRun => ({ ...newGraphRun('2026-12-08T09:00:00Z', 'runplan'), ...over })
const stateOf = (g: Graph, f: Map<string, RunBuildFact>, slotVar = '') => Object.fromEntries(graphRunNodes(g, g.run, f, { slotVar }).map((n) => [n.nodeId, n.state]))
const viewOf = (g: Graph, f: Map<string, RunBuildFact>, id: string, slotVar = '') => graphRunNodes(g, g.run, f, { slotVar }).find((n) => n.nodeId === id)!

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
  it('goes on past a build that shipped with tickets still open, and stops only when one of the next build\'s is blocked by them', () => {
    const g = chain()
    const left = shipped('a', undefined, { tickets: { total: 4, open: ['TICK-9'], afkOpen: 0 } })
    expect(viewOf(g, facts(left, fact('b'), fact('c')), 'b').state).toBe('starting')
    expect(viewOf(g, facts(left, fact('b'), fact('c')), 'a').why).toContain('still open: TICK-9')
    const v = viewOf(g, facts(left, fact('b', { blockedBy: ['TICK-9'] }), fact('c')), 'b')
    expect(v).toMatchObject({ state: 'stopped', action: 'continue' })
    expect(v.stops).toEqual([{ kind: 'upstream-open', detail: 'tickets of PROJ-B are blocked by TICK-9, still open on a build before it' }])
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
})

describe('the steps that start a build, in the order the operator did them', () => {
  const g = chain()
  const step = (b: Partial<RunBuildFact>, slotVar = '', mutate?: (r: GraphRun) => void) => {
    const gg = chain(run())
    mutate?.(gg.run!)
    return graphRunNodes(gg, gg.run, facts(shipped('a', undefined, { slot: '2' }), fact('b', b), fact('c')), { slotVar }).find((n) => n.nodeId === 'b')!.step
  }
  it('moves on into a node not entered yet, stacked on the build before it', () => {
    expect(step({ entered: false })).toEqual({ kind: 'enter', stackOn: 'a' })
    expect(graphRunNodes(g, g.run, facts(fact('a', { entered: false }), fact('b'), fact('c')))[0]!.step).toEqual({ kind: 'enter', stackOn: null })
  })
  it('holds a build with no tickets', () => {
    expect(step({ tickets: { total: 0, open: [], afkOpen: 0 } })).toMatchObject({ kind: 'hold', reason: 'no-tickets' })
  })
  it('cuts a missing integration branch from the upstream\'s', () => {
    expect(step({ branch: '' })).toEqual({ kind: 'cut', base: 'proj/a' })
  })
  it('takes the upstream in before anything else, once', () => {
    expect(step({})).toEqual({ kind: 'sync' })
    expect(step({}, '', (r) => { runNodeOf(r, 'b').syncedAt = 't' })).toEqual({ kind: 'plan' })
  })
  it('gives it one of the run\'s slots before anything is planned — in a codebase with slots, whatever slot it had', () => {
    const synced = (r: GraphRun) => { runNodeOf(r, 'b').syncedAt = 't' }
    expect(step({}, 'slot_environment', synced)).toEqual({ kind: 'slot', upstream: '2' })
    expect(step({ slot: '3' }, 'slot_environment', synced)).toEqual({ kind: 'slot', upstream: '2' })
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
  const on = { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false }
  it('runs two builds at once and no more: the third waits its turn and starts when one has shipped', () => {
    const g = graph([node('a'), node('b'), node('c'), node('d')], [['a', 'b'], ['a', 'c'], ['a', 'd']], run())
    expect(stateOf(g, facts(shipped('a'), fact('b'), fact('c'), fact('d')))).toMatchObject({ b: 'starting', c: 'starting', d: 'queued' })
    const f = facts(shipped('a'), fact('b', { auto: on }), fact('c', { auto: on }), fact('d'))
    expect(viewOf(g, f, 'd')).toMatchObject({ state: 'queued', needsYou: false, action: null, step: null })
    expect(stateOf(g, facts(shipped('a'), shipped('b'), fact('c', { auto: on }), fact('d')))).toMatchObject({ d: 'starting' })
  })
  it('counts a late fix — a shipped build running again — and a build already given its slot', () => {
    const g = fork()
    runNodeOf(g.run!, 'c').slotChecked = true
    expect(stateOf(g, facts(fact('a', { auto: on }), shipped('b'), fact('c'), fact('d'), fact('e')))).toMatchObject({ a: 'running', d: 'queued' })
  })
  it('runs one at a time when the operator allows no second slot — in a codebase that has slots', () => {
    const g = fork(run({ slots: newGraphRunSlots('1', 'none') }))
    const f = facts(shipped('a'), fact('b', { auto: on }), fact('c'), fact('d'), fact('e'))
    expect(viewOf(g, f, 'c', 'slot_environment').state).toBe('queued')
    expect(viewOf(g, f, 'c').state).toBe('starting')
  })
  it('a build with no slot yet waits and is asked for again, needing nobody', () => {
    const g = fork()
    Object.assign(runNodeOf(g.run!, 'c'), { syncedAt: 't', waiting: { why: 'every slot is taken', at: 't' } })
    const f = facts(shipped('a'), fact('b', { auto: on }), fact('c'), fact('d'), fact('e'))
    expect(viewOf(g, f, 'c', 'slot_environment')).toMatchObject({ state: 'queued', needsYou: false, step: { kind: 'slot' }, why: 'waiting for a slot — every slot is taken' })
  })
  it('knows a graph whose builds can be ready at once, and one whose fork is behind it', () => {
    const g = fork()
    expect(graphForks(g, facts(shipped('a'), fact('b'), fact('c'), fact('d'), fact('e')))).toBe(true)
    expect(graphForks(g, facts(shipped('a'), shipped('b'), fact('c'), shipped('d'), fact('e')))).toBe(false)
    expect(graphForks(chain(), facts(fact('a'), fact('b'), fact('c')))).toBe(false)
  })
  it('starts both sides of a fork at once in a codebase with no slots', () => {
    const g = fork()
    expect(stateOf(g, facts(shipped('a'), fact('b'), fact('c'), fact('d'), fact('e')))).toMatchObject({ b: 'starting', c: 'starting' })
  })
})

describe('starting a run says which slots it replaces (TICK-2127)', () => {
  const on = { enabled: true, paused: '', pausedDetail: '', waitingOnYou: false }
  it('lists the builds it will give a slot that have one set: not a shipped one, one running, or one two builds lead into', () => {
    const g = graph(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => node(id)), [['a', 'b'], ['b', 'c'], ['a', 'd'], ['c', 'e'], ['d', 'e']])
    const f = facts(shipped('a', undefined, { slot: '1' }), fact('b', { slot: '3', auto: on }), fact('c', { slot: '2' }), fact('d'), fact('e', { slot: '3' }), fact('f', { slot: '3', done: true }))
    expect(ownSlotBuilds(g, f, (v) => ({ value: v, name: `slot ${v}` }))).toEqual([{ nodeId: 'c', key: 'PROJ-C', value: '2', name: 'slot 2', known: true }])
    // A value no slot of the codebase has is replaced all the same.
    expect(ownSlotBuilds(g, f, () => null)).toEqual([{ nodeId: 'c', key: 'PROJ-C', value: '2', name: '2', known: false }])
  })

  const own = [{ nodeId: 'b', key: 'PROJ-B', value: '3', name: 'slot 3', known: true }, { nodeId: 'c', key: 'PROJ-C', value: '1', name: 'slot 1', known: true }]
  const names = (v: string) => `slot ${v}`
  it('names those set to another slot than the one picked, and where they go instead', () => {
    expect(replacedSlotsText(own, { slot: '2', second: 'none' }, names)).toBe('The run replaces the slot already set for PROJ-B (slot 3), PROJ-C (slot 1). It puts each build in slot 2.')
    expect(replacedSlotsText(own, { slot: '1', second: 'none' }, names)).toBe('The run replaces the slot already set for PROJ-B (slot 3). It puts each build in slot 1.')
  })
  it('says "may" where it isn\'t known yet: a fork\'s build gets whichever of the two is idle, and any slot may come free', () => {
    // C is set to the run's own slot, which B may be in first.
    expect(replacedSlotsText(own, { slot: '1', second: '2' }, names)).toBe('The run replaces the slot already set for PROJ-B (slot 3). The run may replace the slot already set for PROJ-C (slot 1). It puts each build in slot 1, or in slot 2 while two builds have work side by side.')
    expect(replacedSlotsText(own.slice(0, 1), { slot: '1', second: '3' }, names)).toMatch(/^The run may replace the slot already set for PROJ-B \(slot 3\)\. It puts/)
    expect(replacedSlotsText(own.slice(0, 1), { slot: '1', second: 'auto' }, names)).toBe('The run may replace the slot already set for PROJ-B (slot 3). It puts each build in slot 1, or in a second slot while two builds have work side by side.')
    expect(replacedSlotsText(own.slice(0, 1), { slot: '', second: 'none' }, names)).toBe('The run may replace the slot already set for PROJ-B (slot 3). It puts each build in the slot that comes free.')
  })
  it('is sure of one set to no slot of the codebase, whatever is picked', () => {
    const main = [{ nodeId: 'b', key: 'PROJ-B', value: 'main', name: 'main', known: false }]
    expect(replacedSlotsText(main, { slot: '1', second: 'auto' }, names)).toMatch(/^The run replaces the slot already set for PROJ-B \(main\)\. It puts/)
    expect(replacedSlotsText(main, { slot: '', second: 'none' }, names)).toMatch(/^The run replaces/)
  })
  it('says nothing when no build has one set, or the only one set is the one picked', () => {
    expect(replacedSlotsText([], { slot: '2', second: 'auto' }, names)).toBe('')
    expect(replacedSlotsText(own.slice(1), { slot: '1', second: 'none' }, names)).toBe('')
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
    expect(buildsBelow(g, 'a').map((n) => n.id)).toEqual(['b', 'c', 'd'])
    expect(buildsBelow(g, 'd')).toEqual([])
  })
})

describe('telling the operator: each standstill once', () => {
  const stoppedChain = () => {
    const g = chain(run(), [['plan', 'a'], ['a', 'b', 'verify', 'the username backfill'], ['b', 'c']])
    return { g, nodes: graphRunNodes(g, g.run, facts(shipped('a'), fact('b'), fact('c')), { slotVar: '' }) }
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
    const after = graphRunNodes(g, g.run, facts(shipped('a'), fact('b'), fact('c')), { slotVar: '' })
    expect(graphRunTellings('G-1', after, told)).toEqual({ tell: [], told: {} })
  })
  it('leaves a build whose own run is paused to that run\'s notifications', () => {
    const g = chain()
    const nodes = graphRunNodes(g, g.run, facts(fact('a', { auto: { enabled: true, paused: 'tip-red', pausedDetail: 'the tip is red', waitingOnYou: false } }), fact('b'), fact('c')), { slotVar: '' })
    expect(nodes.find((n) => n.nodeId === 'a')).toMatchObject({ state: 'running', needsYou: true })
    expect(graphRunTellings('G-1', nodes, {}).tell).toEqual([])
  })
  it('tells a build that ended without a push by its own name', () => {
    const g = chain(run())
    runNodeOf(g.run!, 'a').startedAt = '2026-12-08T09:01:00Z'
    const nodes = graphRunNodes(g, g.run, facts(fact('a', { tickets: { total: 3, open: [], afkOpen: 0 }, shipped: { at: 't', ok: false, why: 'the tip is red', url: '' }, ended: 'plan-finished' }), fact('b'), fact('c')), { slotVar: '' })
    const titles = graphRunTellings('G-1', nodes, {}).tell.map((t) => t.title)
    expect(titles).toContain('PROJ-A ended without a push')
    expect(titles).toContain('G-1 stopped before PROJ-B')
  })
  it('tells tickets left open once, as something to know, when the run goes on past them', () => {
    const g = chain()
    const nodes = graphRunNodes(g, g.run, facts(shipped('a', undefined, { tickets: { total: 4, open: ['TICK-9'], afkOpen: 0 } }), fact('b'), fact('c')))
    const left = new Map([['a', ['TICK-9']]])
    const first = graphRunTellings('G-1', nodes, {}, left)
    expect(first.tell).toMatchObject([{ nodeId: 'a', title: 'PROJ-A shipped with a ticket open', fyi: true }])
    expect(graphRunTellings('G-1', nodes, first.told, left).tell).toEqual([])
  })
  it('a stored run without the record loads with an empty one', () => {
    expect(coerceGraphRun({ enabled: true, startedAt: 't', planner: 'loop' })!.told).toEqual({})
  })
})
