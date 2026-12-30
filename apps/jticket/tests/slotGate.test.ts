import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import { coerceSlotGate, connectSessionsOut, noSlotLeftDetail, slotConnectAction, settledSlotText, slotGateVerdict, slotHandover, slotHolding, slotWaitDetail } from '../app/utils/slotGate'
import { newAutoLoop, pauseClearsItself, pauseNeedsYou, pauseTitle } from '../app/utils/autoLoop'
import { noticesFor, noticeSnapshot, storeEvents, type NoticeSnapshot, type SnapProject } from '../app/utils/notifications'
import { projectRun } from '../app/utils/projectRuns'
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

describe('what the connect session is told', () => {
  const base = { projectKey: 'PROJ-7', branch: BRANCH, slotVar: 'slot_environment', value: '2', name: 'slot 2', by: "G-12's run uses" }
  it('says the choice is settled, why switching is fine, and where to report what stops it', () => {
    const holds = slotHandover(env({ project: { key: 'PROJ-200' } as FleetEnvView['project'] }), { done: false, shipped: true })
    const text = settledSlotText({ ...base, holds })
    expect(text).toContain("G-12's run uses slot 2 (slot_environment = 2) for PROJ-7")
    expect(text).toContain('PROJ-200, whose branch it holds, has shipped and that branch is pushed, so switching it is approved even though its PR may still be open')
    expect(text).toContain("Don't ask which slot to use")
    expect(text).toContain('/api/projects/PROJ-7/worktree with JSON {"blocked"')
  })
})

