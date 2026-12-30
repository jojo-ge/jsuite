import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAutoLoop } from '../app/utils/autoLoop'
import { newGraphRun, runNodeOf } from '../app/utils/graphRun'
import type { Graph } from '../app/utils/graphs'
import { newGraphRunSlots } from '../app/utils/graphSlots'
import { projectVarsPatch } from '../app/utils/projectVars'
import { withoutRefusedSlot } from '../app/utils/slotGate'
import type { Project, Store } from '../server/utils/store'

// Choosing a slot dispatches the connect session (TICK-1307): the Variables
// editor's PATCH, through connectOnSlotChange, and connectAfterCut no longer
// skipping a project with variables whose branch is checked out elsewhere; and
// what each path that sets a slot does to a run waiting for one (TICK-2129).
// Over the real store in the per-worker throwaway data root; git's worktree
// list and the herdr dispatch are stubbed. The rest of
// Move on is tests/moveOnSlot.test.ts, of assignSlot tests/assignSlot.test.ts.

const REPO = '/tmp/shop-slot-connect'
const GUIDE = '# shop\n\n## 8. Project variables\n\n| `slot_environment` | `1` or `2` |\n'

const dispatchProjectSession = vi.fn()
const submitPrompt = vi.fn()
let agents: Map<string, string> | null = new Map()
let linked = false
let fleet: { source: string; environments: unknown[] }
let storeMod: typeof import('../server/utils/store')
let cut: typeof import('../server/utils/cutConnect')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  const ids = await import('../server/utils/ids')
  const { mergeProjectVars } = await import('../app/utils/projectVars')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getRouterParam', (event: { id: string }) => event.id)
  vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('findByRef', ids.findByRef)
  vi.stubGlobal('findKnownRepo', storeMod.findKnownRepo)
  vi.stubGlobal('projectMetadataError', () => null)
  vi.stubGlobal('mergeProjectVars', mergeProjectVars)
  vi.stubGlobal('projectRepoPath', (p: Project) => p.repo)
  vi.stubGlobal('listWorktrees', async () => [{ path: REPO, branch: 'master' }, { path: '/elsewhere/wt', branch: 'proj/PROJ-7-build' }])
  vi.stubGlobal('linkState', () => ({ state: linked ? 'linked' : 'none' }))
  vi.stubGlobal('dispatchProjectSession', dispatchProjectSession)
  vi.stubGlobal('submitPrompt', submitPrompt)
  vi.stubGlobal('herdrAgents', async () => agents)
  vi.stubGlobal('getFleet', async () => fleet)
  vi.stubGlobal('CONNECT_MODEL', 'claude-sonnet-5-6')
  cut = await import('../server/utils/cutConnect')
  vi.stubGlobal('connectOnSlotChange', cut.connectOnSlotChange)
})
afterAll(() => vi.unstubAllGlobals())

function seed(over: Partial<Project> = {}, guide: string | null = GUIDE): Project {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  store.tickets = []
  store.projects = [{
    id: storeMod.newId('proj'), key: 'PROJ-7', title: 'Build', description: '', mode: 'standard', repo: REPO,
    integrationBranch: 'proj/PROJ-7-build', integrationBase: '', share: null, prompts: {}, vars: {}, auto: null,
    createdAt: ts, updatedAt: ts, ...over,
  } as Project]
  store.repos = store.repos.filter((r) => r.path !== REPO)
  store.repos.push({
    path: REPO, slug: '', defaultBranch: 'master', lastUsedAt: ts, prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [],
    worktreeGuide: guide ? { body: guide, root: '', sources: [], verified: true, author: '', updatedAt: ts } : null,
  } as never)
  storeMod.saveStore(store)
  return store.projects[0]!
}

beforeEach(() => {
  vi.stubGlobal('connectWorktreePrompt', (_s: Store, p: Project) => `connect ${p.key}`)
  linked = false
  fleet = { source: 'introspected', environments: [] }
  agents = new Map()
  submitPrompt.mockReset().mockResolvedValue(undefined)
  dispatchProjectSession.mockReset().mockResolvedValue({ agent: 'worktree-PROJ-7' })
})

