// The questions a graph's run asks before its first build starts (TICK-2056):
// which tickets (questionTickets, which decides if a session is due and is
// what it reads), what the tick does in each state of the session, what its
// report must hold, and the answered ticket at the end of a plan that left it
// out. The rules are pure; the rest is the graph's own tick over the real
// store, with herdr and the builds' own runs faked.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAutoLoop, sweepOutGate } from '../app/utils/autoLoop'
import { coerceGraphRunQuestions, newGraphRunQuestions, questionsStep, questionsText, readQuestionsReport } from '../app/utils/graphQuestions'
import { coerceGraphRun, newGraphRun } from '../app/utils/graphRun'
import type { Graph, GraphNode } from '../app/utils/graphs'
import { PROMPT_KIND_META, resolveGraphQuestionsPrompt } from '../app/utils/prompts'
import { coerceRunPlan, planProblems, withTicketsAtEnd, type PlanTicket, type RunPlan } from '../app/utils/runPlan'
import type { Project, Ticket } from '../server/utils/store'

const herdr = { agents: new Map<string, string>(), sent: 0, closed: [] as string[], fail: '', during: null as null | (() => void) }
vi.mock('../server/utils/graphQuestions', () => ({
  sendGraphQuestions: vi.fn(async () => {
    if (herdr.fail) throw new Error(herdr.fail)
    const agent = `asks-${++herdr.sent}`
    herdr.agents.set(agent, 'working')
    herdr.during?.()
    return { agent, paneId: `pane-${herdr.sent}`, sessionId: `s-${herdr.sent}` }
  }),
  closeQuestionsPane: vi.fn(async (pane: string) => { herdr.closed.push(pane) }),
}))
vi.mock('../server/utils/autoLoop', async (actual) => ({ ...(await actual<object>()), advanceAutoLoop: vi.fn(), autoModeBlocker: () => '', herdrAgents: async () => herdr.agents }))
vi.mock('../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), syncIntegrationBranch: vi.fn(async () => ({ ok: true, from: 'up', outcome: { ok: true, before: 'a', after: 'a' } })) }))
const dispatched = vi.fn(async (..._: unknown[]) => ({ agent: 'graph-questions-G-10', paneId: 'p', sessionId: 's', workspace: 'w' }))
vi.mock('../server/utils/herdrDispatch', async (actual) => ({ ...(await actual<object>()), dispatchCodebaseSession: (...a: unknown[]) => dispatched(...a) }))
const closedTabs = vi.fn(async (..._: unknown[]) => {})
vi.mock('../server/utils/monitorSessions', async (actual) => ({ ...(await actual<object>()), closeCodebaseTabs: (...a: unknown[]) => closedTabs(...a) }))
let wokeAt = 0
vi.mock('../server/utils/keepAwake', async (actual) => ({ ...(await actual<object>()), lastWake: () => wokeAt }))
const told = vi.fn()
vi.mock('../server/utils/notify', async (actual) => ({ ...(await actual<object>()), notifyNow: (n: unknown[]) => n.length && told(n) }))

const REPO = mkdtempSync(join(tmpdir(), 'shop-graph-asks-'))
let storeMod: typeof import('../server/utils/store')
let graphRun: typeof import('../server/utils/graphRun')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('findKnownRepo', storeMod.findKnownRepo)
  vi.stubGlobal('resolveRepoDir', (r: string) => r)
  vi.stubGlobal('getFleet', async () => ({ source: 'introspected', environments: [] }))
  graphRun = await import('../server/utils/graphRun')
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  told.mockClear()
  Object.assign(herdr, { agents: new Map(), sent: 0, closed: [], fail: '', during: null })
})

type TicketSeed = { labels?: string[]; title?: string; blockedBy?: string[]; status?: string }
type Build = [string, Record<string, TicketSeed>, Partial<Project>?]

