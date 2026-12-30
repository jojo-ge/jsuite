// A graph's run and the tickets a build ships with open (TICK-2055): it goes on
// past a HITL one, and stops for one that AFK work of a later build is blocked
// by — the rule a build's own run goes by (hitlHoldsRun). Every case is the
// graph's own tick over the real store, in a codebase with no slots; no build's
// own run is ever advanced. The operator answers none of the questions asked
// before the start (tests/graphQuestions.test.ts), so every HITL ticket stays one.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAutoLoop } from '../app/utils/autoLoop'
import type { CutReason, Graph, GraphNode } from '../app/utils/graphs'
import type { Project, Ticket } from '../server/utils/store'

vi.mock('../server/utils/autoLoop', async (actual) => ({ ...(await actual<object>()), advanceAutoLoop: vi.fn(), autoModeBlocker: () => '', herdrAgents: async () => new Map([['asks', 'blocked']]) }))
vi.mock('../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), syncIntegrationBranch: vi.fn(async () => ({ ok: true, from: 'up', outcome: { ok: true, before: 'a', after: 'a' } })) }))
vi.mock('../server/utils/graphQuestions', () => ({ sendGraphQuestions: vi.fn(async () => ({ agent: 'asks', paneId: 'p', sessionId: 's' })), closeQuestionsPane: vi.fn() }))
const told = vi.fn()
vi.mock('../server/utils/notify', async (actual) => ({ ...(await actual<object>()), notifyNow: (n: unknown[]) => n.length && told(n) }))

const REPO = mkdtempSync(join(tmpdir(), 'shop-graph-hitl-'))
let storeMod: typeof import('../server/utils/store')
let graphRun: typeof import('../server/utils/graphRun')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', async () => ({ source: 'introspected', environments: [] }))
  graphRun = await import('../server/utils/graphRun')
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => told.mockClear())

interface TicketSeed { hitl?: boolean; labels?: string[]; blockedBy?: string[]; status?: string }
/** A build and its tickets by key: AFK and open unless said. */
type Build = [key: string, tickets: Record<string, TicketSeed>]

/** The builds in one line after a plan, each stacked on the one before; `cuts` = the reason a build is cut from it; `edges` = another shape. */
function seed(builds: Build[], opts: { cuts?: Record<string, CutReason>; edges?: [string, string][] } = {}) {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const members: Array<[string, string, Record<string, TicketSeed>]> = [['PROJ-plan', 'plan', {}], ...builds.map(([k, t]): [string, string, Record<string, TicketSeed>] => [k, 'standard', t])]
  const edges = opts.edges ?? members.slice(1).map(([key], i): [string, string] => [members[i]![0], key])
  store.projects = members.map(([key, mode]) => ({
    id: `id-${key}`, key, title: key, description: '', mode, repo: REPO, integrationBranch: `proj/${key}`, integrationBase: '',
    share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts,
  }) as unknown as Project)
  store.tickets = members.flatMap(([project, , tickets]) => Object.entries(tickets).map(([key, t]) => ({
    id: `id-${key}`, key, title: key, projectId: `id-${project}`, status: t.status ?? 'todo', type: 'task',
    labels: [t.hitl ? 'hitl' : 'afk', ...(t.labels ?? [])], blockedBy: (t.blockedBy ?? []).map((k) => `id-${k}`), createdAt: ts, updatedAt: ts,
  }) as unknown as Ticket))
  store.repos = []
  store.graphs = [{
    id: 'g', key: 'G-10', title: 'jStub', description: '', repo: REPO,
    nodes: members.map(([key, mode]): GraphNode => ({ id: key, mode, projectId: `id-${key}`, title: key, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null })),
    edges: edges.map(([from, to]) => ({ from, to, reason: opts.cuts?.[to] ?? '', why: '' })), run: null, createdAt: ts, updatedAt: ts,
  } as Graph]
  storeMod.saveStore(store)
}
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await graphRun.advanceGraphRun('g') }
const start = async () => {
  graphRun.postGraphRun('G-10', { planner: 'loop' })
  await tick()
  const { open, tickets } = graphRun.graphQuestionsView('G-10')
  if (open) graphRun.postGraphQuestions('G-10', { skipped: tickets.map((t) => t.key) })
  await tick()
}
// The press starts a tick of its own: let it end, or those below find it still going.
const goOn = async (key: string) => { graphRun.postGraphRun('G-10', { continue: key }); await new Promise((r) => setTimeout(r, 20)); await tick() }
/** A build's run ended: pushed (or not), its tickets finished but the ones named. */
async function ship(key: string, leaving: string[] = [], ok = true) {
  const store = storeMod.loadStore()
  const p = store.projects.find((x) => x.key === key)!
  p.auto = { ...newAutoLoop(storeMod.now()), enabled: false, shipped: { at: storeMod.now(), ok, branch: p.integrationBranch, base: 'master', url: '', created: true, why: ok ? '' : 'the tip is red' } as never }
  for (const t of store.tickets) if (t.projectId === p.id && !leaving.includes(t.key)) t.status = 'done'
  storeMod.saveStore(store)
  await tick()
}
const view = () => graphRun.graphRunView(storeMod.loadStore(), storeMod.loadStore().graphs[0]!)
const build = (key: string) => view().nodes.find((n) => n.projectKey === key)!
const isOn = (key: string) => !!storeMod.loadStore().projects.find((p) => p.key === key)!.auto?.enabled