describe('connectAfterCut — the linked short-circuit', () => {
  it('still skips a project with no variables whose branch is linked already', async () => {
    linked = true
    const p = seed()
    expect(await cut.connectAfterCut(storeMod.loadStore(), p, true)).toEqual({ dispatched: false, why: '', agent: null })
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })

  it('dispatches for a project with variables even when the branch is linked elsewhere: the session decides', async () => {
    linked = true
    const p = seed({ vars: { slot_environment: '2' } })
    expect(await cut.connectAfterCut(storeMod.loadStore(), p, undefined)).toEqual({ dispatched: true, why: '', agent: 'worktree-PROJ-7' })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
    expect(dispatchProjectSession.mock.calls[0]!.slice(1, 3)).toEqual(['worktree', 'connect PROJ-7'])
  })
})

// TICK-1853: two connect sessions for one branch undo each other's switch.
describe('a connect session already out', () => {
  const cutNow = () => cut.connectAfterCut(storeMod.loadStore(), seed({ vars: { slot_environment: '2' } }), true)

  it('is sent the new slot instead of a second one being started', async () => {
    agents = new Map([['worktree-proj-7', 'idle'], ['worktree-proj-7-2', 'working'], ['worktree-proj-70', 'working']])
    expect(await cutNow()).toEqual({ dispatched: true, told: true, why: '', agent: 'worktree-proj-7-2' })
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    expect(submitPrompt).toHaveBeenCalledOnce()
    expect(submitPrompt.mock.calls[0]![0]).toBe('worktree-proj-7-2')
    expect(submitPrompt.mock.calls[0]![1]).toContain("PROJ-7's proj/PROJ-7-build, with slot_environment = 2 now")
  })

  it('with none out — another project’s doesn’t count — one is dispatched, as it is when herdr can’t be asked', async () => {
    agents = new Map([['worktree-proj-70', 'working']])
    expect(await cutNow()).toEqual({ dispatched: true, why: '', agent: 'worktree-PROJ-7' })
    agents = null
    expect(await cutNow()).toEqual({ dispatched: true, why: '', agent: 'worktree-PROJ-7' })
    expect(dispatchProjectSession).toHaveBeenCalledTimes(2)
    expect(submitPrompt).not.toHaveBeenCalled()
  })

  it('asking the operator is typed nothing, and no second one is started: the answer says where to look', async () => {
    agents = new Map([['worktree-proj-7', 'blocked']])
    expect(await cutNow()).toEqual({ dispatched: false, agent: 'worktree-proj-7', why: expect.stringContaining("hasn't been told slot_environment = 2") })
    expect(submitPrompt).not.toHaveBeenCalled()
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })

  it('is found by whoever asks second, though the first is still starting it', async () => {
    let up = () => {}
    dispatchProjectSession.mockImplementation(() => new Promise((resolve) => {
      up = () => { agents = new Map([['worktree-proj-7', 'working']]); resolve({ agent: 'worktree-proj-7' }) }
    }))
    const both = Promise.all([cutNow(), cutNow()])
    await vi.waitFor(() => expect(dispatchProjectSession).toHaveBeenCalled())
    up()
    expect((await both).map((a) => !!a.told)).toEqual([false, true])
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  })

  it('is told to stop when its own last link has moved the slot on since', async () => {
    agents = new Map([['worktree-proj-7', 'working']])
    await cutNow()
    expect(submitPrompt.mock.calls[0]![1]).toContain("isn't 2 any more")
  })

  it('that can’t be told is only replaced once it has stopped', async () => {
    submitPrompt.mockRejectedValue(new Error('no such pane'))
    agents = new Map([['worktree-proj-7', 'working']])
    expect(await cutNow()).toMatchObject({ dispatched: false, why: expect.stringContaining('no such pane') })
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    agents = new Map([['worktree-proj-7', 'idle']])
    expect(await cutNow()).toMatchObject({ dispatched: true, agent: 'worktree-PROJ-7' })
  })

  it('is what the Connect worktree button reaches too', async () => {
    const live = await import('../server/utils/connectLive')
    const reads = await import('../server/utils/slotReads')
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    vi.stubGlobal('settledConnect', cut.settledConnect)
    vi.stubGlobal('repoSlotVar', reads.repoSlotVar)
    vi.stubGlobal('connectOnce', live.connectOnce)
    const connectSentAgain = vi.fn()
    vi.stubGlobal('connectSentAgain', connectSentAgain)
    const handler = (await import('../server/api/projects/[id]/herdr-worktree.post')).default as unknown as (event: unknown) => Promise<unknown>
    const press = () => handler({ id: 'PROJ-7', body: { prompt: 'connect it' } })
    seed({ vars: { slot_environment: '2' } })
    agents = new Map([['worktree-proj-7', 'working']])
    expect(await press()).toEqual({ agent: 'worktree-proj-7', project: 'PROJ-7', told: true })
    expect(submitPrompt.mock.calls[0]![1]).toContain('slot_environment = 2 now')
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    agents = new Map([['worktree-proj-7', 'blocked']])
    await expect(press()).rejects.toMatchObject({ statusCode: 409 })
    agents = new Map()
    expect(await press()).toEqual({ agent: 'worktree-PROJ-7' })
    // A run waiting for its slot waits on that session now (TICK-2080); one that couldn't be told is not it.
    expect(connectSentAgain.mock.calls.map((c) => c[1])).toEqual(['worktree-proj-7', 'worktree-PROJ-7'])
    expect(dispatchProjectSession.mock.calls[0]![2]).toBe('connect it')
  })
})

