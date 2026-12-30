import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'
import type { SlotChoice } from '../app/utils/fleetSlots'
import type { Project, Store } from '../server/utils/store'

// Setting a project's slot with no plan around it (TICK-1271): assignSlot
// reads the fleet, checks the value names a slot, stores it as the guide
// reads it, merges the variable and connects — over the real store in the
// per-worker throwaway data root. The fleet and the connect session are
// stubbed; the slot rules themselves are tests/planReady.test.ts.

const connectChosenSlot = vi.fn()
vi.mock('../server/utils/cutConnect', () => ({ connectChosenSlot: (...a: unknown[]) => connectChosenSlot(...a) }))

let fleet: { source: string; environments: FleetEnvView[]; error?: string }
let storeMod: typeof import('../server/utils/store')
let slots: typeof import('../server/utils/fleetSlots')
let lease: typeof import('../server/utils/graphLease')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', async () => fleet)
  slots = await import('../server/utils/fleetSlots')
  lease = await import('../server/utils/graphLease')
})

const env = (id: string, over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id, name: id.replace('-', ' '), kind: id.startsWith('slot') ? 'slot' : 'main', exists: true, dir: `/r/${id}`, branch: '', project: null, ticket: null, children: [], ...over }) as FleetEnvView

function seed(over: Partial<Project> = {}): Project {
  const store = storeMod.loadStore()
  store.projects = []
  store.tickets = []
  const ts = storeMod.now()
  const p = {
    id: storeMod.newId('proj'),
    key: 'PROJ-7',
    title: 'Build',
    description: '',
    mode: 'standard',
    repo: '/tmp/shop',
    integrationBranch: 'proj/PROJ-7-build',
    integrationBase: '',
    share: null,
    prompts: {},
    vars: { region: 'eu' },
    createdAt: ts,
    updatedAt: ts,
    ...over,
  } as Project
  store.projects.push(p)
  storeMod.saveStore(store)
  return p
}
const setGuide = (body: string | null) => {
  const store = storeMod.loadStore()
  store.repos = [{
    path: '/tmp/shop', slug: '', defaultBranch: 'master', lastUsedAt: storeMod.now(), prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [],
    worktreeGuide: body === null ? null : { body, root: '', sources: [], verified: true, author: '', updatedAt: storeMod.now() },
  } as never]
  storeMod.saveStore(store)
}
const fresh = (id: string) => (storeMod.loadStore() as Store).projects.find((p) => p.id === id)!

beforeEach(() => {
  setGuide('# shop\n\n## Project variables\n\n| `slot_environment` | `1` or `2` |\n')
  fleet = { source: 'contract', environments: [env('main'), env('slot-1', { exists: false }), env('slot-2')] }
  connectChosenSlot.mockReset().mockResolvedValue({ dispatched: true, why: '', agent: 'worktree-PROJ-7' })
})

describe('assignSlot — a slot set on any project, no readying record', () => {
  it("stores the slot as the guide reads it, keeps the project's other variables, and connects", async () => {
    const p = seed()
    const res = await slots.assignSlot(p, { slotVar: 'slot_environment', value: 'slot-1', connect: true })
    expect(res).toEqual({ slot: { slotVar: 'slot_environment', value: '1' }, connect: { dispatched: true, why: '' } })
    expect(fresh(p.id).vars).toEqual({ region: 'eu', slot_environment: '1' })
    expect(connectChosenSlot).toHaveBeenCalledOnce()
    expect(connectChosenSlot.mock.calls[0]![1]).toMatchObject({ id: p.id, vars: { slot_environment: '1' } })
  })

  it('sets a held slot too, connects nothing when not asked, and says why with no integration branch', async () => {
    const p = seed()
    expect(await slots.assignSlot(p, { slotVar: 'slot_environment', value: '2', connect: false })).toEqual({ slot: { slotVar: 'slot_environment', value: '2' }, connect: null })
    const q = seed({ integrationBranch: '' })
    const res = await slots.assignSlot(q, { slotVar: 'slot_environment', value: 'slot 2', connect: true })
    expect(res.connect).toEqual({ dispatched: false, why: 'PROJ-7 has no integration branch to connect' })
    expect(connectChosenSlot).not.toHaveBeenCalled()
  })

  it('refuses a missing or bad variable, an empty or unknown value, a codebase with no fleet record and a gone project — setting nothing', async () => {
    const p = seed()
    await expect(slots.assignSlot(p, { slotVar: ' ', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('slotVar') })
    await expect(slots.assignSlot(p, { slotVar: 'not a name', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 400 })
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: '', connect: true })).rejects.toMatchObject({ statusCode: 400 })
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: '9', connect: true })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('no slot 9') })
    fleet = { source: 'introspected', environments: [] }
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: 'the codebase has no fleet record, so jTicket knows none of its slots' })
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: '1', connect: true, noFleetHint: 'pick none' })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/ — pick none$/) })
    fleet = { source: 'contract', environments: [env('slot-1')] }
    await expect(slots.assignSlot({ id: 'gone', key: 'PROJ-8', repo: '/tmp/shop' }, { slotVar: 'slot_environment', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: 'PROJ-8 is gone' })
    expect(fresh(p.id).vars).toEqual({ region: 'eu' })
    expect(connectChosenSlot).not.toHaveBeenCalled()
  })
})

