import type { Db } from '../database'
import type { NoteRow } from '../types/models'
import type { ListNotesResponse } from '../types/notes/list'
import type { NoteResponse } from '../types/notes/note'
import type { PaginationInput } from '../types/pagination'
import { desc, eq } from 'drizzle-orm'
import * as schema from '../database/schema'
import { paginate } from '../utils/pagination'
import { useTransaction } from '../utils/transaction'

/**
 * The read half of `NoteService` (ADR-0008): each read is `(db, params) →`
 * the answer the route sends, and `toNoteResponse` is the one serializer every
 * note answer goes through, the writes' included. The not-found refusal stays
 * in the service, which decides what a missing note means.
 */
export const NoteReads = {
  /**
   * A page of notes, newest first, with its `meta`. The page and the total are
   * two statements, so they run in one read-only `repeatable read`
   * transaction: a note created between them cannot make the total disagree
   * with the page.
   */
  async page(db: Db, input: PaginationInput): Promise<ListNotesResponse> {
    const { data, meta } = await useTransaction(db, async (tx) => {
      const query = tx.select().from(schema.note).orderBy(desc(schema.note.createdAt), desc(schema.note.id)).$dynamic()
      return paginate(tx, query, schema.note, input)
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })

    return { data: data.map(toNoteResponse), meta }
  },

  /** The note with this id as it crosses the wire, or null when there is none. */
  async detail(db: Db, id: string): Promise<NoteResponse | null> {
    const [row] = await db.select().from(schema.note).where(eq(schema.note.id, id)).limit(1)
    return row ? toNoteResponse(row) : null
  },
}

/**
 * A row as it crosses the wire: each `Date` serialized here, at the boundary,
 * so the response type can say `string` and be true (ADR-0012).
 */
export function toNoteResponse(row: NoteRow): NoteResponse {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}