/** The builds in one line, each stacked on the one before, or by `edges`. */
function seed(builds: Build[], edges?: [string, string][]) {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  store.projects = builds.map(([key, , over]) => ({
    id: `id-${key}`, key, title: key, description: '', mode: 'standard', repo: REPO, integrationBranch: `proj/${key}`, integrationBase: '',
    share: null, prompts: {}, vars: {}, auto: null, createdAt: ts, updatedAt: ts, ...over,
  }) as unknown as Project)
  store.tickets = builds.flatMap(([project, tickets]) => Object.entries(tickets).map(([key, t]) => ({
    id: `id-${key}`, key, title: t.title ?? key, projectId: `id-${project}`, status: t.status ?? 'todo', type: 'task', comments: [],
    labels: t.labels ?? ['afk'], blockedBy: (t.blockedBy ?? []).map((k) => `id-${k}`), createdAt: ts, updatedAt: ts,
  }) as unknown as Ticket))
  store.repos = []
  store.graphs = [{
    id: 'g', key: 'G-10', title: 'jStub', description: '', repo: REPO,
    nodes: builds.map(([key]): GraphNode => ({ id: key, mode: 'standard', projectId: `id-${key}`, title: key, note: '', enteredAt: 't', enteredNote: '', enteredBriefing: null, stackOn: null })),
    edges: (edges ?? builds.slice(1).map(([key], i): [string, string] => [builds[i]![0], key])).map(([from, to]) => ({ from, to, reason: '', why: '' })), run: null, createdAt: ts, updatedAt: ts,
  } as Graph]
  storeMod.saveStore(store)
}
const HITL = ['hitl']
const shipped = (): Partial<Project> => ({ auto: { ...newAutoLoop('t'), enabled: false, shipped: { at: 't', ok: true, branch: 'b', base: 'master', url: '', created: true, why: '' } } as never })
/** Let the tick a POST set off end first: a second one beside it does nothing. */
const tick = async (n = 5) => { for (let i = 0; i < n; i++) { await new Promise((done) => setTimeout(done, 2)); await graphRun.advanceGraphRun('g') } }
const start = async (planner = 'loop') => { graphRun.postGraphRun('G-10', { planner }); await tick() }
const graph = () => storeMod.loadStore().graphs[0]!
const view = () => graphRun.graphRunView(storeMod.loadStore(), graph())
const build = (key: string) => view().nodes.find((n) => n.projectKey === key)!
const project = (key: string) => storeMod.loadStore().projects.find((p) => p.key === key)!
const isOn = (key: string) => !!project(key).auto?.enabled
const dueKeys = () => graphRun.graphQuestionsView('G-10').tickets.map((t) => t.key)
const notices = () => told.mock.calls.flat(2).map((n) => n.title)
/** What the session does with an answer: a comment, and the ticket is AFK. */
function answer(...keys: string[]) {
  const store = storeMod.loadStore()
  for (const t of store.tickets) if (keys.includes(t.key)) {
    t.labels = t.labels.map((l) => (l === 'hitl' ? 'afk' : l))
    t.comments.push({ id: `c-${t.key}`, author: 'claude', body: '**Answered before the run:**\n- Which? — That one', createdAt: storeMod.now() } as never)
  }
  storeMod.saveStore(store)
}
/** Its pane is closed, and it has been out for over a minute. */
async function goAway() {
  herdr.agents.clear()
  await tick()
  expect(view().questions.held).toBe(false)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
  await tick()
  clock.mockRestore()
}
const report = async (body: object) => { graphRun.postGraphQuestions('G-10', body); await tick() }

