import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import { connectSessionsOut, slotConnectAction, slotGateVerdict, slotHolding, slotWaitDetail } from '../app/utils/slotGate'
import { newAutoLoop, pauseClearsItself, pauseTitle } from '../app/utils/autoLoop'
import { noticesFor, storeEvents, type NoticeSnapshot, type SnapProject } from '../app/utils/notifications'
import type { Project, Store } from '../server/utils/store'

// A run does not start until its slot is connected (TICK-1308): the pure rule
// (app/utils/slotGate.ts), the notice it raises, and the engine's half
// (server/utils/slotGate.ts) over the real store in the per-worker throwaway
// data root, with the fleet, herdr and the connect dispatch stubbed.

const env = (over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id: 'slot-2', name: 'slot 2', kind: 'slot', exists: true, dir: '/r/.worktrees/slot-2', branch: 'proj/PROJ-76-other', project: null, ticket: null, flags: [], children: [], ...over }) as FleetEnvView
const fleetOf = (...environments: FleetEnvView[]) => ({ source: 'contract', environments })
const BRANCH = 'proj/PROJ-7-build'

describe('slotGateVerdict', () => {
  it('starts a project with no slot variable as before', () => {
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '', branch: BRANCH, fleet: fleetOf(env()) }).kind).toBe('start')
    expect(slotGateVerdict({ slotVar: '', value: '2', branch: BRANCH, fleet: fleetOf(env()) }).kind).toBe('start')
  })

  it('starts when jTicket cannot see the slots: no fleet record, an introspected fleet, or a slot the fleet does not list', () => {
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: null }).kind).toBe('start')
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: { source: 'introspected', environments: [env()] } }).kind).toBe('start')
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '9', branch: BRANCH, fleet: fleetOf(env()) }).kind).toBe('start')
  })

  it('starts when the named slot holds the integration branch', () => {
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: fleetOf(env({ branch: BRANCH })) }).kind).toBe('start')
  })

  it('waits when the named slot holds another project\'s branch, and says whose', () => {
    const v = slotGateVerdict({
      slotVar: 'slot_environment',
      value: '2',
      branch: BRANCH,
      fleet: fleetOf(env({ id: 'slot-1', name: 'slot 1', branch: BRANCH }), env({ project: { key: 'PROJ-76' } as FleetEnvView['project'] })),
    })
    expect(v).toEqual({ kind: 'wait', reason: "waiting for the slot: slot 2 holds PROJ-76's branch", holder: 'PROJ-76' })
  })

  it('counts the slot connected when a worktree inside it holds the branch, or the link recorded for the branch lies in it', () => {
    const child = env({ id: 'slot-2/wt', dir: '/r/.worktrees/slot-2/wt', branch: BRANCH })
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: fleetOf(env({ children: [child] })) }).kind).toBe('start')
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: fleetOf(env()), linkPath: '/r/.worktrees/slot-2' }).kind).toBe('start')
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: '2', branch: BRANCH, fleet: fleetOf(env()), linkPath: '/r/.worktrees/slot-20' }).kind).toBe('wait')
  })

  it('names what a slot holds otherwise', () => {
    expect(slotHolding(env())).toBe('slot 2 holds proj/PROJ-76-other')
    expect(slotHolding(env({ exists: false, branch: '' }))).toBe("slot 2 isn't set up yet")
    expect(slotHolding(env({ branch: '' }))).toBe('slot 2 has no branch checked out')
    expect(slotHolding(env({ ticket: { key: 'TICK-9' } as FleetEnvView['ticket'] }))).toBe("slot 2 holds TICK-9's branch")
  })
})

