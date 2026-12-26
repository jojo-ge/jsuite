import type { ListNotesResponse } from '../../../types/notes/list'
import { paginationQuerySchema } from '../../../schemas/pagination'
import { NoteService } from '../../../services/note.service'

/** The notes, newest first, a page at a time: `?page=` and `?limit=` (default 1 and 20). */
export default defineApiHandler(
  async ({ query, db }): Promise<ListNotesResponse> => {
    return NoteService.list(db, query)
  },
  { query: paginationQuerySchema },
)
