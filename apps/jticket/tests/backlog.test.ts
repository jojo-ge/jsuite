import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { backlogCopyText, doneBacklog, openBacklog, projectActionRef } from '../app/utils/backlog'
import { doneBlocker, projectDoneState } from '../app/utils/projectDone'
import { runSource } from '../app/utils/projectRuns'
import type { Project, Store } from '../server/utils/store'

// The backlog: an item is a title and an overview, and promoting it makes a
// new project while the item keeps its first wording. The routes run for
// real, over the store in the per-worker throwaway data root.

const ROOT = join(__dirname, '..', '..', '..')

type Handler = (event: unknown) => any
let storeMod: typeof import('../server/utils/store')
let route: Record<'createProject' | 'patchProject' | 'promote' | 'createTicket' | 'patchTicket' | 'importAll' | 'createDoc' | 'guard', Handler>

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
    await import('../server/utils/backlog'),
  ]) {
    for (const [name, value] of Object.entries(mod)) vi.stubGlobal(name, value)
  }
  vi.stubGlobal('findProjectRef', (s: Store, ref: string) => s.projects.find((p) => p.key === ref || p.id === ref))
  storeMod = await import('../server/utils/store')
  const load = async (path: string) => (await import(path)).default as Handler
  route = {
    createProject: await load('../server/api/projects/index.post'),
    patchProject: await load('../server/api/projects/[id].patch'),
    promote: await load('../server/api/projects/[id]/promote.post'),
    createTicket: await load('../server/api/tickets/index.post'),
    patchTicket: await load('../server/api/tickets/[id].patch'),
    importAll: await load('../server/api/import.post'),
    createDoc: await load('../server/api/docs/index.post'),
    guard: await load('../server/middleware/backlog'),
  }
})
afterAll(() => vi.unstubAllGlobals())

const REPO = '/repo/acme'
const DUMP = 'exports are slow??\n\nmaybe stream them'
const find = (key: string) => storeMod.loadStore().projects.find((p) => p.key === key)!
let item: Project
beforeEach(async () => {
  storeMod.saveStore({ ...storeMod.loadStore(), projects: [], tickets: [], graphs: [] })
  item = await route.createProject({ body: { mode: 'backlog', repo: REPO, title: 'exports thing', description: DUMP } })
})
const promote = (body: unknown, id = item.key) => route.promote({ id, body })
const BUILD = { mode: 'standard', title: 'Stream CSV exports', description: '## Why\n\nBig exports time out.' }