describe('the three waits of graph G-10: a walkthrough left open, and the graph goes on', () => {
  const G10: Build[] = [
    ['PROJ-158', { 'TICK-1671': {}, 'TICK-1672': { hitl: true, blockedBy: ['TICK-1671'] } }],
    ['PROJ-159', { 'TICK-1676': {}, 'TICK-1677': { hitl: true, blockedBy: ['TICK-1676'] } }],
    ['PROJ-160', { 'TICK-1681': {}, 'TICK-1682': { hitl: true, blockedBy: ['TICK-1681'] } }],
    ['PROJ-161', { 'TICK-1687': {}, 'TICK-1688': { hitl: true, blockedBy: ['TICK-1687'] } }],
  ]
  it.each([
    ['PROJ-158', 'TICK-1672', 'PROJ-159'],
    ['PROJ-159', 'TICK-1677', 'PROJ-160'],
    ['PROJ-160', 'TICK-1682', 'PROJ-161'],
  ])('%s ships with %s open: %s starts, with no stop', async (key, walkthrough, next) => {
    seed(G10)
    await start()
    for (const [k, tickets] of G10) {
      const hitl = Object.keys(tickets).filter((t) => tickets[t]!.hitl)
      if (k === key) { await ship(k, hitl); break }
      await ship(k)
    }
    expect(build(key)).toMatchObject({ state: 'shipped', why: `pushed · still open: ${walkthrough}` })
    expect(build(next)).toMatchObject({ state: 'running', stops: [], needsYou: false })
    expect(isOn(next)).toBe(true)
    expect(told.mock.calls.flat(2).map((n) => n.title)).toEqual([`${key} shipped with a ticket open`])
  })
  it('goes from the first build to the last with every walkthrough open', async () => {
    seed(G10)
    await start()
    for (const [k, tickets] of G10) await ship(k, Object.keys(tickets).filter((t) => tickets[t]!.hitl))
    expect(storeMod.loadStore().graphs[0]!.run!.ended?.reason).toBe('complete')
  })
})

