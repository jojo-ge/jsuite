import type { MaybeRefOrGetter } from 'vue'
import { ErrorCode } from '~~/shared/api-error'
import { noteKey } from './keys'
import { toNote } from './types'

/**
 * One note, by the id in the route. The id is a route param, decoded by
 * vue-router, so it goes into the URL through `apiParam`: a made-up link
 * carrying a `/` or a `..` stays one segment and names no other route.
 *
 * A plain `useQuery`, because a `[id]` route's param is never empty: the
 * read can fire at once. An id that resolves late (derived from another read)
 * must not fire `/api/notes/` while it is still empty; that read needs a
 * gated factory, which the stub does not have yet.
 *
 * `isGone` is the read's one branch on a refusal: the note no longer exists
 * (deleted in another tab, or a link to one that never did). It reads the
 * error's code, never its status — a proxy answers 404s of its own, with no
 * code, and those are a fault to retry, not a note that is gone.
 */
export function useFetchNoteDetail(id: MaybeRefOrGetter<string>) {
  const read = useQuery({
    url: () => `/api/notes/${apiParam(toValue(id))}`,
    key: () => noteKey(toValue(id)),
    transform: toNote,
    label: 'useFetchNoteDetail',
  })

  const isGone = computed(() => read.error.value?.code === ErrorCode.NOT_FOUND)

  return { ...read, isGone }
}
