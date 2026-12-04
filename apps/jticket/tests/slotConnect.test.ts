import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, Store } from '../server/utils/store'

// Choosing a slot dispatches the connect session (TICK-1307): the Variables
// editor's PATCH, through connectOnSlotChange, and connectAfterCut no longer
// skipping a project with variables whose branch is checked out elsewhere.
// Over the real store in the per-worker throwaway data root; git's worktree
// list and the herdr dispatch are stubbed. Move on is tests/moveOnSlot.test.ts,
// the readying step's assignSlot tests/assignSlot.test.ts.

const REPO = '/tmp/shop-slot-connect'
const GUIDE = '# shop\n\n## 8. Project variables\n\n| `slot_environment` | `1` or `2` |\n'

const dispatchProjectSession = vi.fn()
let linked = false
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
  vi.stubGlobal('connectWorktreePrompt', (_s: Store, p: Project) => `connect ${p.key}`)
  vi.stubGlobal('CONNECT_MODEL', 'claude-sonnet-5-5')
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
  linked = false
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

describe('connectOnSlotChange — the Variables editor', () => {
  it('dispatches when the guide’s slot variable is set or changed', async () => {
    const p = seed({ vars: { slot_environment: '2' } })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, {})).toMatchObject({ dispatched: true })
    expect(await cut.connectOnSlotChange(storeMod.loadStore(), p, { slot_environment: '1' })).toMatchObject({ dispatched: true })
    expect(dispatchProjectSession).toHaveBeenCalledTimes(2)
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

  it('answers the plain project, dispatching nothing, when no slot variable changed', async () => {
    const p = seed({ vars: { slot_environment: '2' } })
    const res = await patch(p.key, { title: 'Renamed', vars: { region: 'eu' } })
    expect(res.connect).toBeUndefined()
    expect(res.title).toBe('Renamed')
    expect(dispatchProjectSession).not.toHaveBeenCalled()
  })
})
