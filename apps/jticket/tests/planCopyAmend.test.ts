import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, Store, Ticket } from '../server/utils/store'

// Copy up's other half (TICK-1238): when the plan's last step runs, each
// build ticket still open that the plan was copied up from is amended from
// the decision that covers it — on the server (server/utils/planReady.ts),
// over the real store in the per-worker throwaway data root. herdr is the
// only thing stubbed. The copy itself and the pure rules are
// tests/planningWork.test.ts and tests/planReady.test.ts.

const dispatch = vi.fn()
const BASE = 'https://jticket.local'

let storeMod: typeof import('../server/utils/store')
let ready: typeof import('../server/utils/planReady')
let copy: typeof import('../server/utils/planningCopy')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  const ownership = await import('../server/utils/ownership')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('shareForTicket', storeMod.shareForTicket)
  vi.stubGlobal('isPeerOwned', ownership.isPeerOwned)
  vi.stubGlobal('entityOwnership', ownership.entityOwnership)
  vi.stubGlobal('JTICKET_PUBLIC', BASE)
  vi.stubGlobal('herdrAgents', async () => new Set())
  vi.stubGlobal('planReadyPrompt', (_s: unknown, p: Project) => `ready ${p.key}`)
  vi.stubGlobal('dispatchProjectSession', dispatch)
  vi.stubGlobal('PLANREADY_MODEL', 'claude-opus-5-5')
  vi.stubGlobal('PLANREADY_EFFORT', 'medium')
  ready = await import('../server/utils/planReady')
  copy = await import('../server/utils/planningCopy')
})

const proj = (store: Store, key: string, mode: string, over: Partial<Project> = {}): Project => {
  const ts = storeMod.now()
  const p = {
    id: storeMod.newId('proj'),
    key,
    title: `${key} title`,
    description: '',
    mode,
    repo: '/tmp/shop',
    integrationBranch: '',
    integrationBase: '',
    share: null,
    prompts: {},
    createdAt: ts,
    updatedAt: ts,
    ...over,
  } as Project
  store.projects.push(p)
  return p
}
const tick = (store: Store, p: Project, key: string, over: Partial<Ticket> = {}): Ticket => {
  const ts = storeMod.now()
  const t = {
    id: storeMod.newId('tick'),
    key,
    title: `${key} title`,
    description: 'Cache the cart.',
    acceptanceCriteria: ['the cart is cached'],
    type: 'decision',
    status: 'todo',
    projectId: p.id,
    assignee: '',
    labels: ['hitl'],
    resolution: '',
    blockedBy: [],
    comments: [],
    branch: '',
    prompt: '',
    promptMode: '',
    completedAt: null,
    pickedUpAt: null,
    origin: '',
    owner: '',
    transfer: '',
    transferAt: '',
    createdAt: ts,
    updatedAt: ts,
    ...over,
  } as Ticket
  store.tickets.push(t)
  return t
}

/** A build with three tickets, two copied up into a plan (no graph), one copy decided. */
function seed() {
  const store = storeMod.loadStore()
  store.projects = []
  store.tickets = []
  store.graphs = []
  const build = proj(store, 'PROJ-4', 'standard')
  const plan = proj(store, 'PROJ-9', 'plan')
  const blocker = tick(store, build, 'TICK-1', { type: 'story', labels: ['afk'] })
  const a = tick(store, build, 'TICK-2', { blockedBy: [blocker.id], labels: ['hitl', 'area:cache'] })
  const b = tick(store, build, 'TICK-3', { status: 'in_progress', assignee: 'claude' })
  const res = copy.copyPlanningUp(store, build, { project: plan.key, ticketKeys: [a.key, b.key] }, storeMod.now(), BASE)
  if (!res.ok) throw new Error(res.error)
  const copyA = store.tickets.find((t) => t.copiedFrom?.ticketId === a.id)!
  copyA.decisionDoc = { docId: 'doc-id', docKey: 'DOC-5', documentKey: 'dec-5', url: `${BASE}/e/dec-5`, at: 'T' }
  storeMod.saveStore(store)
  return { build, plan, a, b, copyA }
}
const fresh = (id: string) => storeMod.loadStore().tickets.find((t) => t.id === id)!
const planNow = (id: string) => storeMod.loadStore().projects.find((p) => p.id === id)!

beforeEach(() => {
  dispatch.mockReset().mockResolvedValue({ agent: 'ready-PROJ-9', paneId: 'pane-1' })
})