describe('a HITL ticket that later work is blocked by', () => {
  it('stops the graph after its build, naming it and the ticket it blocks, and Continue passes it', async () => {
    seed([['PROJ-A', { 'TICK-1': {}, 'TICK-2': { hitl: true } }], ['PROJ-B', { 'TICK-3': {}, 'TICK-4': { blockedBy: ['TICK-2'] } }]])
    await start()
    await ship('PROJ-A', ['TICK-2'])
    expect(build('PROJ-B')).toMatchObject({
      state: 'stopped', needsYou: true, action: 'continue',
      stops: [{ kind: 'hitl', detail: 'TICK-4 of PROJ-B is blocked by TICK-2 of PROJ-A, a HITL ticket still open' }],
    })
    expect(isOn('PROJ-B')).toBe(false)
    await goOn('PROJ-B')
    expect(isOn('PROJ-B')).toBe(true)
  })
  it('goes on by itself once the ticket is finished', async () => {
    seed([['PROJ-A', { 'TICK-1': { hitl: true } }], ['PROJ-B', { 'TICK-2': { blockedBy: ['TICK-1'] } }]])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(isOn('PROJ-B')).toBe(false)
    await ship('PROJ-A')
    expect(isOn('PROJ-B')).toBe(true)
  })
  it('counts work further down and through a chain: it stops right after the holder, then once more before the build that needs the answer', async () => {
    seed([
      ['PROJ-A', { 'TICK-1': { hitl: true } }],
      ['PROJ-B', { 'TICK-2': {} }],
      ['PROJ-C', { 'TICK-3': { hitl: true, blockedBy: ['TICK-1'] }, 'TICK-4': { blockedBy: ['TICK-3'] } }],
    ])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(build('PROJ-B').stops.map((s) => s.detail)).toEqual(['TICK-4 of PROJ-C is blocked by TICK-1 of PROJ-A, a HITL ticket still open'])
    await goOn('PROJ-B')
    expect(isOn('PROJ-B')).toBe(true)
    await ship('PROJ-B')
    expect(build('PROJ-C')).toMatchObject({ state: 'stopped', stops: [{ kind: 'hitl' }] })
    await goOn('PROJ-C')
    expect(isOn('PROJ-C')).toBe(true)
  })
  it('holds only the side of a fork whose work it blocks', async () => {
    seed([['PROJ-A', { 'TICK-1': { hitl: true } }], ['PROJ-B', { 'TICK-2': {} }], ['PROJ-C', { 'TICK-3': { blockedBy: ['TICK-1'] } }]], { edges: [['PROJ-A', 'PROJ-B'], ['PROJ-A', 'PROJ-C']] })
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect([isOn('PROJ-B'), build('PROJ-C').state]).toEqual([true, 'stopped'])
    // The notice names what goes on, and claims nothing about the side that doesn't.
    expect(told.mock.calls.flat(2).map((n) => n.body)).toContain('TICK-1 — G-10 carries on with PROJ-B.')
  })
  it('is not held by a later HITL ticket behind it: that one holds no run either', async () => {
    seed([['PROJ-A', { 'TICK-1': { hitl: true } }], ['PROJ-B', { 'TICK-2': {}, 'TICK-3': { hitl: true, blockedBy: ['TICK-1'] } }]])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(isOn('PROJ-B')).toBe(true)
  })
})

