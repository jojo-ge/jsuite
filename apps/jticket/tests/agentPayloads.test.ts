import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Doc, Project, Store, Ticket } from '../server/utils/store'

// The payloads agents usually send: POST /api/tickets naming its `project`,
// and a slice report whose doc was posted with no project. Both routes run
// for real, over the store in the per-worker throwaway data root.

let storeMod: typeof import('../server/utils/store')
let createTicket: (event: unknown) => Promise<Ticket>
let patchTicket: (event: unknown) => Promise<Ticket>
let sliceReport: (event: unknown) => Promise<{ sliceDoc: string }>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('readBody', async (e: { body: unknown }) => e.body)
  vi.stubGlobal('getRouterParam', (e: { id: string }) => e.id)
  vi.stubGlobal('setResponseStatus', () => {})
  vi.stubGlobal('createError', createError)
  for (const mod of [
    await import('../server/utils/store'),
    await import('../server/utils/ids'),
    await import('../server/utils/ownership'),
    await import('../server/utils/ticketTypes'),
    await import('../server/utils/prompts'),
    await import('../server/utils/github'),
    await import('../server/utils/ticketPlan'),
    await import('../server/utils/research'),
    await import('../server/utils/decisionDocs'),
    await import('../server/utils/autoLoop'),
  ]) {
    for (const [name, value] of Object.entries(mod)) vi.stubGlobal(name, value)
  }
  vi.stubGlobal('setDocTags', async () => {})
  vi.stubGlobal('advanceAutoLoop', async () => {})
  storeMod = await import('../server/utils/store')
  createTicket = (await import('../server/api/tickets/index.post')).default as unknown as typeof createTicket
  patchTicket = (await import('../server/api/tickets/[id].patch')).default as unknown as typeof patchTicket
  sliceReport = (await import('../server/api/projects/[id]/auto/slice-report.post')).default as unknown as typeof sliceReport
})
afterAll(() => vi.unstubAllGlobals())

const project = (n: number, over: Partial<Project> = {}) =>
  ({ id: storeMod.newId('proj'), key: `PROJ-${n}`, title: `P${n}`, mode: 'standard', share: null, ...over }) as Project
const doc = (n: number, projectId: string | null) =>
  ({ id: storeMod.newId('doc'), key: `DOC-${n}`, documentKey: `d${n}`, projectId, labels: [], origin: '', owner: '' }) as unknown as Doc

let one: Project
let two: Project
beforeEach(() => {
  const store: Store = storeMod.loadStore()
  one = project(1, {
    auto: { enabled: true, phase: 'slice-reporting', sliceDispatchedAt: '2026-01-01T00:00:00Z', slicedAt: '', sliceDoc: '', cursor: 1 } as Project['auto'],
  })
  two = project(2)
  store.projects.splice(0, store.projects.length, one, two)
  store.tickets.splice(0)
  store.docs.splice(0, store.docs.length, doc(1, null), doc(2, two.id))
  storeMod.saveStore(store)
})

describe('POST /api/tickets', () => {
  const post = (body: object) => createTicket({ body: { title: 'T', ...body } })

  it('files the ticket in `project`, by key or id', async () => {
    expect((await post({ project: 'PROJ-1' })).projectId).toBe(one.id)
    expect((await post({ project: two.id })).projectId).toBe(two.id)
  })

  it('takes both when they name the same project', async () => {
    expect((await post({ project: 'PROJ-1', projectId: one.id })).projectId).toBe(one.id)
  })

  it('is a 400, filing nothing, when they differ or one is unknown', async () => {
    await expect(post({ project: 'PROJ-1', projectId: 'PROJ-2' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(post({ project: 'PROJ-9' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(post({ project: 'PROJ-9', projectId: 'PROJ-1' })).rejects.toMatchObject({ statusCode: 400 })
    expect(storeMod.loadStore().tickets).toHaveLength(0)
  })
})

describe('a ticket body whose list field is not an array', () => {
  const fields = ['acceptanceCriteria', 'labels', 'blockedBy']

  it.each(fields)('POST is a 400 naming %s, filing nothing', async (field) => {
    for (const bad of ['x', null, { 0: 'x' }]) {
      await expect(createTicket({ body: { title: 'T', [field]: bad } })).rejects.toMatchObject({ statusCode: 400, statusMessage: `${field} must be an array` })
    }
    expect(storeMod.loadStore().tickets).toHaveLength(0)
  })

  it.each(fields)('PATCH is the same 400 for %s, changing nothing', async (field) => {
    const { key } = await createTicket({ body: { title: 'T', acceptanceCriteria: ['a'], labels: ['afk'] } })
    await expect(patchTicket({ id: key, body: { title: 'New', [field]: 'x' } })).rejects.toMatchObject({ statusCode: 400, statusMessage: `${field} must be an array` })
    expect(storeMod.loadStore().tickets[0]).toMatchObject({ title: 'T', acceptanceCriteria: ['a'], labels: ['afk'] })
    expect(await patchTicket({ id: key, body: { title: 'New', [field]: [] } })).toMatchObject({ title: 'New' })
  })
})

describe('POST /api/projects/:id/auto/slice-report', () => {
  const post = (ref: string) => sliceReport({ id: 'PROJ-1', body: { doc: ref } })
  const stored = (key: string) => storeMod.loadStore().docs.find((d) => d.key === key)!

  it('links a doc with no project, with the slice labels, and accepts it', async () => {
    expect((await post('DOC-1')).sliceDoc).toBe('DOC-1')
    expect(stored('DOC-1')).toMatchObject({ projectId: one.id, labels: ['slice', 'slice:step-2'] })
  })

  it("refuses another project's doc, leaving it as it was", async () => {
    await expect(post('DOC-2')).rejects.toMatchObject({ statusCode: 400 })
    expect(stored('DOC-2')).toMatchObject({ projectId: two.id, labels: [] })
  })
})
