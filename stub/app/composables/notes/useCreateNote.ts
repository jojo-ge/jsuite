import type { CreateNoteInput } from '~~/server/types/notes/create'
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { notesListKey } from './keys'
import { toNote } from './types'

/**
 * Make a note. A new note is the newest, so it lands on the list's first page:
 * the list is what the write dirties.
 */
export function useCreateNote(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (input: CreateNoteInput) => apiFetch('/api/notes', { method: 'POST', body: input }).then(toNote),
    { invalidate: notesListKey, label: 'useCreateNote', ...surface },
  )
}
