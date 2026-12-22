import type { UpdateNoteInput } from '~~/server/types/notes/update'
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { noteKey, notesListKey } from './keys'
import { toNote } from './types'

/**
 * Edit a note. The edit dirties the note's own read and its card in the list,
 * which shows the title, the body and the time it changed.
 */
export function useUpdateNote(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (id: string, input: UpdateNoteInput) =>
      apiFetch(`/api/notes/${apiParam(id)}`, { method: 'PATCH', body: input }).then(toNote),
    { invalidate: ([id]) => [noteKey(id), notesListKey], label: 'useUpdateNote', ...surface },
  )
}