describe('assignSlot — only a slot readSlots offers', () => {
  it('refuses the main checkout, however it is named, and says which slots there are — setting nothing', async () => {
    const p = seed()
    for (const value of ['main', 'Main checkout']) {
      fleet = { source: 'contract', environments: [env('main', { name: 'Main checkout', branch: 'master' }), env('slot-1')] }
      await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value, connect: true })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('its slots are 1') })
    }
    fleet = { source: 'contract', environments: [env('main', { kind: '', dir: '/tmp/shop' })] }
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: 'main', connect: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: 'the fleet holds only the main checkout, which is never a slot' })
    expect(fresh(p.id).vars).toEqual({ region: 'eu' })
    expect(connectChosenSlot).not.toHaveBeenCalled()
  })

  it('refuses a variable the worktree guide does not read the slot from, and any in a codebase whose guide names none', async () => {
    const p = seed()
    await expect(slots.assignSlot(p, { slotVar: 'region', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 400, statusMessage: 'the worktree guide reads the slot from slot_environment, not region' })
    setGuide(null)
    await expect(slots.assignSlot(p, { slotVar: 'slot_environment', value: '1', connect: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('names no slot variable') })
    expect(fresh(p.id).vars).toEqual({ region: 'eu' })
  })
})

// The one rule both setters share (TICK-1293): assignSlot above, and Move on
// into a build (tests/moveOnSlot.test.ts), which flags its problem instead.
describe('setSlotVar — a named slot into a project\'s variables', () => {
  const choice = (): SlotChoice => ({
    slotVar: 'slot_environment',
    slots: [
      { value: '1', env: 'slot-1', name: 'slot 1', state: 'free', why: '', heldBy: [], block: '', dirty: 0, holder: '' },
      { value: '2', env: 'slot-2', name: 'slot 2', state: 'idle', why: '', heldBy: [], block: '', dirty: 0, holder: '' },
    ],
    proposed: null,
  })

  it('stores the value the guide reads, however it was named, and keeps the other variables', () => {
    const p = { ...seed(), updatedAt: 'then' }
    expect(lease.setSlotVar(storeMod.loadStore(), p, choice(), 'slot 2', { by: 'hand' })).toEqual({ slot: { slotVar: 'slot_environment', value: '2' }, problem: '' })
    expect(p.vars).toEqual({ region: 'eu', slot_environment: '2' })
    expect(p.updatedAt).not.toBe('then')
  })

  // TICK-2109: a second writer of the variable is how the run's slot check and its graph's run came to say something else.
  it('is reached by every path: nothing else on the server assigns a project its variables', () => {
    const dir = fileURLToPath(new URL('../server', import.meta.url))
    const writers = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && /\.vars(\[[^\]]+\])?!? = /.test(readFileSync(join(dir, f), 'utf8')))
    expect(writers).toEqual([join('utils', 'graphLease.ts')])
  })

  it('answers a value that names no slot, or a variable the project cannot hold, with a problem — changing nothing', () => {
    const p = { ...seed(), updatedAt: 'then' }
    const unknown = lease.setSlotVar(storeMod.loadStore(), p, choice(), '9', { by: 'hand' })
    expect(unknown).toEqual({ slot: null, problem: expect.stringContaining('no slot 9') })
    const badVar = lease.setSlotVar(storeMod.loadStore(), p, { ...choice(), slotVar: 'repo' }, '1', { by: 'hand' })
    expect(badVar.slot).toBeNull()
    expect(badVar.problem).not.toBe('')
    expect(p).toMatchObject({ vars: { region: 'eu' }, updatedAt: 'then' })
  })
})