describe('connectOnSlotChange — the Variables editor', () => {
  it('dispatches when the guide’s slot variable is set or changed', async () => {
    const p = seed({ vars: { slot_environment: '2' } })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toMatchObject({ dispatched: true })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, { slot_environment: '1' })).toMatchObject({ dispatched: true })
    expect(dispatchProjectSession).toHaveBeenCalledTimes(2)
  })

  it('never sends a session to put the branch in the main checkout, whatever the variable was set to', async () => {
    const at = (id: string, kind: string) => ({ id, name: id, kind, exists: true, dir: `/r/${id}`, branch: 'master', project: null, ticket: null, flags: [], children: [] })
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    vi.stubGlobal('getFleet', async () => ({ source: 'contract', environments }))
    const main = { ...at('main', 'main'), dir: REPO }
    const p = seed({ vars: { slot_environment: 'main' } })
    // With a slot beside it, and in a fleet none of whose environments is a slot.
    let environments = [main, at('slot-1', 'slot')]
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toEqual({ dispatched: false, why: 'main is the main checkout, which is never a slot', agent: null })
    environments = [main]
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toMatchObject({ dispatched: false, why: expect.stringContaining('main checkout') })
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    // Another environment set by hand still connects.
    environments = [main, at('slot-1', 'slot')]
    const q = seed({ vars: { slot_environment: '1' } })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), q, {})).toMatchObject({ dispatched: true })
    vi.stubGlobal('getFleet', async () => fleet)
  })

  it('connects nothing when the slot is unchanged or another variable changed, or the branch is not cut', async () => {
    const p = seed({ vars: { slot_environment: '2', region: 'eu' } })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, { slot_environment: '2' })).toBeNull()
    const q = seed({ vars: { slot_environment: '2' }, integrationBranch: '' })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), q, {})).toBeNull()
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })

  it('never moves the branch under a run that is on, and connects nothing for a record-only project or a guide that names no slot variable', async () => {
    const p = seed({ vars: { slot_environment: '2' }, auto: { enabled: true } as never })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toMatchObject({ dispatched: false, why: expect.stringContaining('run is on') })
    const m = seed({ vars: { slot_environment: '2' }, mode: 'monitor' })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), m, {})).toBeNull()
    const g = seed({ vars: { slot_environment: '2' } }, '# shop\n\nNo variables.\n')
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), g, {})).toBeNull()
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })

  it('connects nothing from a variables save with no guide; the cut says the guide is missing', async () => {
    // With no guide nothing names a slot variable, so a variables save connects
    // nothing; a cut (or Connect worktree) is what says the guide is missing.
    const p = seed({ vars: { slot_environment: '2' } }, null)
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toBeNull()
    expect(await cut.connectAfterCut(storeMod.loadStore(), p, true)).toMatchObject({ dispatched: false, why: expect.stringContaining('no worktree guide') })
  })
})

