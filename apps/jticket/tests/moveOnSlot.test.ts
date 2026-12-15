import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createError } from 'h3'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import { guideSlotVar, moveOnSlot, slotValuesFor, type SlotProject } from '../app/utils/fleetSlots'
import { newAutoLoop } from '../app/utils/autoLoop'
import { newGraphRun, runNodeOf } from '../app/utils/graphRun'
import { otherCodebase, type Graph, type GraphNode } from '../app/utils/graphs'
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

describe('moveOnSlot — the proposal the briefing shows', () => {
  const fleet = (environments: FleetEnvView[]) => ({ source: 'contract', environments })

  it('proposes the first free slot, else the first idle one, with why — and lists the held ones with who holds them', () => {
    const s = moveOnSlot({
      guide: GUIDE,
      fleet: fleet([
        env('main', { project: { key: 'PROJ-78', title: 'x', done: true } as never }),
        env('slot-1', { branch: 'proj/PROJ-97-x', project: { key: 'PROJ-97', title: 'x', done: false } as never }),
        env('slot-2', { branch: 'proj/PROJ-90-y', project: { key: 'PROJ-90', title: 'y', done: true } as never }),
      ]),
      projects: [],
      build: { key: 'PROJ-100', vars: {} },
    })!
    expect(s.slotVar).toBe('slot_environment')
    // main is idle too, but it isn't a slot.
    expect(s.proposed).toMatchObject({ value: '2', state: 'idle', why: 'idle: PROJ-90 is done' })
    expect(s.slots.map((x) => [x.value, x.state, x.heldBy])).toEqual([['2', 'idle', []], ['1', 'held', ['PROJ-97']]])
    expect(s.summary).toBe('Proposed slot: slot 2 (idle: PROJ-90 is done) — Move on sets slot_environment = 2. Held: slot 1 held by PROJ-97.')
  })

  it("never proposes a slot an open project's variable names; with none free or idle it says who holds which", () => {
    const s = moveOnSlot({
      guide: GUIDE,
      fleet: fleet([env('slot-1', { exists: false }), env('slot-2', { branch: 'master' })]),
      projects: [proj('PROJ-97', '1'), proj('PROJ-93', '2'), proj('PROJ-75', '2', true)],
      build: null,
    })!
    expect(s.proposed).toBeNull()
    expect(s.summary).toBe('No slot is free or idle — slot 1 held by PROJ-97; slot 2 held by PROJ-93. Move on goes ahead without one, or with a held slot picked deliberately.')
  })

  it("doesn't count the build's own reservation against it", () => {
    const s = moveOnSlot({ guide: GUIDE, fleet: fleet([env('slot-1', { exists: false })]), projects: [proj('PROJ-100', '')], build: { key: 'PROJ-100', vars: {} } })
    expect(s?.proposed?.value).toBe('1')
  })

  it('never proposes the main checkout: kinds that the variable does not name propose nothing, and say why (TICK-1291)', () => {
    const s = moveOnSlot({
      guide: GUIDE,
      fleet: fleet([env('main', { kind: 'primary', branch: 'master', dir: '/r/shop' }), env('two', { kind: 'box', exists: false })]),
      projects: [],
      build: { key: 'PROJ-100', vars: {} },
      main: { dirs: ['/r/shop'], branch: 'master' },
    })!
    expect(s.proposed).toBeNull()
    expect(s.slots).toEqual([])
    expect(s.summary).toBe("No slot proposed: none of the fleet's environment kinds (primary, box) is named in slot_environment, so jTicket can't tell its slots from the main checkout. Move on goes ahead without one; set slot_environment by hand.")
  })

  it('in a fleet with no kinds, proposes another environment over the idle main checkout — and nothing when only the main checkout is left', () => {
    const main = env('main', { kind: '', branch: 'master', dir: '/r/shop' })
    const s = moveOnSlot({ guide: GUIDE, fleet: fleet([main, env('box-1', { kind: '', branch: 'proj/PROJ-9-x' })]), projects: [], build: null, main: { dirs: ['/r/shop'], branch: 'master' } })!
    expect(s.proposed).toMatchObject({ env: 'box-1', state: 'idle' })
    expect(s.slots.map((x) => x.env)).toEqual(['box-1'])
    const only = moveOnSlot({ guide: GUIDE, fleet: fleet([main]), projects: [], build: null, main: { dirs: ['/r/shop'] } })!
    expect(only.proposed).toBeNull()
    expect(only.summary).toBe('No slot proposed: the fleet holds only the main checkout, which is never a slot. Move on goes ahead without one; set slot_environment by hand.')
  })

  it('proposes nothing in a codebase with no slots, or for a build that has its slot already', () => {
    const f = fleet([env('slot-1', { exists: false })])
    expect(moveOnSlot({ guide: '', fleet: f, projects: [], build: null })).toBeNull()
    expect(moveOnSlot({ guide: 'No variables here.', fleet: f, projects: [], build: null })).toBeNull()
    expect(moveOnSlot({ guide: GUIDE, fleet: null, projects: [], build: null })).toBeNull()
    expect(moveOnSlot({ guide: GUIDE, fleet: { source: 'introspected', environments: [env('slot-1')] }, projects: [], build: null })).toBeNull()
    expect(moveOnSlot({ guide: GUIDE, fleet: fleet([]), projects: [], build: null })).toBeNull()
    expect(moveOnSlot({ guide: GUIDE, fleet: f, projects: [], build: { key: 'PROJ-100', vars: { slot_environment: '2' } } })).toBeNull()
  })
})

