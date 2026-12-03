import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project, Store, Ticket } from '../server/utils/store'
import { outcomeSourcesNote, resolveResearchOutcomePrompt } from '../app/utils/prompts'
import { researchAmendProblem, researchCopySources, type CopySource } from '../app/utils/planningWork'

// TICK-1269: a research project's Produce outcome amends the build tickets its
// research questions were copied up from (Copy up, TICK-1238) — the plan's
// last step does the same for a plan (tests/planCopyAmend.test.ts). The
// confirmation and the prompt list the sources still open, each with its
// copy's findings document; POST …/outcome/amend amends one. A source on a
// build marked done is neither listed nor amended. Over the real store in the
// per-worker throwaway data root; herdr is the only thing stubbed.

const BASE = 'https://jticket.local'
const dispatch = vi.fn()
const prompt = vi.fn((_s: unknown, p: Project, session: string, sources: CopySource[] = []) => `outcome ${p.key} ${session} ${sources.map((s) => s.ticketKey).join(',')}`)

let storeMod: typeof import('../server/utils/store')
let outcome: typeof import('../server/utils/researchOutcome')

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
  vi.stubGlobal('herdrAgents', async () => new Map())
  vi.stubGlobal('herdrJson', vi.fn())
  vi.stubGlobal('invalidateHerdrState', () => {})
  vi.stubGlobal('researchOutcomePrompt', prompt)
  vi.stubGlobal('dispatchProjectSession', dispatch)
  vi.stubGlobal('RESEARCH_OUTCOME_MODEL', 'claude-opus-5-5')
  vi.stubGlobal('RESEARCH_OUTCOME_EFFORT', 'high')
  outcome = await import('../server/utils/researchOutcome')
})

const proj = (store: Store, key: string, mode: string, over: Partial<Project> = {}): Project => {
  const ts = storeMod.now()
  const p = {
    id: storeMod.newId('proj'), key, title: `${key} title`, description: '', mode, repo: '/tmp/shop',
    integrationBranch: '', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: ts, updatedAt: ts, ...over,
  } as Project
  store.projects.push(p)
  return p
}
const tick = (store: Store, p: Project, key: string, over: Partial<Ticket> = {}): Ticket => {
  const ts = storeMod.now()
  const t = {
    id: storeMod.newId('tick'), key, title: `${key} title`, description: 'Cache the cart.', acceptanceCriteria: ['the cart is cached'],
    type: 'story', status: 'todo', projectId: p.id, assignee: '', labels: ['afk'], resolution: '', blockedBy: [], comments: [],
    branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null, origin: '', owner: '', transfer: '', transferAt: '',
    findingsDoc: null, createdAt: ts, updatedAt: ts, ...over,
  } as Ticket
  store.tickets.push(t)
  return t
}
const copyOf = (store: Store, research: Project, source: Ticket, build: Project, key: string, over: Partial<Ticket> = {}) =>
  tick(store, research, key, {
    type: 'research', status: 'done', pickedUpAt: storeMod.now(),
    copiedFrom: { ticketId: source.id, ticketKey: source.key, projectId: build.id, projectKey: build.key, at: 'T' },
    ...over,
  })
const findings = (n: number) => ({ docId: `doc-${n}`, docKey: `DOC-${n}`, documentKey: `find-${n}`, url: `${BASE}/e/find-${n}`, at: 'T' })

/**
 * PROJ-4, a live build: TICK-2 open (researched, DOC-5), TICK-3 in progress
 * (researched, no findings), TICK-4 done. PROJ-5, a build marked done, with
 * TICK-6 still open. Every one copied up into the research project PROJ-9.
 */
function seed() {
  const store = storeMod.loadStore()
  store.projects = []
  store.tickets = []
  store.docs = []
  store.graphs = []
  const build = proj(store, 'PROJ-4', 'standard')
  const shipped = proj(store, 'PROJ-5', 'standard', { doneAt: storeMod.now() })
  const research = proj(store, 'PROJ-9', 'research', { research: { outcome: 'Amend the build.' } })
  const blocker = tick(store, build, 'TICK-1')
  const a = tick(store, build, 'TICK-2', { blockedBy: [blocker.id], labels: ['afk', 'area:cache'] })
  const b = tick(store, build, 'TICK-3', { status: 'in_progress', assignee: 'claude' })
  const c = tick(store, build, 'TICK-4', { status: 'done' })
  const d = tick(store, shipped, 'TICK-6')
  copyOf(store, research, a, build, 'TICK-10', { findingsDoc: findings(5) })
  copyOf(store, research, b, build, 'TICK-11')
  copyOf(store, research, c, build, 'TICK-12', { findingsDoc: findings(7) })
  copyOf(store, research, d, shipped, 'TICK-13', { findingsDoc: findings(8) })
  storeMod.saveStore(store)
  return { build, shipped, research, blocker, a, b, c, d }
}
const fresh = (id: string) => storeMod.loadStore().tickets.find((t) => t.id === id)!

