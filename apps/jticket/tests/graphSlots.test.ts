// A graph run's slots: which one a build gets (app/utils/graphSlots.ts, pure),
// then the run itself over the real store in the per-worker throwaway data
// root — the fleet stubbed, no build's own run ever advanced.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAutoLoop } from '../app/utils/autoLoop'
import type { FleetEnvView } from '../app/utils/fleet'
import type { SlotBlock, SlotCandidate } from '../app/utils/fleetSlots'
import { coerceGraphRunSlots, graphBuildsMax, moveLease, newGraphRunSlots, pickRunSlot, releaseExtra, repickSlot, slotHolders, type RunSlotInput } from '../app/utils/graphSlots'
import { newGraphRun, newGraphRunNode } from '../app/utils/graphRun'
import type { Graph, GraphNode } from '../app/utils/graphs'
import type { Project, Ticket } from '../server/utils/store'

const slot = (value: string, block: SlotBlock = '', over: Partial<SlotCandidate> = {}): SlotCandidate => ({
  env: `slot-${value}`, name: `slot ${value}`, value, state: block === 'reserved' ? 'reserved' : block ? 'held' : 'idle', why: block ? `taken (${block})` : 'idle', heldBy: [], block, dirty: 0, holder: '', ...over,
})
const pick = (slots: SlotCandidate[], over: Partial<RunSlotInput> = {}) =>
  pickRunSlot({ slots: newGraphRunSlots('1'), choice: { slotVar: 'v', slots, proposed: null }, using: [], upstream: '', own: [], ...over })

describe('which slot a build of the run gets', () => {
  it('keeps the run in its own slot from build to build', () => {
    expect(pick([slot('1'), slot('2')], { upstream: '1' })).toMatchObject({ kind: 'take', value: '1', moved: '' })
  })
  it('claims another only while those it has are in use, up to four, and picks it by itself', () => {
    expect(pick([slot('1', 'run'), slot('2', 'claim'), slot('3')], { using: ['1'] })).toMatchObject({ kind: 'take', value: '3', slots: { primary: '1', extras: ['3'] } })
    const both = { ...newGraphRunSlots('1'), extras: ['3'] }
    expect(pick([slot('1'), slot('2'), slot('3')], { slots: both, using: ['1', '3'] })).toMatchObject({ value: '2', slots: { extras: ['3', '2'] } })
    const four = { ...both, extras: ['2', '3', '4'] }
    expect(pick([slot('5')], { slots: four, using: ['1', '2', '3', '4'] })).toEqual({ kind: 'wait', why: "all 4 of the run's slots are in use" })
    // The build after the one in the second slot goes on there.
    expect(pick([slot('1'), slot('3')], { slots: both, using: ['1'], upstream: '3' })).toMatchObject({ value: '3' })
  })
  it('goes one at a time when told to, and waits for the second slot named', () => {
    expect(pick([slot('1'), slot('2')], { slots: newGraphRunSlots('1', 'none'), using: ['1'] }).kind).toBe('wait')
    const named = newGraphRunSlots('1', '2')
    expect(pick([slot('1'), slot('2', 'run'), slot('3')], { slots: named, using: ['1'] }).kind).toBe('wait')
    expect(pick([slot('1'), slot('2', 'claim'), slot('3')], { slots: named, using: ['1'] })).toMatchObject({ kind: 'take', value: '2', slots: { extras: ['2'] } })
  })
  it('takes over what the operator picked — whose branch is in it is theirs to decide — but waits for a run in it', () => {
    expect(pick([slot('1', 'claim')])).toMatchObject({ kind: 'take', value: '1', slots: { picked: [] } })
    expect(pick([slot('1', 'run'), slot('2')])).toEqual({ kind: 'wait', why: 'slot 1: taken (run)' })
    // Nobody picked it: someone else's branch is not the run's to move.
    expect(pick([slot('1', 'claim'), slot('2')], { slots: { ...newGraphRunSlots('1'), picked: [] } })).toMatchObject({ value: '2', slots: { primary: '2' } })
  })
  it('throws nothing away: a slot with uncommitted changes is left for another, saying why — and with no other, the operator picks', () => {
    const dirty = slot('1', 'dirty', { dirty: 2 })
    expect(pick([dirty, slot('2')])).toMatchObject({ kind: 'take', value: '2', moved: 'slot 1: 2 files with uncommitted changes in it', slots: { primary: '2' } })
    expect(pick([dirty, slot('2', 'claim')]).kind).toBe('stuck')
    expect(pick([slot('1'), slot('2')], { refused: [{ value: '1', why: 'a merge is half done in it' }] })).toMatchObject({ value: '2', moved: 'slot 1: a merge is half done in it' })
  })
  it('leaves a build where its own branch already is: what is uncommitted or made in there is its own', () => {
    const mine = (block: SlotBlock, dirty = 0) => slot('1', block, { dirty, holder: 'PROJ-B' })
    expect(pick([mine('dirty', 2), slot('2')], { build: 'PROJ-B' })).toMatchObject({ kind: 'take', value: '1', moved: '', slots: { primary: '1' } })
    expect(pick([mine('sandboxes'), slot('2')], { build: 'PROJ-B' })).toMatchObject({ value: '1', moved: '' })
    // Before the slot of the build before it, and before another that is free.
    const both = { ...newGraphRunSlots('2'), extras: ['1'] }
    expect(pick([slot('2'), mine('dirty', 2)], { slots: both, build: 'PROJ-B', upstream: '2' })).toMatchObject({ value: '1' })
    expect(pick([slot('2'), slot('3'), mine('dirty', 2)], { slots: newGraphRunSlots('2'), using: ['2'], build: 'PROJ-B' })).toMatchObject({ value: '1', slots: { primary: '2', extras: ['1'] } })
    // Another build's changes are still left alone, and so is a slot that is reserved, refused or in use.
    expect(pick([mine('dirty', 2), slot('2')], { build: 'PROJ-C' })).toMatchObject({ value: '2' })
    expect(pick([mine('reserved'), slot('2')], { build: 'PROJ-B' })).toMatchObject({ value: '2' })
    expect(pick([mine('dirty', 2), slot('2')], { build: 'PROJ-B', refused: [{ value: '1', why: 'no' }] })).toMatchObject({ value: '2' })
    expect(pick([mine('dirty', 2), slot('2')], { build: 'PROJ-B', using: ['1'] })).toMatchObject({ value: '2' })
  })
  it('goes to the slot picked before the one the build before it leaves, waits for a run in it, and says so when it can\'t be used', () => {
    const slots = repickSlot(newGraphRunSlots('1'), '3', ['1'], 't')
    const next = (three: SlotCandidate, over: Partial<RunSlotInput> = {}) => pick([slot('1'), slot('2'), three], { slots, upstream: '1', ...over })
    expect(next(slot('3'))).toMatchObject({ kind: 'take', value: '3', moved: '', slots: { primary: '3', extras: [] } })
    expect(next(slot('3', 'run'))).toEqual({ kind: 'wait', why: 'slot 3: taken (run)' })
    expect(next(slot('3', 'dirty', { dirty: 1 }))).toMatchObject({ kind: 'take', value: '1', moved: 'slot 3: 1 file with uncommitted changes in it', slots: { primary: '1', extras: [] } })
    // The other build of the fork: the second slot named, not the one the run is moving out of.
    const named = { ...repickSlot(newGraphRunSlots('1', '2'), '3', ['1'], 't'), picked: ['2'] }
    expect(next(slot('3'), { slots: named, using: ['3'] })).toMatchObject({ value: '2', slots: { primary: '3', extras: ['2'] } })
    // A build whose own branch is in the slot being left stays there.
    expect(pick([slot('1', 'dirty', { dirty: 1, holder: 'PROJ-B' }), slot('3')], { slots, build: 'PROJ-B' })).toMatchObject({ value: '1', moved: '' })
  })
  it('with no slot chosen takes the first that is free, and waits when there is none', () => {
    const none = newGraphRunSlots()
    expect(pick([slot('1', 'claim'), slot('2')], { slots: none })).toMatchObject({ value: '2', slots: { primary: '2' } })
    expect(pick([slot('1', 'claim'), slot('4', 'reserved')], { slots: none }).kind).toBe('wait')
  })
})