// ── On the server ────────────────────────────────────────────────────────────

const connectChosenSlot = vi.fn()
vi.mock('../server/utils/cutConnect', () => ({ connectChosenSlot: (...a: unknown[]) => connectChosenSlot(...a) }))
// The graph run's cut and sync are git; the cross-codebase tests only read what the run asks of them.
const { cutIntegrationBranch, syncIntegrationBranch } = vi.hoisted(() => ({
  cutIntegrationBranch: vi.fn(async (_p: unknown, _o?: { base?: string }) => ({ branch: 'proj/2', base: 'master', created: true, pushed: false, adopted: false, diffUrl: '', githubUrl: null, record: { integrationBranch: 'proj/2', integrationBase: '' } })),
  syncIntegrationBranch: vi.fn(async () => ({ ok: true, from: 'proj/1', outcome: { ok: true, before: 'x', after: 'x' } })),
}))
vi.mock('../server/utils/integrationCut', async (orig) => ({ ...(await orig<object>()), cutIntegrationBranch }))
vi.mock('../server/utils/integrationBase', async (orig) => ({ ...(await orig<object>()), syncIntegrationBranch }))

let fleetNow: { source: string; environments: FleetEnvView[]; error?: string }
const getFleet = vi.fn(async (_dir?: string) => fleetNow)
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

function seed(opts: { guide?: string | null; nodes: GraphNode[]; projects?: Array<Partial<Project> & { key: string; id: string }> }) {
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
  const g: Graph = { id: 'g-slots', key: 'G-1', title: 'Slots', description: '', repo: REPO, nodes: opts.nodes, edges: [{ from: 'a', to: 'b', reason: '', why: '' }], run: null, createdAt: ts, updatedAt: ts }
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
    expect(b.flags.find((f) => f.message.startsWith('Proposed slot'))?.message).toContain('Held: slot 2 held by PROJ-1')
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

  it('sets none on "No slot yet"', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '' })
    expect(res.slot).toBeNull()
    expect(projectByKey('PROJ-2').vars).toEqual({})
    expect(res.flags.map((f) => f.message)).toContain('PROJ-2 has no slot yet — set slot_environment on it when it needs one.')
  })

  it('with no free or idle slot still succeeds, the briefing saying which slots are held by whom', async () => {
    fleetNow = { source: 'contract', environments: [env('slot-1'), env('slot-2')] }
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [{ ...UP, vars: { slot_environment: '1' } }, { id: 'p3', key: 'PROJ-3', vars: { slot_environment: '2' } }, LATER] })
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '' })
    expect(res.briefing.slot?.proposed).toBeNull()
    expect(res.briefing.flags.map((f) => f.message)).toContain('No slot is free or idle — slot 1 held by PROJ-1; slot 2 held by PROJ-3. Move on goes ahead without one, or with a held slot picked deliberately.')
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

