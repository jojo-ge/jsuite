import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import { guideSlotVar, moveOnSlot, noSlotsWhy, slotCandidates, slotValuesFor, type SlotProject } from '../app/utils/fleetSlots'
import { newGraphRun } from '../app/utils/graphRun'
import { newGraphRunSlots } from '../app/utils/graphSlots'
import type { Graph, GraphNode } from '../app/utils/graphs'
import type { Project } from '../server/utils/store'

// Moving on into a build with no slot proposes a free or idle one (TICK-1252):
// the slot variable read off the worktree guide, which environments are
// slots, the proposal and its words (pure); then the briefing and Move on over
// the real store in the per-worker throwaway data root, the fleet stubbed.
// The free/idle/held rules themselves are tests/planReady.test.ts.

const env = (id: string, over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id, name: id.replace('-', ' '), kind: id.startsWith('slot') ? 'slot' : 'main', exists: true, dir: `/r/${id}`, branch: '', project: null, ticket: null, flags: [], children: [], ...over }) as FleetEnvView
const proj = (key: string, slot: string | null, done = false): SlotProject => ({ key, done, vars: slot === null ? {} : { slot_environment: slot } })

const GUIDE = [
  '# shop — worktree guide',
  '',
  'Use `bin/wt-create.ts` for a `slot-<n>`.',
  '',
  '## 8. Project variables',
  '',
  'One variable.',
  '',
  '| `slot_environment` | checkout |',
  '|---|---|',
  '| `1` or `2` | `.worktrees/slot-<n>/` |',
  '',
  '## 9. Teardown',
  '',
  'Run `slot_cleanup`.',
].join('\n')

describe('guideSlotVar — the slot variable a worktree guide names', () => {
  it('reads it off the Project variables section', () => {
    expect(guideSlotVar(GUIDE)).toBe('slot_environment')
  })

  it('reads the whole guide when it has no such section, and finds nothing in one that names none', () => {
    expect(guideSlotVar('Set `env_slot` on the project.')).toBe('env_slot')
    expect(guideSlotVar('# guide\n\n## Project variables\n\nNone. Use `region`.')).toBe('')
    expect(guideSlotVar('')).toBe('')
    expect(guideSlotVar(null)).toBe('')
  })
})

describe('slotValuesFor — which environments are slots', () => {
  it('takes the environments whose kind the variable is named after — not main', () => {
    expect(slotValuesFor([env('main'), env('slot-1'), env('slot-2')], 'slot_environment')).toEqual(['1', '2'])
  })

  it('takes none when the environments carry kinds and none is named in the variable — it cannot tell a slot from the main checkout (TICK-1291)', () => {
    expect(slotValuesFor([env('a', { kind: 'box' }), env('b', { kind: '' })], 'slot_environment')).toEqual([])
    expect(slotValuesFor([env('main', { kind: 'primary', branch: 'master' }), env('one', { kind: 'box' })], 'slot_environment')).toEqual([])
  })

  it("never takes the repo's main checkout, even when its kind is named in the variable", () => {
    const envs = [env('main', { kind: 'env', dir: '/r/shop' }), env('env-1', { kind: 'env', dir: '/r/shop/.wt/1', branch: 'master' })]
    expect(slotValuesFor(envs, 'slot_environment', { dirs: ['/r/shop'], branch: 'master' })).toEqual(['1'])
  })

  it('takes every root environment of a fleet with no kinds — except the main checkout, by its directory or the default branch (TICK-1291)', () => {
    const envs = [env('root', { kind: '', dir: '/r/shop/' }), env('a', { kind: '', dir: '/r/a' }), env('b', { kind: '', dir: '/r/b', branch: 'master' })]
    expect(slotValuesFor(envs, 'slot_environment')).toEqual(['root', 'a', 'b'])
    expect(slotValuesFor(envs, 'slot_environment', { dirs: ['/r/shop'], branch: 'master' })).toEqual(['a'])
  })
})