// TICK-2119: who holds the slot is read the way the slot rules read it (slotProject), never off `auto` here.
describe('settledConnect — the slot holds another project’s branch', () => {
  const shipped = { at: 't', ok: true, branch: 'proj/PROJ-8-x', base: 'master', url: '', created: true, why: '' }
  const settle = async (auto: object, opts: { ticket?: string; dirty?: number } = {}) => {
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    fleet = { source: 'contract', environments: [{ id: 'slot-2', name: 'slot 2', kind: 'slot', exists: true, dir: '/r/slot-2', branch: 'proj/PROJ-8-x', dirty: opts.dirty ?? 0, project: { key: 'PROJ-8', title: 'x', done: false }, ticket: null, flags: [], children: [] }] }
    const p = seed({ vars: { slot_environment: '2' } })
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'p-8', key: 'PROJ-8', integrationBranch: 'proj/PROJ-8-x', auto: { ...newAutoLoop('t'), ...auto } })
    store.tickets = [{ id: 't-9', key: 'TICK-9', title: 'fix', projectId: 'p-8', status: opts.ticket ?? 'done', labels: [], blockedBy: [] } as never]
    storeMod.saveStore(store)
    return cut.settledConnect(storeMod.loadStore(), p)
  }

  it('is refused while that project’s run is on there', async () => {
    for (const slotGate of [null, { connect: null }, { connect: null, released: true, settled: '2' }]) {
      expect(await settle({ enabled: true, slotGate })).toEqual({ text: '', refusal: "slot 2 holds PROJ-8's branch and its run is on", waits: 'run' })
    }
  })

  it('is not refused when that run, started again after it shipped, has no slot yet — uncommitted changes still are', async () => {
    const waiting = { enabled: true, slotGate: { connect: null, released: true } }
    const { text, refusal } = await settle(waiting)
    expect(refusal).toBe('')
    expect(text).toContain('PROJ-8, whose branch it holds, has shipped and that branch is pushed')
    expect((await settle(waiting, { dirty: 1 })).refusal).toBe('slot 2 has 1 file with uncommitted changes, and nothing is switched over them')
  })

  it('names the ticket in progress on a project that has shipped, instead of calling its slot let go of', async () => {
    expect((await settle({ enabled: false, shipped })).text).toContain('has shipped and that branch is pushed')
    const { text, refusal } = await settle({ enabled: false, shipped }, { ticket: 'in_progress' })
    expect(refusal).toBe('')
    expect(text).toContain('PROJ-8, whose branch it holds, has shipped, but work on it is in progress again (TICK-9)')
    expect(text).not.toContain('that branch is pushed')
  })
})

// PROJ-114's review: Move on (graphs.ts) and the readying step's assignSlot
// connected through connectAfterCut directly, past the run-is-on rule. Every
// path that chooses a slot now goes through connectChosenSlot; the Move on and
// assignSlot specs pin that they call it.
describe('connectChosenSlot — the one entry for a chosen slot', () => {
  it('refuses while the project’s run is on, whichever path chose the slot', async () => {
    const p = seed({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: null } as never })
    expect(await cut.connectChosenSlot(storeMod.loadStore(), p)).toEqual({ dispatched: false, why: expect.stringContaining('run is on'), agent: null })
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })

  it('connects a run still held on its slot, and a project with no run on', async () => {
    const held = seed({ vars: { slot_environment: '2' }, auto: { enabled: true, slotGate: { connect: null } } as never })
    expect(await cut.connectChosenSlot(storeMod.loadStore(), held)).toMatchObject({ dispatched: true })
    const off = seed({ vars: { slot_environment: '2' }, auto: { enabled: false } as never })
    expect(await cut.connectChosenSlot(storeMod.loadStore(), off)).toMatchObject({ dispatched: true })
    expect(dispatchProjectSession).toHaveBeenCalledTimes(2)
  })

  it('reads one rule (slotConnectRefusal)', () => {
    expect(cut.slotConnectRefusal({ key: 'PROJ-7', auto: null } as never)).toBeNull()
    expect(cut.slotConnectRefusal({ key: 'PROJ-7', auto: { enabled: true, slotGate: null } } as never)).toContain("PROJ-7's run is on")
  })
})