describe('a project whose repo is stored as ~/… is in the codebase it expands to (TICK-859)', () => {
  // REPO spelled the way a person types it: HOME is its parent for these cases.
  const TILDE = `~/${basename(REPO)}`
  beforeEach(() => { vi.stubEnv('HOME', dirname(REPO)) })
  afterEach(() => { vi.unstubAllEnvs() })

  it("isn't badged as another codebase on its node", () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2')], projects: [{ ...UP, repo: TILDE }, LATER] })
    const store = storeMod.loadStore()
    const view = graphs.graphView(store, store.graphs[0]!)
    for (const n of view.nodes) expect(otherCodebase(view.repo, n.repo)).toBe('')
  })

  it("counts it among the codebase's projects holding a slot", async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], projects: [{ ...UP, repo: TILDE }, LATER] })
    const b = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
    expect(b.slot!.slots.find((s) => s.value === '2')).toMatchObject({ state: 'held', heldBy: ['PROJ-1'] })
  })

  it("Move on reads the slot variable from the node's own codebase when the project has no repo", async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1'), node('b', 'standard', 'p2', { repo: REPO })], projects: [UP, { ...LATER, repo: '', vars: { slot_environment: '2' } }] })
    const store = storeMod.loadStore()
    store.graphs[0]!.repo = mkdtempSync(join(tmpdir(), 'other-codebase-')) // a codebase with no worktree guide
    storeMod.saveStore(store)
    const res = await graphs.enterGraphNode('G-1', 'b', { slot: '1' })
    expect(res.flags.find((f) => f.level === 'warning')?.message).toBe('No slot set: PROJ-2 already has slot_environment = 2 — left as it is.')
  })
})

// ── A graph run across codebases (TICK-857) ─────────────────────────────────

