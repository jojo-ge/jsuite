import { z } from 'zod'
import { noteBodyField, noteTitleField } from './fields'

export const createNoteBodySchema = z.object({
  title: noteTitleField,
  body: noteBodyField.default(''),
})
