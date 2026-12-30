import { existsSync } from 'node:fs'
import { appDataFile } from '@jsuite/data'
import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { contractContent } from './contractFixture'
import { newAutoLoop } from '../app/utils/autoLoop'
import { noticeSnapshot, noticesFor, storeEvents } from '../app/utils/notifications'
import { projectRun, runSource } from '../app/utils/projectRuns'
import { dropContractPage, readContractPage } from '../server/utils/contractFile'
import type { Project, Ticket } from '../server/utils/store'

// The contract writer over the real store, in this worker's throwaway data
// root; herdr is stubbed. The rules are tests/contractPage.test.ts.

const agents = vi.hoisted(() => ({ map: new Map<string, string>() as Map<string, string> | null }))
const submitted = vi.hoisted(() => [] as Array<[string, string]>)
const closed = vi.hoisted(() => [] as string[])
const sent = vi.hoisted(() => ({ list: [] as Array<{ job: string; prompt: string; sessionId: string }>, fail: '' }))

vi.mock('../server/utils/autoLoop', () => ({ herdrAgents: async () => agents.map }))
vi.mock('../server/utils/herdr', () => ({
  herdrJson: async (args: string[]) => void closed.push(args.at(-1)!),
  invalidateHerdrState: () => {},
  submitPrompt: async (agent: string, text: string) => void submitted.push([agent, text]),
}))
vi.mock('../server/utils/herdrDispatch', () => ({
  contractPrompt: (_s: unknown, p: Project, id: string) => `/jcontract ${p.key} ${id}`,
  dispatchProjectSession: async (_p: Project, job: string, prompt: string, opts: { sessionId: string }) => {
    if (sent.fail) throw new Error(sent.fail)
    sent.list.push({ job, prompt, sessionId: opts.sessionId })
    const agent = `agent-${sent.list.length}`
    agents.map?.set(agent, 'working')
    return { agent, paneId: `pane-${sent.list.length}`, sessionId: opts.sessionId }
  },
}))

let store: typeof import('../server/utils/store')
let gate: typeof import('../server/utils/contractGate')
let contract: typeof import('../server/utils/contractPage')
beforeAll(async () => {
  vi.stubGlobal('createError', createError)
  store = await import('../server/utils/store')
  gate = await import('../server/utils/contractGate')
  contract = await import('../server/utils/contractPage')
})

let P = ''
const project = () => store.loadStore().projects.find((p) => p.id === P)!
const ticket = (key: string) => store.loadStore().tickets.find((t) => t.key === key)!
const flush = () => new Promise((r) => setTimeout(r, 5))
function edit(change: (s: ReturnType<typeof store.loadStore>) => void) {
  const s = store.loadStore()
  change(s)
  store.saveStore(s)
}
beforeEach(() => {
  agents.map = new Map()
  submitted.length = closed.length = sent.list.length = 0
  sent.fail = ''
  const s = store.loadStore()
  s.projects = []
  s.tickets = []
  const at = store.now()
  P = store.newId('proj')
  s.projects.push({ id: P, key: 'PROJ-1', title: 'Contract A', description: '', mode: 'standard', repo: '/r/shop', integrationBranch: 'proj/a', createdAt: at, updatedAt: at, auto: null } as unknown as Project)
  const t = (key: string, labels: string[], blockedBy: string[] = []) => ({ id: `id-${key}`, key, title: key, description: 'Write it.', status: 'todo', labels, blockedBy, projectId: P, type: 'task', comments: [], acceptanceCriteria: [], resolution: '', assignee: '', branch: '', createdAt: at, updatedAt: at, completedAt: null, pickedUpAt: null }) as unknown as Ticket
  s.tickets.push(t('TICK-1', ['hitl', 'contract:decisions']), t('TICK-2', ['afk'], ['id-TICK-1']), t('TICK-3', ['afk'], ['id-TICK-1']), t('TICK-4', ['hitl', 'contract:approval'], ['id-TICK-2', 'id-TICK-3']))
  store.saveStore(s)
})