describe("the plan's last step amends the build tickets it was copied up from", () => {
  it('readies a plan with no builds of its own for its sources alone, listing each with its decision', async () => {
    const { plan, a, b } = seed()
    const res = await ready.startPlanReadying(plan.key)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(res.ready.builds).toEqual([])
    expect(res.ready.sources).toEqual([
      { ticketId: a.id, ticketKey: 'TICK-2', buildKey: 'PROJ-4', copyKey: expect.any(String), docKey: 'DOC-5' },
      { ticketId: b.id, ticketKey: 'TICK-3', buildKey: 'PROJ-4', copyKey: expect.any(String), docKey: '' },
    ])
    // What the session reads: the sources beside the record.
    const view = await ready.planReadyOf(storeMod.loadStore(), planNow(plan.id))
    expect(view.sources.map((s) => [s.ticketKey, s.doc?.docKey ?? null])).toEqual([['TICK-2', 'DOC-5'], ['TICK-3', null]])
  })

  it('still refuses a plan with neither builds nor sources', async () => {
    const store = storeMod.loadStore()
    store.projects = []
    store.tickets = []
    store.graphs = []
    proj(store, 'PROJ-9', 'plan')
    storeMod.saveStore(store)
    await expect(ready.startPlanReadying('PROJ-9')).rejects.toMatchObject({ statusCode: 409 })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('posts the comment with the decision doc, rewrites the description where asked, and touches nothing else', async () => {
    const { plan, a, copyA } = seed()
    await ready.startPlanReadying(plan.key)
    const before = fresh(a.id)
    const res = ready.amendReadySource(plan.key, { ticket: 'TICK-2', comment: 'We cache in Redis, keyed by cart id.', description: 'Cache the cart in Redis, keyed by cart id.' })
    expect(res.amend).toMatchObject({ ticketKey: 'TICK-2', docKey: 'DOC-5', described: true })
    const after = fresh(a.id)
    expect(after.comments).toHaveLength(1)
    expect(after.comments[0]!.body).toContain('We cache in Redis')
    expect(after.comments[0]!.body).toContain(`[DOC-5](${BASE}/e/dec-5)`)
    expect(after.comments[0]!.body).toContain(copyA.key)
    expect(after.description).toBe('Cache the cart in Redis, keyed by cart id.')
    // Status, labels, blockers, assignee and criteria not sent: as they were.
    expect({ status: after.status, labels: after.labels, blockedBy: after.blockedBy, assignee: after.assignee, ac: after.acceptanceCriteria }).toEqual({
      status: before.status,
      labels: before.labels,
      blockedBy: before.blockedBy,
      assignee: before.assignee,
      ac: before.acceptanceCriteria,
    })
    expect(planNow(plan.id).ticketPlanReady?.amended.map((x) => x.ticketKey)).toEqual(['TICK-2'])
  })

  it('amends a source in progress with a comment alone, and flags the one left unamended when the session reports', async () => {
    const { plan, a, b } = seed()
    await ready.startPlanReadying(plan.key)
    const res = ready.amendReadySource(plan.key, { ticket: b.key, comment: 'Not decided — the plan left it out of scope.' })
    expect(res.amend).toMatchObject({ docKey: '', described: false })
    expect(fresh(b.id)).toMatchObject({ status: 'in_progress', assignee: 'claude' })
    expect(fresh(b.id).comments[0]!.body).toContain('no decision doc')
    const report = ready.reportPlanReady(plan.key, { summary: 'amended one' })
    expect(report.issues).toEqual([{ key: '', message: `TICK-2 on PROJ-4 was not amended with the decision DOC-5` }])
    expect(fresh(a.id).comments).toEqual([])
  })

  it('amends a copied-up source with no readying record, through the planning-copy module', () => {
    const { a } = seed()
    const store = storeMod.loadStore()
    const ticket = store.tickets.find((t) => t.id === a.id)!
    const res = copy.amendCopySource(store, ticket, { comment: 'Decided: Redis.', acceptanceCriteria: [' cached in Redis ', ''] }, { footer: 'From the research PROJ-9.', author: 'PROJ-9 outcome' }, 'T1')
    expect(res).toEqual({ ok: true, described: true })
    expect(ticket.comments).toMatchObject([{ author: 'PROJ-9 outcome', body: 'Decided: Redis.\n\nFrom the research PROJ-9.', createdAt: 'T1' }])
    expect(ticket.acceptanceCriteria).toEqual(['cached in Redis'])
    expect(ticket.description).toBe('Cache the cart.')

    // Refusals come back as values and write nothing.
    const refuse = (over: Partial<Ticket>, body: Record<string, unknown> = { comment: 'x' }) => {
      const t = { ...ticket, comments: [], ...over } as Ticket
      const r = copy.amendCopySource(store, t, body, { footer: 'f', author: 'a' }, 'T2')
      expect(t.comments).toEqual([])
      return r
    }
    expect(refuse({ status: 'done' })).toMatchObject({ ok: false, status: 409 })
    expect(refuse({ transfer: 'pending' })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('handed over') })
    expect(refuse({}, { comment: '' })).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('comment') })
    expect(refuse({}, { comment: 'x'.repeat(4_001) })).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('4000') })
    expect(refuse({}, { comment: 'x', description: '  ' })).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('description') })
  })

  it('refuses a ticket that is not a source, a finished source and a bad body', async () => {
    const { plan, a } = seed()
    await ready.startPlanReadying(plan.key)
    expect(() => ready.amendReadySource(plan.key, { ticket: 'TICK-1', comment: 'x' })).toThrow(/not a build ticket this plan was copied up from/)
    expect(() => ready.amendReadySource(plan.key, { ticket: a.key, comment: '  ' })).toThrow(/comment/)
    expect(() => ready.amendReadySource(plan.key, { ticket: a.key, comment: 'x', description: '' })).toThrow(/description/)
    expect(() => ready.amendReadySource(plan.key, { ticket: a.key, comment: 'x', acceptanceCriteria: 'one' })).toThrow(/acceptanceCriteria/)
    const store = storeMod.loadStore()
    store.tickets.find((t) => t.id === a.id)!.status = 'merged'
    storeMod.saveStore(store)
    try {
      ready.amendReadySource(plan.key, { ticket: a.key, comment: 'x' })
      throw new Error('expected a refusal')
    } catch (e) {
      expect(e).toMatchObject({ statusCode: 409 })
    }
  })
})