describe('which tickets the run asks about', () => {
  it('the open HITL tickets of every build it will still start, build by build', () => {
    seed([
      ['PROJ-A', { 'TICK-1': {}, 'TICK-2': { labels: HITL, title: 'Name the plan' }, 'TICK-3': { labels: HITL, status: 'done' } }],
      ['PROJ-B', { 'TICK-4': { title: 'Figure out: the price' } }],
    ])
    expect(graphRun.graphQuestionsView('G-10')).toEqual({
      graph: { key: 'G-10', title: 'jStub', repo: REPO },
      open: false,
      tickets: [{ key: 'TICK-2', title: 'Name the plan', project: 'PROJ-A' }, { key: 'TICK-4', title: 'Figure out: the price', project: 'PROJ-B' }],
    })
  })
  const open = { 'TICK-1': { labels: HITL } }
  const rest: Build = ['PROJ-B', { 'TICK-9': {} }]
  it.each<[string, Build[], [string, string][]?]>([
    ['a build that shipped', [['PROJ-A', open, shipped()], rest]],
    ['a build marked done', [['PROJ-A', open, { doneAt: 't' } as never], rest]],
    ['a build with its own run on', [['PROJ-A', open, { auto: { ...newAutoLoop('t'), enabled: true } as never }], rest]],
    ['only advisory notes', [['PROJ-A', { 'TICK-1': { labels: ['hitl', 'review:advisory'] } }], rest]],
    ['only a ticket paused by hand', [['PROJ-A', { 'TICK-1': { labels: ['hitl', 'paused'] }, 'TICK-2': {} }], rest]],
    ['only a contract to approve and a release check', [['PROJ-A', { 'TICK-1': { labels: ['hitl', 'contract:approval'] }, 'TICK-3': { labels: ['hitl', 'release:check'] }, 'TICK-2': {} }], rest]],
    ['only a reproduction', [['PROJ-A', { 'TICK-1': { labels: ['hitl', 'reproduce'] }, 'TICK-2': {} }], rest]],
    ['a build whose two upstreams share none, which the run never starts', [['PROJ-A', { 'TICK-2': {} }], rest, ['PROJ-C', open]], [['PROJ-A', 'PROJ-C'], ['PROJ-B', 'PROJ-C']]],
    ['no HITL ticket at all', [['PROJ-A', { 'TICK-2': {} }], rest]],
  ])('%s: none, and no session starts', async (_, builds, edges) => {
    seed(builds, edges)
    expect(dueKeys()).toEqual([])
    await start()
    expect(graph().run!.questions).toBeNull()
    expect([herdr.sent, view().questions.text]).toEqual([0, ''])
    // The first build to start goes on as it always did (behind one whose own run is on, that one is it).
    expect(builds.some(([key]) => isOn(key))).toBe(true)
  })
})

