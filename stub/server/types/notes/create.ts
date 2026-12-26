import type { z } from 'zod'
import type { createNoteBodySchema } from '../../schemas/notes/create'
import type { NoteResponse } from './note'

/** `POST /api/notes`'s body, as its schema parses it (ADR-0013). */
export type CreateNoteInput = z.infer<typeof createNoteBodySchema>

/** `POST /api/notes`: the note as stored. */
export type CreateNoteResponse = NoteResponse
