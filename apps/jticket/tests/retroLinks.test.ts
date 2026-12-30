import { readFileSync, writeFileSync } from 'node:fs'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RetroFindingView } from '../app/utils/retroBacklog'
import type { Project, Ticket } from '../server/utils/store'

// A ticket's `retroFindings`: the findings it fixes, any number of them, held
// by the ticket alone. The routes run for real, over the store in the
// per-worker throwaway data root. The rules: app/utils/retroBacklog.ts and
// server/utils/retroBacklog.ts.

const REPO = '/repo/tnt'
const TS = '2026-12-26T01:18:53.193Z'

type Route<T> = (event: { id?: string; body?: unknown; query?: Record<string, string> }) => Promise<T>
let storeMod: typeof import('../server/utils/store')
let patchTicket: Route<Ticket>
let deleteTicket: Route<unknown>
let getTicket: Route<Ticket>
let deleteProject: Route<unknown>
let getRetros: Route<{ findings: RetroFindingView[]; ticket?: string }>
let fileTicket: Route<{ ticket: { key: string } }>
let fileTogether: Route<{ findings: RetroFindingView[]; ticket: { key: string } }>
let dismiss: Route<RetroFindingView>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('readBody', async (e: { body: unknown }) => e.body)
  vi.stubGlobal('getRouterParam', (e: { id: string }) => e.id)
  vi.stubGlobal('getQuery', (e: { query?: unknown }) => e.query ?? {})
  vi.stubGlobal('createError', createError)
  for (const mod of [
    await import('../server/utils/store'),
    await import('../server/utils/ids'),
    await import('../server/utils/ownership'),
    await import('../server/utils/ticketTypes'),
    await import('../server/utils/prompts'),
    await import('../server/utils/github'),
    await import('../server/utils/codebases'),
    await import('../server/utils/graphs'),
    await import('../server/utils/ticketPlan'),
    await import('../server/utils/research'),
    await import('../server/utils/decisionDocs'),
    await import('../server/utils/retroBacklog'),
  ]) {
    for (const [name, value] of Object.entries(mod)) vi.stubGlobal(name, value)
  }
  vi.stubGlobal('JTICKET_PUBLIC', 'https://jticket.local')
  storeMod = await import('../server/utils/store')
  const route = async <T>(m: Promise<{ default: unknown }>) => (await m).default as Route<T>
  patchTicket = await route(import('../server/api/tickets/[id].patch'))
  deleteTicket = await route(import('../server/api/tickets/[id].delete'))
  getTicket = await route(import('../server/api/tickets/[id].get'))
  deleteProject = await route(import('../server/api/projects/[id].delete'))
  getRetros = await route(import('../server/api/retros/index.get'))
  fileTicket = await route(import('../server/api/retros/[id]/ticket.post'))
  fileTogether = await route(import('../server/api/retros/ticket.post'))
  dismiss = await route(import('../server/api/retros/[id].patch'))
})
afterAll(() => vi.unstubAllGlobals())

const ticket = (key: string, over: Partial<Ticket> = {}) =>
  ({
    id: `id-${key}`, key, title: key, description: '', acceptanceCriteria: [], type: 'task', status: 'todo', projectId: 'id-PROJ-1', assignee: '', labels: ['afk'],
    resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null, origin: '', owner: '', transfer: '', transferAt: '',
    createdAt: TS, updatedAt: TS, ...over,
  }) as Ticket
const finding = (key: string, over: object = {}) =>
  ({ id: `id-${key}`, key, repo: REPO, owner: REPO, fingerprint: `checks:${key}`, category: 'checks', severity: 'medium', title: `Finding ${key}`, detail: '', suggestion: '', sightings: [{ projectId: 'id-PROJ-1', projectKey: 'PROJ-1', findingId: 'f', at: TS, evidence: '' }], dismissedAt: null, createdAt: TS, updatedAt: TS, ...over })

/** Write the store file itself, so what a load makes of an older one is what is read. */
function seed(tickets: Ticket[], findings: object[]) {
  const store = storeMod.loadStore()
  store.projects = [{ id: 'id-PROJ-1', key: 'PROJ-1', title: 'Build', description: '', mode: 'standard', repo: REPO, share: null, prompts: {}, createdAt: TS, updatedAt: TS } as unknown as Project]
  storeMod.saveStore(store)
  const file = JSON.parse(readFileSync(storeMod.DATA_FILE, 'utf8'))
  writeFileSync(storeMod.DATA_FILE, JSON.stringify({ ...file, tickets, retroFindings: findings, counters: { ...file.counters, ticket: 50 } }))
}

