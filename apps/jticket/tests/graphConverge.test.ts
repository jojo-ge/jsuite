// A contract, its lanes and their convergence through a graph's own tick over
// the real store (server/utils/graphRun.ts): the approval, the bases a graph
// drawn anew corrects, a lane's conflict handed to one session, the pull
// requests told what holds them, and the ceiling all runs share. git and gh
// stand in; the merge itself is tests/converge.test.ts.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAutoLoop } from '../app/utils/autoLoop'
import { newGraphRun } from '../app/utils/graphRun'
import type { Graph, GraphNode } from '../app/utils/graphs'
import { mergeLane } from '../server/utils/converge'
import type { Project, Ticket } from '../server/utils/store'

const world = vi.hoisted(() => ({ agents: new Map<string, string>(), merged: [] as string[], conflict: new Set<string>(), sent: [] as string[], closed: [] as string[], synced: [] as string[] }))
vi.mock('../server/utils/autoLoop', async (actual) => ({ ...(await actual<object>()), advanceAutoLoop: vi.fn(), autoModeBlocker: () => '', herdrAgents: async () => world.agents }))
vi.mock('../server/utils/integrationBase', async (actual) => ({
  ...(await actual<object>()),
  syncIntegrationBranch: vi.fn(async (id: string) => { world.synced.push(`${id} ← ${proj(id).integrationBase}`); return { ok: true, from: 'up', outcome: { ok: true, before: 'a', after: 'a' } } }),
}))
vi.mock('../server/utils/converge', async (actual) => ({
  ...(await actual<object>()),
  mergeLane: vi.fn(async () => ({ ok: true, before: 'a', after: 'b' })),
  convergeLane: vi.fn(async (_into: Project, lane: Project) => {
    if (world.conflict.has(lane.key)) return { ok: false, reason: 'conflict', files: ['shared.ts'] }
    world.merged.push(lane.key)
    return { ok: true, pr: `https://gh/${lane.key}` }
  }),
}))
vi.mock('../server/utils/herdrDispatch', async (actual) => ({
  ...(await actual<object>()),
  dispatchProjectSession: vi.fn(async (_p: Project, _job: string, prompt: string) => { world.sent.push(prompt); world.agents.set('settles', 'working'); return { agent: 'settles', paneId: 'pane-1' } }),
}))
vi.mock('../server/utils/graphQuestions', () => ({ sendGraphQuestions: vi.fn(), closeQuestionsPane: vi.fn(async (pane: string) => { world.closed.push(pane) }) }))
const told = vi.fn()
vi.mock('../server/utils/notify', async (actual) => ({ ...(await actual<object>()), notifyNow: (n: unknown[]) => n.length && told(n) }))

const REPO = mkdtempSync(join(tmpdir(), 'shop-converge-'))
let storeMod: typeof import('../server/utils/store')
let graphRun: typeof import('../server/utils/graphRun')
/** The open pull requests by head branch, as gh has them. */
let prs: Record<string, { number: number; body: string; isDraft: boolean }>
let gh: string[]

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('forgetRepoGithub', () => {})
  vi.stubGlobal('getFleet', async () => ({ source: 'introspected', environments: [] }))
  vi.stubGlobal('run', async (_cmd: string, args: string[]) => {
    gh.push(args.slice(0, 3).join(' '))
    const pr = Object.values(prs).find((p) => String(p.number) === args[2])
    if (args[1] === 'list') return JSON.stringify([prs[args[args.indexOf('--head') + 1]!]].filter(Boolean))
    if (args[1] === 'edit') pr!.body = args[args.indexOf('--body') + 1]!
    if (args[1] === 'ready') pr!.isDraft = args.includes('--undo')
    return ''
  })
  graphRun = await import('../server/utils/graphRun')
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  told.mockClear()
  Object.assign(world, { agents: new Map(), merged: [], conflict: new Set(), sent: [], closed: [], synced: [] })
  gh = []
  prs = Object.fromEntries(['K', 'A', 'B', 'V'].map((k, i) => [`proj/${k}`, { number: i + 1, body: 'Mine.', isDraft: false }]))
})