describe('the connect session the gate waits on', () => {
  it('finds the project\'s connect sessions by herdr name, lower-cased and suffixed', () => {
    expect(connectSessionsOut('PROJ-7', ['worktree-proj-7', 'worktree-proj-7-2', 'worktree-proj-70', 'tick-7'])).toEqual(['worktree-proj-7', 'worktree-proj-7-2'])
  })

  it('starts one only when none is out and the gate never started one', () => {
    expect(slotConnectAction(null, [])).toEqual({ kind: 'dispatch' })
    expect(slotConnectAction(null, ['worktree-proj-7'])).toEqual({ kind: 'out', agent: 'worktree-proj-7' })
    const prev = { agent: 'worktree-proj-7-2', at: 't', why: '' }
    expect(slotConnectAction(prev, ['worktree-proj-7', 'worktree-proj-7-2'])).toEqual({ kind: 'out', agent: 'worktree-proj-7-2' })
    expect(slotConnectAction(prev, [])).toEqual({ kind: 'gone' })
    expect(slotConnectAction(null, null)).toEqual({ kind: 'unknown' })
  })

  it('says where the connect stands and what starts the run', () => {
    const r = "waiting for the slot: slot 2 holds PROJ-76's branch"
    const c = { agent: 'worktree-proj-7', at: 't', why: '' }
    expect(slotWaitDetail(r, BRANCH, c)).toBe(`Waiting for the slot: slot 2 holds PROJ-76's branch. The connect session (worktree-proj-7) is connecting ${BRANCH} there; the run starts by itself once the link is recorded.`)
    expect(slotWaitDetail(r, BRANCH, c, { status: 'blocked' })).toContain('it is asking you in its herdr pane')
    expect(slotWaitDetail(r, BRANCH, c, { gone: true })).toContain('ended without connecting it — press Connect worktree')
    expect(slotWaitDetail(r, BRANCH, { ...c, why: 'the connect session could not start: herdr is down' })).toContain('. The connect session could not start: herdr is down — press Connect worktree')
    expect(slotWaitDetail(r, BRANCH, c, { starting: true })).toContain('Starting a connect session')
    expect(slotWaitDetail(r, BRANCH, c, { holderRunning: 'PROJ-76' })).toContain("PROJ-76's run is on")
  })
})

describe('the pause', () => {
  it('clears itself and is titled for the slot', () => {
    expect(pauseClearsItself('waiting-slot')).toBe(true)
    expect(pauseClearsItself('dispatch-failed')).toBe(false)
    expect(pauseTitle('waiting-slot')).toBe('Waiting for the slot')
  })

  it('is told once as "waiting for its slot", not again as its detail follows the connect session', () => {
    const proj = (pause: SnapProject['pause']): SnapProject => ({ id: 'p', key: 'PROJ-7', title: 'Build', on: true, phase: 'idle', pause, wait: [], waitAsStandstill: [], stuck: [], ended: '', shipped: null })
    const snap = (p: SnapProject): NoticeSnapshot => ({ projects: [p], tickets: [] })
    const first = storeEvents(snap(proj(null)), snap(proj({ reason: 'waiting-slot', detail: 'a' })))
    expect(first.map((e) => e.kind)).toEqual(['paused'])
    const notices = noticesFor(first)
    expect(notices[0]).toMatchObject({ category: 'waiting', title: 'PROJ-7 is waiting for its slot', body: 'a', attention: true })
    expect(storeEvents(snap(proj({ reason: 'waiting-slot', detail: 'a' })), snap(proj({ reason: 'waiting-slot', detail: 'b' })))).toEqual([])
  })
})

// ── The engine's half ───────────────────────────────────────────────────────

const REPO = '/tmp/shop-slot-gate'
const GUIDE = '# shop\n\n## 8. Project variables\n\n| `slot_environment` | `1` or `2` |\n'

let storeMod: typeof import('../server/utils/store')
let gate: typeof import('../server/utils/slotGate')
let fleetEnvs: FleetEnvView[] = []
let agents: Map<string, string> | null = new Map()
/** What `git worktree list` says — the link the connect posts counts only while git agrees with it. */
let worktrees: Array<{ path: string; branch: string }> = []
const connectAfterCut = vi.fn()

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('findKnownRepo', storeMod.findKnownRepo)
  vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
  vi.stubGlobal('herdrAgents', async () => agents)
  vi.stubGlobal('listWorktrees', async () => worktrees)
  vi.stubGlobal('connectAfterCut', connectAfterCut)
  gate = await import('../server/utils/slotGate')
})
afterAll(() => vi.unstubAllGlobals())

function seed(over: Partial<Project> = {}): Project {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  store.tickets = []
  store.projects = [{
    id: storeMod.newId('proj'), key: 'PROJ-7', title: 'Build', description: '', mode: 'standard', repo: REPO,
    integrationBranch: BRANCH, integrationBase: '', share: null, prompts: {}, vars: { slot_environment: '2' },
    auto: { ...newAutoLoop(ts), enabled: true, slotGate: { connect: null } },
    createdAt: ts, updatedAt: ts, ...over,
  } as Project]
  store.repos = store.repos.filter((r) => r.path !== REPO)
  store.repos.push({
    path: REPO, slug: '', defaultBranch: 'master', lastUsedAt: ts, prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [],
    worktreeGuide: { body: GUIDE, root: '', sources: [], verified: true, author: '', updatedAt: ts },
  } as never)
  storeMod.saveStore(store)
  return store.projects[0]!
}
const autoOf = (id: string) => storeMod.loadStore().projects.find((p) => p.id === id)!.auto!

beforeEach(() => {
  fleetEnvs = [env({ project: { key: 'PROJ-76' } as FleetEnvView['project'] })]
  agents = new Map()
  worktrees = []
  connectAfterCut.mockReset().mockResolvedValue({ dispatched: true, why: '', agent: 'worktree-proj-7' })
})