describe('the session before the first build', () => {
  const two: Build[] = [['PROJ-A', { 'TICK-1': {}, 'TICK-2': { labels: HITL } }], ['PROJ-B', { 'TICK-3': { labels: HITL } }]]

  it('due: one session, before anything is done for the first build', async () => {
    seed(two)
    await start()
    expect(herdr.sent).toBe(1)
    expect([isOn('PROJ-A'), graph().run!.nodes]).toEqual([false, {}])
    expect(graph().run!.log.map((e) => e.kind)).toEqual(['started', 'asking'])
    expect(view().questions).toEqual({
      tickets: [{ key: 'TICK-2', title: 'TICK-2', project: 'PROJ-A' }, { key: 'TICK-3', title: 'TICK-3', project: 'PROJ-B' }],
      text: expect.stringContaining('asking before the start'), held: false, agent: 'asks-1',
    })
    // Running counts it as waiting on the operator, and no notice of the graph's own is sent: the question raises its own.
    expect([build('PROJ-A'), build('PROJ-B')]).toMatchObject([{ state: 'waiting', needsYou: true, action: null }, { state: 'waiting', needsYou: false }])
    expect([view().summary.needsYou, notices()]).toEqual([1, []])
  })

  it('reported: the first build starts, and nothing is asked again', async () => {
    seed(two)
    await start()
    answer('TICK-2')
    await tick()
    expect(isOn('PROJ-A')).toBe(false)
    await report({ answered: ['TICK-2'], handsOn: ['TICK-3'], summary: 'one answered' })
    expect(isOn('PROJ-A')).toBe(true)
    expect(graph().run!.questions!.report).toMatchObject({ answered: ['TICK-2'], skipped: [], handsOn: ['TICK-3'], summary: 'one answered' })
    expect(graph().run!.log.find((e) => e.kind === 'questions-reported')!.detail).toBe('answered: TICK-2 · hands-on: TICK-3')
    expect(view().questions).toMatchObject({ tickets: [], text: '', agent: '' })
    expect(herdr.sent).toBe(1)
    expect(() => graphRun.postGraphQuestions('G-10', {})).toThrow(/asking nothing/)
  })

  it('gone with no report: held with Retry, told as any hold, and Retry sends another for what is left', async () => {
    seed(two)
    await start()
    answer('TICK-2')
    await goAway()
    expect(build('PROJ-A')).toMatchObject({ state: 'held', needsYou: true, action: 'retry', why: expect.stringContaining('never reported') })
    expect([build('PROJ-B').state, isOn('PROJ-A'), herdr.sent, view().questions.held]).toEqual(['waiting', false, 1, true])
    expect(notices()).toEqual(['G-10 is held on PROJ-A'])
    graphRun.postGraphRun('G-10', { retry: 'PROJ-A' })
    await tick()
    expect([herdr.sent, dueKeys()]).toEqual([2, ['TICK-3']])
    await report({ skipped: ['TICK-3'] })
    expect(isOn('PROJ-A')).toBe(true)
  })

  it('gone with every ticket answered: still held, and Retry goes on with nothing left to ask', async () => {
    seed([['PROJ-A', { 'TICK-2': { labels: HITL } }]])
    await start()
    answer('TICK-2')
    await goAway()
    expect(build('PROJ-A').state).toBe('held')
    graphRun.postGraphRun('G-10', { retry: 'PROJ-A' })
    await tick()
    expect([herdr.sent, isOn('PROJ-A')]).toEqual([1, true])
  })

  it('could not be sent: held with Retry', async () => {
    seed(two)
    herdr.fail = 'herdr is not running'
    await start()
    expect(build('PROJ-A')).toMatchObject({ state: 'held', action: 'retry', why: expect.stringContaining('herdr is not running') })
    expect(isOn('PROJ-A')).toBe(false)
  })

  it('Stop ends the wait and closes the pane, also when it is pressed while the session is being sent', async () => {
    seed(two)
    await start()
    graphRun.postGraphRun('G-10', { stop: true })
    await tick()
    expect([herdr.closed, graph().run!.questions, isOn('PROJ-A')]).toEqual([['pane-1'], null, false])
    expect(() => graphRun.postGraphQuestions('G-10', {})).toThrow(/run is off/)

    herdr.during = () => { herdr.during = null; graphRun.postGraphRun('G-10', { stop: true }) }
    await start()
    expect([herdr.closed, graph().run!.enabled, isOn('PROJ-A')]).toEqual([['pane-1', 'pane-2'], false, false])
  })

  it('a run whose builds were all marked done meanwhile ends, and its questions with it', async () => {
    seed(two)
    await start()
    const store = storeMod.loadStore()
    for (const p of store.projects) p.doneAt = 't'
    storeMod.saveStore(store)
    await tick()
    expect([graph().run!.enabled, graph().run!.questions, herdr.closed]).toEqual([false, null, ['pane-1']])
  })

  it('a run stored before runs asked goes on and asks nothing', () => {
    const { questions: _, asked: __, ...before } = newGraphRun('t', 'loop')
    expect(coerceGraphRun(before)).toMatchObject({ questions: null, asked: {} })
    const q = { session: { agent: 'a', paneId: 'p', sessionId: 's', since: 't' }, hold: { detail: 'd', at: 't' }, report: null }
    expect(coerceGraphRunQuestions(JSON.parse(JSON.stringify(q)))).toEqual(q)
  })
})