beforeEach(() => {
  dispatch.mockReset().mockResolvedValue({ agent: 'outcome-PROJ-9', paneId: 'pane-1', sessionId: 'sess-1' })
  prompt.mockClear()
})

describe('the sources a research outcome amends', () => {
  it('lists each build ticket still open, on a build not marked done, with its copy and findings document', () => {
    const { research, a, b } = seed()
    const store = storeMod.loadStore()
    const sources = researchCopySources(research, store.tickets, store.projects)
    expect(sources).toEqual([
      { ticketId: a.id, ticketKey: 'TICK-2', title: 'TICK-2 title', status: 'todo', buildKey: 'PROJ-4', copy: { ticketId: expect.any(String), ticketKey: 'TICK-10', title: 'TICK-10 title', status: 'done' }, doc: { docKey: 'DOC-5', url: `${BASE}/e/find-5` } },
      { ticketId: b.id, ticketKey: 'TICK-3', title: 'TICK-3 title', status: 'in_progress', buildKey: 'PROJ-4', copy: { ticketId: expect.any(String), ticketKey: 'TICK-11', title: 'TICK-11 title', status: 'done' }, doc: null },
    ])
  })

  it('the confirmation lists them, and confirming hands them to the prompt', async () => {
    seed()
    const view = await outcome.readResearchOutcome('PROJ-9')
    expect(view.sources.map((s) => [s.ticketKey, s.doc?.docKey ?? null])).toEqual([['TICK-2', 'DOC-5'], ['TICK-3', null]])
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    expect(prompt).toHaveBeenCalledOnce()
    expect(prompt.mock.calls[0]![3]!.map((s) => s.ticketKey)).toEqual(['TICK-2', 'TICK-3'])
  })

  it('the prompt names each source with its findings and the amend endpoint, after every layer', () => {
    seed()
    const s2 = storeMod.loadStore()
    const research = s2.projects.find((p) => p.key === 'PROJ-9')!
    const sources = researchCopySources(research, s2.tickets, s2.projects)
    const note = outcomeSourcesNote('PROJ-9', sources)
    expect(note).toContain('TICK-2 on PROJ-4, copied up as TICK-10 — findings DOC-5')
    expect(note).toContain("TICK-3 on PROJ-4, copied up as TICK-11 — no findings document: read TICK-11's resolution")
    expect(note).toContain('http://localhost:43000/api/projects/PROJ-9/outcome/amend')
    expect(note).toContain('Leave its status, labels and blockers alone')
    expect(note).not.toContain('TICK-4')
    expect(note).not.toContain('TICK-6')
    expect(outcomeSourcesNote('PROJ-9', [])).toBe('')

    // An override replaces the template, never the amend step; the session id stays last.
    const text = resolveResearchOutcomePrompt({ ...research, prompts: { 'research:outcome': 'Do it my way.' } }, {}, undefined, 'sess-9', sources)
    expect(text.startsWith('Do it my way.')).toBe(true)
    expect(text).toContain('/outcome/amend')
    expect(text.indexOf('/outcome/amend')).toBeLessThan(text.indexOf('sess-9'))
    expect(resolveResearchOutcomePrompt(research, {}, undefined, 'sess-9')).not.toContain('/outcome/amend')
  })
})

