import type { UINote } from '~~/layers/ui/app/utils/types'
import type { NoteResponse } from '~~/server/types/notes/note'

/**
 * The bodies the note's writes send, as the routes' schemas take them. The one
 * file a server type is imported into on the client is this one; a mutation
 * imports them from here.
 */
export type { CreateNoteInput } from '~~/server/types/notes/create'
export type { UpdateNoteInput } from '~~/server/types/notes/update'

/**
 * The one place a note response becomes what the screens show. The UI layer
 * never sees `NoteResponse` (ADR-0004), so a change to the wire stops here.
 */
export function toNote(raw: NoteResponse): UINote {
  return {
    id: raw.id,
    title: raw.title,
    body: raw.body,
    updatedAt: raw.updatedAt,
  }
}
