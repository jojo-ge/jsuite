import type { MaybeRefOrGetter } from 'vue'
import { useDeleteNote } from './useDeleteNote'
import { useFetchNoteDetail } from './useFetchNoteDetail'
import { useUpdateNote } from './useUpdateNote'

/**
 * The note page's flow: the note's read, the edit form over it, and the
 * delete with its confirm step. The page holds only where each action goes
 * (`onDeleted`), and binds the rest.
 */
export function useNoteEditor(id: MaybeRefOrGetter<string>, opts: { onDeleted: () => unknown }) {
  const read = useFetchNoteDetail(id)

  const title = ref('')
  const body = ref('')
  // The form starts from the note as read, and again after each save, when the
  // read refetches what the server kept (a trimmed title, say).
  watch(read.data, (note) => {
    if (note) {
      title.value = note.title
      body.value = note.body
    }
  }, { immediate: true })

  const saved = ref(false)
  const update = useUpdateNote()

  async function save() {
    saved.value = false
    const result = await update.execute(toValue(id), { title: title.value, body: body.value })
    saved.value = result !== null
  }

  const confirming = ref(false)
  const remove = useDeleteNote()

  async function confirmDelete() {
    if (await remove.execute(toValue(id)))
      await opts.onDeleted()
  }

  return {
    ...read,
    note: read.data,
    title,
    body,
    save,
    saved,
    isSaving: update.isLoading,
    saveError: update.error,
    confirming,
    confirmDelete,
    isDeleting: remove.isLoading,
    deleteError: remove.error,
  }
}
