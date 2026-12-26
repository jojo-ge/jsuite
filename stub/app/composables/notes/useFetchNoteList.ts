import { notesListKey } from './keys'
import { toNote } from './types'

/**
 * The notes, newest first, three to a page: small enough that the five the
 * seed makes already span two pages.
 */
export function useFetchNoteList() {
  return usePaginatedQuery({
    url: '/api/notes',
    key: notesListKey,
    transform: toNote,
    label: 'useFetchNoteList',
    limit: 3,
  })
}
