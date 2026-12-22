import type { z } from 'zod'
import type { updateNoteBodySchema } from '../../schemas/notes/update'
import type { NoteResponse } from './note'

/** `PATCH /api/notes/:id`'s body, as its schema parses it (ADR-0013). */
export type UpdateNoteInput = z.infer<typeof updateNoteBodySchema>

/** `PATCH /api/notes/:id`: the note after the edit. */
export type UpdateNoteResponse = NoteResponse