describe('POST …/outcome/amend', () => {
  it('comments with a link to the findings, replaces the description and criteria only when sent, and leaves the rest alone', () => {
    const { a, blocker } = seed()
    const res = outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-2', comment: 'Token buckets fit: cache per cart id.', description: 'Cache the cart per cart id.', acceptanceCriteria: [' cached per cart id ', ''] })
    expect(res).toMatchObject({ ticket: 'TICK-2', doc: 'DOC-5', copy: 'TICK-10', described: true })
    const t = fresh(a.id)
    expect(t.description).toBe('Cache the cart per cart id.')
    expect(t.acceptanceCriteria).toEqual(['cached per cart id'])
    expect(t.status).toBe('todo')
    expect(t.labels).toEqual(['afk', 'area:cache'])
    expect(t.blockedBy).toEqual([blocker.id])
    expect(t.assignee).toBe('')
    expect(t.comments).toHaveLength(1)
    expect(t.comments[0]!.author).toBe('PROJ-9 outcome')
    expect(t.comments[0]!.body).toContain('Token buckets fit: cache per cart id.')
    expect(t.comments[0]!.body).toContain(`[DOC-5](${BASE}/e/find-5)`)
    expect(t.comments[0]!.body).toContain(`[TICK-10](${BASE}/tickets/TICK-10)`)
  })

  it('a comment alone leaves the description and criteria as they were', () => {
    const { b } = seed()
    const res = outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-3', comment: 'Nothing found changes this.' })
    expect(res).toMatchObject({ ticket: 'TICK-3', doc: '', described: false })
    const t = fresh(b.id)
    expect(t.description).toBe('Cache the cart.')
    expect(t.acceptanceCriteria).toEqual(['the cart is cached'])
    expect(t.status).toBe('in_progress')
    expect(t.comments[0]!.body).toContain('no findings document')
  })

  it('never amends a source on a build marked done, a finished source, or a ticket that is not a source', () => {
    const { d, c } = seed()
    expect(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-6', comment: 'x' })).toThrow(/PROJ-5 is marked done/)
    expect(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-4', comment: 'x' })).toThrow(/TICK-4 is done/)
    expect(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-1', comment: 'x' })).toThrow(/not a build ticket/)
    expect(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-99', comment: 'x' })).toThrow(/not a ticket/)
    expect(fresh(d.id).comments).toEqual([])
    expect(fresh(c.id).comments).toEqual([])
  })

  it('answers 400 for a bad body and 409 off a research project', () => {
    seed()
    const status = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        return (e as { statusCode: number }).statusCode
      }
      return 200
    }
    expect(status(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-1', comment: 'x' }))).toBe(400)
    expect(status(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-6', comment: 'x' }))).toBe(409)
    expect(status(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-2', comment: '  ' }))).toBe(400)
    expect(status(() => outcome.amendResearchSource('PROJ-9', { ticket: 'TICK-2', comment: 'x', description: '' }))).toBe(400)
    expect(status(() => outcome.amendResearchSource('PROJ-4', { ticket: 'TICK-2', comment: 'x' }))).toBe(409)
  })
})

describe('researchAmendProblem', () => {
  const research = { id: 'r', key: 'PROJ-9' }
  const copies = [{ projectId: 'r', plannedFor: null, copiedFrom: { ticketId: 's', ticketKey: 'TICK-2', projectId: 'b', projectKey: 'PROJ-4', at: 'T' } }]
  it('takes an open source on a live build', () => {
    expect(researchAmendProblem(research, { id: 's', key: 'TICK-2', status: 'todo', projectId: 'b' }, copies, [{ id: 'b', key: 'PROJ-4' }])).toBeNull()
  })
  it('refuses one only a draft was copied from', () => {
    const drafts = [{ ...copies[0]!, plannedFor: 'node-1' }]
    expect(researchAmendProblem(research, { id: 's', key: 'TICK-2', status: 'todo', projectId: 'b' }, drafts, [])).toMatchObject({ status: 400 })
  })
  it('refuses a merged source, and one whose build is marked done', () => {
    expect(researchAmendProblem(research, { id: 's', key: 'TICK-2', status: 'merged', projectId: 'b' }, copies, [])).toMatchObject({ status: 409 })
    expect(researchAmendProblem(research, { id: 's', key: 'TICK-2', status: 'todo', projectId: 'b' }, copies, [{ id: 'b', key: 'PROJ-4', doneAt: 'T' }])).toMatchObject({ status: 409 })
  })
  it('accepts exactly the tickets researchCopySources lists', () => {
    const from = (id: string, key: string, projectId: string) => ({ ticketId: id, ticketKey: key, projectId, projectKey: projectId, at: 'T' })
    const tickets = [
      { id: 's1', key: 'TICK-1', title: 'open, live build', status: 'todo', projectId: 'b' },
      { id: 's2', key: 'TICK-2', title: 'merged', status: 'merged', projectId: 'b' },
      { id: 's3', key: 'TICK-3', title: 'on a done build', status: 'todo', projectId: 'd' },
      { id: 's4', key: 'TICK-4', title: 'only a draft copied it', status: 'todo', projectId: 'b' },
      { id: 's5', key: 'TICK-5', title: 'on the research itself', status: 'todo', projectId: 'r' },
      { id: 's6', key: 'TICK-6', title: 'never copied', status: 'todo', projectId: 'b' },
      { id: 'c1', key: 'TICK-11', title: 'q', status: 'todo', projectId: 'r', copiedFrom: from('s1', 'TICK-1', 'b') },
      { id: 'c2', key: 'TICK-12', title: 'q', status: 'todo', projectId: 'r', copiedFrom: from('s2', 'TICK-2', 'b') },
      { id: 'c3', key: 'TICK-13', title: 'q', status: 'todo', projectId: 'r', copiedFrom: from('s3', 'TICK-3', 'd') },
      { id: 'c4', key: 'TICK-14', title: 'q', status: 'todo', projectId: 'r', plannedFor: 'node-1', copiedFrom: from('s4', 'TICK-4', 'b') },
      { id: 'c5', key: 'TICK-15', title: 'q', status: 'todo', projectId: 'r', copiedFrom: from('s5', 'TICK-5', 'r') },
    ]
    const projects = [{ id: 'b', key: 'PROJ-4' }, { id: 'd', key: 'PROJ-5', doneAt: 'T' }, { id: 'r', key: 'PROJ-9' }]
    const listed = researchCopySources(research, tickets, projects).map((s) => s.ticketKey)
    const accepted = tickets.filter((t) => t.id.startsWith('s') && researchAmendProblem(research, t, tickets, projects) === null).map((t) => t.key)
    expect(listed).toEqual(['TICK-1'])
    expect(accepted).toEqual(listed)
    expect(researchAmendProblem(research, tickets[4]!, tickets, projects)).toMatchObject({ status: 400 })
  })
})
