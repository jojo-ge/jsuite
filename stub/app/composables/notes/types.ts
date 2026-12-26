import type { UINote } from '~~/layers/ui/app/utils/types'
import type { NoteResponse } from '~~/server/types/notes/note'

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