describe("the run's record", () => {
  it('gives the second slot back once nothing runs in it and nothing waits for it', () => {
    const s = { ...newGraphRunSlots('1'), extras: ['3'] }
    expect(releaseExtra(s, ['1', '3'], 0)).toBe(s)
    expect(releaseExtra(s, ['1'], 1)).toBe(s)
    expect(releaseExtra(s, ['1'], 0).extras).toEqual([])
    expect(releaseExtra(s, [], 1).extras).toEqual([])
  })
  it('puts a new pick in place of the slot not in use', () => {
    expect(repickSlot(newGraphRunSlots('1'), '2', [], 't')).toMatchObject({ primary: '2', extras: [] })
    expect(repickSlot({ ...newGraphRunSlots('1'), extras: ['3'] }, '2', ['1'], 't')).toMatchObject({ primary: '2', extras: ['1'] })
    expect(repickSlot({ ...newGraphRunSlots('1'), extras: ['3'] }, '2', ['3'], 't')).toMatchObject({ primary: '2', extras: ['3'] })
  })
  it('moves to a slot picked while a build is running: the run keeps the old one only for as long as that build is in it', () => {
    const moved = repickSlot(newGraphRunSlots('1'), '3', ['1'], 't')
    expect(moved).toMatchObject({ primary: '3', extras: ['1'] })
    expect(releaseExtra(moved, ['1'], 0)).toBe(moved)
    // Out of it, it goes back whatever waits: a run that waits for the slot picked keeps no idle one.
    expect(releaseExtra(moved, [], 2)).toMatchObject({ primary: '3', extras: [] })
    // And so with another slot named as the second and not used yet.
    expect(releaseExtra(repickSlot(newGraphRunSlots('1', '2'), '3', ['1'], 't'), ['3'], 2)).toMatchObject({ primary: '3', extras: [] })
    // The second slot it holds already, picked as the one to go on in — and a change of mind.
    expect(repickSlot({ ...newGraphRunSlots('1'), extras: ['3'] }, '3', ['1', '3'], 't')).toMatchObject({ primary: '3', extras: ['1'] })
    expect(repickSlot(moved, '1', ['1'], 't')).toMatchObject({ primary: '1', extras: [] })
    // The one named as its second slot: that is the run's own now.
    expect(repickSlot(newGraphRunSlots('1', '3'), '3', ['1'], 't')).toMatchObject({ primary: '3', extras: ['1'], second: 'auto' })
  })
  it('gives a slot two runs keep to the one that kept it first, whichever is listed or started first', () => {
    const of = (graph: string, startedAt: string, slots = newGraphRunSlots('3')) => ({ graph, startedAt, slots })
    expect(slotHolders([of('G-1', '2'), of('G-2', '1'), of('G-3', '3', { ...newGraphRunSlots('4'), extras: ['3'] })])).toEqual([{ graph: 'G-2', value: '3' }, { graph: 'G-3', value: '4' }])
    // Started before G-2, but changed to the slot after it — and again behind it once it has given it up and picked it anew.
    const late = repickSlot(newGraphRunSlots('1'), '3', [], '5')
    expect(slotHolders([of('G-1', '1', late), of('G-2', '4')])).toEqual([{ graph: 'G-2', value: '3' }])
    expect(slotHolders([of('G-1', '1', late), of('G-2', '6')])).toEqual([{ graph: 'G-1', value: '3' }])
    expect(slotHolders([of('G-1', '1', repickSlot(repickSlot(late, '1', [], '7'), '3', [], '8')), of('G-2', '6')])).toEqual([{ graph: 'G-2', value: '3' }])
  })
  it('follows a build that is moved: the slot it left is let go of, unless another build is in it', () => {
    const one = newGraphRunSlots('1')
    expect(moveLease({ ...one, picked: ['3'] }, '1', '3', [])).toEqual({ primary: '3', second: 'auto', extras: [], picked: [], pickedAt: {} })
    const both = { ...one, extras: ['2'] }
    expect(moveLease(both, '2', '3', ['1'])).toMatchObject({ primary: '1', extras: ['3'] })
    expect(moveLease(both, '1', '3', ['2'])).toMatchObject({ primary: '3', extras: ['2'] })
    // Into the run's other slot: one is enough.
    expect(moveLease(both, '1', '2', [])).toMatchObject({ primary: '2', extras: [] })
    expect(moveLease(both, '2', '1', [])).toMatchObject({ primary: '1', extras: [] })
    // A late fix whose old slot the next build is in takes another one of the run's.
    expect(moveLease(one, '1', '3', ['1'])).toMatchObject({ primary: '1', extras: ['3'] })
    expect(moveLease(both, '1', '3', ['1', '2'])).toMatchObject({ primary: '1', extras: ['2', '3'] })
    // It was in none of the run's, or the run had none yet.
    expect(moveLease(one, '', '3', [])).toMatchObject({ primary: '3', extras: [] })
    expect(moveLease(newGraphRunSlots(), '', '3', [])).toMatchObject({ primary: '3' })
    expect(moveLease(one, '1', '1', [])).toMatchObject({ primary: '1', extras: [] })
  })
  it('swaps the pair when the build moves into the slot named as the second', () => {
    expect(moveLease(newGraphRunSlots('1', '3'), '1', '3', [])).toMatchObject({ primary: '3', second: '1' })
  })
  it('loads what was stored — a single slot beside its own too — and allows four builds at once, fewer when told which slots it may use', () => {
    expect(coerceGraphRunSlots(null)).toBeNull()
    expect(coerceGraphRunSlots({ primary: '1', picked: ['1', 3] })).toEqual({ primary: '1', second: 'auto', extras: [], picked: ['1'], pickedAt: {} })
    expect(coerceGraphRunSlots({ primary: '1', pickedAt: { 1: 't', 2: 3 } })?.pickedAt).toEqual({ 1: 't' })
    expect([graphBuildsMax(null, false), graphBuildsMax(newGraphRunSlots('1'), true), graphBuildsMax(newGraphRunSlots('1', '2'), true), graphBuildsMax(newGraphRunSlots('1', 'none'), true)]).toEqual([4, 4, 2, 1])
    expect(coerceGraphRunSlots({ primary: '1', extra: '3' })?.extras).toEqual(['3'])
  })
})