/** K, then A and B side by side, then V. B was cut from A's branch once; `verify` cuts K from what came before. */
function seed() {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const keys = ['K', 'A', 'B', 'V']
  const base: Record<string, string> = { K: '', A: 'proj/K', B: 'proj/A', V: 'proj/K' }
  store.projects = keys.map((key) => ({ id: key, key, title: `Build ${key}`, description: '', mode: 'standard', repo: REPO, integrationBranch: `proj/${key}`, integrationBase: base[key], share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts }) as unknown as Project)
  const ticket = (key: string, projectId: string, labels: string[]) => ({ id: key, key, title: `Do ${key}`, projectId, status: 'todo', type: 'task', labels, blockedBy: [], createdAt: ts, updatedAt: ts }) as unknown as Ticket
  store.tickets = [...keys.map((k, i) => ticket(`TICK-${i + 1}`, k, ['afk'])), ticket('TICK-8', 'K', ['hitl', 'contract:approval']), ticket('TICK-9', 'B', ['hitl', 'release:check'])]
  store.repos = []
  store.graphs = [{
    id: 'g', key: 'G-1', title: 'Shop', description: '', repo: REPO,
    nodes: keys.map((id): GraphNode => ({ id, mode: 'standard', projectId: id, title: id, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null })),
    edges: [['K', 'A'], ['K', 'B'], ['A', 'V'], ['B', 'V']].map(([from, to]) => ({ from: from!, to: to!, reason: 'depends' as const, why: '' })), run: null, createdAt: ts, updatedAt: ts,
  } as Graph]
  storeMod.saveStore(store)
}
const proj = (id: string) => storeMod.loadStore().projects.find((p) => p.id === id)!
const run = () => storeMod.loadStore().graphs[0]!.run!
const tick = async (n = 8) => { await new Promise((r) => setTimeout(r, 20)); for (let i = 0; i < n; i++) await graphRun.advanceGraphRun('g') }
const view = (id: string) => graphRun.graphRunView(storeMod.loadStore(), storeMod.loadStore().graphs[0]!).nodes.find((n) => n.nodeId === id)!
const edit = (fn: (s: ReturnType<typeof storeMod.loadStore>) => void) => { const s = storeMod.loadStore(); fn(s); storeMod.saveStore(s) }
const finish = (key: string) => edit((s) => { s.tickets.find((t) => t.key === key)!.status = 'done' })
async function ship(id: string) {
  edit((s) => {
    const p = s.projects.find((x) => x.id === id)!
    p.auto = { ...newAutoLoop(storeMod.now()), enabled: false, shipped: { at: storeMod.now(), ok: true, branch: '', base: '', url: `https://gh/${id}`, created: true, why: '' } as never }
    for (const t of s.tickets) if (t.projectId === id && t.labels.includes('afk')) t.status = 'done'
  })
  await tick()
}
const start = async () => { graphRun.postGraphRun('G-1', { planner: 'loop' }); await tick() }
const lanesShipped = async () => { seed(); await start(); await ship('K'); finish('TICK-8'); await tick(); await ship('A'); await ship('B') }

describe('a contract, its lanes and their convergence', () => {
  it('starts no lane before the contract is approved, then all of them, each on the contract', async () => {
    seed()
    await start()
    await ship('K')
    expect([view('A').approve, view('A').state, proj('A').auto]).toEqual([{ projectKey: 'K', tickets: ['TICK-8'] }, 'waiting', null])
    expect(told.mock.calls.flat(2).map((n) => n.title)).toEqual(["Approve K's contract"])
    finish('TICK-8')
    await tick()
    expect([proj('A').auto?.enabled, proj('B').auto?.enabled, proj('V').auto]).toEqual([true, true, null])
    // B followed A when the graph was one line.
    expect(proj('B').integrationBase).toBe('proj/K')
    expect(world.synced).toContain('B ← proj/K')
  })
  it('merges the lanes in and starts the convergence', async () => {
    await lanesShipped()
    expect(world.merged).toEqual(['A', 'B'])
    expect(Object.keys(run().nodes.V!.converged)).toEqual(['A', 'B'])
    expect(proj('V').auto?.enabled).toBe(true)
  })
  it('hands a conflict to one session, waits while it works, and merges once it has settled it', async () => {
    seed()
    world.conflict.add('B')
    await start()
    await ship('K'); finish('TICK-8'); await tick(); await ship('A'); await ship('B')
    expect(world.sent).toHaveLength(1)
    expect(world.sent[0]).toMatch(/K is the contract both sides were built against/)
    expect(view('V')).toMatchObject({ state: 'starting', needsYou: false })
    world.conflict.clear()
    world.agents.set('settles', 'idle')
    await tick()
    expect([world.merged, world.closed, proj('V').auto?.enabled]).toEqual([['A', 'B'], ['pane-1'], true])
  })
  it('holds the convergence when that session is gone and the conflict is not; Retry sends another', async () => {
    world.conflict.add('B')
    seed()
    await start()
    await ship('K'); finish('TICK-8'); await tick(); await ship('A'); await ship('B')
    world.agents.delete('settles')
    await tick()
    expect(view('V')).toMatchObject({ state: 'held', needsYou: true, action: 'retry', why: expect.stringContaining('B still conflicts') })
    graphRun.postGraphRun('G-1', { retry: 'V' })
    await tick()
    expect(world.sent).toHaveLength(2)
  })
})

