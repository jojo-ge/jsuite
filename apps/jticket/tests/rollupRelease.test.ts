// The roll-up PR of a build in a graph with contracts (server/utils/rollupPr.ts,
// releases.ts): the branch it goes into, draft or not, and the refusal to ship
// a build that still holds a contract's stub.
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newGraphRun } from '../app/utils/graphRun'
import type { Graph } from '../app/utils/graphs'
import type { Project, Store, Ticket } from '../server/utils/store'

let store: Store
let calls: string[][]
let open: Array<{ number: number; url: string; body: string; baseRefName: string; isDraft: boolean }>
let refuseDrafts: boolean
let stubs: string[]
const project = (key: string, integrationBase: string) => ({ id: key, key, title: `Build ${key}`, mode: 'standard', repo: '/tmp/shop', integrationBranch: `proj/${key}`, integrationBase, auto: null }) as unknown as Project
const of = (key: string) => store.projects.find((p) => p.key === key)!

// main ← X ← K (contract) ← A, B → V, where V's branch is cut from K's.
beforeEach(() => {
  calls = []
  open = []
  stubs = []
  refuseDrafts = false
  store = {
    projects: [project('X', ''), project('K', 'proj/X'), project('A', 'proj/K'), project('B', 'proj/K'), project('V', 'proj/K')],
    tickets: [{ id: 't', key: 'TICK-1', title: 'Approve it', status: 'done', type: 'task', labels: ['hitl', 'contract:approval'], projectId: 'K', blockedBy: [] } as unknown as Ticket],
    prs: [], repos: [],
    graphs: [{
      id: 'g', key: 'G-1', title: 'G', description: '', repo: '/tmp/shop', run: newGraphRun('t', 'loop'), createdAt: '', updatedAt: '',
      nodes: ['X', 'K', 'A', 'B', 'V'].map((id) => ({ id, mode: 'standard', projectId: id, title: id, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null })),
      edges: [['X', 'K', 'verify'], ['K', 'A'], ['K', 'B'], ['A', 'V'], ['B', 'V']].map(([from, to, reason]) => ({ from, to, reason: reason ?? 'depends', why: '' })),
    } as unknown as Graph],
  } as unknown as Store
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('now', () => 't')
  vi.stubGlobal('loadStore', () => store)
  vi.stubGlobal('findByRef', (list: any[], ref: string) => list.find((x) => x.id === ref))
  vi.stubGlobal('integrationTip', async () => 'sha')
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('localBranchExists', async () => true)
  vi.stubGlobal('remoteBranchExists', async () => true)
  vi.stubGlobal('forgetRepoGithub', () => {})
  vi.stubGlobal('repoContext', async () => ({ defaultBranch: 'main' }))
  vi.stubGlobal('upstreamProjectOf', () => null)
  vi.stubGlobal('run', async (_cmd: string, args: string[]) => {
    calls.push(args)
    if (args[1] === 'list') return JSON.stringify(open)
    if (args[1] === 'create' && refuseDrafts && args.includes('--draft')) throw createError({ statusCode: 500, statusMessage: 'pull request create failed: Draft pull requests are not supported in this repository.' })
    return 'https://gh/7\n'
  })
  vi.doMock('../server/utils/integrationSync', () => ({ countRange: async () => 3, filesMatching: async () => stubs }))
})
afterEach(() => {
  vi.doUnmock('../server/utils/integrationSync')
  vi.unstubAllGlobals()
})
const openPr = async (key: string) => (await import('../server/utils/rollupPr')).openRollupPr(store, of(key))
const ship = async (key: string) => (await import('../server/utils/rollupPr')).shipRun(key, 'complete')
const created = () => calls.filter((c) => c[1] === 'create').at(-1)!
const arg = (name: string) => created()[created().indexOf(name) + 1]

describe('where the pull request goes', () => {
  it('goes past the contract a release carries, and into the contract for a lane', async () => {
    await openPr('V')
    expect(arg('--base')).toBe('proj/X')
    await openPr('A')
    expect(arg('--base')).toBe('proj/K')
    expect([created().includes('--draft'), arg('--body')]).toEqual([true, expect.stringContaining('Goes out with V Build V')])
  })
  it('of a late fix on a lane merged in already goes into the convergence', async () => {
    store.graphs[0]!.run!.nodes.V = { converged: { A: 't' } } as never
    await openPr('A')
    expect(arg('--base')).toBe('proj/V')
  })
  it('points one opened into the contract past it, and leaves one aimed elsewhere by hand', async () => {
    open = [{ number: 7, url: 'u', body: '', baseRefName: 'proj/K', isDraft: true }]
    await openPr('V')
    expect(calls).toContainEqual(['pr', 'edit', '7', '--base', 'proj/X'])
    calls = []
    open[0]!.baseRefName = 'release'
    await openPr('V')
    expect(calls.filter((c) => c.includes('--base'))).toEqual([])
  })
  it('is an ordinary one while the graph has never been run', async () => {
    store.graphs[0]!.run = null
    await openPr('V')
    expect([arg('--base'), created().includes('--draft'), arg('--body')]).toEqual(['proj/K', false, expect.not.stringContaining('Do not merge')])
  })
})

describe('a release held for a check', () => {
  it('opens as a draft that says why, and as a plain one where the repo has no drafts', async () => {
    await openPr('V')
    expect([created().includes('--draft'), arg('--body')]).toEqual([true, expect.stringContaining('X is verified on production')])
    refuseDrafts = true
    await openPr('V')
    expect([created().includes('--draft'), arg('--body')]).toEqual([false, expect.stringContaining('Do not merge yet')])
  })
  it('is ready once the check is done', async () => {
    store.graphs[0]!.run!.checked.K = 't'
    await openPr('V')
    expect(created().includes('--draft')).toBe(false)
  })
})

describe("a contract's stubs", () => {
  it('stop the convergence from shipping, naming the files — and neither the contract nor a lane', async () => {
    stubs = ['src/pay.ts']
    // Green tips: what the stub check comes after.
    for (const p of store.projects) p.auto = { tipGate: { tip: 'sha', status: 'green', scope: 'full', summary: '', failed: [], owed: false, at: 't', sweepOut: '', sweepOutTip: '', sweepOutLevel: '' } } as never
    expect(await ship('V')).toMatchObject({ ok: false, refused: true, why: expect.stringContaining("a contract's stub is still in src/pay.ts") })
    expect(calls).toEqual([])
    expect([await ship('K'), await ship('A')]).toMatchObject([{ ok: true }, { ok: true }])
  })
})