describe('promoting an item', () => {
  it.each([['research', 'research'], ['plan', 'plan'], ['standard', 'standard']])('makes a new %s project in the same codebase, and starts nothing', async (mode) => {
    const res = await promote({ ...BUILD, mode, ...(mode === 'research' ? { research: { outcome: 'A one-page recommendation' } } : {}) })
    const made = find(res.project.key)
    expect(made).toMatchObject({ mode, title: BUILD.title, description: BUILD.description, repo: REPO, integrationBranch: '', doneAt: null })
    expect(made.auto ?? null).toBeNull()
    if (mode === 'research') expect(made.research).toEqual({ outcome: 'A one-page recommendation' })
    expect(storeMod.loadStore().projects).toHaveLength(2)
  })

  it('marks the item done with a link, its own words untouched', async () => {
    const res = await promote(BUILD)
    const after = find(item.key)
    expect(after).toMatchObject({ mode: 'backlog', title: 'exports thing', description: DUMP })
    expect(after.doneAt).toBeTruthy()
    expect(after.promotedTo).toMatchObject({ projectId: res.project.id, key: res.project.key, mode: 'standard' })
    await expect(route.patchProject({ id: item.key, body: { description: 'tidied' } })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('needs a type, a title and an overview, and makes nothing without them', async () => {
    for (const body of [null, {}, { ...BUILD, mode: 'build' }, { ...BUILD, mode: 'backlog' }, { ...BUILD, title: ' ' }, { ...BUILD, description: '' }]) {
      await expect(promote(body)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(storeMod.loadStore().projects).toHaveLength(1)
    expect(find(item.key).doneAt).toBeNull()
  })

  it('happens once, unless the project it became is gone', async () => {
    const first = await promote(BUILD)
    await expect(promote(BUILD)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(first.project.key) })
    const store = storeMod.loadStore()
    store.projects = store.projects.filter((p) => p.id !== first.project.id)
    storeMod.saveStore(store)
    const again = await promote(BUILD)
    expect(find(item.key).promotedTo?.key).toBe(again.project.key)
  })

  it('is refused on any other project', async () => {
    const { project } = await promote(BUILD)
    await expect(promote(BUILD, project.key)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('not a backlog item') })
  })
})

describe('an item holds a title and an overview and nothing else', () => {
  it('belongs to a codebase', async () => {
    await expect(route.createProject({ body: { mode: 'backlog', title: 'Homeless' } })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('takes no ticket, by any door, and no doc', async () => {
    const refused = { statusCode: 409, message: expect.stringContaining('backlog item') }
    await expect(route.createTicket({ body: { title: 'T', projectId: item.key } })).rejects.toMatchObject(refused)
    await expect(route.importAll({ body: { tickets: [{ title: 'T', project: item.key }] } })).rejects.toMatchObject(refused)
    await expect(route.createDoc({ body: { title: 'D', project: item.key } })).rejects.toMatchObject(refused)
    const loose = await route.createTicket({ body: { title: 'Loose' } })
    await expect(route.patchTicket({ id: loose.key, body: { projectId: item.key } })).rejects.toMatchObject(refused)
    expect(storeMod.loadStore().tickets.map((t) => t.projectId)).toEqual([null])
  })

  it('never becomes another type by a PATCH, nor another type one of these', async () => {
    await expect(route.patchProject({ id: item.key, body: { mode: 'standard' } })).rejects.toMatchObject({ statusCode: 409 })
    const { project } = await promote(BUILD)
    await expect(route.patchProject({ id: project.key, body: { mode: 'backlog' } })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('can be reworded until it is promoted', async () => {
    await route.patchProject({ id: item.key, body: { title: 'Slow exports' } })
    expect(find(item.key).title).toBe('Slow exports')
  })

  it('refuses every action on a project but promote', async () => {
    const { project } = await promote(BUILD)
    const hit = (method: string, path: string) => route.guard({ method, path })
    for (const sub of ['auto', 'done', 'reviews', 'integration-branch', 'run-plan/build', 'share?x=1']) {
      expect(() => hit('POST', `/api/projects/${item.key}/${sub}`), sub).toThrow(/backlog item/)
      expect(() => hit('POST', `/api/projects/${project.key}/${sub}`), sub).not.toThrow()
    }
    expect(() => hit('POST', `/api/projects/${item.id}/promote`)).not.toThrow()
    expect(() => hit('GET', `/api/projects/${item.key}/graph`)).not.toThrow()
    expect(() => hit('DELETE', `/api/projects/${item.key}`)).not.toThrow()
  })

  it('can sit in no graph', async () => {
    const { createGraph, addGraphNode } = await import('../server/utils/graphs') as any
    const store = storeMod.loadStore()
    const graph = createGraph(store, { title: 'G', repo: REPO })
    expect(() => addGraphNode(store, graph, { projectId: item.key })).toThrow(/backlog item/)
  })

  it('is never a run, never merely finished, and is marked done only by promoting', () => {
    expect(runSource(item as never, [])).toBeNull()
    expect(projectDoneState(item, [])).toBeNull()
    expect(doneBlocker(item)).toMatch(/promoting it/)
  })
})

describe('the page', () => {
  it('lists open items newest first, and promoted ones by when they were promoted', () => {
    const p = (key: string, createdAt: string, doneAt: string | null, mode = 'backlog') => ({ key, createdAt, doneAt, mode })
    const all = [p('A', '1', null), p('B', '3', null), p('C', '2', '8'), p('D', '1', '9'), p('E', '4', null, 'standard')]
    expect(openBacklog(all).map((x) => x.key)).toEqual(['B', 'A'])
    expect(doneBacklog(all).map((x) => x.key)).toEqual(['D', 'C'])
  })

  it('copies what a chat with no other context needs', () => {
    const text = backlogCopyText({ key: 'PROJ-9', title: 'exports thing', description: DUMP, repo: REPO }, 'https://jticket.local')
    for (const part of ['PROJ-9', 'exports thing', DUMP, REPO, 'https://jticket.local/projects/PROJ-9', '`jpromote`']) expect(text).toContain(part)
  })

  it('reads the project out of a write to one of its routes', () => {
    expect(projectActionRef('POST', '/api/projects/PROJ-1/auto?x=1')).toBe('PROJ-1')
    expect(projectActionRef('PATCH', '/api/projects/PROJ-1')).toBeNull()
    expect(projectActionRef('PUT', '/api/projects/order')).toBeNull()
    expect(projectActionRef('POST', '/api/tickets/TICK-1/herdr')).toBeNull()
    expect(projectActionRef('POST', '/api/projects/%E0%A4%A/auto')).toBeNull()
  })
})

describe('the jpromote skill', () => {
  const file = join(ROOT, 'apps/jticket/.claude/skills/jpromote/SKILL.md')
  it('is one a model can reach from plain English, and is installed', () => {
    expect(existsSync(file)).toBe(true)
    const front = readFileSync(file, 'utf8').split('---')[1]!
    expect(front).toContain('promote this to a build project')
    expect(front).not.toMatch(/disable-model-invocation/)
    expect(readFileSync(join(ROOT, 'jsuite'), 'utf8')).toMatch(/"apps\/jticket\|[^"]*\bjpromote\b/)
  })
})