// ── The run on the server ────────────────────────────────────────────────────

vi.mock('../server/utils/autoLoop', async (actual) => ({ ...(await actual<object>()), advanceAutoLoop: vi.fn(), autoModeBlocker: () => '' }))
vi.mock('../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), syncIntegrationBranch: vi.fn(async () => ({ ok: true, from: 'up', outcome: { ok: true, before: 'a', after: 'a' } })) }))
const told = vi.fn()
vi.mock('../server/utils/notify', async (actual) => ({ ...(await actual<object>()), notifyNow: (n: unknown[]) => n.length && told(n) }))

const REPO = mkdtempSync(join(tmpdir(), 'shop-graph-slots-'))
const GUIDE = '# shop\n\n## Project variables\n\n| `slot_environment` | `1` or `2` |\n'
let fleet: FleetEnvView[] = []
let storeMod: typeof import('../server/utils/store')
let graphRun: typeof import('../server/utils/graphRun')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleet }))
  graphRun = await import('../server/utils/graphRun')
})
afterAll(() => vi.unstubAllGlobals())

const env = (n: string, over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id: `slot-${n}`, name: `slot ${n}`, kind: 'slot', exists: true, dir: `/r/slot-${n}`, branch: 'master', project: null, ticket: null, flags: [], children: [], ...over }) as FleetEnvView
const node = (id: string): GraphNode => ({ id, mode: 'standard', projectId: `p-${id}`, title: id, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null })

/** a, then b and c side by side. */
function seed(over: Record<string, Partial<Project>> = {}) {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  store.projects = ['a', 'b', 'c'].map((id) => ({
    id: `p-${id}`, key: `PROJ-${id.toUpperCase()}`, title: id, description: '', mode: 'standard', repo: REPO, integrationBranch: `proj/${id}`, integrationBase: '',
    share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts, ...over[id],
  }) as Project)
  store.tickets = ['a', 'b', 'c'].map((id, i) => ({ id: `t-${id}`, key: `TICK-${i + 1}`, title: id, projectId: `p-${id}`, status: 'todo', type: 'task', agency: 'afk', labels: [], blockedBy: [], createdAt: ts, updatedAt: ts }) as unknown as Ticket)
  store.repos = [{ path: REPO, slug: '', defaultBranch: 'master', lastUsedAt: ts, prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [], worktreeGuide: { body: GUIDE, root: '', sources: [], verified: true, author: '', updatedAt: ts } } as never]
  store.graphs = [{ id: 'g', key: 'G-1', title: 'Shop', description: '', repo: REPO, nodes: ['a', 'b', 'c'].map(node), edges: [{ from: 'a', to: 'b', reason: '', why: '' }, { from: 'a', to: 'c', reason: '', why: '' }], run: null, createdAt: ts, updatedAt: ts } as Graph]
  storeMod.saveStore(store)
}
const proj = (id: string) => storeMod.loadStore().projects.find((p) => p.id === `p-${id}`)!
const run = (graph = 'g') => storeMod.loadStore().graphs.find((g) => g.id === graph)!.run!
// A press starts a tick of its own: let it end, or those below find it still going.
const tick = async (n = 6, graph = 'g') => { await new Promise((r) => setTimeout(r, 20)); for (let i = 0; i < n; i++) await graphRun.advanceGraphRun(graph) }
/** End a build's run as a shipped one. */
function ship(id: string) {
  const store = storeMod.loadStore()
  const p = store.projects.find((x) => x.id === `p-${id}`)!
  p.auto = { ...newAutoLoop(storeMod.now()), enabled: false, shipped: { at: storeMod.now(), ok: true, branch: p.integrationBranch, base: 'master', url: '', created: true, why: '' } as never }
  for (const t of store.tickets) if (t.projectId === p.id) t.status = 'done'
  storeMod.saveStore(store)
}
const start = async (body: object) => { graphRun.postGraphRun('G-1', await graphRun.namedRunSlots('G-1', { planner: 'loop', ...body })); await new Promise((r) => setTimeout(r, 20)); await tick() }

const change = async (graph: string, slot: string) => { graphRun.postGraphRun(graph, await graphRun.namedRunSlots(graph, { slot })); await new Promise((r) => setTimeout(r, 20)) }
/** Beside it G-2, d then e: its run keeps slot 3 since before G-1's was started, d has shipped and e is next. */
function seedOther() {
  const store = storeMod.loadStore()
  const [p, t, g] = [store.projects[0]!, store.tickets[0]!, store.graphs[0]!]
  for (const id of ['d', 'e']) {
    store.projects.push({ ...p, id: `p-${id}`, key: `PROJ-${id.toUpperCase()}`, title: id, integrationBranch: `proj/${id}`, vars: {} })
    store.tickets.push({ ...t, id: `t-${id}`, key: `TICK-${id}`, title: id, projectId: `p-${id}` })
  }
  store.graphs.push({ ...g, id: 'g2', key: 'G-2', title: 'Other', nodes: ['d', 'e'].map(node), edges: [{ from: 'd', to: 'e', reason: '', why: '' }], run: newGraphRun('2026-02-01T00:00:00.000Z', 'loop', null, newGraphRunSlots('3', 'none')) })
  storeMod.saveStore(store)
  ship('d')
}
/** G-1 is on in slot 1 since before G-2's run and is changed to G-2's slot — still behind it: what counts is when the slot was picked. */
async function changeToTaken() {
  const store = storeMod.loadStore()
  store.graphs[0]!.run = newGraphRun('2026-01-01T00:00:00.000Z', 'loop', null, newGraphRunSlots('1', 'none'))
  storeMod.saveStore(store)
  await change('G-1', '3')
}

