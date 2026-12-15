import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import type { ReadyBuild } from '../app/utils/planReady'
import type { Project } from '../server/utils/store'

// Plan readying's slot step reads each build's own codebase (TICK-872): a
// plan in codebase X that readies a build in codebase Y offers and sets Y's
// slots — Y's fleet, Y's projects as holders, the variable Y's guide names —
// never X's. Over the real store in the per-worker throwaway data root; the
// fleet (per codebase) and the connect session are stubbed.

const connectChosenSlot = vi.fn()
vi.mock('../server/utils/cutConnect', () => ({ connectChosenSlot: (...a: unknown[]) => connectChosenSlot(...a) }))

let fleets: Record<string, { source: string; environments: FleetEnvView[] }>
let storeMod: typeof import('../server/utils/store')
let ready: typeof import('../server/utils/planReady')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', async (r: string) => fleets[r] ?? { source: 'introspected', environments: [] })
  ready = await import('../server/utils/planReady')
})

const env = (id: string, over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id, name: id.replace('-', ' '), kind: id.startsWith('slot') ? 'slot' : 'main', exists: true, dir: `/r/${id}`, branch: '', project: null, ticket: null, children: [], ...over }) as FleetEnvView

const guide = (slotVar: string) => ({ body: `# Worktrees\n\n## Project variables\n\n- \`${slotVar}\` — the slot this project's environment is.\n` })

function project(key: string, repo: string, over: Partial<Project> = {}): Project {
  const ts = storeMod.now()
  return { id: storeMod.newId('proj'), key, title: key, description: '', mode: 'standard', repo, integrationBranch: `proj/${key}`, integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: ts, updatedAt: ts, ...over } as Project
}

const row = (p: Project): ReadyBuild => ({ nodeId: `n-${p.key}`, projectId: p.id, key: p.key, title: p.key, upstream: '', startsNow: true, branch: p.integrationBranch, base: '', cut: 'cut', cutWhy: '', slot: null, connect: null })

/**
 * Plan PROJ-1 in /x readying PROJ-2 (in /x) and PROJ-3 (in /y — its own repo,
 * or with `yOnNode` only its graph node's); PROJ-9 in /x holds X's slot 1,
 * PROJ-8 in /y holds Y's env 1.
 */
function seed(yGuide: string | null = 'env_slot', opts: { yOnNode?: boolean } = {}) {
  const store = storeMod.loadStore()
  store.tickets = []
  store.repos = [
    { path: '/x', slug: '', defaultBranch: 'master', lastUsedAt: '', prompts: {}, worktreeGuide: guide('slot_environment') },
    { path: '/y', slug: '', defaultBranch: 'main', lastUsedAt: '', prompts: {}, worktreeGuide: yGuide ? guide(yGuide) : null },
  ] as any
  const plan = project('PROJ-1', '/x', { mode: 'plan' })
  const sameX = project('PROJ-2', '/x')
  const inY = project('PROJ-3', opts.yOnNode ? '' : '/y')
  store.projects = [plan, sameX, inY, project('PROJ-9', '/x', { vars: { slot_environment: '1' } }), project('PROJ-8', '/y', { vars: { env_slot: '1' } })]
  const node = (id: string, p: Project, repo?: string) => ({ id, mode: p.mode, projectId: p.id, title: p.key, note: '', enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null, ...(repo ? { repo } : {}) })
  store.graphs = [{ id: 'g', key: 'G-1', title: 'g', description: '', repo: '/x', nodes: [node('n-PROJ-1', plan), node('n-PROJ-2', sameX), node('n-PROJ-3', inY, '/y')], edges: [], run: null, createdAt: 'T', updatedAt: 'T' }] as any
  plan.ticketPlanReady = { startedAt: 'T', finishedAt: null, session: null, cuttingSince: null, sessionWhy: '', builds: [row(sameX), row(inY)], adrs: [], sources: [], amended: [], summary: '' }
  storeMod.saveStore(store)
  return { plan, sameX, inY }
}
const fresh = (id: string) => storeMod.loadStore().projects.find((p) => p.id === id)!

