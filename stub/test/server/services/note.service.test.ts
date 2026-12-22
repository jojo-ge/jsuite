import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { note } from '../../../server/database/schema'
import { NoteService } from '../../../server/services/note.service'
import { createNote } from '../factories/note.factory'
import { getTestDb } from '../setup'

/**
 * `NoteService` against the test database. Each case makes the rows it reads
 * through the note factory; the clean before every test (global-setup.ts) means
 * none sees another's.
 */

const T0 = new Date('2026-03-01T09:00:00.000Z')
const minutesAfter = (n: number) => new Date(T0.getTime() + n * 60_000)

/** A 404 as `notFound` throws it: h3's error, its status on `statusCode`. */
const notFound = expect.objectContaining({ statusCode: 404 })

async function rowOf(id: string) {
  const [row] = await getTestDb().select().from(note).where(eq(note.id, id))
  return row
}

describe('noteService.list', () => {
  it('pages the notes newest first, with the page\'s meta', async () => {
    const older = await createNote({ title: 'Older', createdAt: minutesAfter(1), updatedAt: minutesAfter(1) })
    const middle = await createNote({ title: 'Middle', createdAt: minutesAfter(2), updatedAt: minutesAfter(2) })
    const newest = await createNote({ title: 'Newest', createdAt: minutesAfter(3), updatedAt: minutesAfter(3) })

    const first = await NoteService.list(getTestDb(), { page: 1, limit: 2 })
    expect(first.data.map(n => n.id)).toEqual([newest.id, middle.id])
    expect(first.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2, hasNext: true, hasPrev: false })

    const second = await NoteService.list(getTestDb(), { page: 2, limit: 2 })
    expect(second.data.map(n => n.id)).toEqual([older.id])
    expect(second.meta).toMatchObject({ page: 2, total: 3, hasNext: false, hasPrev: true })
  })

  it('answers an empty page when there are no notes', async () => {
    expect(await NoteService.list(getTestDb(), { page: 1, limit: 20 }))
      .toEqual({ data: [], meta: { page: 1, limit: 20, total: 0, totalPages: 0, hasNext: false, hasPrev: false } })
  })

  it('serializes each note\'s times as ISO strings', async () => {
    await createNote({ title: 'Stamped', body: 'b', createdAt: T0, updatedAt: minutesAfter(5) })

    const { data } = await NoteService.list(getTestDb(), { page: 1, limit: 20 })
    expect(data).toEqual([expect.objectContaining({ title: 'Stamped', body: 'b', createdAt: T0.toISOString(), updatedAt: minutesAfter(5).toISOString() })])
  })
})

describe('noteService.get', () => {
  it('reads one note by its id', async () => {
    const made = await createNote({ title: 'Read me', body: 'Its body.', createdAt: T0, updatedAt: T0 })

    expect(await NoteService.get(getTestDb(), made.id)).toEqual({
      id: made.id,
      title: 'Read me',
      body: 'Its body.',
      createdAt: T0.toISOString(),
      updatedAt: T0.toISOString(),
    })
  })

  it('refuses an id no note carries with a 404', async () => {
    await createNote()
    await expect(NoteService.get(getTestDb(), 'no-such-note')).rejects.toEqual(notFound)
  })
})

describe('noteService.create', () => {
  it('writes the note, stamped with the instant it is handed', async () => {
    const created = await NoteService.create(getTestDb(), { title: 'New', body: 'Fresh.' }, T0)

    expect(created).toMatchObject({ title: 'New', body: 'Fresh.', createdAt: T0.toISOString(), updatedAt: T0.toISOString() })
    expect(await rowOf(created.id)).toMatchObject({ title: 'New', body: 'Fresh.', createdAt: T0, updatedAt: T0 })
  })

  it('gives every note an id of its own', async () => {
    const a = await NoteService.create(getTestDb(), { title: 'A', body: '' }, T0)
    const b = await NoteService.create(getTestDb(), { title: 'B', body: '' }, T0)
    expect(a.id).not.toBe(b.id)
  })
})

describe('noteService.update', () => {
  it('changes only the fields it is given, and stamps updatedAt alone', async () => {
    const made = await createNote({ title: 'Before', body: 'Kept.', createdAt: T0, updatedAt: T0 })

    const updated = await NoteService.update(getTestDb(), made.id, { title: 'After' }, minutesAfter(10))

    expect(updated).toMatchObject({ title: 'After', body: 'Kept.', createdAt: T0.toISOString(), updatedAt: minutesAfter(10).toISOString() })
    expect(await rowOf(made.id)).toMatchObject({ title: 'After', body: 'Kept.', createdAt: T0, updatedAt: minutesAfter(10) })
  })

  it('leaves the other notes alone', async () => {
    const target = await createNote({ title: 'Target' })
    const other = await createNote({ title: 'Other' })

    await NoteService.update(getTestDb(), target.id, { body: 'Changed.' }, T0)

    expect(await rowOf(other.id)).toMatchObject({ title: 'Other', body: other.body, updatedAt: other.updatedAt })
  })

  it('refuses an id no note carries with a 404, and writes nothing', async () => {
    const made = await createNote({ title: 'Untouched' })
    await expect(NoteService.update(getTestDb(), 'no-such-note', { title: 'X' }, T0)).rejects.toEqual(notFound)
    expect(await rowOf(made.id)).toMatchObject({ title: 'Untouched' })
  })
})

describe('noteService.delete', () => {
  it('removes the row and answers its id', async () => {
    const made = await createNote()
    const kept = await createNote()

    expect(await NoteService.delete(getTestDb(), made.id)).toEqual({ id: made.id })
    expect(await rowOf(made.id)).toBeUndefined()
    expect(await rowOf(kept.id)).toBeDefined()
  })

  it('refuses an id no note carries with a 404', async () => {
    await expect(NoteService.delete(getTestDb(), 'no-such-note')).rejects.toEqual(notFound)
  })
})