beforeEach(() => {
  told.mockClear()
  fleet = [env('1'), env('2'), env('3')]
})

describe('a graph run and its slots', () => {
  it('starts the first build in the slot picked, hands it on, takes a second for the fork and gives it back', async () => {
    seed()
    await start({ slot: 'slot-2' })
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: { settled: '2', by: 'graph' } } })
    expect(proj('b').auto).toBeNull()

    ship('a')
    await tick()
    expect([proj('b').vars!.slot_environment, proj('c').vars!.slot_environment]).toEqual(['2', '1'])
    expect(run().slots).toMatchObject({ primary: '2', extras: ['1'] })

    ship('c')
    await tick()
    expect(run().slots).toMatchObject({ primary: '2', extras: [] })
    ship('b')
    await tick()
    expect(run().ended?.reason).toBe('complete')
  })

  it('starts the next build in a slot picked while one is running, and lets the old one go', async () => {
    seed()
    const store = storeMod.loadStore()
    store.graphs[0]!.edges = [{ from: 'a', to: 'b', reason: '', why: '' }, { from: 'b', to: 'c', reason: '', why: '' }]
    storeMod.saveStore(store)
    await start({ slot: '1' })
    graphRun.postGraphRun('G-1', await graphRun.namedRunSlots('G-1', { slot: '3' }))
    await tick()
    expect(proj('a').vars!.slot_environment).toBe('1')
    expect(run().slots).toMatchObject({ primary: '3', extras: ['1'], picked: ['3'] })

    ship('a')
    await tick()
    expect(proj('b')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
    expect(run().slots).toMatchObject({ primary: '3', extras: [], picked: [] })
    ship('b')
    await tick()
    expect(proj('c')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
  })

  it.each([['auto', '1'], ['2', '2']])('starts the first build of a fork in the slot picked, and the other in the second one (%s)', async (second, other) => {
    seed()
    await start({ slot: '1' })
    graphRun.postGraphRun('G-1', await graphRun.namedRunSlots('G-1', { slot: '3', second }))
    await tick()
    ship('a')
    await tick()
    expect([proj('b').vars!.slot_environment, proj('c').vars!.slot_environment]).toEqual(['3', other])
    expect(run().slots).toMatchObject({ primary: '3', extras: [other] })
  })

  it('keeps no idle slot while its builds wait for a run in the slot picked', async () => {
    seed()
    await start({ slot: '1' })
    graphRun.postGraphRun('G-1', await graphRun.namedRunSlots('G-1', { slot: '3' }))
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'p-x', key: 'PROJ-X', vars: { slot_environment: '3' }, auto: { ...newAutoLoop(storeMod.now()), enabled: true } })
    storeMod.saveStore(store)
    ship('a')
    await tick()
    expect([proj('b').auto, proj('c').auto]).toEqual([null, null])
    expect(run().slots).toMatchObject({ primary: '3', extras: [] })
    ship('x')
    await tick()
    expect([proj('b').vars!.slot_environment, proj('c').vars!.slot_environment]).toEqual(['3', '1'])
  })

  it('waits for a second slot and starts the fork by itself when one comes free, telling nobody', async () => {
    seed()
    fleet = [env('2'), env('1', { ticket: { key: 'TICK-99', title: '', status: 'in_progress', finished: false, projectKey: 'X' } })]
    await start({ slot: '2' })
    ship('a')
    await tick()
    expect(proj('b').auto?.enabled).toBe(true)
    expect(proj('c').auto).toBeNull()
    expect(run().nodes.c!.waiting?.why).toContain('every other is taken')
    expect(told).not.toHaveBeenCalled()
    fleet = [env('2'), env('1')]
    await tick()
    expect(proj('c')).toMatchObject({ vars: { slot_environment: '1' }, auto: { enabled: true } })
  })

  it('flags a build whose own run waits for a slot only once that needs the operator', async () => {
    seed()
    await start({ slot: '1' })
    const wait = (stuck: boolean) => {
      const store = storeMod.loadStore()
      Object.assign(store.projects.find((p) => p.id === 'p-a')!.auto!, { paused: { reason: 'waiting-slot', detail: 'Waiting for the slot', at: 't' }, slotGate: { connect: null, stuck } })
      return graphRun.graphRunView(store, store.graphs[0]!).nodes.find((n) => n.nodeId === 'a')
    }
    expect(wait(false)).toMatchObject({ state: 'running', needsYou: false, why: 'Waiting for the slot' })
    expect(wait(true)).toMatchObject({ state: 'running', needsYou: true, why: 'Waiting for the slot' })
  })

  it('leaves a slot with uncommitted changes alone, goes to another and says so', async () => {
    seed()
    fleet = [env('1', { dirty: 1 }), env('2')]
    await start({ slot: '1' })
    expect(proj('a').vars!.slot_environment).toBe('2')
    expect(told.mock.calls[0]![0][0]).toMatchObject({ title: 'G-1 moved to slot 2' })
  })

  it('goes on in the slot its branch is in when it is stopped and started again, uncommitted changes and all', async () => {
    seed({ a: { vars: { slot_environment: '1' } } })
    ship('a')
    const store = storeMod.loadStore()
    // A run stored before runs kept slots, b stopped by hand and started again.
    store.graphs[0]!.run = { ...(await import('../app/utils/graphRun')).newGraphRun('t', 'loop') }
    const b = store.projects.find((p) => p.id === 'p-b')!
    b.vars = { slot_environment: '1' }
    b.auto = { ...newAutoLoop(storeMod.now()), enabled: true, slotGate: { connect: null } }
    storeMod.saveStore(store)
    fleet = [env('1', { dirty: 2, branch: 'proj/b', project: { key: 'PROJ-B', title: 'b', done: false } }), env('2')]
    const { readSlots } = await import('../server/utils/slotReads')
    const { takeGraphSlot } = await import('../server/utils/graphLease')
    const read = await readSlots(REPO)
    const now = storeMod.loadStore()
    expect(takeGraphSlot(now, now.graphs[0]!, 'b', read)).toMatchObject({ kind: 'take', value: '1', moved: '' })
    expect(now.projects.find((p) => p.id === 'p-b')!.vars).toEqual({ slot_environment: '1' })
  })

  it('goes where a build\'s link says it is: the run\'s slot moves with it, and the next build takes that one', async () => {
    seed()
    await start({ slot: '1' })
    expect(run().slots).toMatchObject({ primary: '1' })
    const { recordSlotUsed } = await import('../server/utils/slotGate')
    expect(await recordSlotUsed('p-a', '/r/slot-3')).toMatchObject({ was: '1', value: '3' })
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '3' }, auto: { slotGate: { settled: '3', by: 'graph' } } })
    expect(run()).toMatchObject({ slots: { primary: '3', extras: [] }, nodes: { a: { slot: { value: '3' } } } })

    ship('a')
    // Between builds: slot 1 is anyone's, slot 3 is still the run's.
    const { readSlots } = await import('../server/utils/slotReads')
    const slots = (await readSlots(REPO)).choose(storeMod.loadStore())!.slots
    expect(slots.map((s) => [s.value, s.block])).toEqual([['1', ''], ['2', ''], ['3', 'graph']])
    await tick()
    expect(proj('b')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true, slotGate: { settled: '3' } } })
  })

  describe("the briefing before a build while the graph's run is on (TICK-2123)", () => {
    const briefed = async (id: string) => {
      const { graphBriefing } = await import('../server/utils/graphs')
      const store = storeMod.loadStore()
      const before = JSON.stringify(store.graphs[0])
      const { slot, flags } = await graphBriefing(store, store.graphs[0]!, id)
      // Asking changes nothing.
      expect(JSON.stringify(store.graphs[0])).toBe(before)
      expect(flags.map((f) => f.message)).toContain(slot!.summary)
      return slot!
    }
    /** a, then b, then c. */
    const chain = () => {
      const store = storeMod.loadStore()
      store.graphs[0]!.edges = [{ from: 'a', to: 'b', reason: '', why: '' }, { from: 'b', to: 'c', reason: '', why: '' }]
      storeMod.saveStore(store)
    }

    it('names the slot the run keeps, which the run then gives the build', async () => {
      seed()
      chain()
      await start({ slot: '2' })
      ship('a')
      const slot = await briefed('b')
      expect(slot.proposed).toMatchObject({ value: '2', state: 'idle' })
      expect(slot.summary).toBe("G-1's run gives it a slot when it starts — slot 2, as things stand.")
      await tick()
      expect(proj('b').vars!.slot_environment).toBe('2')
    })

    it('names it while a build before it is still running there, uncommitted work and all — never a second slot', async () => {
      seed()
      chain()
      await start({ slot: '2' })
      fleet = [env('1'), env('2', { dirty: 3, branch: 'proj/a', project: { key: 'PROJ-A', title: 'a', done: false } as never }), env('3')]
      for (const id of ['b', 'c']) {
        const slot = await briefed(id)
        // Still listed as it is now: held.
        expect(slot.proposed).toMatchObject({ value: '2', block: 'run', heldBy: ['PROJ-A'] })
        expect(slot.summary).not.toContain('Taken')
      }
      fleet = [env('1'), env('2'), env('3')]
      ship('a')
      await tick()
      expect(proj('b').vars!.slot_environment).toBe('2')
    })

    it('names the second slot for the other build of a fork, while the first runs in the run\'s own', async () => {
      seed()
      await start({ slot: '2' })
      ship('a')
      const store = storeMod.loadStore()
      const b = store.projects.find((p) => p.id === 'p-b')!
      b.vars = { slot_environment: '2' }
      b.auto = { ...newAutoLoop(storeMod.now()), enabled: true, slotGate: { connect: null, settled: '2' } }
      storeMod.saveStore(store)
      expect((await briefed('c')).proposed).toMatchObject({ value: '1' })
      await tick()
      expect(proj('c').vars!.slot_environment).toBe('1')
    })

    it('names the slot it goes to when the run\'s own can\'t be used, with why, and none while it waits or is stuck', async () => {
      seed()
      chain()
      await start({ slot: '2' })
      ship('a')
      fleet = [env('1'), env('2', { dirty: 1 })]
      const moved = await briefed('b')
      expect(moved.proposed).toMatchObject({ value: '1' })
      expect(moved.summary).toBe("G-1's run gives it a slot when it starts — slot 1, as things stand, instead of slot 2: 1 file with uncommitted changes in it. Taken: slot 2: 1 file with uncommitted changes in it.")
      fleet = [env('2', { dirty: 1 })]
      const stuck = await briefed('b')
      expect(stuck.proposed).toBeNull()
      expect(stuck.summary).toContain("Pick another on G-1's page")

      fleet = [env('1'), env('2'), env('3')]
      seedOther()
      await change('G-1', '3')
      const waits = await briefed('b')
      expect(waits.proposed).toBeNull()
      expect(waits.summary).toBe("G-1's run has no slot for it now — slot 3: held by G-2's run. It waits for one.")
    })

    /** What the briefing names for each build now, then what the run gives it once `then` has happened. */
    const agree = async (ids: string[], then: () => void) => {
      const said: Record<string, string | undefined> = {}
      for (const id of ids) said[id] = (await briefed(id)).proposed?.value
      then()
      await tick()
      expect(said).toEqual(Object.fromEntries(ids.map((id) => [id, proj(id).vars!.slot_environment])))
      return said
    }
    const reshape = (change: (graph: Graph, store: ReturnType<typeof storeMod.loadStore>) => void) => {
      const store = storeMod.loadStore()
      change(store.graphs[0]!, store)
      storeMod.saveStore(store)
    }
    const edge = (from: string, to: string) => ({ from, to, reason: '' as const, why: '' })

    it('names each build of a fork its own slot, while the one before them runs and once it has shipped', async () => {
      seed()
      await start({ slot: '2' })
      expect((await briefed('b')).proposed?.value).toBe('2')
      expect((await briefed('c')).proposed?.value).toBe('1')
      ship('a')
      expect(await agree(['b', 'c'], () => {})).toEqual({ b: '2', c: '1' })
    })

    it('names the run\'s one slot for both builds of a fork when it may have no second', async () => {
      seed()
      await start({ slot: '2', second: 'none' })
      expect((await briefed('c')).proposed?.value).toBe('2')
      ship('a')
      await tick()
      expect(await agree(['c'], () => ship('b'))).toEqual({ c: '2' })
    })

    it('counts only the builds of a fork the run can start before it: not one behind a contract to approve, held, or with no tickets', async () => {
      for (const change of [
        (g: Graph, store: ReturnType<typeof storeMod.loadStore>) => {
          // b comes after a contract still to approve; c doesn't.
          store.projects.push({ ...store.projects[0]!, id: 'p-k', key: 'PROJ-K', title: 'k', integrationBranch: 'proj/k', auto: { ...newAutoLoop('t'), enabled: false, shipped: { at: 't', ok: true } as never } })
          store.tickets.push({ ...store.tickets[0]!, id: 't-k', key: 'TICK-9', projectId: 'p-k', labels: ['hitl', 'contract:approval'] })
          g.nodes.push(node('k'))
          g.edges.push(edge('k', 'b'))
        },
        (g: Graph) => { g.run!.nodes.b = { ...newGraphRunNode(), hold: { reason: 'sync', detail: 'x', at: 't' } } },
        (_: Graph, store: ReturnType<typeof storeMod.loadStore>) => { store.tickets = store.tickets.filter((t) => t.projectId !== 'p-b') },
      ]) {
        seed()
        await start({ slot: '2' })
        reshape(change)
        expect((await briefed('c')).proposed?.value).toBe('2')
      }
    })

    it('reads a second slot as given back before the build after it starts', async () => {
      seed()
      reshape((g, store) => {
        store.projects.push({ ...store.projects[0]!, id: 'p-d', key: 'PROJ-D', title: 'd', integrationBranch: 'proj/d' })
        store.tickets.push({ ...store.tickets[0]!, id: 't-d', key: 'TICK-4', title: 'd', projectId: 'p-d' })
        g.nodes.push(node('d'))
        g.edges = [edge('a', 'b'), edge('a', 'c'), edge('c', 'd')]
      })
      await start({ slot: '2' })
      ship('a')
      await tick()
      ship('b')
      expect(run().slots).toMatchObject({ primary: '2', extras: ['1'] })
      expect(await agree(['d'], () => ship('c'))).toEqual({ d: '2' })
    })

    it('waits only for builds directly before it: one behind a plan starts beside the build before the plan', async () => {
      seed()
      reshape((g) => {
        g.nodes = [node('a'), { ...node('pl'), mode: 'plan', projectId: null }, node('b')]
        g.edges = [edge('a', 'pl'), edge('pl', 'b')]
        g.run = newGraphRun('2026-01-01T00:00:00.000Z', 'loop', null, newGraphRunSlots('2'))
      })
      expect(await agree(['a', 'b'], () => {})).toEqual({ a: '2', b: '1' })
    })

    it.each([
      ['one of its tickets\' branches', { branch: 'tick/1', ticket: { key: 'TICK-1', title: '', status: 'in_progress', finished: false, projectKey: 'PROJ-A' } }],
      ['a branch nothing owns', { branch: 'scratch' }],
    ])('keeps naming the slot the build before it runs in with %s checked out there', async (_, over) => {
      seed()
      chain()
      await start({ slot: '2' })
      fleet = [env('1'), env('2', over as never), env('3')]
      expect(await agree(['b'], () => { ship('a'); fleet = [env('1'), env('2'), env('3')] })).toEqual({ b: '2' })
    })

    it('names it for a proposed build, and goes back to the first free one when the run is off', async () => {
      seed()
      chain()
      await start({ slot: '2' })
      ship('a')
      const store = storeMod.loadStore()
      store.graphs[0]!.nodes[1]!.projectId = null
      storeMod.saveStore(store)
      expect((await briefed('b')).proposed).toMatchObject({ value: '2' })
      store.graphs[0]!.run!.enabled = false
      storeMod.saveStore(store)
      const off = await briefed('b')
      expect(off.proposed).toMatchObject({ value: '1' })
      expect(off.summary).toMatch(/^Its run takes a slot when it starts — slot 1 now/)
    })
  })

  const place = async (id: string, value: string) => {
    const { placeInSlot } = await import('../server/utils/graphLease')
    const store = storeMod.loadStore()
    placeInSlot(store, store.projects.find((p) => p.id === `p-${id}`)!, { slotVar: 'slot_environment', value }, { by: 'hand' })
    storeMod.saveStore(store)
  }

  it('goes with a build that ended without a push, so Retry starts it in the slot it was moved to', async () => {
    seed()
    await start({ slot: '1' })
    const store = storeMod.loadStore()
    store.projects[0]!.auto = { ...newAutoLoop(storeMod.now()), enabled: false }
    storeMod.saveStore(store)
    await place('a', '3')
    expect(run()).toMatchObject({ slots: { primary: '3' }, nodes: { a: { slot: { value: '3' } } } })
    graphRun.postGraphRun('G-1', { retry: 'a' })
    await new Promise((r) => setTimeout(r, 20))
    await tick()
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true, slotGate: { settled: '3' } } })
  })

  it('never keeps a slot another graph\'s run keeps: the build goes there, the run stays', async () => {
    seed()
    await start({ slot: '1' })
    const store = storeMod.loadStore()
    store.graphs.push({ ...structuredClone(store.graphs[0]!), id: 'g2', key: 'G-2', nodes: [], edges: [], run: { ...structuredClone(run()), nodes: {}, slots: newGraphRunSlots('3') } })
    storeMod.saveStore(store)
    await place('a', '3')
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '3' }, auto: { slotGate: { settled: '3', by: 'hand' } } })
    expect(run()).toMatchObject({ slots: { primary: '1', extras: [] }, nodes: { a: { slot: { value: '3' } } } })
  })

  it('leaves the run\'s slot alone when a build it isn\'t running is given another', async () => {
    seed()
    await start({ slot: '1' })
    await place('b', '3')
    expect(proj('b').vars).toEqual({ slot_environment: '3' })
    expect(run().slots).toMatchObject({ primary: '1', extras: [] })
    expect(run().nodes.b?.slot ?? null).toBeNull()
  })

  it('is held when its slot can\'t be used and no other can, until the operator picks one', async () => {
    seed()
    fleet = [env('1', { dirty: 1 })]
    await start({ slot: '1' })
    expect(run().nodes.a!.hold).toMatchObject({ reason: 'no-slot' })
    fleet = [env('1', { dirty: 1 }), env('2')]
    graphRun.postGraphRun('G-1', await graphRun.namedRunSlots('G-1', { retry: 'a', slot: '2' }))
    await new Promise((r) => setTimeout(r, 20))
    await tick()
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true } })
  })

  it('waits for a slot another graph\'s run keeps, which goes on there first, and starts in it by itself once that run has ended', async () => {
    seed()
    seedOther()
    await start({ slot: '3' })
    // Asked first, with the slot idle between G-2's builds: it still waits.
    expect(proj('a').auto).toBeNull()
    expect(run().nodes.a!.waiting?.why).toBe("slot 3: held by G-2's run")

    await tick(6, 'g2')
    expect(proj('e')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
    await tick()
    expect(proj('a').auto).toBeNull()

    ship('e')
    await tick(6, 'g2')
    expect(run('g2').ended?.reason).toBe('complete')
    await tick()
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
    expect(told.mock.calls.flatMap((c) => c[0]).filter((n) => n.attention)).toEqual([])
  })

  it('waits the same when it is changed to that slot, and starts there once the other run is changed to another', async () => {
    seed()
    seedOther()
    await changeToTaken()
    await tick()
    expect(run().nodes.a!.waiting?.why).toBe("slot 3: held by G-2's run")
    expect(proj('a').auto).toBeNull()

    await change('G-2', '2')
    await tick()
    expect(proj('a')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
    await tick(6, 'g2')
    expect(proj('e')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true } })
  })

  it('leaves the slot to the run that keeps it when another is changed to it', async () => {
    seed()
    seedOther()
    await changeToTaken()
    await tick()
    await tick(6, 'g2')
    expect(proj('e')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
    expect(proj('a').auto).toBeNull()
  })

  it('is not held up by a late fix on a build that shipped from the slot, which waits for one itself', async () => {
    seed({ a: { vars: { slot_environment: '3' } } })
    seedOther()
    ship('a')
    const store = storeMod.loadStore()
    store.graphs[0]!.run = newGraphRun('2026-03-01T00:00:00.000Z', 'loop', null, newGraphRunSlots('3', 'none'))
    const a = store.projects.find((p) => p.id === 'p-a')!
    a.auto = { ...newAutoLoop(storeMod.now()), enabled: true, slotGate: { connect: null, released: true } }
    storeMod.saveStore(store)
    const { readSlots } = await import('../server/utils/slotReads')
    const { takeGraphSlot } = await import('../server/utils/graphLease')
    const read = await readSlots(REPO)
    const at = storeMod.loadStore()
    expect(takeGraphSlot(at, at.graphs[0]!, 'a', read)).toEqual({ kind: 'wait', why: "slot 3: held by G-2's run" })
    await tick(6, 'g2')
    expect(proj('e')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
  })

  it('has a run stored before runs kept slots go behind the one that keeps the slot already', async () => {
    seed({ a: { vars: { slot_environment: '3' } } })
    seedOther()
    ship('a')
    const store = storeMod.loadStore()
    store.graphs[0]!.run = newGraphRun('2026-01-01T00:00:00.000Z', 'loop')
    storeMod.saveStore(store)
    await tick()
    expect(run().slots?.primary).toBe('3')
    await tick(6, 'g2')
    expect(proj('e')).toMatchObject({ vars: { slot_environment: '3' }, auto: { enabled: true } })
  })

  // TICK-2119: a late fix on a, which shipped from slot 2, while b — right after it — has been promised that slot.
  describe('a shipped build started again while the next one has its slot', () => {
    const inSlot2 = (id: string) => env('2', { branch: `proj/${id}`, project: { key: `PROJ-${id.toUpperCase()}`, title: id, done: false } })
    const taken = env('1', { ticket: { key: 'TICK-99', title: '', status: 'in_progress', finished: false, projectKey: 'X' } })
    const connects = vi.fn()
    let agents = new Map<string, string>()
    let gate: typeof import('../server/utils/slotGate')
    beforeAll(async () => {
      vi.stubGlobal('findKnownRepo', storeMod.findKnownRepo)
      vi.stubGlobal('listWorktrees', async () => [])
      vi.stubGlobal('herdrAgents', async () => agents)
      vi.stubGlobal('tellSettledSlot', async () => null)
      vi.stubGlobal('connectAfterCut', async (_s: unknown, p: Project) => { connects(p.key, p.vars!.slot_environment); return { dispatched: true, why: '', agent: `worktree-${p.key.toLowerCase()}` } })
      gate = await import('../server/utils/slotGate')
    })
    const edit = (fn: (store: ReturnType<typeof storeMod.loadStore>) => void) => { const store = storeMod.loadStore(); fn(store); storeMod.saveStore(store) }
    const restart = async (id: string) => {
      const { setAutoMode } = await import('../server/utils/autoLoop')
      edit((store) => { const p = store.projects.find((x) => x.id === `p-${id}`)!; p.auto = setAutoMode(store, p, { enabled: true }) })
    }
    /** a shipped from slot 2; b is given it and its run plan is being written. */
    const promised = async (second: string, others: FleetEnvView[]) => {
      connects.mockClear()
      agents = new Map()
      seed()
      edit((store) => { store.graphs[0]!.nodes.pop(); store.graphs[0]!.edges.pop() })
      fleet = [inSlot2('a'), ...others]
      await start({ slot: '2', second })
      ship('a')
      edit((store) => {
        const run = store.graphs[0]!.run!
        run.planner = 'runplan'
        store.projects.find((p) => p.id === 'p-b')!.runPlanBuild = { agent: 'runplan-proj-b', startedAt: storeMod.now() } as never
      })
      await tick()
      expect(run().nodes.b).toMatchObject({ slot: { value: '2' }, slotChecked: true, startedAt: '' })
      expect(proj('b').auto).toBeNull()
    }

    it.each([['auto', [taken]], ['none', [env('1')]]] as Array<[string, FleetEnvView[]]>)('goes on in it, and the next one starts there once it has shipped (second slot: %s)', async (second, others) => {
      await promised(second, others)
      await restart('a')
      expect(await gate.holdForSlot('p-a')).toBe(false)
      expect(proj('a')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: null, paused: null } })

      // b's plan is in: it still waits for a.
      edit((store) => { store.graphs[0]!.run!.planner = 'loop'; store.projects.find((p) => p.id === 'p-b')!.runPlanBuild = null })
      await tick()
      expect(proj('b').auto).toBeNull()

      ship('a')
      await tick()
      expect(proj('b')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: { settled: '2', by: 'graph' } } })
      expect(await gate.holdForSlot('p-b')).toBe(true)
      expect(connects.mock.calls).toEqual([['PROJ-B', '2']])
      fleet = [inSlot2('b'), ...others]
      expect(await gate.holdForSlot('p-b')).toBe(false)
      expect(told.mock.calls.flatMap((c) => c[0]).filter((n) => n.attention)).toEqual([])
    })

    // TICK-2121: the graph's run keeps its builds in its own slots, and says so.
    it('goes on in the run’s slot over one set on it by hand since it shipped, and says so', async () => {
      await promised('none', [env('1')])
      const { setProjectVars } = await import('../server/utils/graphLease')
      edit((store) => { const a = store.projects.find((p) => p.id === 'p-a')!; setProjectVars(store, a, { slot_environment: '1' }, { ...a.vars }) })
      await restart('a')
      told.mockClear()
      expect(await gate.holdForSlot('p-a')).toBe(false)
      expect(proj('a').vars).toEqual({ slot_environment: '2' })
      expect(told.mock.calls.flatMap((c) => c[0])).toEqual([expect.objectContaining({ title: 'PROJ-A runs in slot 2', body: "Slot 1 was set on it by hand, but G-1's run keeps its builds in its own slots. Nothing was thrown away." })])
    })

    it('names the slot set by hand too when the run moves to another of its own', async () => {
      await promised('none', [env('1'), env('3')])
      const { setProjectVars } = await import('../server/utils/graphLease')
      edit((store) => { const a = store.projects.find((p) => p.id === 'p-a')!; setProjectVars(store, a, { slot_environment: '3' }, { ...a.vars }) })
      fleet = [env('2', { dirty: 2 }), env('1'), env('3')]
      await restart('a')
      told.mockClear()
      await gate.holdForSlot('p-a')
      expect(proj('a').vars).toEqual({ slot_environment: '1' })
      expect(told.mock.calls.flatMap((c) => c[0])).toEqual([expect.objectContaining({ title: 'G-1 moved to slot 1', body: "PROJ-A runs there instead — slot 2: 2 files with uncommitted changes in it; slot 3 was set on it by hand, but G-1's run keeps its builds in its own slots. Nothing was thrown away." })])
    })

    it('waits while a connect session is still putting the next one there, though that one was turned off — not once it has stopped', async () => {
      await promised('none', [env('1')])
      await restart('a')
      agents = new Map([['worktree-proj-b', 'working']])
      expect(await gate.holdForSlot('p-a')).toBe(true)
      expect(proj('a').auto!.paused!.detail).toContain("the run's slot is in use")
      // It got there and stays listed in herdr, idle: b still waits for a, so a takes the slot back.
      agents = new Map([['worktree-proj-b', 'idle']])
      fleet = [inSlot2('b'), env('1')]
      expect(await gate.holdForSlot('p-a')).toBe(true)
      expect(connects.mock.calls).toEqual([['PROJ-A', '2']])
      fleet = [inSlot2('a'), env('1')]
      expect(await gate.holdForSlot('p-a')).toBe(false)
    })

    it('waits for the next one instead when that one was started by hand, which connects there', async () => {
      await promised('none', [env('1')])
      await restart('a')
      await restart('b')
      expect(await gate.holdForSlot('p-b')).toBe(true)
      expect(await gate.holdForSlot('p-a')).toBe(true)
      expect(connects.mock.calls).toEqual([['PROJ-B', '2']])
      fleet = [inSlot2('b'), env('1')]
      expect(await gate.holdForSlot('p-b')).toBe(false)
      expect(await gate.holdForSlot('p-a')).toBe(true)

      ship('b')
      expect(await gate.holdForSlot('p-a')).toBe(true)
      expect(connects.mock.calls.at(-1)).toEqual(['PROJ-A', '2'])
    })

    // TICK-2124
    it('takes the slot back from the next one when that one was refused it and waits for another', async () => {
      await promised('auto', [taken])
      await restart('b')
      expect(await gate.holdForSlot('p-b')).toBe(true)
      expect(proj('b').auto!.slotGate).toMatchObject({ settled: '2', by: 'graph' })
      gate.slotBlocked('p-b', 'a merge is half done in it', '2')
      expect(await gate.holdForSlot('p-b')).toBe(true)
      await restart('a')
      expect(await gate.holdForSlot('p-a')).toBe(false)
      expect(proj('a')).toMatchObject({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: null, paused: null } })
    })
  })

  it('refuses a slot that names nothing, a reserved one, and the same one twice', async () => {
    seed()
    const store = storeMod.loadStore()
    store.repos[0]!.reservedSlots = [{ env: 'slot-3', why: 'metrics', at: '' }]
    storeMod.saveStore(store)
    await expect(graphRun.namedRunSlots('G-1', { slot: '9' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(graphRun.namedRunSlots('G-1', { slot: '3' })).rejects.toMatchObject({ statusMessage: expect.stringContaining('reserved: metrics') })
    await expect(graphRun.namedRunSlots('G-1', { slot: '1', second: 'slot-1' })).rejects.toMatchObject({ statusCode: 400 })
    expect(await graphRun.namedRunSlots('G-1', { slot: 'slot 1', second: 'none' })).toEqual({ slot: '1', second: 'none' })
  })

  it('names, before it starts, the builds whose own slot it then replaces (TICK-2127)', async () => {
    seed({ a: { vars: { slot_environment: 'slot-3' } }, c: { vars: { slot_environment: '2' } } })
    expect((await graphRun.graphSlotsView('G-1')).ownSlots).toEqual([
      { nodeId: 'a', key: 'PROJ-A', value: '3', name: 'slot 3', known: true },
      { nodeId: 'c', key: 'PROJ-C', value: '2', name: 'slot 2', known: true },
    ])
    await start({ slot: '1' })
    expect(proj('a').vars!.slot_environment).toBe('1')
    // On, it has said so already.
    expect((await graphRun.graphSlotsView('G-1')).ownSlots).toEqual([])
  })

  it('names none when no build has a slot set, or when it can read no slots and so replaces nothing', async () => {
    seed()
    expect((await graphRun.graphSlotsView('G-1')).ownSlots).toEqual([])
    seed({ a: { vars: { slot_environment: '3' } } })
    fleet = []
    expect(await graphRun.graphSlotsView('G-1')).toMatchObject({ slots: [], ownSlots: [] })
    await start({})
    expect(proj('a').vars!.slot_environment).toBe('3')
  })

  it('lists the slots for the modal: a shipped build\'s as available, the run\'s own preselected, and a lost one named', async () => {
    seed({ a: { vars: { slot_environment: '1' } } })
    ship('a')
    fleet = [env('1', { branch: 'proj/a', project: { key: 'PROJ-A', title: 'a', done: false } }), env('2')]
    const v = await graphRun.graphSlotsView('G-1')
    expect(v).toMatchObject({ slotVar: 'slot_environment', forks: true, chosen: null, proposed: { value: '1', why: 'idle: PROJ-A has shipped' } })
    const store = storeMod.loadStore()
    store.graphs[0]!.run = { ...(await import('../app/utils/graphRun')).newGraphRun('t', 'loop', null, { ...newGraphRunSlots('1'), picked: [] }) }
    storeMod.saveStore(store)
    fleet = [env('1', { ticket: { key: 'TICK-99', title: '', status: 'todo', finished: false, projectKey: 'X' } }), env('2')]
    expect((await graphRun.graphSlotsView('G-1')).lost).toContain('slot 1: held by TICK-99')
    fleet = [env('1', { dirty: 1 }), env('2')]
    expect((await graphRun.graphSlotsView('G-1')).lost).toBe('slot 1: 1 file with uncommitted changes in it')
  })
})