describe('questionsStep: the four states, and the two around them', () => {
  const q = newGraphRunQuestions()
  const session = { agent: 'a', paneId: 'p', sessionId: 's', since: '2026-12-30T10:00:00.000Z' }
  const minute = Date.parse(session.since) + 60_000
  const out = { ...q, session }
  const agents = new Set(['a'])
  it.each([
    ['not due: the run asks nothing', null, 2, agents, 'none'],
    ['due', q, 2, null, 'send'],
    ['nothing left before it is sent', q, 0, null, 'settle'],
    ['out', out, 2, agents, 'wait'],
    ['out, and herdr can\'t say', out, 2, null, 'wait'],
    ['gone', out, 2, new Set<string>(), 'gone'],
    ['held', { ...out, hold: { detail: 'x', at: 't' } }, 2, agents, 'held'],
    ['reported', { ...out, report: { at: 't', answered: [], skipped: [], handsOn: [], summary: '' } }, 2, new Set<string>(), 'none'],
  ] as const)('%s', (_, questions, due, known, step) => {
    expect(questionsStep(questions as never, due, known, minute)).toBe(step)
    if (step === 'none') expect(questionsText(questions as never)).toBe('')
  })
  it('not listed in its first minute is not gone', () => expect(questionsStep(out, 2, new Set<string>(), minute - 1)).toBe('wait'))
})

describe('the report', () => {
  const tickets: Record<string, { hitl: boolean; commented: boolean }> = { 'TICK-1': { hitl: false, commented: true }, 'TICK-2': { hitl: true, commented: false }, 'TICK-3': { hitl: false, commented: false } }
  const read = (body: object, due = ['TICK-2']) => readQuestionsReport(body, 't', ['TICK-1', 'TICK-2', 'TICK-3'], due, (key) => (tickets[key] ? { key, ...tickets[key]! } : null))
  it.each([
    ['an answered ticket that still reads HITL', { answered: ['TICK-2'] }, /TICK-2 still reads HITL/],
    ['an answered ticket with no comment', { answered: ['TICK-3'], skipped: ['TICK-2'] }, /TICK-3 has no comment/],
    ['a ticket still HITL and named nowhere', { answered: ['TICK-1'] }, /TICK-2 is still HITL and not in the report/],
    ['a ticket in two lists', { skipped: ['TICK-2'], handsOn: ['TICK-2'] }, /named twice/],
    ['a ticket the run does not ask about', { skipped: ['TICK-2', 'TICK-99'] }, /TICK-99 is not among/],
    ['a list that is none', { skipped: 'TICK-2' }, /skipped is a list/],
    ['a field it does not know', { left: ['TICK-2'] }, /unknown field left/],
  ])('refuses %s', (_, body, problem) => {
    expect(read(body)).toEqual({ report: null, problem: expect.stringMatching(problem) })
  })
  it('names the answered, the skipped and the hands-on tickets', () => {
    expect(read({ answered: ['TICK-1'], skipped: ['TICK-2'] }).report).toEqual({ at: 't', answered: ['TICK-1'], skipped: ['TICK-2'], handsOn: [], summary: '' })
  })
})

const steps = (...s: object[]): RunPlan => coerceRunPlan({ steps: s.map((x, i) => ({ id: `s${i + 1}`, ...x })) })!
const shape = (plan: RunPlan | null | undefined) => plan?.steps.map((s) => (s.kind === 'implement' ? s.tickets.join('+') : s.kind))