describe('moveOnSlot — the briefing\'s words for the slots chosen', () => {
  const choose = (envs: FleetEnvView[], projects: SlotProject[] = []) =>
    slotCandidates(envs, projects, 'slot_environment', { allowed: slotValuesFor(envs, 'slot_environment'), landed: () => true })

  it('names the slot its run would take now, with why, and the ones taken with who holds them', () => {
    const s = moveOnSlot('slot_environment', choose([
      env('main', { project: { key: 'PROJ-78', title: 'x', done: true } as never }),
      env('slot-1', { branch: 'proj/PROJ-97-x', project: { key: 'PROJ-97', title: 'x', done: false } as never }),
      env('slot-2', { branch: 'proj/PROJ-90-y', project: { key: 'PROJ-90', title: 'y', done: true } as never }),
    ]))!
    expect(s.slotVar).toBe('slot_environment')
    // main is idle too, but it isn't a slot.
    expect(s.proposed).toMatchObject({ value: '2', state: 'idle', why: 'idle: PROJ-90 is done' })
    expect(s.slots.map((x) => [x.value, x.state, x.heldBy])).toEqual([['2', 'idle', []], ['1', 'held', ['PROJ-97']]])
    expect(s.summary).toBe('Its run takes a slot when it starts — slot 2 now (idle: PROJ-90 is done). Taken: slot 1: held by PROJ-97: it holds its branch.')
  })

  it('with none free or idle says who holds which', () => {
    const s = moveOnSlot('slot_environment', choose([env('slot-1', { exists: false }), env('slot-2', { branch: 'master' })], [proj('PROJ-97', '1'), proj('PROJ-93', '2'), proj('PROJ-75', '2', true)]))!
    expect(s.proposed).toBeNull()
    expect(s.summary).toBe('No slot is free or idle now — slot 1: held by PROJ-97 (slot_environment = 1); slot 2: held by PROJ-93 (slot_environment = 2). Its run waits for one and starts by itself.')
  })

  it('says why when none of the environments is a slot, and nothing in a codebase with no slots', () => {
    expect(moveOnSlot('slot_environment', null, 'the fleet holds only the main checkout, which is never a slot')).toEqual({
      slotVar: 'slot_environment', proposed: null, slots: [],
      summary: 'No slot proposed: the fleet holds only the main checkout, which is never a slot. Move on goes ahead without one; set slot_environment by hand.',
    })
    expect(moveOnSlot('slot_environment', null)).toBeNull()
  })
})

describe('noSlotsWhy — why no environment is a slot (TICK-1291)', () => {
  const main = { dirs: ['/r/shop'], branch: 'master' }

  it('names the kinds the variable does not, a fleet of only the main checkout, and one all on the default branch', () => {
    expect(noSlotsWhy([env('main', { kind: 'primary', dir: '/r/shop' }), env('two', { kind: 'box' })], 'slot_environment', main))
      .toBe("none of the fleet's environment kinds (primary, box) is named in slot_environment, so jTicket can't tell its slots from the main checkout")
    expect(noSlotsWhy([env('main', { kind: '', dir: '/r/shop' })], 'slot_environment', main)).toBe('the fleet holds only the main checkout, which is never a slot')
    expect(noSlotsWhy([env('main', { kind: '', dir: '/r/shop' }), env('b', { kind: '', branch: 'master' })], 'slot_environment', main)).toContain("every environment other than the repo's root holds master")
    expect(noSlotsWhy([], 'slot_environment', main)).toBe('the fleet lists no environment')
  })
})

// ── On the server ────────────────────────────────────────────────────────────

const connectChosenSlot = vi.fn()
vi.mock('../server/utils/cutConnect', () => ({ connectChosenSlot: (...a: unknown[]) => connectChosenSlot(...a) }))

let fleetNow: { source: string; environments: FleetEnvView[]; error?: string }
const getFleet = vi.fn(async () => fleetNow)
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
  vi.stubGlobal('dispatchProjectSession', vi.fn())
  vi.stubGlobal('getFleet', getFleet)
  vi.stubGlobal('resolveRepoDir', (r: string) => r) // server/utils/fleetSlots.ts reads it as Nitro's auto-import
  graphs = await import('../server/utils/graphs')
})

// A real directory: the briefing resolves the codebase before reading its fleet.
const REPO = mkdtempSync(join(tmpdir(), 'shop-slots-'))
const node = (id: string, mode: string, projectId: string | null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, mode, projectId, title: id, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null, ...extra,
})

