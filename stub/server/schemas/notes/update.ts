import { z } from 'zod'
import { noteBodyField, noteTitleField } from './fields'

/**
 * A patch names at least one field. An empty one would change nothing but
 * `updatedAt`, so it is refused rather than run.
 */
export const updateNoteBodySchema = z.object({
  title: noteTitleField.optional(),
  body: noteBodyField.optional(),
}).refine(
  body => body.title !== undefined || body.body !== undefined,
  { message: 'Name at least one field to change' },
)