describe('an answered ticket at the end of a plan (withTicketsAtEnd)', () => {
  const t = (key: string, ...blockedBy: string[]): PlanTicket => ({ key, status: 'todo', blockedBy })
  /** Every ticket is an agent's but T-9. */
  const add = (plan: RunPlan, keys: string[], tickets: PlanTicket[]) => withTicketsAtEnd(plan, keys, tickets, new Set(tickets.map((x) => x.key).filter((k) => k !== 'T-9')), 'why')
  it('adds an implement step and a merge, and a merge before them only when the plan does not end with one', () => {
    const ends = steps({ kind: 'implement', tickets: ['T-1'] }, { kind: 'merge', verify: 'full', verifyWhy: 'a migration' })
    const before = JSON.stringify(ends)
    const next = add(ends, ['T-2'], [t('T-1'), t('T-2', 'T-1')])!
    expect(shape(next)).toEqual(['T-1', 'merge', 'T-2', 'merge'])
    expect(JSON.stringify({ steps: next.steps.slice(0, 2) })).toBe(before)
    expect(planProblems(next, [t('T-1'), t('T-2', 'T-1')])).toEqual([])
    expect(new Set(next.steps.map((s) => s.id)).size).toBe(4)
    expect(shape(add(steps({ kind: 'implement', tickets: ['T-1'] }), ['T-2'], []))).toEqual(['T-1', 'merge', 'T-2', 'merge'])
  })
  it('adds none that a step holds already', () => {
    const plan = steps({ kind: 'implement', tickets: ['T-1', 'T-2'] }, { kind: 'merge' })
    expect(add(plan, ['T-2'], [])).toBeNull()
    expect(shape(add(plan, ['T-2', 'T-3'], []))).toEqual(['T-1+T-2', 'merge', 'T-3', 'merge'])
  })
  it('puts an answered ticket that another one blocks in a step after it', () => {
    const tickets = [t('T-2', 'T-3'), t('T-3'), t('T-4')]
    const next = add(steps({ kind: 'merge' }), ['T-2', 'T-3', 'T-4'], tickets)!
    expect(shape(next)).toEqual(['merge', 'T-3+T-4', 'merge', 'T-2', 'merge'])
    expect(planProblems(next, tickets)).toEqual([])
  })
})

describe('the work that waited behind an answered ticket', () => {
  const t = (key: string, ...blockedBy: string[]): PlanTicket => ({ key, status: 'todo', blockedBy })
  const plan = steps({ kind: 'implement', tickets: ['T-1'] }, { kind: 'merge' })
  const free = new Set(['T-1', 'T-2', 'T-5', 'T-6', 'T-7'])
  it('goes in after it, however far behind, and stays out while it waits on something else too', () => {
    const tickets = [t('T-1'), t('T-2'), t('T-5', 'T-2', 'T-1'), t('T-6', 'T-5'), t('T-7', 'T-2', 'T-9'), t('T-9')]
    const next = withTicketsAtEnd(plan, ['T-2'], tickets, free, 'why')!
    expect(shape(next)).toEqual(['T-1', 'merge', 'T-2', 'merge', 'T-5', 'merge', 'T-6', 'merge'])
    expect(planProblems(next, tickets)).toEqual([])
  })
  it('goes in when a step holds the answered ticket already; work left out for another reason does not', () => {
    expect(shape(withTicketsAtEnd(plan, ['T-1'], [t('T-1'), t('T-5', 'T-1'), t('T-6')], free, 'why'))).toEqual(['T-1', 'merge', 'T-5', 'merge'])
  })
})