describe('a graph run with builds in more than one codebase', () => {
  // PROJ-2 lives in another codebase, whose guide names its own slot variable.
  const SHOP = mkdtempSync(join(tmpdir(), 'other-slots-'))
  const SHOP_GUIDE = 'Set `env_slot` on the project: `1` or `2`.'
  let graphRun: typeof import('../server/utils/graphRun')
  beforeAll(async () => {
    graphRun = await import('../server/utils/graphRun')
  })
  function seedTwo(nodes: GraphNode[]) {
    seed({ guide: GUIDE, nodes, projects: [UP, { ...LATER, repo: SHOP, integrationBranch: 'proj/2' }] })
    const store = storeMod.loadStore()
    const ts = storeMod.now()
    store.repos = store.repos.filter((r) => r.path !== SHOP)
    store.repos.push({ path: SHOP, slug: '', defaultBranch: 'master', lastUsedAt: ts, prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [], worktreeGuide: { body: SHOP_GUIDE, root: '', sources: [], verified: true, author: '', updatedAt: ts } } as never)
    storeMod.saveStore(store)
  }

  it('reads each build\'s slot variable from that build\'s own codebase — a proposed node\'s too', () => {
    seedTwo([node('a', 'standard', 'p1'), node('b', 'standard', 'p2'), node('c', 'standard', null, { repo: SHOP })])
    const store = storeMod.loadStore()
    const facts = graphRun.runBuildFacts(store, store.graphs[0]!)
    expect(facts.get('a')).toMatchObject({ repo: REPO, slotVar: 'slot_environment', slot: '2' })
    expect(facts.get('b')).toMatchObject({ repo: SHOP, slotVar: 'env_slot', slot: '' })
    expect(facts.get('c')).toMatchObject({ repo: SHOP, slotVar: 'env_slot' })
  })

  it('offers a build node in another codebase that codebase\'s slots, under its slot variable, on the Move on briefing (TICK-855)', async () => {
    seedTwo([node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', null, { repo: SHOP })])
    // REPO's fleet would offer slot 1 under slot_environment; SHOP's offers slot 3 under env_slot.
    getFleet.mockImplementation(async (dir?: string) => (dir === SHOP ? { source: 'contract', environments: [env('main'), env('slot-3', { exists: false, dir: `${SHOP}/slot-3` })] } : fleetNow))
    try {
      const b = await graphs.graphBriefing(storeMod.loadStore(), storeMod.loadStore().graphs[0]!, 'b')
      expect(b.slot).toMatchObject({ slotVar: 'env_slot', proposed: { value: '3', state: 'free' } })
      expect(getFleet).toHaveBeenCalledWith(SHOP)
      expect(getFleet).not.toHaveBeenCalledWith(REPO)
    } finally {
      getFleet.mockImplementation(async () => fleetNow)
    }
  })

  it('gives a build in another codebase a free slot of its own codebase, not the upstream\'s', async () => {
    seedTwo([node('a', 'standard', 'p1', { enteredAt: 't0' }), node('b', 'standard', 'p2', { enteredAt: 't0' })])
    const store = storeMod.loadStore()
    const ts = storeMod.now()
    const a = store.projects.find((p) => p.id === 'p1')!
    a.auto = { ...newAutoLoop(ts), enabled: false, shipped: { at: ts, ok: true, branch: 'proj/1', base: 'master', url: 'u', created: true, why: '' } } as never
    store.tickets = [{ id: 't1', key: 'TICK-1', projectId: 'p2', title: 'x', status: 'todo', labels: ['afk'], blockedBy: [] } as never]
    const run = newGraphRun(ts, 'loop')
    runNodeOf(run, 'b').syncedAt = ts
    store.graphs[0]!.run = run
    storeMod.saveStore(store)
    // SHOP's fleet: slot 1 free. REPO's fleet would offer its own slot 1 too — it must not be the one read.
    getFleet.mockImplementation(async (dir?: string) => (dir === SHOP ? { source: 'contract', environments: [env('main'), env('slot-1', { exists: false, dir: `${SHOP}/slot-1` })] } : fleetNow))
    try {
      await graphRun.advanceGraphRun('g-slots')
    } finally {
      getFleet.mockImplementation(async () => fleetNow)
    }
    const after = storeMod.loadStore()
    expect(after.projects.find((p) => p.id === 'p2')!.vars).toEqual({ env_slot: '1' })
    expect(after.graphs[0]!.run!.nodes.b!.slot).toEqual({ slotVar: 'env_slot', value: '1', from: 'fleet' })
    expect(getFleet).toHaveBeenCalledWith(SHOP)
  })

  it('flags a build stacked on one in another codebase — and reads `~/x` as the graph\'s own /Users/…/x', () => {
    seedTwo([node('a', 'standard', 'p1'), node('b', 'standard', 'p2', { stackOn: 'a' })])
    const store = storeMod.loadStore()
    // Both codebases named (TICK-856).
    expect(graphs.problemsOf(store, store.graphs[0]!).map((p) => p.message)).toEqual([expect.stringContaining(`, in ${basename(SHOP)}, stacks on PROJ-1 First, which is in another codebase (${basename(REPO)})`)])
    // The same codebase spelled with a tilde is no problem.
    const home = process.env.HOME
    process.env.HOME = dirname(REPO)
    try {
      store.projects.find((p) => p.id === 'p2')!.repo = `~/${basename(REPO)}`
      expect(graphs.problemsOf(store, store.graphs[0]!)).toEqual([])
    } finally {
      process.env.HOME = home
    }
  })

  it('cuts a build whose upstream build is in another codebase from its own default branch, stacking it on nothing (TICK-856)', async () => {
    seedTwo([node('a', 'standard', 'p1', { enteredAt: 't0' }), node('b', 'standard', 'p2', { enteredAt: 't0' })])
    const store = storeMod.loadStore()
    const ts = storeMod.now()
    store.projects.find((p) => p.id === 'p1')!.auto = { ...newAutoLoop(ts), enabled: false, shipped: { at: ts, ok: true, branch: 'proj/1', base: 'master', url: 'u', created: true, why: '' } } as never
    store.projects.find((p) => p.id === 'p2')!.integrationBranch = ''
    store.tickets = [{ id: 't1', key: 'TICK-1', projectId: 'p2', title: 'x', status: 'todo', labels: ['afk'], blockedBy: [] } as never]
    store.graphs[0]!.run = newGraphRun(ts, 'loop')
    storeMod.saveStore(store)
    cutIntegrationBranch.mockClear()
    await graphRun.advanceGraphRun('g-slots')
    expect(cutIntegrationBranch).toHaveBeenCalledTimes(1)
    expect(cutIntegrationBranch.mock.calls[0]![1]).toEqual({ base: undefined })
    const after = storeMod.loadStore()
    expect(after.graphs[0]!.nodes.find((n) => n.id === 'b')!.stackOn).toBeNull()
    expect(after.projects.find((p) => p.id === 'p2')!.integrationBranch).toBe('proj/2')
  })

  it('refuses Move on stacking a build on one in another codebase (TICK-856)', async () => {
    seedTwo([node('a', 'standard', 'p1', { enteredAt: 't0' }), node('b', 'standard', 'p2')])
    await expect(graphs.enterGraphNode('g-slots', 'b', { stackOn: 'a' })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('another codebase') })
  })

  it('moves on into a build stored stacked on one in another codebase, dropping that base — the run is never held on it (TICK-856)', async () => {
    seedTwo([node('a', 'standard', 'p1', { enteredAt: 't0' }), node('b', 'standard', 'p2', { stackOn: 'a' })])
    const store = storeMod.loadStore()
    const ts = storeMod.now()
    store.projects.find((p) => p.id === 'p1')!.auto = { ...newAutoLoop(ts), enabled: false, shipped: { at: ts, ok: true, branch: 'proj/1', base: 'master', url: 'u', created: true, why: '' } } as never
    store.tickets = [{ id: 't1', key: 'TICK-1', projectId: 'p2', title: 'x', status: 'todo', labels: ['afk'], blockedBy: [] } as never]
    store.graphs[0]!.run = newGraphRun(ts, 'loop')
    storeMod.saveStore(store)
    await graphRun.advanceGraphRun('g-slots')
    const after = storeMod.loadStore().graphs[0]!
    const b = after.nodes.find((n) => n.id === 'b')!
    expect(b.enteredAt).toBeTruthy()
    expect(b.stackOn).toBeNull()
    expect(after.run!.nodes.b?.hold ?? null).toBeNull()
  })

  it('never merges down into a build in another codebase (TICK-856)', () => {
    // a → b (SHOP) and a → c (REPO): only c takes a in.
    seedTwo([node('a', 'standard', 'p1'), node('b', 'standard', 'p2'), node('c', 'standard', 'p3')])
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects.find((p) => p.id === 'p1')!, id: 'p3', key: 'PROJ-3', title: 'Third', vars: {}, integrationBranch: 'proj/3' })
    store.projects.find((p) => p.id === 'p1')!.integrationBranch = 'proj/1'
    store.graphs[0]!.edges.push({ from: 'a', to: 'c', reason: '', why: '' })
    storeMod.saveStore(store)
    const view = graphRun.postGraphRun('g-slots', { mergeDown: 'a' })
    expect(view.run!.nodes.b?.mergeDown ?? null).toBeNull()
    expect(view.run!.nodes.c!.mergeDown).toMatchObject({ from: 'PROJ-1' })
    // A build whose only build below is in another codebase has nothing to merge down into.
    const only = storeMod.loadStore()
    only.graphs[0]!.edges = [{ from: 'a', to: 'b', reason: '', why: '' }]
    only.graphs[0]!.run = null
    storeMod.saveStore(only)
    expect(() => graphRun.postGraphRun('g-slots', { mergeDown: 'a' })).toThrow(/no build comes after PROJ-1/)
  })
})