const patch = (id: string, body: object) => patchTicket({ id, body })
const links = async (id: string) => (await getTicket({ id })).retroFindings
/** Every finding as the API answers it: key → status, and the ticket it names. */
async function standing() {
  const { findings } = await getRetros({ query: { repo: REPO, all: '1' } })
  return Object.fromEntries(findings.map((f) => [f.key, [f.status, f.ticketNow?.key ?? null]]))
}

describe('PATCH /api/tickets/:id {retroFindings}', () => {
  beforeEach(() => seed([ticket('TICK-1'), ticket('TICK-2')], ['RF-1', 'RF-2', 'RF-3', 'RF-4'].map((k) => finding(k))))

  it('links every finding named, by key or id: the ticket lists them and each names the ticket', async () => {
    expect((await patch('TICK-1', { retroFindings: ['RF-1', 'id-RF-2', 'RF-3', 'RF-1'] })).retroFindings).toEqual(['RF-1', 'RF-2', 'RF-3'])
    expect(await links('TICK-1')).toEqual(['RF-1', 'RF-2', 'RF-3'])
    expect(await standing()).toEqual({ 'RF-1': ['filed', 'TICK-1'], 'RF-2': ['filed', 'TICK-1'], 'RF-3': ['filed', 'TICK-1'], 'RF-4': ['open', null] })
    // The ticket's window reads them here.
    const res = await getRetros({ query: { ticket: 'TICK-1' } })
    expect([res.ticket, res.findings.map((f) => [f.key, f.title, f.owner])]).toEqual(['TICK-1', ['RF-1', 'RF-2', 'RF-3'].map((k) => [k, `Finding ${k}`, REPO])])
  })

  it('a retro reads the fixed ones too, each with its ticket and when that finished; a codebase’s list stays the open ones', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1'] })
    const { completedAt } = await patch('TICK-1', { status: 'done' })
    await patch('TICK-2', { retroFindings: ['RF-2'] })
    await dismiss({ id: 'RF-3', body: { dismissed: true } })
    const rows = async (query: Record<string, string>) => (await getRetros({ query })).findings.map((f) => [f.key, f.status, f.ticketNow?.key, f.ticketNow?.finishedAt])
    expect(completedAt).toBeTruthy()
    expect(await rows({ project: 'PROJ-1' })).toEqual(expect.arrayContaining([['RF-1', 'fixed', 'TICK-1', completedAt], ['RF-2', 'filed', 'TICK-2', null], ['RF-4', 'open', undefined, undefined]]))
    expect((await rows({ project: 'PROJ-1' })).map((r) => r[0]).sort()).toEqual(['RF-1', 'RF-2', 'RF-4'])
    expect((await rows({ repo: REPO })).map((r) => r[0]).sort()).toEqual(['RF-2', 'RF-4'])
    expect((await rows({ project: 'PROJ-1', status: 'open' })).map((r) => r[0])).toEqual(['RF-4'])
  })

  it('refuses an unknown key by name, or a value that is no list, and changes nothing', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1'] })
    const before = readFileSync(storeMod.DATA_FILE, 'utf8')
    await expect(patch('TICK-1', { title: 'New', retroFindings: ['RF-2', 'RF-99', 'nope'] })).rejects.toMatchObject({ statusCode: 400, statusMessage: 'unknown retro findings: RF-99, nope' })
    await expect(patch('TICK-1', { title: 'New', retroFindings: 'RF-2' })).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('must be an array') })
    await expect(patch('TICK-1', { retroFindings: null })).rejects.toMatchObject({ statusCode: 400 })
    expect(readFileSync(storeMod.DATA_FILE, 'utf8')).toBe(before)
  })

  it('replaces the whole list, and an empty one removes every link', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1', 'RF-2'] })
    await patch('TICK-1', { retroFindings: ['RF-2', 'RF-3'] })
    expect(await links('TICK-1')).toEqual(['RF-2', 'RF-3'])
    expect((await standing())['RF-1']).toEqual(['open', null])
    // A PATCH that says nothing about them leaves them alone.
    await patch('TICK-1', { title: 'New' })
    expect(await links('TICK-1')).toEqual(['RF-2', 'RF-3'])
    await patch('TICK-1', { retroFindings: [] })
    expect(await links('TICK-1')).toEqual([])
    expect(Object.values(await standing())).toEqual(Array(4).fill(['open', null]))
  })

  it.each(['done', 'merged'] as const)('reads every one of them fixed once the ticket is %s, and filed again if it reopens', async (status) => {
    await patch('TICK-1', { retroFindings: ['RF-1', 'RF-2', 'RF-3'] })
    await patch('TICK-1', { status })
    expect(await standing()).toEqual({ 'RF-1': ['fixed', 'TICK-1'], 'RF-2': ['fixed', 'TICK-1'], 'RF-3': ['fixed', 'TICK-1'], 'RF-4': ['open', null] })
    await patch('TICK-1', { status: 'in_progress' })
    expect((await standing())['RF-1']).toEqual(['filed', 'TICK-1'])
  })

  it('moves a finding linked to a second ticket: it is in one list only', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1', 'RF-2'] })
    await patch('TICK-2', { retroFindings: ['RF-2', 'RF-3'] })
    expect([await links('TICK-1'), await links('TICK-2')]).toEqual([['RF-1'], ['RF-2', 'RF-3']])
    // Both tickets changed.
    expect((await getTicket({ id: 'TICK-1' })).updatedAt).toBe((await getRetros({ query: { ticket: 'TICK-2', full: '1' } })).findings[0]!.updatedAt)
    expect(await standing()).toMatchObject({ 'RF-1': ['filed', 'TICK-1'], 'RF-2': ['filed', 'TICK-2'] })
  })

  it.each([
    ['the peer owns', 403, { origin: 'importer', owner: 'importer' }],
    ['offered to the peer', 409, { origin: 'creator', owner: 'importer', transfer: 'pending', transferAt: TS }],
    ['the peer offers here', 409, { origin: 'importer', owner: 'creator', transfer: 'pending', transferAt: TS }],
  ] as const)('moves a finding off a ticket %s without touching the rest of it: only sync writes that', async (_, refusal, held) => {
    const theirs = ticket('AB-2', { ...held, projectId: 'id-PROJ-2', retroFindings: ['RF-1', 'RF-2'] })
    seed([ticket('TICK-1'), theirs], ['RF-1', 'RF-2'].map((k) => finding(k)))
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'id-PROJ-2', key: 'PROJ-2', share: { key: 'AB', side: 'creator', peerName: 'Peer' } })
    storeMod.saveStore(store)
    const before = structuredClone(storeMod.loadStore().tickets.find((t) => t.key === 'AB-2')!)
    await expect(patch('AB-2', { retroFindings: [] })).rejects.toMatchObject({ statusCode: refusal })

    await patch('TICK-1', { retroFindings: ['RF-1'] })
    expect(storeMod.loadStore().tickets.find((t) => t.key === 'AB-2')).toEqual({ ...before, retroFindings: ['RF-2'] })
    expect(await standing()).toEqual({ 'RF-1': ['filed', 'TICK-1'], 'RF-2': ['filed', 'AB-2'] })
  })

  it('holds nothing once the ticket is deleted, or its project is', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1'], status: 'done' })
    await patch('TICK-2', { retroFindings: ['RF-2'] })
    await deleteTicket({ id: 'TICK-2' })
    expect(await standing()).toMatchObject({ 'RF-1': ['fixed', 'TICK-1'], 'RF-2': ['open', null] })
    await deleteProject({ id: 'PROJ-1' })
    expect(await standing()).toMatchObject({ 'RF-1': ['open', null] })
  })

  it('holds nothing while the ticket has no project, and again once it has one', async () => {
    await patch('TICK-1', { retroFindings: ['RF-1'] })
    await patch('TICK-1', { projectId: null })
    expect((await standing())['RF-1']).toEqual(['open', null])
    await patch('TICK-1', { projectId: 'PROJ-1' })
    expect((await standing())['RF-1']).toEqual(['filed', 'TICK-1'])
  })

  it('takes a dismissed finding off the dismissed pile when the ticket holds it, not when it has no project', async () => {
    await dismiss({ id: 'RF-1', body: { dismissed: true } })
    await patch('TICK-1', { projectId: null, retroFindings: ['RF-1'] })
    expect((await standing())['RF-1']).toEqual(['dismissed', null])
    // Given a project, the ticket holds it after all.
    await patch('TICK-1', { projectId: 'PROJ-1' })
    expect((await standing())['RF-1']).toEqual(['filed', 'TICK-1'])
    await patch('TICK-2', { retroFindings: ['RF-1'] })
    expect((await standing())['RF-1']).toEqual(['filed', 'TICK-2'])
    await patch('TICK-2', { retroFindings: [] })
    expect((await standing())['RF-1']).toEqual(['open', null])
  })

  it('reads no link from the ticket’s text', async () => {
    await patch('TICK-1', { title: 'Fix RF-1', description: 'Covers: RF-1, RF-2', status: 'done' })
    expect(await links('TICK-1')).toEqual([])
    expect(await standing()).toMatchObject({ 'RF-1': ['open', null], 'RF-2': ['open', null] })
  })

  it('File as ticket makes a ticket with the field set', async () => {
    const res = await fileTicket({ id: 'RF-1', body: { project: 'PROJ-1' } })
    expect(await links(res.ticket.key)).toEqual(['RF-1'])
    expect((await standing())['RF-1']).toEqual(['filed', res.ticket.key])
    await expect(fileTicket({ id: 'RF-1', body: { project: 'PROJ-1' } })).rejects.toMatchObject({ statusCode: 409, statusMessage: `RF-1 is already filed as ${res.ticket.key}, still open` })
    await expect(dismiss({ id: 'RF-1', body: { dismissed: true } })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('files several in one call: one ticket holds them, and all read fixed when it finishes', async () => {
    const before = storeMod.loadStore().tickets.length
    const res = await fileTogether({ body: { findings: ['RF-1', 'RF-2', 'RF-3'], project: 'PROJ-1' } })
    expect(storeMod.loadStore().tickets).toHaveLength(before + 1)
    expect(await links(res.ticket.key)).toEqual(['RF-1', 'RF-2', 'RF-3'])
    const all = (status: string) => ({ 'RF-1': [status, res.ticket.key], 'RF-2': [status, res.ticket.key], 'RF-3': [status, res.ticket.key] })
    expect(await standing()).toMatchObject(all('filed'))
    await expect(fileTogether({ body: { findings: ['RF-2'], project: 'PROJ-1' } })).rejects.toMatchObject({ statusCode: 409, statusMessage: `RF-2 is already filed as ${res.ticket.key}, still open` })
    expect(storeMod.loadStore().tickets).toHaveLength(before + 1)
    await patch(res.ticket.key, { status: 'done' })
    expect(await standing()).toMatchObject(all('fixed'))
  })
})

describe('a store saved when the link was on the finding', () => {
  const stored = (ref: string) => ({ ticket: { ticketId: `id-${ref}`, ticketKey: ref, projectId: 'id-PROJ-9', at: TS } })

  it('loads with each link on its ticket: a fixed finding still reads fixed, a filed one filed', async () => {
    seed(
      [ticket('TICK-1', { status: 'merged' }), ticket('TICK-2')],
      [finding('RF-1', stored('TICK-1')), finding('RF-2', stored('TICK-2')), finding('RF-3', { ticket: null })],
    )
    expect(await standing()).toEqual({ 'RF-1': ['fixed', 'TICK-1'], 'RF-2': ['filed', 'TICK-2'], 'RF-3': ['open', null] })
    expect(await links('TICK-1')).toEqual(['RF-1'])
    // Saved, the ticket is the only record of it.
    storeMod.saveStore(storeMod.loadStore())
    const file = JSON.parse(readFileSync(storeMod.DATA_FILE, 'utf8'))
    expect(file.tickets[0].retroFindings).toEqual(['RF-1'])
    expect(file.retroFindings.some((f: object) => 'ticket' in f)).toBe(false)
    expect((await standing())['RF-1']).toEqual(['fixed', 'TICK-1'])
  })

  it('reads a finding open whose ticket was merged into another and has no project now, or was deleted', async () => {
    seed([ticket('TICK-1', { projectId: null })], [finding('RF-4', stored('TICK-1')), finding('RF-6', stored('TICK-gone'))])
    expect(await standing()).toEqual({ 'RF-4': ['open', null], 'RF-6': ['open', null] })
    // Filed again, it leaves the ticket with no project.
    const res = await fileTicket({ id: 'RF-4', body: { project: 'PROJ-1' } })
    expect([await links('TICK-1'), await links(res.ticket.key)]).toEqual([[], ['RF-4']])
  })

  it('never brings an old link back over the ticket that lists the finding now', async () => {
    seed([ticket('TICK-1'), ticket('TICK-2', { retroFindings: ['RF-1'] })], [finding('RF-1', stored('TICK-1'))])
    expect([await links('TICK-1'), await links('TICK-2')]).toEqual([[], ['RF-1']])
  })
})