describe('PATCH /api/projects/:id {vars}', () => {
  const patch = async (id: string, body: unknown) => {
    const handler = (await import('../server/api/projects/[id].patch')).default as unknown as (event: unknown) => Promise<Project & { connect?: unknown }>
    return handler({ id, body })
  }

  it('dispatches the connect session when it sets the slot variable, after saving it', async () => {
    const p = seed()
    dispatchProjectSession.mockImplementation(async (project: Project) => {
      expect(storeMod.loadStore().projects[0]!.vars).toEqual({ slot_environment: '2' })
      expect(project.vars).toEqual({ slot_environment: '2' })
      return { agent: 'worktree-PROJ-7' }
    })
    const res = await patch(p.key, { vars: { slot_environment: '2' } })
    expect(res.connect).toEqual({ dispatched: true, why: '', agent: 'worktree-PROJ-7' })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  })

  // TICK-2109: the slot is one fact, so the graph's run moves with the variable.
  const inGraphRun = (node: object) => {
    const store = storeMod.loadStore()
    const p = store.projects[0]!
    const run = newGraphRun('t', 'loop', null, { ...newGraphRunSlots('1'), picked: [] })
    Object.assign(runNodeOf(run, 'a'), { slot: { slotVar: 'slot_environment', value: '1' }, slotChecked: true, ...node })
    store.graphs = [{
      id: 'g', key: 'G-1', title: 'Shop', description: '', repo: REPO, edges: [], createdAt: 't', updatedAt: 't', run,
      nodes: [{ id: 'a', mode: 'standard', projectId: p.id, title: 'a', note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null }],
    } as Graph]
    storeMod.saveStore(store)
    return () => storeMod.loadStore().graphs[0]!.run!
  }

  it('moves the graph’s run to the slot set on a build waiting at its slot check, and lets go of the old one', async () => {
    const p = seed({ vars: { slot_environment: '1' }, auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: null, settled: '1', by: 'graph' } } })
    const run = inGraphRun({ startedAt: 't' })
    expect((await patch(p.key, { vars: { slot_environment: '3' } })).connect).toMatchObject({ dispatched: true })
    expect(run()).toMatchObject({ slots: { primary: '3', extras: [] }, nodes: { a: { slot: { value: '3' } } } })
    const { slotLeases } = await import('../server/utils/slotReads')
    expect(slotLeases(storeMod.loadStore(), REPO)).toEqual([{ graph: 'G-1', value: '3' }])
    expect(storeMod.loadStore().projects[0]!.auto!.slotGate).toMatchObject({ settled: '3', by: 'hand', connect: { sent: '3' } })
  })

  // TICK-2126: jTicket gave the run slot 2 and it was refused; its variable names it still.
  const refusedRun = () => seed({ vars: { slot_environment: '2' }, auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: null, settled: '', by: 'jticket', refused: [{ value: '2', why: 'a merge is half done in it' }], stuck: true } } })

  it('settles a waiting run on the slot it was refused when the operator names that one again, and connects it', async () => {
    const p = refusedRun()
    expect((await patch(p.key, { vars: { slot_environment: '2' } })).connect).toMatchObject({ dispatched: true })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
    const after = storeMod.loadStore().projects[0]!
    expect(after.vars).toEqual({ slot_environment: '2' })
    expect(after.auto!.slotGate).toMatchObject({ settled: '2', by: 'hand', connect: { sent: '2' } })
    expect(after.auto!.slotGate!.stuck).toBeFalsy()
  })

  it('leaves it waiting when only another variable was saved: that chose nothing', async () => {
    const p = refusedRun()
    expect((await patch(p.key, { vars: { region: 'eu' } })).connect).toBeUndefined()
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    const after = storeMod.loadStore().projects[0]!
    expect(after.vars).toEqual({ region: 'eu', slot_environment: '2' })
    expect(after.auto!.slotGate).toMatchObject({ by: 'jticket', stuck: true })
    expect(after.auto!.slotGate!.settled).toBeFalsy()
  })

  it('is sent the refused slot by the form, which shows none until one is picked', () => {
    const p = refusedRun()
    const shown = withoutRefusedSlot(p.vars, p.auto!.slotGate, 'slot_environment')
    expect(shown).toEqual({})
    expect(projectVarsPatch(shown, { slot_environment: '2' })).toEqual({ slot_environment: '2' })
    // Saved untouched, it chooses nothing — nor does it drop what the project says.
    expect(projectVarsPatch(shown, shown)).toEqual({})
    expect(withoutRefusedSlot(p.vars, { connect: null, settled: '2', by: 'jticket' }, 'slot_environment')).toEqual(p.vars)
  })

  // TICK-2128: PROJ-7's run waits for a slot; the operator sets slot 2, where PROJ-8's run may be on.
  const waitingRun = async <T>(holderOn: boolean, over: Partial<Project>, set: (p: Project) => Promise<T>) => {
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    vi.stubGlobal('connectAfterCut', cut.connectAfterCut)
    vi.stubGlobal('tellSettledSlot', cut.tellSettledSlot)
    fleet = { source: 'contract', environments: [{ id: 'slot-2', name: 'slot 2', kind: 'slot', exists: true, dir: '/r/slot-2', branch: 'proj/PROJ-8-x', dirty: 0, project: { key: 'PROJ-8', title: 'x', done: false }, ticket: null, flags: [], children: [] }] }
    const p = seed({ auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: null } }, ...over })
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'p-8', key: 'PROJ-8', integrationBranch: 'proj/PROJ-8-x', auto: { ...newAutoLoop('t'), enabled: holderOn } })
    storeMod.saveStore(store)
    const answer = await set(p)
    const { holdForSlot } = await import('../server/utils/slotGate')
    return {
      answer,
      tick: async () => {
        expect(await holdForSlot(p.id)).toBe(true)
        return storeMod.loadStore().projects[0]!.auto!
      },
      endHolder: () => {
        const later = storeMod.loadStore()
        later.projects[1]!.auto!.enabled = false
        storeMod.saveStore(later)
      },
    }
  }

  const setSlot2 = (holderOn: boolean) => waitingRun(holderOn, {}, (p) => patch(p.key, { vars: { slot_environment: '2' } }))

  it('connects a waiting run by itself once the run that was on in the slot it was set to ends', async () => {
    const { answer, tick, endHolder } = await setSlot2(true)
    expect(answer.connect).toMatchObject({ dispatched: false, why: expect.stringContaining("PROJ-7's run waits for that one to end, then connects by itself") })
    const waiting = await tick()
    expect(waiting.paused!.detail).toContain("PROJ-8's run is on")
    expect(waiting.slotGate).toMatchObject({ settled: '2', by: 'hand', connect: null })
    expect(waiting.slotGate!.stuck).toBeFalsy()
    expect(dispatchProjectSession).not.toHaveBeenCalled()

    endHolder()
    const started = await tick()
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
    expect(started.slotGate).toMatchObject({ settled: '2', connect: { sent: '2', why: '' } })
    expect(started.slotGate!.stuck).toBeFalsy()
    // Once: the next tick, that session gone again, starts no other.
    await tick()
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  })

  it('starts no second session by itself when the first could not start', async () => {
    dispatchProjectSession.mockRejectedValue(new Error('herdr is down'))
    // Set in a slot nobody's run is on in: the save tried it.
    const free = await setSlot2(false)
    expect(free.answer.connect).toMatchObject({ dispatched: false, why: expect.stringContaining('herdr is down') })
    for (let i = 0; i < 2; i++) expect((await free.tick()).slotGate).toMatchObject({ stuck: true, connect: { why: expect.stringContaining('herdr is down') } })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()

    // Set in one that was busy: the run's own check tried it, once that run had ended.
    dispatchProjectSession.mockClear()
    const busy = await setSlot2(true)
    busy.endHolder()
    for (let i = 0; i < 2; i++) expect((await busy.tick()).slotGate).toMatchObject({ stuck: true, connect: { why: expect.stringContaining('herdr is down') } })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  })

  // TICK-2129: the gate still holds the connect that failed for slot 1 when slot 2 is chosen on another path.
  const failedInSlot1 = (vars: Project['vars']): Partial<Project> => ({
    vars,
    auto: { ...newAutoLoop('t'), enabled: true, slotGate: { connect: { agent: 'worktree-proj-7', at: 't', why: 'slot 1 is half merged' }, settled: '1', by: 'hand', stuck: true } },
  })
  const connectsOnceHolderEnds = async ({ tick, endHolder }: { tick: () => Promise<NonNullable<Project['auto']>>; endHolder: () => void }) => {
    const waiting = await tick()
    expect(waiting.paused!.detail).toContain("PROJ-8's run is on")
    expect(waiting.paused!.detail).not.toContain('half merged')
    expect(waiting.slotGate).toMatchObject({ settled: '2', by: 'hand', connect: null, spent: ['worktree-proj-7'] })
    expect(waiting.slotGate!.stuck).toBeFalsy()
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    endHolder()
    expect((await tick()).slotGate).toMatchObject({ settled: '2', connect: { sent: '2', why: '' } })
    await tick()
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  }

  it.each([true, false])('connects a waiting run given another slot through assignSlot, whatever its gate held for the old one (connect: %s)', async (connect) => {
    const { assignSlot } = await import('../server/utils/fleetSlots')
    const run = await waitingRun(true, failedInSlot1({ slot_environment: '1' }), (p) => assignSlot(p, { slotVar: 'slot_environment', value: '2', connect }))
    if (connect) expect(run.answer.connect).toEqual({ dispatched: false, why: expect.stringContaining("PROJ-7's run waits for that one to end, then connects by itself") })
    else expect(run.answer.connect).toBeNull()
    await connectsOnceHolderEnds(run)
  })

  it('keeps on the gate the session assignSlot started, so the run’s own check starts no second one', async () => {
    const { assignSlot } = await import('../server/utils/fleetSlots')
    const run = await waitingRun(false, failedInSlot1({ slot_environment: '1' }), (p) => assignSlot(p, { slotVar: 'slot_environment', value: '2', connect: true }))
    expect(run.answer.connect).toEqual({ dispatched: true, why: '' })
    expect((await run.tick()).slotGate).toMatchObject({ settled: '2', connect: { sent: '2', why: '' } })
    expect(dispatchProjectSession).toHaveBeenCalledOnce()
  })

  // Move on offers a slot only while the variable is unset: a run that found every slot taken, or one whose
  // variable the operator has just cleared, its gate as it was until the next check.
  const moveOn = async () => {
    vi.stubGlobal('newId', storeMod.newId)
    const { enterGraphNode } = await import('../server/utils/graphs')
    inGraphRun({})
    const store = storeMod.loadStore()
    store.graphs[0]!.run = null
    store.graphs[0]!.nodes[0]!.enteredAt = null
    storeMod.saveStore(store)
    const res = await enterGraphNode('G-1', 'a', { slot: '2' })
    expect(res.slot).toEqual({ slotVar: 'slot_environment', value: '2' })
    return res.flags.find((f) => f.message.includes('slot_environment is now 2'))!
  }

  it('connects a waiting run given another slot through Move on, whatever its gate held for the old one', async () => {
    const run = await waitingRun(true, failedInSlot1({}), moveOn)
    await connectsOnceHolderEnds(run)
    expect(run.answer).toMatchObject({ level: 'info', message: expect.stringContaining('then connects by itself.') })
    expect(run.answer.message).not.toContain('press Connect worktree')
  })

  it.each([['uncommitted changes', { dirty: 3 }], ['a reservation', { reserved: true }]])('connects a waiting run by itself once the slot it was given is cleared of %s, whichever path gave it', async (_what, inTheWay) => {
    const { assignSlot } = await import('../server/utils/fleetSlots')
    // One reserved can't be picked through assignSlot or Move on: it is reserved after the pick.
    const paths: Array<(p: Project) => Promise<unknown>> = [(p) => patch(p.key, { vars: { slot_environment: '2' } })]
    if ('dirty' in inTheWay) paths.push((p) => assignSlot(p, { slotVar: 'slot_environment', value: '2', connect: true }), moveOn)
    for (const set of paths) {
      dispatchProjectSession.mockClear()
      const run = await waitingRun(false, {}, async (p) => {
        Object.assign(fleet.environments[0]!, inTheWay)
        return set(p)
      })
      expect(JSON.stringify(run.answer)).toContain("sort that out and PROJ-7's run connects by itself")
      expect((await run.tick()).slotGate).toMatchObject({ settled: '2', connect: null, stuck: true })
      expect(dispatchProjectSession).not.toHaveBeenCalled()
      Object.assign(fleet.environments[0]!, { dirty: 0, reserved: false })
      expect((await run.tick()).slotGate).toMatchObject({ settled: '2', connect: { sent: '2', why: '' } })
      expect(dispatchProjectSession).toHaveBeenCalledOnce()
    }
  })

  // TICK-2057: a run's own slot wait starts a connection that asks nothing; every other one asks in its pane.
  const theHandOff = async (set: (p: Project) => Promise<unknown>, tick = false) => {
    const { resolveConnectPrompt } = await import('../app/utils/prompts')
    vi.stubGlobal('connectWorktreePrompt', (_s: Store, p: Project, settled: string) => resolveConnectPrompt(p, {}, undefined, settled))
    const run = await waitingRun(false, tick ? { vars: { slot_environment: '2' } } : {}, set)
    if (tick) await run.tick()
    return dispatchProjectSession.mock.calls[0]?.[2] as string
  }
  const asksNothing = (text: string) => {
    expect(text).toContain("PROJ-7's run started this connection")
    expect(text).toContain('wherever the guide or the text above says to stop, to ask me or only to say so, this holds instead')
    expect(text).toContain('Decide, record, do not ask')
    expect(text).toContain('file a HITL ticket in PROJ-7 with the question and your recommendation')
    expect(text).toContain('/api/projects/PROJ-7/worktree with JSON {"blocked": "<one sentence: what stops it>", "slot": "2"} and stop')
    expect(text).not.toContain('ask me in this pane')
    expect(text).not.toContain('\n')
  }
  const byHand: Array<[string, (p: Project) => Promise<unknown>]> = [
    ['the cut', (p) => cut.connectAfterCut(storeMod.loadStore(), { ...p, vars: { slot_environment: '2' } }, true)],
    ['a change of the variables', (p) => patch(p.key, { vars: { slot_environment: '2' } })],
    ['Move on', () => moveOn()],
    ['the plan’s readying step', async (p) => (await import('../server/utils/fleetSlots')).assignSlot(p, { slotVar: 'slot_environment', value: '2', connect: true })],
  ]

  it.each(byHand)('asks in its pane when %s starts it', async (_by, set) => {
    const text = await theHandOff(set)
    expect(text).toContain('ask me in this pane with the AskUserQuestion tool')
    expect(text).not.toContain('Decide, record, do not ask')
  })

  it('asks in its pane when Connect worktree starts it, a run waiting or not', async () => {
    const live = await import('../server/utils/connectLive')
    const reads = await import('../server/utils/slotReads')
    for (const [k, v] of Object.entries({ settledConnect: cut.settledConnect, repoSlotVar: reads.repoSlotVar, connectOnce: live.connectOnce, connectSentAgain: vi.fn() })) vi.stubGlobal(k, v)
    const handler = (await import('../server/api/projects/[id]/herdr-worktree.post')).default as unknown as (event: unknown) => Promise<unknown>
    await waitingRun(false, { vars: { slot_environment: '2' } }, () => handler({ id: 'PROJ-7', body: { prompt: 'connect it' } }))
    const text = dispatchProjectSession.mock.calls[0]![2]
    expect(text).toContain('ask me in this pane with the AskUserQuestion tool')
    expect(text).not.toContain('Decide, record, do not ask')
  })

  it('decides, records and asks nothing when a run’s slot wait starts it; one already out, which something else started, still asks', async () => {
    asksNothing(await theHandOff(async () => {}, true))
    dispatchProjectSession.mockClear()
    agents = new Map([['worktree-proj-7', 'working']])
    await theHandOff(async () => {}, true)
    expect(dispatchProjectSession).not.toHaveBeenCalled()
    expect(submitPrompt.mock.calls[0]![1]).toContain('ask me in this pane with the AskUserQuestion tool')
    expect(submitPrompt.mock.calls[0]![1]).not.toContain('Decide, record, do not ask')
  })

  it('asks nothing for a run even when jTicket cannot read the slot any more', async () => {
    const p = seed({ vars: { slot_environment: '2' } })
    expect((await cut.settledConnect(storeMod.loadStore(), p)).text).toBe('')
    asksNothing((await cut.settledConnect(storeMod.loadStore(), p, 'hand', true)).text)
  })

  it('moves it for a build the run has given its slot and not started yet too, so it starts in the new one', async () => {
    const p = seed({ vars: { slot_environment: '1' } })
    const run = inGraphRun({})
    await patch(p.key, { vars: { slot_environment: '3' } })
    expect(run()).toMatchObject({ slots: { primary: '3' }, nodes: { a: { slot: { value: '3' } } } })
  })

  it('stores a slot sent by its name or environment id as its value, like every other path', async () => {
    vi.stubGlobal('resolveRepoDir', (r: string) => r)
    fleet = { source: 'contract', environments: [{ id: 'slot-3', name: 'slot 3', kind: 'slot', exists: true, dir: '/r/slot-3', branch: 'master', project: null, ticket: null, flags: [], children: [] }] }
    for (const name of ['slot-3', 'slot 3']) {
      const p = seed({ vars: { region: 'eu' } })
      expect((await patch(p.key, { vars: { slot_environment: name } })).vars).toEqual({ region: 'eu', slot_environment: '3' })
    }
  })

  it('answers the plain project, dispatching nothing, when no slot variable changed', async () => {
    const p = seed({ vars: { slot_environment: '2' } })
    const res = await patch(p.key, { title: 'Renamed', vars: { region: 'eu' } })
    expect(res.connect).toBeUndefined()
    expect(res.title).toBe('Renamed')
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })
})
