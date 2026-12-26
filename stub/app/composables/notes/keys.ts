/**
 * The note reads' cache keys (ADR-0002). A read uses one for its `key` and a
 * write names the ones it dirties in its `invalidate`: one source, so the two
 * never drift.
 */

/** Every page of the note list shares this key: it names the list, not the page. */
export const notesListKey = 'notes-list'

/** One note's detail read. */
export const noteKey = (id: string) => `note-${id}`
