import type { CreateNoteResponse } from '../../../types/notes/create'
import { createNoteBodySchema } from '../../../schemas/notes/create'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ body, db, clock }): Promise<CreateNoteResponse> => {
    return NoteService.create(db, body, clock.now())
  },
  { body: createNoteBodySchema },
)