describe('the stops that stay', () => {
  const two = (a: Record<string, TicketSeed>): Build[] => [['PROJ-A', a], ['PROJ-B', { 'TICK-9': {} }]]
  it('stops for an AFK ticket left open, whether or not anything is blocked by it', async () => {
    seed(two({ 'TICK-1': {}, 'TICK-2': {}, 'TICK-3': { hitl: true } }))
    await start()
    await ship('PROJ-A', ['TICK-2', 'TICK-3'])
    expect(build('PROJ-B')).toMatchObject({ state: 'stopped', action: 'continue', stops: [{ kind: 'upstream-open', detail: 'TICK-2 of PROJ-A is still open — AFK work the build before left' }] })
    await goOn('PROJ-B')
    expect(isOn('PROJ-B')).toBe(true)
    expect(told.mock.calls.flat(2).map((n) => n.body).at(-1)).toBe('TICK-2, TICK-3 — G-10 carries on with PROJ-B.')
  })
  it('stops before a build blocked by an AFK ticket left open further up', async () => {
    seed([['PROJ-A', { 'TICK-1': {} }], ['PROJ-B', { 'TICK-2': {} }], ['PROJ-C', { 'TICK-3': { blockedBy: ['TICK-1'] } }]])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    await goOn('PROJ-B')
    await ship('PROJ-B')
    expect(build('PROJ-C')).toMatchObject({ state: 'stopped', stops: [{ kind: 'upstream-open', detail: 'TICK-3 of PROJ-C is blocked by TICK-1 of PROJ-A, an AFK ticket still open' }] })
  })
  it.each(['verify', 'risk'] as const)('a %s cut is none of them: it holds the release until checked, and no build', async (reason) => {
    seed(two({ 'TICK-1': { hitl: true } }), { cuts: { 'PROJ-B': reason } })
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(isOn('PROJ-B')).toBe(true)
    const held = () => view().releases.map((r) => [r.name, r.holds.map((h) => h.kind)])
    expect(held()).toEqual([['PROJ-A', []], ['PROJ-B', [reason]]])
    graphRun.postGraphRun('G-10', { checked: 'PROJ-B' })
    expect(held()).toEqual([['PROJ-A', []], ['PROJ-B', []]])
    expect(() => graphRun.postGraphRun('G-10', { checked: 'PROJ-A' })).toThrow(/nothing before PROJ-A is to be checked/)
  })
  it('stops after a build that was not pushed', async () => {
    seed(two({ 'TICK-1': { hitl: true } }))
    await start()
    await ship('PROJ-A', ['TICK-1'], false)
    expect(build('PROJ-B')).toMatchObject({ state: 'stopped', stops: [{ kind: 'upstream-unshipped' }] })
  })
})

describe('no label changes the result', () => {
  const LABELS = [['review:advisory'], ['paused'], ['review:question', 'clock-time']]
  it.each(LABELS)('a HITL ticket labelled %s', async (...labels) => {
    for (const blocks of [false, true]) {
      seed([['PROJ-A', { 'TICK-1': { hitl: true, labels } }], ['PROJ-B', { 'TICK-2': { blockedBy: blocks ? ['TICK-1'] : [] } }]])
      await start()
      await ship('PROJ-A', ['TICK-1'])
      expect(isOn('PROJ-B')).toBe(!blocks)
    }
  })
  it.each(LABELS)('an AFK ticket labelled %s, left open or blocked', async (...labels) => {
    seed([['PROJ-A', { 'TICK-1': { labels } }], ['PROJ-B', { 'TICK-2': {} }]])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(build('PROJ-B').state).toBe('stopped')
    seed([['PROJ-A', { 'TICK-1': { hitl: true } }], ['PROJ-B', { 'TICK-2': { labels, blockedBy: ['TICK-1'] } }]])
    await start()
    await ship('PROJ-A', ['TICK-1'])
    expect(build('PROJ-B').state).toBe('stopped')
  })
})

describe('the stops named before the run starts', () => {
  it('names an AFK ticket only once it stands: its build has shipped with it open', async () => {
    seed([['PROJ-A', { 'TICK-1': {} }], ['PROJ-B', { 'TICK-2': {} }]])
    expect(view().plannedStops).toEqual([])
    await ship('PROJ-A', ['TICK-1'])
    expect(view().plannedStops).toEqual([{ nodeId: 'PROJ-B', name: 'PROJ-B', reason: 'upstream-open', why: 'TICK-1 of PROJ-A is still open — AFK work the build before left' }])
  })
  it('names a HITL ticket that holds later work — not one that holds nothing, nor a cut', () => {
    seed([
      ['PROJ-A', { 'TICK-1': {}, 'TICK-2': { hitl: true }, 'TICK-3': { hitl: true } }],
      ['PROJ-B', { 'TICK-4': { blockedBy: ['TICK-2'] } }],
      ['PROJ-C', { 'TICK-5': {} }],
    ], { cuts: { 'PROJ-C': 'verify' } })
    expect(view().plannedStops).toEqual([
      { nodeId: 'PROJ-B', name: 'PROJ-B', reason: 'hitl', why: 'TICK-4 of PROJ-B is blocked by TICK-2 of PROJ-A, a HITL ticket still open' },
    ])
  })
})
