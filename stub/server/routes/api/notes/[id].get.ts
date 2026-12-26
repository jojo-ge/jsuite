import type { GetNoteResponse } from '../../../types/notes/get'
import { idParamsSchema } from '../../../schemas/params'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ params: { id }, db }): Promise<GetNoteResponse> => {
    return NoteService.get(db, id)
  },
  { params: idParamsSchema },
)