describe('the pause', () => {
  it('clears itself and is titled for the slot', () => {
    expect(pauseClearsItself('waiting-slot')).toBe(true)
    expect(pauseClearsItself('dispatch-failed')).toBe(false)
    expect(pauseTitle('waiting-slot')).toBe('Waiting for the slot')
  })

  // One rule (pauseNeedsYou) for the notice, Running's flag and the strip's colour (TICK-2115); a graph's run reads it too — tests/graphSlots.test.ts.
  it.each([
    ['waiting-slot', false, false],
    ['waiting-slot', true, true],
    ['waiting-human', false, true],
    ['dispatch-failed', false, true],
  ] as const)('%s, stuck %s: needs the operator %s, and every reader says the same', (reason, stuck, needs) => {
    const auto = { ...newAutoLoop('t'), enabled: true, paused: { reason, detail: 'd', at: 't' }, slotGate: { connect: null, stuck } }
    const project = { id: 'p', key: 'PROJ-7', title: 'Build', mode: 'standard', auto } as never
    expect(pauseNeedsYou(auto)).toBe(needs)
    expect(noticeSnapshot([project], []).projects[0]!.pause).toEqual(needs ? { reason, detail: 'd' } : null)
    expect(projectRun(project, [], [])!.needsYou).toBe(needs)
  })

  it('is in the warning colour on the project\'s strip once it needs the operator', () => {
    const strip = readFileSync(join(__dirname, '../app/components/AutoLoopPanel.vue'), 'utf8')
    const alert = /<UAlert\s[^>]*v-if="auto\.paused[^>]*>/.exec(strip)?.[0]
    expect(alert).toContain(`:color="pauseNeedsYou(auto) ? 'warning' : 'info'"`)
  })

  it('is told once as "waiting for its slot", not again as its detail follows the connect session', () => {
    const proj = (pause: SnapProject['pause']): SnapProject => ({ id: 'p', key: 'PROJ-7', title: 'Build', on: true, phase: 'idle', pause, wait: [], waitAsStandstill: [], stuck: [], ended: '', shipped: null, contract: { preparedAt: '', total: 0, problem: '' } })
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
const told = vi.fn()
vi.mock('../server/utils/notify', async (actual) => ({ ...(await actual<object>()), notifyNow: (n: unknown[]) => told(...n) }))
const tellSettledSlot = vi.fn()

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('findKnownRepo', storeMod.findKnownRepo)
  vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('herdrAgents', async () => agents)
  vi.stubGlobal('listWorktrees', async () => worktrees)
  vi.stubGlobal('connectAfterCut', connectAfterCut)
  vi.stubGlobal('tellSettledSlot', tellSettledSlot)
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
  told.mockClear()
  tellSettledSlot.mockReset().mockResolvedValue({ agent: 'worktree-proj-7', why: '' })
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

  it('tells a session it didn’t send there the slot, once — and one that is asking only after its question', async () => {
    agents = new Map([['worktree-proj-7', 'blocked']])
    const p = seed()
    await gate.holdForSlot(p.id)
    expect(tellSettledSlot).not.toHaveBeenCalled()
    agents = new Map([['worktree-proj-7', 'working']])
    await gate.holdForSlot(p.id)
    await gate.holdForSlot(p.id)
    expect(tellSettledSlot).toHaveBeenCalledOnce()
    expect(autoOf(p.id).slotGate?.connect).toMatchObject({ agent: 'worktree-proj-7', sent: '2' })
  })

  it('tells the session it started itself nothing more', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    agents = new Map([['worktree-proj-7', 'working']])
    await gate.holdForSlot(p.id)
    expect(tellSettledSlot).not.toHaveBeenCalled()
  })

  it('refuses nothing on a late report about a slot the run has moved on from', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    expect(gate.slotBlocked(p.id, 'slot 1 is dirty', '1')).toBe('late')
    expect(autoOf(p.id).slotGate?.refused).toBeUndefined()
    gate.slotBlocked(p.id, 'slot 2 is dirty', '2')
    expect(autoOf(p.id).slotGate?.refused).toMatchObject([{ value: '2', why: 'slot 2 is dirty' }])
  })

  // TICK-2080: a connect session that fails says why, and one that only stopped doesn't read as connecting.
  describe('a connect session that does not connect the branch', () => {
    afterEach(() => { vi.useRealTimers() })
    const detail = (id: string) => autoOf(id).paused!.detail
    const reported = async () => {
      const p = seed()
      await gate.holdForSlot(p.id)
      agents = new Map([['worktree-proj-7', 'working']])
      await gate.holdForSlot(p.id)
      expect(gate.slotBlocked(p.id, 'a merge is half done in it', '2')).toBe('refused')
      return p
    }

    it('has its reason in the pause and on the Running card, tick after tick, while it is still listed — and no second one started', async () => {
      const p = await reported()
      for (const status of ['working', 'idle', 'done']) {
        agents = new Map([['worktree-proj-7', status]])
        expect(await gate.holdForSlot(p.id)).toBe(true)
        expect(detail(p.id), status).toContain('A merge is half done in it — press Connect worktree')
        expect(detail(p.id), status).not.toContain('is connecting')
        expect(autoOf(p.id).slotGate!.stuck).toBe(true)
      }
      const store = storeMod.loadStore()
      expect(projectRun(store.projects[0]!, [], [])!.attention).toMatchObject({ detail: expect.stringContaining('A merge is half done in it'), blocking: true })
      expect(connectAfterCut).toHaveBeenCalledOnce()
      expect(told).not.toHaveBeenCalled()
    })

    it('leaves the run to start by itself once the slot holds the branch, and Start anyway to start it at once', async () => {
      const p = await reported()
      await gate.holdForSlot(p.id)
      fleetEnvs = [env({ branch: BRANCH })]
      expect(await gate.holdForSlot(p.id)).toBe(false)
      expect(autoOf(p.id)).toMatchObject({ enabled: true, slotGate: null, paused: null })

      fleetEnvs = [env({ project: { key: 'PROJ-76' } as FleetEnvView['project'] })]
      agents = new Map()
      const q = await reported()
      await gate.holdForSlot(q.id)
      const { setAutoMode } = await import('../server/utils/autoLoop')
      const store = storeMod.loadStore()
      expect(setAutoMode(store, store.projects[0]!, { retry: true })).toMatchObject({ enabled: true, slotGate: null, paused: null })
    })

    it('is waited on again, its old reason gone, once Connect worktree sends a session', async () => {
      const p = await reported()
      await gate.holdForSlot(p.id)
      gate.connectSentAgain(p.id, 'worktree-proj-7')
      agents = new Map([['worktree-proj-7', 'working']])
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain('is connecting')
      expect(autoOf(p.id).slotGate!.stuck).toBeFalsy()
      expect(connectAfterCut).toHaveBeenCalledOnce()
    })

    it.each(['idle', 'done'])('reads as stopped after two minutes %s with no link and no report, however long it worked before', async (status) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const p = seed()
      await gate.holdForSlot(p.id)
      const at = async (minutes: number, is: string) => {
        vi.setSystemTime(Date.now() + minutes * 60_000)
        agents = new Map([['worktree-proj-7', is]])
        await gate.holdForSlot(p.id)
        return detail(p.id)
      }
      expect(await at(1, status)).toContain('is connecting')
      expect(await at(10, 'working')).toContain('is connecting')
      expect(await at(10, status)).toContain('is connecting')
      expect(await at(1, status)).toContain('is connecting')
      expect(autoOf(p.id).slotGate!.stuck).toBeFalsy()
      const stopped = await at(1, status)
      expect(stopped).toContain(`The connect session (worktree-proj-7) stopped without connecting ${BRANCH}`)
      expect(stopped).not.toContain('is connecting')
      expect(autoOf(p.id).slotGate!.stuck).toBe(true)
      expect(connectAfterCut).toHaveBeenCalledOnce()
      // It takes the work up again.
      expect(await at(1, 'working')).toContain('is connecting')
    })

    it('keeps its reason beside a stopped session left over from before, and types nothing into that one', async () => {
      connectAfterCut.mockResolvedValue({ dispatched: true, why: '', agent: 'worktree-proj-7-2' })
      const p = seed()
      await gate.holdForSlot(p.id)
      gate.slotBlocked(p.id, 'a merge is half done in it', '2')
      agents = new Map([['worktree-proj-7', 'idle'], ['worktree-proj-7-2', 'idle']])
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain('A merge is half done in it')
      expect(tellSettledSlot).not.toHaveBeenCalled()
      // One at work there — a new one the operator started — is waited on.
      agents.set('worktree-proj-7-3', 'working')
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain('(worktree-proj-7-3) is connecting')
    })

    it('keeps its reason in the pause while the slot holder’s run is on', async () => {
      const p = await reported()
      const store = storeMod.loadStore()
      store.projects.push({ ...store.projects[0]!, id: storeMod.newId('proj'), key: 'PROJ-76', integrationBranch: 'proj/PROJ-76-other', vars: {}, auto: { ...newAutoLoop('t'), enabled: true } } as Project)
      storeMod.saveStore(store)
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain("PROJ-76's run is on. A merge is half done in it")
    })

    it('is waited on again after Connect worktree in a PR review project too, whose slot is never settled', async () => {
      const p = seed({ mode: 'prreview' })
      await gate.holdForSlot(p.id)
      gate.slotBlocked(p.id, 'a merge is half done in it', '2')
      gate.connectSentAgain(p.id, 'worktree-proj-7')
      agents = new Map([['worktree-proj-7', 'working']])
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain('is connecting')
    })

    it('does not read as stopped while herdr can’t be asked', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const p = seed()
      await gate.holdForSlot(p.id)
      agents = new Map([['worktree-proj-7', 'idle']])
      await gate.holdForSlot(p.id)
      vi.setSystemTime(Date.now() + 5 * 60_000)
      agents = null
      await gate.holdForSlot(p.id)
      expect(detail(p.id)).toContain('is connecting')
      expect(autoOf(p.id).slotGate!.stuck).toBeFalsy()
    })

    it('keeps how long it has been stopped over a restart', () => {
      const connect = { agent: 'worktree-proj-7', at: 't', why: '', idleSince: 't1' }
      expect(coerceSlotGate({ connect })!.connect).toEqual(connect)
    })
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

  it('starts a project of a codebase with no slots as before, with no fleet read held against it', async () => {
    const p = seed({ vars: {} })
    const store = storeMod.loadStore()
    store.repos.find((r) => r.path === REPO)!.worktreeGuide!.body = '# shop\n\nNo variables.\n'
    storeMod.saveStore(store)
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

  // TICK-2128: a refusal that only waits for another run is no failed connect.
  it('tries again after a connect refused because the holder\'s run came on since the check', async () => {
    connectAfterCut.mockResolvedValueOnce({ dispatched: false, why: "slot 2 holds PROJ-76's branch and its run is on", agent: null, waits: true })
    const p = seed()
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).slotGate).toEqual({ connect: null, settled: '2', by: 'hand' })
    await gate.holdForSlot(p.id)
    expect(connectAfterCut).toHaveBeenCalledTimes(2)
    expect(autoOf(p.id).slotGate?.connect).toMatchObject({ agent: 'worktree-proj-7', why: '' })
  })

  it('puts back no connect that was taken off the gate while it was reading the fleet', async () => {
    const claim = { agent: 'worktree-proj-7', at: 't', why: '' }
    const p = seed({ auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: claim, settled: '2', by: 'hand' } } })
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: storeMod.newId('proj'), key: 'PROJ-76', integrationBranch: 'proj/PROJ-76-other', vars: {}, auto: { ...newAutoLoop('t'), enabled: true } } as Project)
    storeMod.saveStore(store)
    vi.stubGlobal('getFleet', async () => {
      const later = storeMod.loadStore()
      later.projects[0]!.auto!.slotGate!.connect = null
      storeMod.saveStore(later)
      return { source: 'contract', environments: fleetEnvs }
    })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
    expect(autoOf(p.id).paused!.detail).toContain("PROJ-76's run is on")
    expect(autoOf(p.id).slotGate?.connect).toBeNull()
  })

  it('blames nothing found wrong in the old slot on the one set by hand while it was reading the fleet', async () => {
    const p = seed({ auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: null, settled: '2', by: 'jticket' } } })
    vi.stubGlobal('getFleet', async () => {
      const later = storeMod.loadStore()
      later.projects[0]!.auto!.slotGate = { connect: null, settled: '3', by: 'hand' }
      storeMod.saveStore(later)
      return { source: 'contract', environments: fleetEnvs.map((e) => ({ ...e, dirty: 1 })) }
    })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
    expect(autoOf(p.id).slotGate).toEqual({ connect: null, settled: '3', by: 'hand' })
  })

  it('waits on a session still asking when it was to be told the slot, and tells it after its question', async () => {
    agents = new Map([['worktree-proj-7', 'blocked']])
    connectAfterCut.mockResolvedValue({ dispatched: false, why: 'worktree-proj-7 is asking you something', agent: 'worktree-proj-7' })
    const p = seed({ auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: null, settled: '2', by: 'hand', spent: ['worktree-proj-7'] } } })
    await gate.holdForSlot(p.id)
    await gate.holdForSlot(p.id)
    expect(tellSettledSlot).not.toHaveBeenCalled()
    agents = new Map([['worktree-proj-7', 'working']])
    await gate.holdForSlot(p.id)
    await gate.holdForSlot(p.id)
    expect(tellSettledSlot).toHaveBeenCalledOnce()
    expect(connectAfterCut).toHaveBeenCalledOnce()
    expect(autoOf(p.id).slotGate).toMatchObject({ connect: { agent: 'worktree-proj-7', sent: '2', why: '' } })
    expect(autoOf(p.id).slotGate!.stuck).toBeFalsy()
  })

  it('leaves the gate as the operator’s own save left it while a tick was asking herdr or starting the session', async () => {
    const setGate = (connect: object | null, settled: string) => {
      const store = storeMod.loadStore()
      store.projects[0]!.auto!.slotGate = { connect, settled, by: 'hand' } as never
      storeMod.saveStore(store)
    }
    // The save's claim comes off (the slot's holder was still running) while the tick asks herdr.
    const p = seed({ auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: { agent: 'worktree-proj-7', at: 't', why: '' }, settled: '2', by: 'hand' } } })
    vi.stubGlobal('herdrAgents', async () => { setGate(null, '2'); return agents })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    vi.stubGlobal('herdrAgents', async () => agents)
    expect(autoOf(p.id).slotGate).toEqual({ connect: null, settled: '2', by: 'hand' })
    // The save claims the connect while the tick asks herdr: the tick starts none beside it.
    const claim = { agent: 'worktree-proj-7', at: 't1', why: '' }
    vi.stubGlobal('herdrAgents', async () => { setGate(claim, '2'); return agents })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    vi.stubGlobal('herdrAgents', async () => agents)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).slotGate).toEqual({ connect: claim, settled: '2', by: 'hand' })
    // Another slot is set, and its connect fails, while the tick's own is out: that failure is kept, whatever the tick's answer.
    const failed = { agent: 'worktree-proj-7', at: 't2', why: 'herdr is down' }
    for (const answer of [{ dispatched: false, why: 'its run is on', agent: null, waits: true }, { dispatched: true, why: '', agent: 'worktree-proj-7' }]) {
      setGate(null, '2')
      connectAfterCut.mockImplementationOnce(async () => { setGate(failed, '3'); return answer })
      expect(await gate.holdForSlot(p.id)).toBe(true)
      expect(autoOf(p.id).slotGate).toEqual({ connect: failed, settled: '3', by: 'hand' })
    }
  })

  // TICK-2119: a shipped build started again claims no slot until its check settles one, so nothing waits for it.
  const restarted = (auto: object = {}) => {
    const store = storeMod.loadStore()
    const other = { ...store.projects[0]!, id: storeMod.newId('proj'), key: 'PROJ-76', integrationBranch: 'proj/PROJ-76-other', auto: { ...newAutoLoop(storeMod.now()), enabled: true, slotGate: { connect: null, released: true }, ...auto } } as Project
    store.projects.push(other)
    storeMod.saveStore(store)
    return other
  }

  it('connects into a slot whose holder shipped and was started again: that run waits for a slot itself', async () => {
    const p = seed()
    restarted()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).toHaveBeenCalledOnce()
    expect(autoOf(p.id).paused!.detail).not.toContain('run is on')
  })

  it('still leaves the slot to such a holder once its check has settled on it', async () => {
    const p = seed()
    restarted({ slotGate: { connect: null, released: true, settled: '2', by: 'jticket' } })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).paused!.detail).toContain("PROJ-76's run is on")
  })

  it('switches nothing over what such a holder left uncommitted', async () => {
    fleetEnvs = [env({ dirty: 1, project: { key: 'PROJ-76' } as FleetEnvView['project'] })]
    const p = seed()
    restarted()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).paused!.detail).toContain('1 file with uncommitted changes in it')
  })

  it('has a restarted build and the build waiting for its slot go one after the other, whichever is started first', async () => {
    for (const first of ['restarted', 'waiting']) {
      connectAfterCut.mockClear()
      agents = new Map()
      fleetEnvs = [env({ project: { key: 'PROJ-76', done: false } as FleetEnvView['project'] })]
      const b = seed()
      const a = restarted()
      for (const p of first === 'waiting' ? [b, a, b] : [a, b, a]) expect(await gate.holdForSlot(p.id)).toBe(true)
      expect(connectAfterCut).toHaveBeenCalledOnce()
      expect(connectAfterCut.mock.calls[0]![1].key).toBe('PROJ-7')
      agents = new Map([['worktree-proj-7', 'working']])

      fleetEnvs = [env({ branch: BRANCH, project: { key: 'PROJ-7', done: false } as FleetEnvView['project'] })]
      expect(await gate.holdForSlot(b.id)).toBe(false)
      expect(await gate.holdForSlot(a.id)).toBe(true)
      expect(autoOf(a.id).slotGate?.stuck).toBeFalsy()

      const store = storeMod.loadStore()
      store.projects.find((p) => p.id === b.id)!.auto = { ...newAutoLoop(storeMod.now()), enabled: false, shipped: { at: storeMod.now(), ok: true, branch: BRANCH, base: 'master', url: '', created: true, why: '' } }
      storeMod.saveStore(store)
      await gate.holdForSlot(a.id)
      expect(autoOf(a.id).slotGate).toMatchObject({ settled: '2', by: 'jticket' })
      expect(connectAfterCut).toHaveBeenCalledTimes(2)
    }
  })

  // TICK-2124: PROJ-7, never shipped, is refused slot 2; its variable goes on naming it while it waits for another.
  describe('a run whose slot was refused, waiting for another', () => {
    const shipped = { at: 't', ok: true, branch: 'proj/PROJ-76-other', base: 'master', url: '', created: true, why: '' }
    const setAuto = (id: string, auto: object) => {
      const store = storeMod.loadStore()
      const p = store.projects.find((x) => x.id === id)!
      p.auto = { ...newAutoLoop(storeMod.now()), ...auto }
      storeMod.saveStore(store)
    }
    /** PROJ-76 shipped from slot 2; PROJ-7 is given it, and its connect session reports it can't. */
    const refused = async () => {
      fleetEnvs = [env({ project: { key: 'PROJ-76', done: false } as FleetEnvView['project'] })]
      const b = seed({ vars: {} })
      const a = restarted({ enabled: false, slotGate: null, shipped })
      expect(await gate.holdForSlot(b.id)).toBe(true)
      expect(autoOf(b.id).slotGate).toMatchObject({ settled: '2', by: 'jticket' })
      expect(gate.slotBlocked(b.id, 'a merge is half done in it', '2')).toBe('refused')
      expect(await gate.holdForSlot(b.id)).toBe(true)
      expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
      return { a, b }
    }
    const slots = async () => {
      const { readSlots } = await import('../server/utils/slotReads')
      return (await readSlots(REPO)).choose(storeMod.loadStore())!.slots
    }

    it('leaves the slot to the build whose branch is in it when that one is started again', async () => {
      const { a, b } = await refused()
      setAuto(a.id, { enabled: true, slotGate: { connect: null, released: true } })
      expect(await gate.holdForSlot(a.id)).toBe(false)
      expect(autoOf(a.id)).toMatchObject({ slotGate: null, paused: null })

      // It waits for another, needing nobody while there is one that could come free, and takes the first there is.
      const slot3 = { id: 'slot-3', name: 'slot 3', dir: '/r/.worktrees/slot-3' }
      const without3 = fleetEnvs
      fleetEnvs = [...without3, env({ ...slot3, branch: 'someones-own' })]
      expect(await gate.holdForSlot(b.id)).toBe(true)
      expect(autoOf(b.id).paused!.detail).toContain('slot 2: held by PROJ-76: its run is on')
      expect(autoOf(b.id).slotGate?.stuck).toBeFalsy()
      fleetEnvs = [...without3, env({ ...slot3, branch: 'master' })]
      await gate.holdForSlot(b.id)
      expect(autoOf(b.id).slotGate).toMatchObject({ settled: '3', by: 'jticket' })
      expect(await slots()).toEqual(expect.arrayContaining([expect.objectContaining({ value: '3', block: 'run', heldBy: ['PROJ-7'] })]))
    })

    it('still holds the slot its own branch is in, and never reads as shipped', async () => {
      const { b } = await refused()
      const { slotProject } = await import('../server/utils/slotReads')
      expect(await slots()).toMatchObject([{ value: '2', state: 'idle', why: 'idle: PROJ-76 has shipped' }])
      expect(slotProject(storeMod.loadStore(), storeMod.loadStore().projects.find((p) => p.id === b.id)!)).toMatchObject({ running: true, shipped: false })
      // The session had switched the slot before it was stopped.
      fleetEnvs = [env({ branch: BRANCH, project: { key: 'PROJ-7', done: false } as FleetEnvView['project'] })]
      expect(await slots()).toMatchObject([{ value: '2', block: 'run', heldBy: ['PROJ-7'], why: 'held by PROJ-7: its run is on' }])
    })

    it('names the refused slot no longer once it stops waiting with no other: started anyway, turned off, or its slots unreadable', async () => {
      const { setAutoMode } = await import('../server/utils/autoLoop')
      for (const how of ['started anyway', 'turned off', 'unreadable']) {
        agents = new Map()
        const { b } = await refused()
        if (how === 'unreadable') {
          vi.stubGlobal('getFleet', async () => { throw new Error('state command failed') })
          expect(await gate.holdForSlot(b.id)).toBe(false)
          vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
        } else {
          const store = storeMod.loadStore()
          setAutoMode(store, store.projects[0]!, how === 'turned off' ? { enabled: false } : { retry: true })
          storeMod.saveStore(store)
        }
        expect(storeMod.loadStore().projects[0], how).toMatchObject({ vars: {}, auto: { enabled: how !== 'turned off', slotGate: null, paused: null } })
        expect(storeMod.loadStore().projects[0]!.vars, how).toEqual({})
        // Nobody is held up by it, and nobody shares a slot with it.
        expect(await slots()).toMatchObject([{ value: '2', state: 'idle' }])
      }
    })

    it('sends no second connect session into the refused slot when only the read it settles from fails', async () => {
      const { b } = await refused()
      connectAfterCut.mockClear()
      let failed = false
      vi.stubGlobal('getFleet', async () => {
        if (failed) return { source: 'contract', environments: fleetEnvs }
        failed = true
        throw new Error('state command failed')
      })
      expect(await gate.holdForSlot(b.id)).toBe(false)
      vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
      expect(connectAfterCut).not.toHaveBeenCalled()
    })

    // TICK-2126: a refused slot is never tried again, so only another one coming free can start the run by itself.
    it('needs the operator once it was refused every slot there is, and tells them each and why', async () => {
      const slot3 = (over: object = {}) => env({ id: 'slot-3', name: 'slot 3', dir: '/r/.worktrees/slot-3', branch: 'someones-own', ...over })
      const { a, b } = await refused()
      const alone = fleetEnvs
      const told = () => noticeSnapshot(storeMod.loadStore().projects, []).projects.find((p) => p.key === 'PROJ-7')!.pause
      expect(autoOf(b.id).slotGate!.stuck).toBe(true)
      expect(told()!.detail).toContain('slot 2: a merge is half done in it')
      expect(told()!.detail).toContain('set slot_environment on PROJ-7')
      expect(told()!.detail).not.toContain('when one comes free')

      // One it was not refused, held for now: it waits its turn and nobody is told.
      fleetEnvs = [...alone, slot3()]
      expect(await gate.holdForSlot(b.id)).toBe(true)
      expect(autoOf(b.id).slotGate!.stuck).toBeFalsy()
      expect(told()).toBeNull()
      expect(autoOf(b.id).paused!.detail).toContain('starts by itself when one comes free')

      // A reserved one never comes free by itself.
      const reserve = (marks: Array<{ env: string; why: string; at: string }>) => {
        const store = storeMod.loadStore()
        store.repos.find((r) => r.path === REPO)!.reservedSlots = marks
        storeMod.saveStore(store)
      }
      reserve([{ env: 'slot-3', why: 'demo', at: 't' }])
      await gate.holdForSlot(b.id)
      expect(told()!.detail).toContain('slot 3: reserved: demo')
      expect(told()!.detail).toContain('release a reserved one on the Fleet page')
      reserve([])

      // That one is had and refused too: both are named, slot 2 with who has gone there since.
      setAuto(a.id, { enabled: true, slotGate: null })
      fleetEnvs = [...alone, slot3({ branch: 'master' })]
      await gate.holdForSlot(b.id)
      expect(autoOf(b.id).slotGate).toMatchObject({ settled: '3' })
      gate.slotBlocked(b.id, 'its database is gone', '3')
      await gate.holdForSlot(b.id)
      expect(autoOf(b.id).slotGate!.stuck).toBe(true)
      expect(told()!.detail).toContain("slot 2: a merge is half done in it, and held by PROJ-76: its run is on")
      expect(told()!.detail).toContain('slot 3: its database is gone')
    })

    it('names every slot it was refused, however long the reasons are', () => {
      const slots = ['1', '2', '3', '4'].map((value) => ({ value, name: `slot ${value}`, why: '', heldBy: [], block: '' as const }))
      const text = noSlotLeftDetail('PROJ-7', 'slot_environment', slots, slots.map((s) => ({ value: s.value, why: 'x'.repeat(300) })))
      expect(text.length).toBeLessThanOrEqual(500)
      for (const s of slots) expect(text).toContain(`${s.name}: xxx`)
    })

    it('starts in the refused slot after all once its branch is connected there and the link posted', async () => {
      const { b } = await refused()
      const path = '/r/.worktrees/slot-2'
      worktrees = [{ path, branch: BRANCH }]
      const store = storeMod.loadStore()
      store.repos.find((r) => r.path === REPO)!.worktreeLinks = [{ branch: BRANCH, path, notes: '', author: '', linkedAt: 't' }]
      storeMod.saveStore(store)
      // The variable said so already: nothing changed for the session to be told.
      expect(await gate.recordSlotUsed(b.id, path)).toBeNull()
      expect(autoOf(b.id).slotGate).toMatchObject({ settled: '2' })
      expect(await gate.holdForSlot(b.id)).toBe(false)
      expect(autoOf(b.id)).toMatchObject({ enabled: true, slotGate: null, paused: null })
      expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
    })

    it('starts there on a later tick when the fleet could not be read as the link was posted — on no link from before it was refused', async () => {
      const path = '/r/.worktrees/slot-2'
      for (const linkedAt of ['2000-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z']) {
        agents = new Map()
        const { b } = await refused()
        worktrees = [{ path, branch: BRANCH }]
        const store = storeMod.loadStore()
        store.repos.find((r) => r.path === REPO)!.worktreeLinks = [{ branch: BRANCH, path, notes: '', author: '', linkedAt }]
        storeMod.saveStore(store)
        vi.stubGlobal('getFleet', async () => { throw new Error('state command failed') })
        expect(await gate.recordSlotUsed(b.id, path)).toBeNull()
        vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
        expect(await gate.holdForSlot(b.id), linkedAt).toBe(linkedAt.startsWith('2000'))
      }
    })

    it('keeps a slot settled while a tick was reading the fleet: that tick picks no other', async () => {
      const { b } = await refused()
      fleetEnvs = [...fleetEnvs, env({ id: 'slot-3', name: 'slot 3', dir: '/r/.worktrees/slot-3', branch: 'master' })]
      const { placeInSlot } = await import('../server/utils/graphLease')
      let chosen = false
      vi.stubGlobal('getFleet', async () => {
        if (!chosen) {
          chosen = true
          const store = storeMod.loadStore()
          placeInSlot(store, store.projects[0]!, { slotVar: 'slot_environment', value: '2' }, { by: 'hand' })
          storeMod.saveStore(store)
        }
        return { source: 'contract', environments: fleetEnvs }
      })
      expect(await gate.holdForSlot(b.id)).toBe(true)
      vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments: fleetEnvs }))
      expect(autoOf(b.id).slotGate).toMatchObject({ settled: '2', by: 'hand' })
      expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
    })

    it('keeps its claim on a slot set by hand, and needs the operator', async () => {
      fleetEnvs = [env({ project: { key: 'PROJ-76', done: false } as FleetEnvView['project'] })]
      const b = seed()
      const a = restarted({ enabled: false, slotGate: null, shipped })
      await gate.holdForSlot(b.id)
      gate.slotBlocked(b.id, 'a merge is half done in it', '2')
      setAuto(a.id, { enabled: true, slotGate: { connect: null, released: true } })
      expect(await gate.holdForSlot(a.id)).toBe(true)
      expect(autoOf(a.id).paused!.detail).toContain('slot 2: held by PROJ-7: its run is on')
      agents = new Map()
      expect(await gate.holdForSlot(b.id)).toBe(true)
      expect(autoOf(b.id).slotGate).toMatchObject({ by: 'hand', settled: '2', stuck: true })
      expect(autoOf(b.id).paused!.detail).toContain('A merge is half done in it')
      const { setAutoMode } = await import('../server/utils/autoLoop')
      const store = storeMod.loadStore()
      setAutoMode(store, store.projects[0]!, { retry: true })
      expect(store.projects[0]!.vars).toEqual({ slot_environment: '2' })
    })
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

  it('gives a run with no slot the next one, says so on the project, and connects it with the choice settled', async () => {
    fleetEnvs = [env({ id: 'slot-1', name: 'slot 1', dir: '/r/.worktrees/slot-1', project: { key: 'PROJ-76', done: false } as FleetEnvView['project'], branch: 'x' }), env({ branch: 'master' })]
    const p = seed({ vars: {} })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
    expect(autoOf(p.id).slotGate).toMatchObject({ settled: '2', by: 'jticket' })
    expect(connectAfterCut.mock.calls[0]!.slice(2)).toEqual([true, 'jticket', true])
    fleetEnvs = [fleetEnvs[0]!, env({ branch: BRANCH })]
    expect(await gate.holdForSlot(p.id)).toBe(false)
  })

  it('waits when every slot is taken — nobody is needed — and takes the first to come free', async () => {
    const p = seed({ vars: {} })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(autoOf(p.id).paused!.detail).toContain('every one is taken (slot 2: held by PROJ-76')
    expect(autoOf(p.id).slotGate?.stuck).toBeFalsy()
    expect(connectAfterCut).not.toHaveBeenCalled()
    fleetEnvs = [env({ branch: 'master' })]
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).slotGate?.settled).toBe('2')
  })

  it('waits, telling nobody, when it was refused none and every slot is reserved', async () => {
    fleetEnvs = [env({ branch: 'master' })]
    const p = seed({ vars: {} })
    const store = storeMod.loadStore()
    store.repos.find((r) => r.path === REPO)!.reservedSlots = [{ env: 'slot-2', why: '', at: 't' }]
    storeMod.saveStore(store)
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(autoOf(p.id).slotGate?.stuck).toBeFalsy()
  })

  it('takes a slot again after a run that shipped, and never two runs the same one', async () => {
    const ts = storeMod.now()
    fleetEnvs = [env({ id: 'slot-1', name: 'slot 1', dir: '/r/.worktrees/slot-1', branch: 'master' }), env({ branch: 'master' })]
    const p = seed({ vars: { slot_environment: '2' }, auto: { ...newAutoLoop(ts), enabled: true, slotGate: { connect: null, released: true } } })
    const store = storeMod.loadStore()
    const other = { ...store.projects[0]!, id: storeMod.newId('proj'), key: 'PROJ-8', integrationBranch: 'proj/PROJ-8-x', vars: {}, auto: { ...newAutoLoop(ts), enabled: true, slotGate: { connect: null } } } as Project
    store.projects.push(other)
    storeMod.saveStore(store)
    await Promise.all([gate.holdForSlot(p.id), gate.holdForSlot(other.id)])
    const vars = storeMod.loadStore().projects.map((x) => x.vars!.slot_environment)
    expect(new Set(vars).size).toBe(2)
  })

  it('moves to another slot when the connect session reports it blocked, and waits on the new session only', async () => {
    fleetEnvs = [env({ branch: 'master' }), env({ id: 'slot-3', name: 'slot 3', dir: '/r/.worktrees/slot-3', branch: 'master' })]
    const p = seed({ vars: {} })
    await gate.holdForSlot(p.id)
    expect(gate.slotBlocked(p.id, 'slot 2 has uncommitted changes')).toBe('refused')
    agents = new Map([['worktree-proj-7', 'idle']])
    connectAfterCut.mockResolvedValue({ dispatched: true, why: '', agent: 'worktree-proj-7-2' })
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).slotGate).toMatchObject({ settled: '3', connect: { agent: 'worktree-proj-7-2' }, spent: ['worktree-proj-7'] })
    expect(storeMod.loadStore().projects[0]!.vars!.slot_environment).toBe('3')
    expect(connectAfterCut).toHaveBeenCalledTimes(2)
    // TICK-2121: the operator is told, once.
    await gate.holdForSlot(p.id)
    expect(told.mock.calls).toEqual([[expect.objectContaining({ title: 'PROJ-7 runs in slot 3', body: 'It could not use slot 2 — slot 2 has uncommitted changes. Nothing was thrown away.', attention: false })]])
  })

  it('tells the operator when the slot it took turns out to have uncommitted changes and it goes to another', async () => {
    const slot3 = env({ id: 'slot-3', name: 'slot 3', dir: '/r/.worktrees/slot-3', branch: 'master' })
    fleetEnvs = [env({ branch: 'master' }), slot3]
    const p = seed({ vars: {} })
    connectAfterCut.mockResolvedValueOnce({ dispatched: false, why: 'its run is on', agent: null, waits: true })
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).slotGate).toMatchObject({ settled: '2', by: 'jticket' })
    expect(told).not.toHaveBeenCalled()
    fleetEnvs = [env({ branch: 'master', dirty: 1 }), slot3]
    await gate.holdForSlot(p.id)
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).slotGate).toMatchObject({ settled: '3', by: 'jticket' })
    expect(told.mock.calls).toEqual([[expect.objectContaining({ title: 'PROJ-7 runs in slot 3', body: 'It could not use slot 2 — 1 file with uncommitted changes in it. Nothing was thrown away.' })]])
  })

  // TICK-2121: PROJ-7 shipped from slot 1, which still has its branch.
  describe('a build that shipped, started again for a late fix', () => {
    const shipped = { at: 't', ok: true, branch: BRANCH, base: 'master', url: '', created: true, why: '' }
    const slot1 = env({ id: 'slot-1', name: 'slot 1', dir: '/r/.worktrees/slot-1', branch: BRANCH, project: { key: 'PROJ-7', done: false } as FleetEnvView['project'] })
    const shippedBuild = () => seed({ vars: { slot_environment: '1' }, auto: { ...newAutoLoop(storeMod.now()), shipped } })
    const setVars = async (vars: Record<string, string>) => {
      const { setProjectVars } = await import('../server/utils/graphLease')
      const store = storeMod.loadStore()
      const p = store.projects[0]!
      setProjectVars(store, p, vars, { ...p.vars })
      storeMod.saveStore(store)
    }
    const start = async () => {
      const { setAutoMode } = await import('../server/utils/autoLoop')
      const store = storeMod.loadStore()
      setAutoMode(store, store.projects[0]!, { enabled: true })
      storeMod.saveStore(store)
    }
    const slots = async () => {
      const { readSlots } = await import('../server/utils/slotReads')
      return Object.fromEntries((await readSlots(REPO)).choose(storeMod.loadStore())!.slots.map((s) => [s.value, s.block]))
    }

    it.each([['idle', {}, false], ['with uncommitted changes', { dirty: 1 }, true]] as const)('goes into the slot set by hand since, %s', async (_what, over, stuck) => {
      fleetEnvs = [slot1, env({ branch: 'master', ...over })]
      const p = shippedBuild()
      await setVars({ slot_environment: '2' })
      await start()
      expect(await gate.holdForSlot(p.id)).toBe(true)
      expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
      expect(autoOf(p.id).slotGate).toMatchObject({ settled: '2', by: 'hand' })
      expect(!!autoOf(p.id).slotGate!.stuck).toBe(stuck)
      expect(connectAfterCut).toHaveBeenCalledTimes(stuck ? 0 : 1)
      if (stuck) expect(autoOf(p.id).paused!.detail).toContain('1 file with uncommitted changes in it')
      // Used up: the slot is let go of again when this run ships.
      expect(autoOf(p.id).slotByHand).toBeUndefined()
    })

    it('holds the slot set by hand until then, and not the one it shipped from', async () => {
      fleetEnvs = [slot1, env({ branch: 'master' })]
      shippedBuild()
      expect(await slots()).toEqual({ 1: '', 2: '' })
      await setVars({ slot_environment: '2' })
      expect(await slots()).toEqual({ 1: '', 2: 'claim' })
      // The choice goes with the variable.
      await setVars({})
      expect(await slots()).toEqual({ 1: '', 2: '' })
      await start()
      expect(storeMod.loadStore().projects[0]!.auto!.slotGate).toEqual({ connect: null, released: true })
    })

    it('takes a slot again when none was set by hand since', async () => {
      fleetEnvs = [slot1, env({ branch: 'master' })]
      const p = shippedBuild()
      await setVars({ slot_environment: '1', other: 'x' })
      await start()
      expect(autoOf(p.id).slotGate).toEqual({ connect: null, released: true })
      expect(await gate.holdForSlot(p.id)).toBe(false)
      expect(storeMod.loadStore().projects[0]!.vars).toMatchObject({ slot_environment: '1' })
      expect(told).not.toHaveBeenCalled()
    })
  })

  it('switches nothing over uncommitted changes in a slot set by hand: it says so, and needs the operator', async () => {
    fleetEnvs = [env({ branch: 'master', dirty: 3 })]
    const p = seed()
    expect(await gate.holdForSlot(p.id)).toBe(true)
    expect(connectAfterCut).not.toHaveBeenCalled()
    expect(autoOf(p.id).paused!.detail).toContain('3 files with uncommitted changes')
    expect(autoOf(p.id).slotGate?.stuck).toBe(true)
  })

  it('leaves one in a worktree inside the main checkout’s own directory where it is too: that is no slot', async () => {
    worktrees = [{ path: '/r', branch: 'master' }, { path: '/r/.worktrees/mine', branch: BRANCH }]
    fleetEnvs = [env({ id: 'main', name: 'main', kind: 'main', dir: '/r', branch: 'master' }), env({ branch: 'master' })]
    const p = seed({ vars: {} })
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(storeMod.loadStore().projects[0]!.vars).toEqual({})
  })

  it('leaves a branch already checked out outside the slots where it is', async () => {
    worktrees = [{ path: '/r/.worktrees/mine', branch: BRANCH }]
    fleetEnvs = [env({ branch: 'master' })]
    const p = seed({ vars: {} })
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(storeMod.loadStore().projects[0]!.vars).toEqual({})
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

// TICK-1853: the link is checked against git, so it — not the variable — says which slot the branch is in.
describe('POST /api/projects/:id/worktree', () => {
  const advanceAutoLoop = vi.fn()
  beforeAll(async () => {
    const { samePath } = await import('../app/utils/fleet')
    vi.stubGlobal('defineEventHandler', (h: unknown) => h)
    vi.stubGlobal('getRouterParam', (event: { id: string }) => event.id)
    vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
    vi.stubGlobal('findByRef', (await import('../server/utils/ids')).findByRef)
    vi.stubGlobal('expandHome', (p: string) => p)
    vi.stubGlobal('samePath', samePath)
    vi.stubGlobal('LINK_NOTES_CAP', 4000)
    vi.stubGlobal('recordSlotUsed', gate.recordSlotUsed)
    vi.stubGlobal('advanceAutoLoop', advanceAutoLoop)
    vi.stubGlobal('slotBlocked', gate.slotBlocked)
    vi.stubGlobal('notifyNow', (n: unknown[]) => told(...n))
  })
  const send = async (body: object) => {
    const handler = (await import('../server/api/projects/[id]/worktree.post')).default as unknown as (event: unknown) => Promise<{ slot: unknown }>
    return handler({ id: 'PROJ-7', body })
  }
  const post = async (path: string) => {
    worktrees = [{ path: '/r', branch: 'master' }, { path, branch: BRANCH }]
    return send({ path })
  }
  const varsNow = () => storeMod.loadStore().projects[0]!.vars
  // The slots sit inside the main checkout's directory, as tnt's do, and the main checkout comes first.
  beforeEach(() => {
    fleetEnvs = [
      env({ id: 'main', name: 'main', kind: 'main', dir: '/r', branch: 'master' }),
      env({ id: 'slot-1', name: 'slot 1', dir: '/r/.worktrees/slot-1', branch: 'proj/PROJ-76-other' }),
      env({ branch: 'proj/PROJ-77-x' }),
    ]
  })

  it('sets the slot variable to the slot the link is in, says it changed, and the waiting run starts with no further act', async () => {
    const p = seed({ vars: { slot_environment: '1' } })
    expect(await gate.holdForSlot(p.id)).toBe(true)
    const res = await post('/r/.worktrees/slot-2')
    expect(res.slot).toEqual({ slotVar: 'slot_environment', was: '1', value: '2', note: "The link is in slot 2, so PROJ-7's slot_environment is now 2 (it was 1)." })
    expect(varsNow()).toEqual({ slot_environment: '2' })
    expect(advanceAutoLoop).toHaveBeenCalledWith(p.id)

    const linkPath = storeMod.loadStore().repos.find((r) => r.path === REPO)!.worktreeLinks[0]!.path
    expect(slotGateVerdict({ slotVar: 'slot_environment', value: varsNow()!.slot_environment!, branch: BRANCH, fleet: fleetOf(...fleetEnvs), linkPath }).kind).toBe('start')
    expect(await gate.holdForSlot(p.id)).toBe(false)
    expect(autoOf(p.id).paused).toBeNull()
  })

  it('counts a worktree inside a slot as that slot', async () => {
    seed({ vars: { slot_environment: '1' } })
    expect((await post('/r/.worktrees/slot-2/wt')).slot).toMatchObject({ value: '2' })
  })

  it('leaves the variable as it is for a link outside every environment, in no slot, or in the slot it names', async () => {
    seed({ vars: { slot_environment: '2' } })
    for (const path of ['/elsewhere/wt', '/r/.worktrees/mine', '/r/.worktrees/slot-2']) {
      expect((await post(path)).slot).toBeNull()
      expect(varsNow()).toEqual({ slot_environment: '2' })
    }
  })

  // TICK-2080: the connect session's report that it can't.
  it('takes a report from the session a waiting run sent, and answers what it did', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    advanceAutoLoop.mockClear()
    expect(await send({ blocked: 'slot 1 is dirty', slot: '1' })).toMatchObject({ report: 'late', note: "PROJ-7's run has moved on from slot 1: nothing was changed." })
    expect(autoOf(p.id).slotGate!.refused).toBeUndefined()
    expect(await send({ blocked: ' a merge is\nhalf done in it ', slot: '2' })).toMatchObject({ report: 'refused', blocked: 'a merge is half done in it' })
    expect(advanceAutoLoop).toHaveBeenCalledWith(p.id)
    await gate.holdForSlot(p.id)
    expect(autoOf(p.id).paused!.detail).toContain('A merge is half done in it')
  })

  it('refuses a report with no reason', async () => {
    const p = seed()
    await gate.holdForSlot(p.id)
    const before = autoOf(p.id)
    for (const blocked of ['', '  ', null]) await expect(send({ blocked, slot: '2' })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('needs a reason') })
    expect(autoOf(p.id)).toEqual(before)
  })

  it('changes nothing for a project that is not waiting for its slot — its run on, or none — and says so', async () => {
    for (const auto of [null, { ...newAutoLoop('t'), enabled: true }]) {
      seed({ auto })
      advanceAutoLoop.mockClear()
      const before = structuredClone(storeMod.loadStore().projects[0])
      expect(await send({ blocked: 'a merge is half done in it', slot: '2' })).toMatchObject({ report: 'none', note: 'PROJ-7 is not waiting for its slot: nothing was changed, and the operator was told.' })
      expect(storeMod.loadStore().projects[0]).toEqual(before)
      expect(advanceAutoLoop).not.toHaveBeenCalled()
    }
  })
})
