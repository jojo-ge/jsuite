import type { DeleteNoteResponse } from '../../../types/notes/delete'
import { idParamsSchema } from '../../../schemas/params'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ params: { id }, db }): Promise<DeleteNoteResponse> => {
    return NoteService.delete(db, id)
  },
  { params: idParamsSchema },
)
