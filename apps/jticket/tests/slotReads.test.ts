import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FleetEnvView } from '../app/utils/fleet'

// readSlots is the one read of a codebase's slots (TICK-2110): what it answers
// for a fleet with the main checkout in it, and that no other server file
// applies the slot rules to a fleet of its own. The rules themselves are
// tests/planReady.test.ts; the callers tests/assignSlot, moveOnSlot,
// slotConnect, slotGate and graphSlots.

const REPO = '/tmp/shop-slot-reads'
const env = (id: string, over: Partial<FleetEnvView> = {}): FleetEnvView =>
  ({ id, name: id, kind: id.split('-')[0], exists: true, dir: `/r/${id}`, branch: 'master', project: null, ticket: null, flags: [], children: [], ...over }) as FleetEnvView

let fleet: () => Promise<unknown>
let storeMod: typeof import('../server/utils/store')
let reads: typeof import('../server/utils/slotReads')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', () => fleet())
  reads = await import('../server/utils/slotReads')
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  const store = storeMod.loadStore()
  store.projects = []
  store.repos = [{
    path: REPO, slug: '', defaultBranch: 'master', lastUsedAt: '', prompts: {}, worktreeLinks: [], fleet: null, verificationRules: [],
    worktreeGuide: { body: '## Project variables\n\n`slot_environment`\n', root: '', sources: [], verified: true, author: '', updatedAt: '' },
  } as never]
  storeMod.saveStore(store)
})

describe('readSlots', () => {
  it('leaves the main checkout out, and holds a slot on an unlanded branch nobody owns', async () => {
    fleet = async () => ({ source: 'contract', environments: [env('main'), env('slot-1', { branch: 'metrics' })] })
    const choice = (await reads.readSlots(REPO)).choose(storeMod.loadStore())!
    expect(choice.slots).toMatchObject([{ value: '1', state: 'held', block: 'branch' }])
    expect(choice.proposed).toBeNull()
  })

  it('says why when none of the environments is a slot, keeping what it read', async () => {
    fleet = async () => ({ source: 'contract', environments: [env('main', { kind: '', dir: REPO })] })
    const read = await reads.readSlots(REPO)
    expect(read.choose(storeMod.loadStore())).toBeNull()
    expect(read.why).toBe('the fleet holds only the main checkout, which is never a slot')
    expect(read.environments).toHaveLength(1)
  })

  it('waits on the fleet no longer than asked', async () => {
    fleet = () => new Promise(() => {})
    expect(await reads.readSlots(REPO, undefined, 5)).toMatchObject({ why: "the fleet didn't answer in time", environments: [] })
  })
})

describe('one slot read', () => {
  it('is the only server file that calls slotCandidates or slotValuesFor', () => {
    const root = join(import.meta.dirname, '../server')
    const callers = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && /\b(slotCandidates|slotValuesFor)\(/.test(readFileSync(join(root, f), 'utf8')))
    expect(callers).toEqual([join('utils', 'slotReads.ts')])
  })
})
