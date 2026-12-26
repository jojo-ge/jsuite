import type { InferInsertModel, InferSelectModel } from 'drizzle-orm'
import type { note } from '../database/schema'

/** Row shape for `note` (Drizzle select). Not a wire type: dates here are `Date`. */
export type NoteRow = InferSelectModel<typeof note>
export type NewNote = InferInsertModel<typeof note>
