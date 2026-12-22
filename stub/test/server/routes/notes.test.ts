import type { DeleteNoteResponse } from '../../../server/types/notes/delete'
import type { ListNotesResponse } from '../../../server/types/notes/list'
import type { NoteResponse } from '../../../server/types/notes/note'
import type { RefusalBody, RouteRequest } from '../serve-routes'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePgPool } from '../../../server/database'
import { note } from '../../../server/database/schema'
import { createNote } from '../factories/note.factory'
import { stubRuntimeConfig } from '../runtime-config'
import { serveRoutes } from '../serve-routes'
import { getTestDb, testDatabaseUrl } from '../setup'

/**
 * The note's five routes, served through the real `defineApiHandler` and h3
 * (serve-routes.ts), against the test database: each case sends a request and
 * reads what a caller would get back. Rows are made through the note factory;
 * the clean before every test (global-setup.ts) means none sees another's.
 */

// The wrapper logs a refusal it did not expect; these cases expect each one.
vi.mock('../../../server/utils/logger', () => ({
  useLogger: () => ({ error: () => {}, warn: () => {} }),
  useRequestLogger: () => ({ error: () => {}, info: () => {}, warn: () => {} }),
}))

let request: RouteRequest
beforeAll(async () => {
  request = await serveRoutes({
    'server/routes/api/notes/index.get.ts': () => import('../../../server/routes/api/notes/index.get'),
    'server/routes/api/notes/index.post.ts': () => import('../../../server/routes/api/notes/index.post'),
    'server/routes/api/notes/[id].get.ts': () => import('../../../server/routes/api/notes/[id].get'),
    'server/routes/api/notes/[id].patch.ts': () => import('../../../server/routes/api/notes/[id].patch'),
    'server/routes/api/notes/[id].delete.ts': () => import('../../../server/routes/api/notes/[id].delete'),
  })
})

// The routes' `db` is the app's own pool (`useDrizzle`), pointed at the test database.
beforeEach(() => {
  stubRuntimeConfig({ databaseUrl: testDatabaseUrl() })
})
afterAll(async () => {
  await usePgPool().end()
})

const T0 = new Date('2026-03-01T09:00:00.000Z')
const minutesAfter = (n: number) => new Date(T0.getTime() + n * 60_000)

async function rowOf(id: string) {
  const [row] = await getTestDb().select().from(note).where(eq(note.id, id))
  return row
}

describe('the list route, GET /api/notes', () => {
  it('answers the first page of notes, newest first, with its meta', async () => {
    const older = await createNote({ createdAt: minutesAfter(1) })
    const newer = await createNote({ createdAt: minutesAfter(2) })

    const { status, body } = await request<ListNotesResponse>('GET', '/api/notes')

    expect(status).toBe(200)
    expect(body.data.map(n => n.id)).toEqual([newer.id, older.id])
    expect(body.meta).toEqual({ page: 1, limit: 20, total: 2, totalPages: 1, hasNext: false, hasPrev: false })
  })

  it('answers the page and size the query asks for', async () => {
    for (const n of [1, 2, 3])
      await createNote({ title: `Note ${n}`, createdAt: minutesAfter(n) })

    const { status, body } = await request<ListNotesResponse>('GET', '/api/notes?page=2&limit=1')

    expect(status).toBe(200)
    expect(body.data.map(n => n.title)).toEqual(['Note 2'])
    expect(body.meta).toMatchObject({ page: 2, limit: 1, total: 3, hasNext: true, hasPrev: true })
  })

  it('refuses a page size past the limit with a 422 naming the field', async () => {
    const { status, body } = await request<RefusalBody>('GET', '/api/notes?limit=101')

    expect(status).toBe(422)
    expect(body.data.code).toBe('VALIDATION_ERROR')
    expect(body.data.issues?.map(i => i.path)).toEqual(['limit'])
  })
})

describe('the read route, GET /api/notes/:id', () => {
  it('answers the note', async () => {
    const made = await createNote({ title: 'Read me', createdAt: T0, updatedAt: T0 })

    const { status, body } = await request<NoteResponse>('GET', `/api/notes/${made.id}`)

    expect(status).toBe(200)
    expect(body).toEqual({ id: made.id, title: 'Read me', body: made.body, createdAt: T0.toISOString(), updatedAt: T0.toISOString() })
  })

  it('answers 404 for an id no note carries, and for one no note could carry', async () => {
    for (const id of ['no-such-note', 'not%20an%20id']) {
      const { status, body } = await request<RefusalBody>('GET', `/api/notes/${id}`)
      expect(status, id).toBe(404)
      expect(body.data.code, id).toBe('NOT_FOUND')
    }
  })
})

describe('the create route, POST /api/notes', () => {
  it('writes the note and answers it, its title trimmed', async () => {
    const { status, body } = await request<NoteResponse>('POST', '/api/notes', { title: '  A new note  ', body: 'Its body.' })

    expect(status).toBe(200)
    expect(body).toMatchObject({ title: 'A new note', body: 'Its body.' })
    expect(body.createdAt).toBe(body.updatedAt)
    expect(await rowOf(body.id)).toMatchObject({ title: 'A new note', body: 'Its body.' })
  })

  it('refuses a blank title with a 422 naming the field, and writes nothing', async () => {
    const { status, body } = await request<RefusalBody>('POST', '/api/notes', { title: '   ' })

    expect(status).toBe(422)
    expect(body.data).toMatchObject({ code: 'VALIDATION_ERROR', issues: [{ path: 'title', message: 'Give the note a title' }] })
    expect(await getTestDb().select().from(note)).toEqual([])
  })
})

describe('the update route, PATCH /api/notes/:id', () => {
  it('changes the fields the body names and stamps updatedAt', async () => {
    const made = await createNote({ title: 'Before', body: 'Kept.', createdAt: T0, updatedAt: T0 })

    const { status, body } = await request<NoteResponse>('PATCH', `/api/notes/${made.id}`, { title: 'After' })

    expect(status).toBe(200)
    expect(body).toMatchObject({ id: made.id, title: 'After', body: 'Kept.', createdAt: T0.toISOString() })
    expect(new Date(body.updatedAt).getTime()).toBeGreaterThan(T0.getTime())
    expect(await rowOf(made.id)).toMatchObject({ title: 'After', body: 'Kept.' })
  })

  it('refuses a patch that names no field, and changes nothing', async () => {
    const made = await createNote({ title: 'Untouched', updatedAt: T0 })

    const { status, body } = await request<RefusalBody>('PATCH', `/api/notes/${made.id}`, {})

    expect(status).toBe(422)
    expect(body.data.code).toBe('VALIDATION_ERROR')
    expect(await rowOf(made.id)).toMatchObject({ title: 'Untouched', updatedAt: T0 })
  })

  it('answers 404 for an id no note carries', async () => {
    const { status } = await request<RefusalBody>('PATCH', '/api/notes/no-such-note', { title: 'X' })
    expect(status).toBe(404)
  })
})

describe('the delete route, DELETE /api/notes/:id', () => {
  it('removes the note and answers its id; a second delete is a 404', async () => {
    const made = await createNote()

    expect(await request<DeleteNoteResponse>('DELETE', `/api/notes/${made.id}`)).toEqual({ status: 200, body: { id: made.id } })
    expect(await rowOf(made.id)).toBeUndefined()
    expect((await request<RefusalBody>('DELETE', `/api/notes/${made.id}`)).status).toBe(404)
  })
})