describe('a build that has a run plan already', () => {
  const plan = () => steps({ kind: 'implement', tickets: ['TICK-1'], dispatch: { mode: 'sessions', model: 'sonnet', effort: 'low', budget: 2, orchestrators: 1 } }, { kind: 'merge', verify: 'full', verifyWhy: 'mine' })
  const withPlan = (tickets: Record<string, TicketSeed>, runPlan = plan()) => seed([['PROJ-A', tickets, { runPlan } as never]])

  it('starts with the answered ticket at the end of its plan, the other steps as they were', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL }, 'TICK-3': { labels: HITL } })
    await start('runplan')
    expect(shape(project('PROJ-A').runPlan)).toEqual(['TICK-1', 'merge'])
    answer('TICK-2')
    await report({ answered: ['TICK-2'], skipped: ['TICK-3'] })
    const p = project('PROJ-A')
    expect(shape(p.runPlan)).toEqual(['TICK-1', 'merge', 'TICK-2', 'merge'])
    expect(p.runPlan!.steps.slice(0, 2)).toEqual(plan().steps)
    expect(planProblems(p.runPlan!, [{ key: 'TICK-1', status: 'todo', blockedBy: [] }, { key: 'TICK-2', status: 'todo', blockedBy: [] }])).toEqual([])
    expect([p.auto!.enabled, shape(p.auto!.plan)]).toEqual([true, ['TICK-1', 'merge', 'TICK-2', 'merge']])
    expect(graph().run!.log.find((e) => e.kind === 'plan-added')!.detail).toMatch(/^TICK-2, /)
  })

  it('takes in the work behind the answered ticket: the build would ship without it', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL }, 'TICK-3': { blockedBy: ['TICK-2'] } })
    await start('runplan')
    answer('TICK-2')
    await report({ answered: ['TICK-2'] })
    expect([isOn('PROJ-A'), shape(project('PROJ-A').runPlan)]).toEqual([true, ['TICK-1', 'merge', 'TICK-2', 'merge', 'TICK-3', 'merge']])
  })

  it('a ticket that turned up while the session was out is reported and added like the others', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL }, 'TICK-3': { labels: ['hitl', 'paused'] } })
    await start('runplan')
    expect(dueKeys()).toEqual(['TICK-2'])
    const store = storeMod.loadStore()
    store.tickets.find((t) => t.key === 'TICK-3')!.labels = HITL
    storeMod.saveStore(store)
    expect(dueKeys()).toEqual(['TICK-2', 'TICK-3'])
    answer('TICK-3')
    await report({ answered: ['TICK-3'], skipped: ['TICK-2'] })
    expect(shape(project('PROJ-A').runPlan)).toEqual(['TICK-1', 'merge', 'TICK-3', 'merge'])
  })

  it('leaves out one that was skipped and only relabelled since: nothing was answered on it', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL } })
    await start('runplan')
    const store = storeMod.loadStore()
    store.tickets.find((t) => t.key === 'TICK-2')!.labels = ['afk']
    storeMod.saveStore(store)
    await report({})
    expect([isOn('PROJ-A'), shape(project('PROJ-A').runPlan)]).toEqual([true, ['TICK-1', 'merge']])
  })

  it('does not add one that a step holds', async () => {
    withPlan({ 'TICK-1': { labels: HITL } })
    await start('runplan')
    answer('TICK-1')
    await report({ answered: ['TICK-1'] })
    expect([isOn('PROJ-A'), shape(project('PROJ-A').runPlan)]).toEqual([true, ['TICK-1', 'merge']])
  })

  it('is held with Retry when the plan with it has a problem, and its own plan is left as it was', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL, blockedBy: ['TICK-3'] }, 'TICK-3': { labels: HITL } })
    await start('runplan')
    answer('TICK-2')
    await report({ answered: ['TICK-2'], skipped: ['TICK-3'] })
    expect(build('PROJ-A')).toMatchObject({ state: 'held', action: 'retry', why: expect.stringMatching(/with the tickets you answered.*TICK-2 is blocked by TICK-3/) })
    expect([isOn('PROJ-A'), shape(project('PROJ-A').runPlan)]).toEqual([false, ['TICK-1', 'merge']])
    const store = storeMod.loadStore()
    store.tickets.find((t) => t.key === 'TICK-3')!.status = 'done'
    storeMod.saveStore(store)
    graphRun.postGraphRun('G-10', { retry: 'PROJ-A' })
    await tick()
    expect([isOn('PROJ-A'), shape(project('PROJ-A').runPlan)]).toEqual([true, ['TICK-1', 'merge', 'TICK-2', 'merge']])
  })

  it('keeps an answer given before a Stop: the next run adds the ticket though it asks nothing', async () => {
    withPlan({ 'TICK-1': {}, 'TICK-2': { labels: HITL } })
    await start('runplan')
    answer('TICK-2')
    graphRun.postGraphRun('G-10', { stop: true })
    await start('runplan')
    expect([herdr.sent, shape(project('PROJ-A').runPlan)]).toEqual([1, ['TICK-1', 'merge', 'TICK-2', 'merge']])
  })
})