function seed(opts: { guide?: string | null; nodes: GraphNode[]; projects?: Array<Partial<Project> & { key: string; id: string }>; run?: Graph['run'] }) {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const base = { description: '', repo: REPO, integrationBranch: '', integrationBase: '', starred: false, position: null, hidden: false, share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts, mode: 'standard', title: 'x' }
  store.projects = (opts.projects ?? []).map((p) => ({ ...base, ...p }) as Project)
  store.tickets = []
  store.repos = store.repos.filter((r) => r.path !== REPO)
  store.repos.push({
    path: REPO, slug: '', defaultBranch: 'master', lastUsedAt: ts, prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [],
    worktreeGuide: opts.guide ? { body: opts.guide, root: '', sources: [], verified: true, author: '', updatedAt: ts } : null,
  } as never)
  const g: Graph = { id: 'g-slots', key: 'G-1', title: 'Slots', description: '', repo: REPO, nodes: opts.nodes, edges: [{ from: 'a', to: 'b', reason: '', why: '' }], run: opts.run ?? null, createdAt: ts, updatedAt: ts }
  store.graphs = [g]
  storeMod.saveStore(store)
}
const projectByKey = (key: string) => storeMod.loadStore().projects.find((p) => p.key === key)!

beforeEach(() => {
  getFleet.mockClear()
  connectChosenSlot.mockReset()
  fleetNow = { source: 'contract', environments: [env('main'), env('slot-1', { exists: false }), env('slot-2')] }
})

const UP = { id: 'p1', key: 'PROJ-1', title: 'First', vars: { slot_environment: '2' } }
const LATER = { id: 'p2', key: 'PROJ-2', title: 'Later' }