describe('holdForSlot', () => {
  it('holds a fresh run whose slot holds another branch: dispatches the connect session once, pauses with the reason', async () => {
    const p = seed()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).toHaveBeenCalledTimes(1)
    const a = autoOf(p.id)
    expect(a.paused).toMatchObject({ reason: 'waiting-slot' })
    expect(a.paused!.detail).toContain("slot 2 holds PROJ-76's branch")
    expect(a.slotGate).toMatchObject({ connect: { agent: 'worktree-proj-7', why: '' } })

    // The session is out: the next tick waits on it and starts nothing more.
    agents = new Map([['worktree-proj-7', 'blocked']])
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).toHaveBeenCalledTimes(1)
    expect(autoOf(p.id).paused!.detail).toContain('asking you in its herdr pane')

    // It ends without connecting: still held, never started twice.
    agents = new Map()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).toHaveBeenCalledTimes(1)
    expect(autoOf(p.id).paused!.detail).toContain('press Connect worktree')
  })

  it('waits on a connect session already out instead of starting another', async () => {
    agents = new Map([['worktree-proj-7', 'working']])
    const p = seed()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).slotGate?.connect?.agent).toBe('worktree-proj-7')
  })

  it('lets the run start once the slot holds the branch: the gate and its pause come off', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    fleetEnvs = [env({ branch: BRANCH })]
    expect(await gate.holdForSlot(p.id)).toBe(false)
    const a = autoOf(p.id)
    expect(a.slotGate).toBeNull()
    expect(a.paused).toBeNull()
  })

  it('starts a project with no slot variable as before, with no fleet read held against it', async () => {
    const p = seed({ vars: {} })
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).slotGate).toBeNull()
    expect(autoOf(p.id).paused).toBeNull()
  })

  it('sends no connect into a slot whose holder\'s run is on: it waits for that run', async () => {
    const ts = storeMod.now()
    const p = seed()
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: storeMod.newId('proj'), key: 'PROJ-76', integrationBranch: 'proj/PROJ-76-other', vars: {}, auto: { ...newAutoLoop(ts), enabled: true } } as Project)
    storeMod.saveStore(store)
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).paused!.detail).toContain("PROJ-76's run is on")
  })

  it('lets the run start once the connect session records the link inside the slot', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    const store = storeMod.loadStore()
    store.repos.find((r) => r.path === REPO)!.worktreeLinks = [{ branch: BRANCH, path: '/r/.worktrees/slot-2', notes: '', author: '', linkedAt: storeMod.now() }]
    storeMod.saveStore(store)
    worktrees = [{ path: '/r/.worktrees/slot-2', branch: BRANCH }]
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(autoOf(p.id).paused).toBeNull()
  })

  it('keeps holding on a link git no longer agrees with: the slot was switched to another branch since', async () => {
    const p = seed()
    const store = storeMod.loadStore()
    store.repos.find((r) => r.path === REPO)!.worktreeLinks = [{ branch: BRANCH, path: '/r/.worktrees/slot-2', notes: '', author: '', linkedAt: storeMod.now() }]
    storeMod.saveStore(store)
    worktrees = [{ path: '/r/.worktrees/slot-2', branch: 'proj/PROJ-76-other' }]
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(autoOf(p.id).paused).toMatchObject({ reason: 'waiting-slot' })
  })

  it('starts a run when asked to start anyway (Retry on the slot wait), and is set on every fresh start', async () => {
    const { setAutoMode } = await import('../server/utils/autoLoop')
    const p = seed()
    await gate.holdForSlot(p.id)
    const store = storeMod.loadStore()
    const project = store.projects.find((x) => x.id === p.id)!
    const after = setAutoMode(store, project, { retry: true })
    expect(after.slotGate).toBeNull()
    expect(after.paused).toBeNull()
    const off = setAutoMode(store, project, { enabled: false })
    expect(off.slotGate).toBeNull()
    expect(setAutoMode(store, project, { enabled: true }).slotGate).toEqual({ connect: null })
  })

  it('never holds a queue run', async () => {
    const ts = storeMod.now()
    const p = seed({ auto: { ...newAutoLoop(ts), enabled: true, queue: 'research', slotGate: { connect: null } } })
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(autoOf(p.id).slotGate).toBeNull()
  })

  it('records why the connect session could not start', async () => {
    connectAfterCut.mockResolvedValue({ dispatched: false, why: 'the connect session could not start: herdr is down', agent: null })
    const p = seed()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(autoOf(p.id).paused!.detail).toContain('herdr is down')
  })
})