beforeEach(() => {
  fleets = {
    '/x': { source: 'contract', environments: [env('slot-1'), env('slot-2', { exists: false })] },
    '/y': { source: 'contract', environments: [env('box-1', { kind: 'box' }), env('box-7', { kind: 'box', exists: false })] },
  }
  connectChosenSlot.mockReset().mockResolvedValue({ dispatched: true, why: '', agent: 'worktree' })
})

describe('plan readying offers a build its own codebase\'s slots (TICK-872)', () => {
  it('reads a build in another codebase from that codebase\'s fleet, holders and slot variable', async () => {
    const { plan } = seed()
    const view = await ready.planReadyOf(storeMod.loadStore(), plan, { slotVar: 'slot_environment', slots: ['1', '2'] })
    expect(view.slots!.builds['PROJ-2']).toMatchObject({ slotVar: 'slot_environment', proposed: { value: '2' } })
    expect(view.slots!.builds['PROJ-2']!.slots.find((s) => s.value === '1')).toMatchObject({ state: 'held', heldBy: ['PROJ-9'] })
    const y = view.slots!.builds['PROJ-3']!
    expect(y.slotVar).toBe('env_slot')
    expect(y.slots.map((s) => s.value).sort()).toEqual(['1', '7'])
    expect(y.proposed?.value).toBe('7')
    expect(y.slots.find((s) => s.value === '1')).toMatchObject({ state: 'held', heldBy: ['PROJ-8'] })
    expect(view.slots!.skipped).toEqual({})
  })

  it('reads a build\'s codebase off its graph node, as readyingBuilds does — not the plan\'s when its project names none', async () => {
    const { plan } = seed('env_slot', { yOnNode: true })
    const view = await ready.planReadyOf(storeMod.loadStore(), plan, { slotVar: 'slot_environment' })
    expect(view.slots!.builds['PROJ-3']).toMatchObject({ slotVar: 'env_slot', proposed: { value: '7' } })
  })

  it('still offers a build in another codebase its slots when the plan\'s own guide names no slot variable (?slotVar= empty)', async () => {
    const { plan } = seed()
    const view = await ready.planReadyOf(storeMod.loadStore(), plan, { slotVar: '' })
    expect(view.slots!.skipped['PROJ-2']).toContain("plan's codebase's worktree guide names no slot variable")
    expect(view.slots!.builds['PROJ-3']).toMatchObject({ slotVar: 'env_slot', proposed: { value: '7' } })
    expect(view.slots!.why).toBe('')
    expect((await ready.planReadyOf(storeMod.loadStore(), plan, {})).slots).toBeNull()
  })

  it('skips, with why, a build whose own codebase names no slot variable', async () => {
    const { plan } = seed(null)
    const view = await ready.planReadyOf(storeMod.loadStore(), plan, { slotVar: 'slot_environment' })
    expect(view.slots!.builds['PROJ-3']).toBeUndefined()
    expect(view.slots!.skipped['PROJ-3']).toContain('/y has no worktree guide naming a slot variable')
    expect(view.slots!.why).toBe('')
  })

  it('sets a build\'s slot against its own codebase\'s fleet, in its own variable', async () => {
    const { plan, inY } = seed()
    // X's slot 2 is no slot of Y's.
    await expect(ready.setReadySlot(plan.key, { project: inY.key, slotVar: 'slot_environment', value: '2' })).rejects.toMatchObject({ statusCode: 400 })
    const res = await ready.setReadySlot(plan.key, { project: inY.key, slotVar: 'slot_environment', value: '7' })
    expect(res.slot.value).toBe('7')
    expect(fresh(inY.id).vars).toEqual({ env_slot: '7' })
    expect(connectChosenSlot).toHaveBeenCalledTimes(1)
  })

  it('refuses to set a slot for a build whose own codebase names no slot variable', async () => {
    const { plan, inY } = seed(null)
    await expect(ready.setReadySlot(plan.key, { project: inY.key, slotVar: 'slot_environment', value: '1' })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('no worktree guide naming a slot variable') })
    expect(fresh(inY.id).vars).toEqual({})
  })
})