describe('the briefing before a build with no slot', () => {
  it('proposes a free or idle slot, with why, and lists the held ones with who holds them', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const b = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
    expect(b.slot).toMatchObject({ slotVar: 'slot_environment', proposed: { value: '1', state: 'free' } })
    expect(b.slot!.slots.find((s) => s.value === '2')).toMatchObject({ state: 'held', heldBy: ['PROJ-1'] })
    const said = b.flags.find((f) => f.message.startsWith('Its run takes a slot'))?.message
    expect(said).toContain('Taken: slot 2: held by PROJ-1')
    expect(said).toMatch(/ Pick one here only to keep it for this build\.$/)
    expect(said).toBe(b.slot!.summary)
    expect(b.slotByRun).toBe('')
  })

  it('proposes nothing in a codebase with no slot variable or no fleet record, and never reads the fleet without one', async () => {
    seed({ guide: null, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    expect((await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')).slot).toBeNull()
    expect(getFleet).not.toHaveBeenCalled()
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    fleetNow = { source: 'introspected', environments: [env('slot-1')] }
    expect((await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')).slot).toBeNull()
  })

  it("never proposes the codebase's main checkout from a fleet with no kinds — its root directory or default branch (TICK-1291)", async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    fleetNow = { source: 'contract', environments: [env('main', { kind: '', dir: REPO, branch: 'master' }), env('box', { kind: '', dir: '/elsewhere/box', branch: 'master' })] }
    const b = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
    expect(b.slot).toMatchObject({ proposed: null, slots: [] })
    expect(b.slot!.summary).toContain("every environment other than the repo's root holds master")
    fleetNow = { source: 'contract', environments: [env('main', { kind: '', dir: REPO, branch: 'master' }), env('box', { kind: '', dir: '/elsewhere/box', exists: false })] }
    const c = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
    expect(c.slot!.slots.map((s) => s.env)).toEqual(['box'])
    expect(c.slot!.proposed).toMatchObject({ env: 'box', state: 'free' })
    // The fleet may name the main checkout by another path to it: a symlink still reads as the repo's root.
    const link = join(mkdtempSync(join(tmpdir(), 'shop-link-')), 'shop')
    symlinkSync(REPO, link)
    fleetNow = { source: 'contract', environments: [env('main', { kind: '', dir: link }), env('box', { kind: '', dir: '/elsewhere/box', exists: false })] }
    const d = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
    expect(d.slot!.slots.map((s) => s.env)).toEqual(['box'])
  })

  it('says why when the kinds are not named in the variable, and nothing for a fleet that lists none or a build that has its slot', async () => {
    const nodes = [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')]
    const briefed = async () => (await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')).slot
    seed({ guide: GUIDE, nodes, projects: [UP, LATER] })
    fleetNow = { source: 'contract', environments: [env('main', { kind: 'primary', dir: REPO }), env('two', { kind: 'box', exists: false })] }
    expect(await briefed()).toEqual({
      slotVar: 'slot_environment', proposed: null, slots: [],
      summary: "No slot proposed: none of the fleet's environment kinds (primary, box) is named in slot_environment, so jTicket can't tell its slots from the main checkout. Move on goes ahead without one; set slot_environment by hand.",
    })
    fleetNow = { source: 'contract', environments: [] }
    expect(await briefed()).toBeNull()
    getFleet.mockClear()
    seed({ guide: GUIDE, nodes, projects: [UP, { ...LATER, vars: { slot_environment: '1' } }] })
    expect(await briefed()).toBeNull()
    expect(getFleet).not.toHaveBeenCalled()
  })

  it('proposes nothing before a plan node', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'plan', null)], projects: [UP] })
    expect((await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')).slot).toBeNull()
  })
})

describe('Move on sets the slot the human confirms', () => {
  it("sets it as the codebase's slot variable on a proposed build's new project, and connects nothing while it has no branch", async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', null, { title: 'Next build' })], projects: [UP] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.created).toBe(true)
    expect(res.slot).toEqual({ slotVar: 'slot_environment', value: '1' })
    expect(res.project.vars).toEqual({ slot_environment: '1' })
    expect(storeMod.loadStore().projects.find((p) => p.id === res.project.id)!.vars).toEqual({ slot_environment: '1' })
    expect(res.flags.map((f) => f.message)).toContain(`${res.project.key}'s slot_environment is now 1 — its integration branch is connected there when it is cut.`)
    expect(connectChosenSlot).not.toHaveBeenCalled()
    expect(storeMod.loadStore().graphs[0]!.nodes.find((n) => n.id === 'b')!.enteredAt).toBeTruthy()
  })

  it('dispatches the connect session for a build whose branch is cut already, after the slot is saved (TICK-1307)', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, { ...LATER, integrationBranch: 'proj/PROJ-2-later' }] })
    connectChosenSlot.mockImplementation(async () => {
      // The session reads the variable it is to connect by: saved before it starts.
      expect(projectByKey('PROJ-2').vars).toEqual({ slot_environment: '1' })
      return { dispatched: true, why: '', agent: 'worktree-PROJ-2' }
    })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: 'slot-1' })
    expect(res.slot).toEqual({ slotVar: 'slot_environment', value: '1' })
    expect(connectChosenSlot).toHaveBeenCalledOnce()
    expect(connectChosenSlot.mock.calls[0]![1]).toMatchObject({ key: 'PROJ-2', vars: { slot_environment: '1' } })
    expect(res.connect).toEqual({ dispatched: true, why: '', agent: 'worktree-PROJ-2' })
    expect(res.flags.map((f) => f.message)).toContain("PROJ-2's slot_environment is now 1 — a connect session is checking proj/PROJ-2-later out there.")
  })

  it('says why, as a warning, when the connect session could not start — and Move on still goes ahead', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, { ...LATER, integrationBranch: 'proj/PROJ-2-later' }] })
    connectChosenSlot.mockResolvedValue({ dispatched: false, why: 'herdr is down', agent: null })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.flags.find((f) => f.level === 'warning')?.message).toBe("PROJ-2's slot_environment is now 1, but proj/PROJ-2-later wasn't connected: herdr is down — press Connect worktree on its Overview tab.")
    expect(storeMod.loadStore().graphs[0]!.nodes.find((n) => n.id === 'b')!.enteredAt).toBeTruthy()
  })

  it('never overwrites a slot the build has already: nothing is offered, and a sent one is a warning', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, { ...LATER, vars: { slot_environment: '2' } }] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.briefing.slot).toBeNull()
    expect(res.slot).toBeNull()
    expect(res.flags.find((f) => f.level === 'warning')?.message).toBe('No slot set: PROJ-2 already has slot_environment = 2 — left as it is.')
    expect(projectByKey('PROJ-2').vars).toEqual({ slot_environment: '2' })
  })

  it('sets none on Automatic', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '' })
    expect(res.slot).toBeNull()
    expect(projectByKey('PROJ-2').vars).toEqual({})
    expect(res.flags.map((f) => f.message)).toContain('PROJ-2 takes a slot when its run starts.')
  })

  it('with no free or idle slot still succeeds, the briefing saying which slots are held by whom', async () => {
    fleetNow = { source: 'contract', environments: [env('slot-1'), env('slot-2')] }
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [{ ...UP, vars: { slot_environment: '1' } }, { id: 'p3', key: 'PROJ-3', vars: { slot_environment: '2' } }, LATER] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '' })
    expect(res.briefing.slot?.proposed).toBeNull()
    expect(res.briefing.flags.map((f) => f.message)).toContain('No slot is free or idle now — slot 1: held by PROJ-1 (slot_environment = 1); slot 2: held by PROJ-3 (slot_environment = 2). Its run waits for one and starts by itself.')
    expect(storeMod.loadStore().graphs[0]!.nodes.find((n) => n.id === 'b')!.enteredAt).toBeTruthy()
  })

  it('never refuses: a slot that names nothing, or a codebase with no slot variable, is a warning and Move on goes ahead', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const bad = await graphs.enterGraphNode('G-1', 'b', { slot: '9' })
    expect(bad.slot).toBeNull()
    expect(bad.flags.find((f) => f.level === 'warning')?.message).toMatch(/^No slot set: no slot 9 .* PROJ-2 moved on without one\.$/)
    // main is in the fleet, but it isn't a slot.
    expect((await graphs.enterGraphNode('G-1', 'b', { slot: 'main' })).slot).toBeNull()
    expect(projectByKey('PROJ-2').vars).toEqual({})

    seed({ guide: null, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const none = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(none.slot).toBeNull()
    expect(none.flags.find((f) => f.level === 'warning')?.message).toContain('no slot variable in the worktree guide')
  })

  it('sets nothing when no slot is sent', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const res = await graphs.enterGraphNode('G-1', 'b', {})
    expect(res.slot).toBeNull()
    expect(projectByKey('PROJ-2').vars).toEqual({})
    expect(res.flags.some((f) => /slot/.test(f.message))).toBe(false)
  })
})

