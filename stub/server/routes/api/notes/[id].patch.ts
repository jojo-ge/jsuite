import type { UpdateNoteResponse } from '../../../types/notes/update'
import { updateNoteBodySchema } from '../../../schemas/notes/update'
import { idParamsSchema } from '../../../schemas/params'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ params: { id }, body, db, clock }): Promise<UpdateNoteResponse> => {
    return NoteService.update(db, id, body, clock.now())
  },
  { params: idParamsSchema, body: updateNoteBodySchema },
)