describe('a build cut from elsewhere', () => {
  it("has only its code merged in: its pull request is left alone, and a conflict holds the build", async () => {
    seed()
    // B is cut from the default branch and named by no lane; V stacks on A.
    edit((s) => {
      const g = s.graphs[0]!
      g.edges = g.edges.filter((e) => e.to !== 'B')
      g.nodes.find((n) => n.id === 'V')!.stackOn = 'A'
      for (const p of s.projects) if (p.id === 'B') p.integrationBase = ''; else if (p.id === 'V') p.integrationBase = 'proj/A'
    })
    vi.mocked(mergeLane).mockResolvedValueOnce({ ok: false, reason: 'conflict', conflictFiles: ['shared.ts'] } as never)
    await start()
    await ship('B'); await ship('K'); finish('TICK-8'); await tick(); await ship('A')
    expect(view('V')).toMatchObject({ state: 'held', action: 'retry', why: expect.stringContaining('conflicts in shared.ts') })
    graphRun.postGraphRun('G-1', { retry: 'V' })
    await tick()
    expect([world.merged, world.sent, proj('V').auto?.enabled]).toEqual([[], [], true])
    expect(Object.keys(run().nodes.V!.converged)).toEqual(['B'])
  })
})

describe('the ceiling all runs share', () => {
  it('is eight tickets in work, over every run that is on', async () => {
    seed()
    const { runSessionsFree } = await import('../server/utils/autoLoop')
    const going = (n: number, enabled = true) => ({ ...newAutoLoop('t'), enabled, dispatched: Object.fromEntries(Array.from({ length: n }, (_, i) => [`T-${i}`, 't'])) })
    edit((s) => {
      s.tickets.push(...Array.from({ length: 5 }, (_, i) => ({ ...s.tickets[0]!, id: `T-${i}`, key: `T-${i}`, status: i === 4 ? 'done' : 'todo' }) as Ticket))
      s.projects[0]!.auto = going(5)
      s.projects[1]!.auto = going(3)
      s.projects[2]!.auto = going(4, false)
    })
    expect(runSessionsFree(storeMod.loadStore())).toBe(1)
  })
})

describe('the pull requests', () => {
  it('are told what they go out in or what holds them, and told again after the run has ended', async () => {
    await lanesShipped()
    expect(prs['proj/A']).toMatchObject({ isDraft: true, body: expect.stringContaining('Goes out with V Build V') })
    await ship('V')
    expect(run().ended?.reason).toBe('complete')
    expect(prs['proj/V']).toMatchObject({ isDraft: true, body: expect.stringMatching(/Do not merge yet[\s\S]*TICK-9 Do TICK-9/) })
    // Nothing changed: the tick leaves them, and the graph, alone.
    expect(graphRun.graphsToAdvance(storeMod.loadStore())).toEqual([])
    finish('TICK-9')
    expect(graphRun.graphsToAdvance(storeMod.loadStore())).toEqual(['g'])
    expect(graphRun.graphsRunning(storeMod.loadStore())).toEqual([])
    await tick()
    expect(prs['proj/V']).toMatchObject({ isDraft: false, body: 'Mine.' })
  })
  it('lists the one release, with what it carries', async () => {
    await lanesShipped()
    expect(graphRun.graphRunView(storeMod.loadStore(), storeMod.loadStore().graphs[0]!).releases).toMatchObject([{ name: 'V', carries: ['K', 'A', 'B'], after: '', holds: [{ kind: 'ticket', ticket: 'TICK-9' }] }])
  })
  it('of a graph that ended before releases were kept are left alone', async () => {
    seed()
    edit((s) => {
      for (const p of s.projects) p.auto = { ...newAutoLoop('t'), enabled: false, shipped: { at: 't', ok: true } as never }
      s.graphs[0]!.run = { ...newGraphRun('t', 'loop'), enabled: false, ended: { reason: 'complete', at: 't' } }
    })
    expect(graphRun.graphsToAdvance(storeMod.loadStore())).toEqual([])
  })
})
