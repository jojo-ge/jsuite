import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { notesListKey } from './keys'

/**
 * Delete a note; it answers the id of the note that is gone. The list is what
 * the write dirties. The note's own read is not named: it would refetch the note just deleted and answer `NOT_FOUND`
 * under the page that asked for the delete. The caller leaves that page, and
 * Nuxt drops the read's entry with its last consumer.
 */
export function useDeleteNote(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (id: string) => apiFetch(`/api/notes/${apiParam(id)}`, { method: 'DELETE' }).then(gone => gone.id),
    { invalidate: notesListKey, label: 'useDeleteNote', ...surface },
  )
}