// The run gives a build of its graph one of its own slots whatever the build's
// variable says (takeGraphSlot), so a pick made here would be replaced.
describe("Move on while the graph's own run is on (TICK-2125)", () => {
  const nodes = () => [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')]
  const runOn = () => newGraphRun('2026-01-01T00:00:00.000Z', 'loop', null, newGraphRunSlots('2', 'none'))
  const BY_RUN = "G-1's run is on and gives this build one of its own slots — change those on G-1's page (Change)."
  const briefed = () => graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')

  it('says why no slot is picked here, and never that one is kept for the build', async () => {
    seed({ guide: GUIDE, nodes: nodes(), projects: [UP, LATER], run: runOn() })
    const b = await briefed()
    expect(b.slotByRun).toBe(BY_RUN)
    expect(b.slot!.slots.length).toBeGreaterThan(0)
    expect(b.flags.some((f) => /Pick one here|keep it for this build/.test(f.message))).toBe(false)
    expect(b.flags.map((f) => f.message)).toContain(b.slot!.summary)
  })

  it('sets no slot sent anyway, connects nothing, and says so as a warning — and Move on goes ahead', async () => {
    seed({ guide: GUIDE, nodes: nodes(), projects: [UP, { ...LATER, integrationBranch: 'proj/PROJ-2-later' }], run: runOn() })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.slot).toBeNull()
    expect(res.flags.filter((f) => f.level === 'warning').map((f) => f.message)).toEqual([`No slot set: ${BY_RUN}`])
    expect(projectByKey('PROJ-2').vars).toEqual({})
    expect(connectChosenSlot).not.toHaveBeenCalled()
    expect(storeMod.loadStore().graphs[0]!.nodes.find((n) => n.id === 'b')!.enteredAt).toBeTruthy()
  })

  it('sets none either when the run was started while the briefing was being read', async () => {
    seed({ guide: GUIDE, nodes: nodes(), projects: [UP, LATER] })
    getFleet.mockImplementationOnce(async () => {
      const store = storeMod.loadStore()
      store.graphs[0]!.run = runOn()
      storeMod.saveStore(store)
      return fleetNow
    })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.flags.map((f) => f.message)).toContain(`No slot set: ${BY_RUN}`)
    expect(projectByKey('PROJ-2').vars).toEqual({})
  })

  it('takes a pick again once the run has ended', async () => {
    seed({ guide: GUIDE, nodes: nodes(), projects: [UP, LATER], run: { ...runOn(), enabled: false } })
    expect((await briefed()).slotByRun).toBe('')
    expect((await graphs.enterGraphNode('G-1', 'b', { slot: '1' })).slot).toEqual({ slotVar: 'slot_environment', value: '1' })
    expect(projectByKey('PROJ-2').vars).toEqual({ slot_environment: '1' })
  })

  it('turns down no pick where the codebase has no slots to give', async () => {
    seed({ guide: GUIDE, nodes: nodes(), projects: [UP, LATER], run: runOn() })
    fleetNow = { source: 'contract', environments: [env('main')] }
    const b = await briefed()
    expect(b.slot).toMatchObject({ slots: [] })
    expect(b.slotByRun).toBe('')
  })
})