describe('a codebase stored with a trailing slash (TICK-868)', () => {
  it('finds its worktree guide, slot proposal and slot reservations — the stored paths canonicalised on load', async () => {
    seed({ guide: GUIDE, nodes: [node('a', 'standard', 'p1', { enteredAt: 't' }), node('b', 'standard', 'p2')], projects: [UP, LATER] })
    // As stored before codebasePath: the graph, the projects and the known repo all carry the slash.
    const raw = storeMod.loadStore()
    raw.graphs[0]!.repo = `${REPO}/`
    for (const p of raw.projects) p.repo = `${REPO}/`
    raw.repos.find((r) => r.path === REPO)!.path = `${REPO}/`
    storeMod.saveStore(raw)

    const store = storeMod.loadStore()
    expect([store.graphs[0]!.repo, ...store.projects.map((p) => p.repo)]).toEqual([REPO, REPO, REPO])
    const graph = store.graphs[0]!
    const nodeB = graph.nodes.find((n) => n.id === 'b')!
    expect(graphs.nodeRepoPath(store, graph, nodeB)).toBe(REPO)
    expect(graphs.guideOf(store, `${REPO}/`)).toBe(GUIDE)
    const b = await graphs.graphBriefing(store, graph, 'b')
    expect(b.slot).toMatchObject({ slotVar: 'slot_environment', proposed: { value: '1', state: 'free' } })
    expect(b.slot!.slots.find((s) => s.value === '2')).toMatchObject({ state: 'held', heldBy: ['PROJ-1'] })
  })
})
