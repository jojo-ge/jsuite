import type { Db } from '../database'
import type { CreateNoteInput, CreateNoteResponse } from '../types/notes/create'
import type { DeleteNoteResponse } from '../types/notes/delete'
import type { GetNoteResponse } from '../types/notes/get'
import type { ListNotesResponse } from '../types/notes/list'
import type { UpdateNoteInput, UpdateNoteResponse } from '../types/notes/update'
import type { PaginationInput } from '../types/pagination'
import { eq } from 'drizzle-orm'
import * as schema from '../database/schema'
import { notFound } from '../utils/errors'
import { NoteReads, toNoteResponse } from './note.reads'

/**
 * The note example's one service. Every method takes the database first and,
 * where it stamps a row, the instant as data (ADR-0011): the route hands in
 * `clock.now()`, so one request writes one time and a spec can pin it.
 *
 * A note belongs to nobody, so nothing here asks who is calling.
 */
export const NoteService = {
  async list(db: Db, input: PaginationInput): Promise<ListNotesResponse> {
    return NoteReads.page(db, input)
  },

  /** @throws 404 when no note carries `id`. */
  async get(db: Db, id: string): Promise<GetNoteResponse> {
    const note = await NoteReads.detail(db, id)
    if (!note)
      notFound('Note')
    return note
  },

  async create(db: Db, input: CreateNoteInput, now: Date): Promise<CreateNoteResponse> {
    const [row] = await db
      .insert(schema.note)
      .values({ id: crypto.randomUUID(), title: input.title, body: input.body, createdAt: now, updatedAt: now })
      .returning()
    return toNoteResponse(row!)
  },

  /** @throws 404 when no note carries `id`. */
  async update(db: Db, id: string, input: UpdateNoteInput, now: Date): Promise<UpdateNoteResponse> {
    const [row] = await db
      .update(schema.note)
      .set({ ...input, updatedAt: now })
      .where(eq(schema.note.id, id))
      .returning()
    if (!row)
      notFound('Note')
    return toNoteResponse(row)
  },

  /** @throws 404 when no note carries `id`. */
  async delete(db: Db, id: string): Promise<DeleteNoteResponse> {
    const [row] = await db
      .delete(schema.note)
      .where(eq(schema.note.id, id))
      .returning({ id: schema.note.id })
    if (!row)
      notFound('Note')
    return { id: row.id }
  },
}