describe('the hand-off and the skill', () => {
  it('goes out with a ledger role of its own, on the codebase\'s own prompt, once an earlier session\'s tab is closed', async () => {
    seed([['PROJ-A', { 'TICK-1': { labels: HITL } }]])
    const { sendGraphQuestions } = await vi.importActual<typeof import('../server/utils/graphQuestions')>('../server/utils/graphQuestions')
    expect(await sendGraphQuestions(storeMod.loadStore(), graph())).toEqual({ agent: 'graph-questions-G-10', paneId: 'p', sessionId: 's' })
    expect(closedTabs).toHaveBeenCalledWith(new Set(['G-10 · questions']), { evenIfBusy: true })
    expect(dispatched).toHaveBeenCalledWith({ path: REPO }, 'G-10 · questions', expect.stringMatching(/^\/jgraph-questions G-10 /), expect.objectContaining({ role: 'graph-questions', model: 'claude-opus-5-6', effort: 'high' }))
    const ledger = await import('../server/utils/sessions')
    ledger.saveSessions([{ id: 's', role: 'graph-questions' } as never])
    expect(ledger.loadSessions().map((x) => x.role)).toEqual(['graph-questions'])
  })
  it('a codebase overrides the prompt, and the built-in names the graph', () => {
    const codebase = { path: '/r' }
    const g = { key: 'G-4', title: 'Checkout\n build by build' }
    expect(PROMPT_KIND_META['graph:questions'].level).toBe('codebase')
    expect(resolveGraphQuestionsPrompt({ codebase, graph: g }, {})).toMatch(/^\/jgraph-questions G-4 — .*\(Checkout build by build\)/)
    expect(resolveGraphQuestionsPrompt({ codebase: { ...codebase, prompts: { 'graph:questions': 'ask {graphKey} at {graphQuestions}' } }, graph: g }, {})).toBe('ask G-4 at http://localhost:43000/api/graphs/G-4/questions')
  })
  it('the steps for a word answer are in one file, which /jrunplan and this session both read', () => {
    const skills = join(__dirname, '../.claude/skills')
    const read = (path: string) => readFileSync(join(skills, path), 'utf8')
    const home = read('jrunplan/reference/word-answers.md')
    for (const step of ['`AskUserQuestion`', '(Recommended)', '**Answered before the run:**', 'if . == "hitl" then "afk"', 'Figure out: …']) {
      expect(home).toContain(step)
      if (step !== '(Recommended)' && step !== '`AskUserQuestion`') for (const skill of ['jrunplan/SKILL.md', 'jgraph-questions/SKILL.md']) expect(read(skill), `${skill}: ${step}`).not.toContain(step)
    }
    expect(read('jrunplan/SKILL.md')).toContain('](reference/word-answers.md)')
    expect(read('jgraph-questions/SKILL.md')).toContain('](../jrunplan/reference/word-answers.md)')
  })
})

describe("a merge-down's gate sweep that says nothing", () => {
  it('is held past the limit, but not for the time the Mac slept (TICK-2112)', async () => {
    const sweep = '2026-12-30T10:00:00.000Z'
    seed([['PROJ-A', {}, shipped()], ['PROJ-B', {}, { auto: { ...shipped().auto!, tipGate: sweepOutGate(null, sweep, 'sha') } as never }]])
    const store = storeMod.loadStore()
    store.graphs[0]!.run = coerceGraphRun({ ...newGraphRun(sweep, 'loop'), enabled: false, nodes: { 'PROJ-B': { mergeDown: { from: 'PROJ-A', at: sweep, step: 'checking', sweep } } } })
    storeMod.saveStore(store)
    const node = () => graph().run!.nodes['PROJ-B']!
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(sweep) + 8 * 3_600_000)
    // Asleep for eight hours, awake for a minute: the sweep has only had that minute.
    wokeAt = Date.now() - 60_000
    await graphRun.advanceGraphRun('g')
    expect(node()).toMatchObject({ mergeDown: { step: 'checking' }, hold: null })
    wokeAt = 0
    await graphRun.advanceGraphRun('g')
    expect(node().hold).toMatchObject({ reason: 'checks', detail: expect.stringContaining('never reported') })
    clock.mockRestore()
  })
})