const status = (fn: () => unknown): number => { try { fn(); return 200 } catch (e: any) { return e.statusCode } }
const put = (over: Record<string, unknown> = {}) => contract.putContractPage('PROJ-1', { ...contractContent(), session: sent.list.at(-1)?.sessionId, ...over })
const act = (decision: string, ...acts: Array<Record<string, unknown>>) => acts.forEach((a) => contract.actOnContract('PROJ-1', { decision, ...a }))
const prepared = async () => { await contract.advanceContract(P, true); put() }
const settleAll = () => {
  act('zone', { do: 'pick', pick: 'now' }, { do: 'settle' })
  act('late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })
}

describe('an agent steps in when a run gets there', () => {
  it('once, and takes its page only from that session', async () => {
    await contract.advanceContract(P, true)
    await contract.advanceContract(P, true)
    expect(sent.list).toHaveLength(1)
    expect(sent.list[0]).toMatchObject({ job: 'contract', prompt: `/jcontract PROJ-1 ${sent.list[0]!.sessionId}` })
    expect(contract.contractView('PROJ-1')).toMatchObject({ phase: 'preparing', work: 'prepare', ticket: { key: 'TICK-1' } })
    expect(status(() => put({ session: 'another' }))).toBe(409)
    expect(put()).toMatchObject({ ok: true, decisions: 2, url: '/projects/PROJ-1?tab=contract' })
    expect(contract.contractView('PROJ-1')).toMatchObject({ phase: 'deciding', work: '', summary: { total: 2, settled: 0 } })
  })
  it('is refused a page that is not whole, or that names a ticket of another build', async () => {
    await contract.advanceContract(P, true)
    const page = contractContent()
    page.decisions[0]!.story = ''
    page.decisions[0]!.tickets = ['TICK-99']
    let data: any
    try { put({ ...page }) } catch (e: any) { data = e }
    expect(data.statusCode).toBe(400)
    expect(data.data.problems).toEqual(['decisions.zone: needs an example: who it is about, and the story', 'decisions.zone.tickets: TICK-99 is no ticket of PROJ-1'])
    expect(readContractPage(P)).toBeNull()
  })
  it('is sent again when it dies, and then the operator is told instead of a third try', async () => {
    const old = new Date(Date.now() - 5 * 60_000).toISOString()
    const die = () => { agents.map!.clear(); edit((s) => { s.projects[0]!.contract!.toldAt = old; s.projects[0]!.contract!.session!.startedAt = old }) }
    await contract.advanceContract(P, true); die()
    await contract.advanceContract(P, true); die()
    expect(sent.list).toHaveLength(2)
    await contract.advanceContract(P, true)
    expect(sent.list).toHaveLength(2)
    expect(project().contract!.problem).toBe('The agent stopped before the decisions were ready.')
    await contract.prepareContract('PROJ-1')
    expect([sent.list.length, project().contract!.problem]).toEqual([3, ''])
  })
  it('says why it could not be started, and a stopped one is not sent again by itself', async () => {
    sent.fail = 'herdr is not running'
    await contract.advanceContract(P, true)
    expect(project().contract!.problem).toContain('herdr is not running')
    sent.fail = ''
    await contract.prepareContract('PROJ-1')
    await contract.cancelContract('PROJ-1')
    expect(closed).toEqual(['pane-1'])
    await contract.advanceContract(P, true)
    expect(sent.list).toHaveLength(1)
    expect(contract.contractView('PROJ-1').phase).toBe('problem')
  })
  it('with nothing open in the plan, the run goes straight on', async () => {
    await contract.advanceContract(P, true)
    put({ decisions: [], clashes: [] })
    expect(ticket('TICK-1')).toMatchObject({ status: 'done', resolution: 'The plan left nothing open: there was nothing to decide.' })
    expect(ticket('TICK-2').description).toBe('Write it.')
  })
})

describe('their own words', () => {
  it('go to the session that is there, and to a new one when it is gone', async () => {
    await prepared()
    act('zone', { do: 'say', text: 'where they started' })
    await flush()
    expect(submitted).toHaveLength(1)
    expect(submitted[0]![0]).toBe('agent-1')
    expect(submitted[0]![1]).toContain('/api/projects/PROJ-1/contract/asks')
    const ask = contract.contractAsks('PROJ-1').asks[0]!
    expect(ask).toMatchObject({ decision: 'zone', text: 'where they started', picks: [{ id: 'now' }, { id: 'start' }] })
    expect(contract.postContractReading('PROJ-1', { decision: 'zone', ask: ask.ask, pick: 'start' })).toEqual({ ok: true, late: false })
    expect(contract.postContractReading('PROJ-1', { decision: 'zone', ask: ask.ask, pick: 'now' })).toEqual({ ok: true, late: true })

    agents.map!.clear()
    edit((s) => { s.projects[0]!.contract!.session!.startedAt = '2026-01-01T00:00:00.000Z' })
    act('late', { do: 'say', text: 'pressing is enough' })
    await flush()
    expect(sent.list).toHaveLength(2)
    expect(contract.contractView('PROJ-1')).toMatchObject({ work: 'read', phase: 'deciding', summary: { asking: 1 } })
  })
})

describe('a question, or an objection', () => {
  const ask = () => contract.contractAsks('PROJ-1').asks[0]!
  const read = (over: Record<string, unknown>) => contract.postContractReading('PROJ-1', { decision: ask().decision, ask: ask().ask, ...over })
  it('beside an answer, and a gap in their own words, reach the session', async () => {
    await prepared()
    act('late', { do: 'pick', pick: 'pressed' }, { do: 'gap', gap: 'limit', value: 'the whole night' })
    await flush()
    expect(submitted).toHaveLength(1)
    expect(ask()).toMatchObject({ about: 'gap', pick: 'pressed', gaps: [{ id: 'limit', question: 'How late may it arrive?', value: 'the whole night' }] })
    read({ gaps: { limit: { value: 'the whole night' } } })
    act('late', { do: 'ask', text: 'is that safe?' })
    await flush()
    expect(submitted).toHaveLength(2)
    expect(read({ reply: 'Yes.' })).toEqual({ ok: true, late: false })
    expect(contract.contractView('PROJ-1').page!.talk).toHaveLength(1)
  })
  it('changes the page through a reading, and not by sending it again', async () => {
    await prepared()
    expect(status(() => put())).toBe(200)
    act('zone', { do: 'say', text: 'you forgot summer time' })
    expect(status(() => put())).toBe(409)
    const summer = { ...contractContent().decisions[1]!, id: 'summer' }
    expect(status(() => read({ reply: 'Added.', change: { decisions: [{ ...summer, tickets: ['TICK-99'] }] } }))).toBe(400)
    read({ reply: 'Added.', change: { decisions: [summer] } })
    expect(contract.contractView('PROJ-1').summary).toMatchObject({ total: 3, asking: 0 })
  })
  it('leaving out the last open question settles the contract, on their yes and not before', async () => {
    await prepared()
    act('late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })
    act('zone', { do: 'say', text: 'we never do this' })
    read({ reply: 'Then nothing closes a draft.', change: { drop: ['zone'] } })
    expect(ticket('TICK-1').status).toBe('todo')
    act('zone', { do: 'leave' })
    expect(ticket('TICK-1')).toMatchObject({ status: 'done' })
    expect(ticket('TICK-2').description).toContain('### Left out: Whose midnight')
  })
  it('about a settled contract holds nothing up, and the reply sends its session home again', async () => {
    await prepared()
    settleAll()
    await flush()
    act('zone', { do: 'ask', text: 'and in summer?' })
    await flush()
    expect(sent.list).toHaveLength(2)
    expect(ticket('TICK-1').status).toBe('done')
    expect(contract.contractView('PROJ-1')).toMatchObject({ phase: 'writing', work: 'read' })
    read({ reply: 'The same.' })
    await flush()
    expect(closed).toEqual(['pane-1', 'pane-2'])
    expect(store.loadStore().tickets).toHaveLength(4)
    expect(ticket('TICK-1').status).toBe('done')
  })
})

describe('the last answer', () => {
  it('closes the ticket, puts the answers into the tickets that write the contract, and sends the session home', async () => {
    await prepared()
    settleAll()
    await flush()
    expect(ticket('TICK-1').status).toBe('done')
    expect(ticket('TICK-1').completedAt).toBeTruthy()
    expect(ticket('TICK-1').resolution).toContain('### Whose midnight')
    expect(ticket('TICK-3').description).toContain('Write it.\n\n## Settled by the operator')
    expect(ticket('TICK-3').description).not.toContain('Whose midnight')
    expect(ticket('TICK-4').description).toBe('Write it.')
    expect(closed).toEqual(['pane-1'])
    expect(contract.contractView('PROJ-1')).toMatchObject({ phase: 'writing', changes: [] })
  })
  it('opens again with an answer, and before any code is written only the tickets change', async () => {
    await prepared()
    settleAll()
    act('zone', { do: 'edit' })
    expect(ticket('TICK-1')).toMatchObject({ status: 'todo', completedAt: null })
    act('zone', { do: 'pick', pick: 'start' }, { do: 'accept' }, { do: 'settle' })
    expect(ticket('TICK-1').status).toBe('done')
    expect(ticket('TICK-2').description).toContain('where the draft was started')
    expect(ticket('TICK-2').description).not.toContain('The day ends where the member is.')
    expect(store.loadStore().tickets).toHaveLength(4)
  })
  it('changed after the code was written, files one ticket for it and reopens the approval behind it', async () => {
    await prepared()
    settleAll()
    edit((s) => { for (const k of ['TICK-2', 'TICK-3', 'TICK-4']) Object.assign(s.tickets.find((t) => t.key === k)!, { status: 'done', completedAt: store.now() }) })
    expect(contract.contractView('PROJ-1').phase).toBe('approved')
    act('zone', { do: 'pick', pick: 'start' }, { do: 'accept' }, { do: 'settle' })
    const change = store.loadStore().tickets.find((t) => t.labels.includes('contract:change'))!
    expect(change).toMatchObject({ title: 'Change the contract: Whose midnight', labels: ['afk', 'contract:change'], status: 'todo' })
    expect(ticket('TICK-4').status).toBe('todo')
    expect(ticket('TICK-4').blockedBy).toContain(change.id)
    expect(ticket('TICK-2').description).not.toContain('where the draft was started')
    expect(contract.contractView('PROJ-1')).toMatchObject({ phase: 'writing', changes: [change.key] })
  })
})

describe('closing by hand', () => {
  const finish = (key: string) => status(() => gate.assertContractCanFinish(store.loadStore(), { ...ticket(key), status: 'done' }, { status: 'todo' }))
  it('is refused for the decisions while one is open, and for the approval while they are', async () => {
    // With no page there is nothing to lose: it may be closed without this tab.
    expect([finish('TICK-1'), finish('TICK-4'), finish('TICK-2')]).toEqual([200, 409, 200])
    await prepared()
    expect(finish('TICK-1')).toBe(409)
    settleAll()
    expect(finish('TICK-4')).toBe(200)
  })
  it('a deleted project takes its page along', async () => {
    await prepared()
    const file = appDataFile('jticket', 'contracts', `${P}.json`)
    expect(existsSync(file)).toBe(true)
    dropContractPage(P)
    expect(existsSync(file)).toBe(false)
  })
})

describe('being told', () => {
  const snap = () => { const s = store.loadStore(); return noticeSnapshot(s.projects as never, s.tickets as never) }
  it('once, when the page is ready — not when the agent is sent, nor for each answer', async () => {
    const before = snap()
    await contract.advanceContract(P, true)
    const out = snap()
    expect(storeEvents(before, out)).toEqual([])
    put()
    const ready = snap()
    const notices = noticesFor(storeEvents(out, ready))
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ title: "PROJ-1's contract is ready for you", click: { path: '/projects/PROJ-1?tab=contract' } })
    act('zone', { do: 'pick', pick: 'now' }, { do: 'settle' })
    expect(storeEvents(ready, snap())).toEqual([])
  })
  it('Running shows it at work, then waiting for you, with a run on or not', async () => {
    const run = () => {
      const s = store.loadStore()
      const p = s.projects[0]! as never
      return runSource(p, s.tickets as never) && projectRun(p, s.tickets as never, [])
    }
    expect(run()).toBeFalsy()
    edit((s) => { s.projects[0]!.auto = { ...newAutoLoop(store.now()), enabled: true } })
    expect(run()).toMatchObject({ kind: 'contract', phaseLabel: 'Preparing the decisions' })
    edit((s) => { s.projects[0]!.auto = null })
    await prepared()
    expect(run()).toMatchObject({ kind: 'contract', needsYou: true, where: '0 of 2 decided', attention: { kind: 'contract', title: 'Your contract is ready' } })
  })
})
