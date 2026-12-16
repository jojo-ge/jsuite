// The backlog's actions, shared by its page and an item's own page: write one
// down, reword it, copy it to take it elsewhere, drop it. None of them starts
// anything; promoting is the `jpromote` skill's. Rules: ~/utils/backlog.ts.
import type { Project } from '~/composables/useTracker'

export function useBacklog() {
  const { createProject, updateProject, deleteProject } = useTracker()
  const toast = useToast()

  /** Runs `action`; false, with the reason in a toast, when it was refused. */
  async function attempt(what: string, action: () => Promise<unknown>): Promise<boolean> {
    try {
      await action()
      return true
    } catch (err: any) {
      toast.add({ title: what, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error', icon: 'i-lucide-triangle-alert' })
      return false
    }
  }

  const add = (item: { title: string; description: string; repo: string }) =>
    attempt('Could not add it to the backlog', () => createProject({ mode: 'backlog', ...item }))

  const reword = (item: Project, words: { title: string; description: string }) =>
    attempt(`Could not save ${item.key}`, () => updateProject(item.id, words))

  async function remove(item: Project): Promise<boolean> {
    const kept = item.promotedTo ? ` ${item.promotedTo.key} stays as it is.` : ''
    if (!confirm(`Delete ${item.key} — ${item.title}?${kept}`)) return false
    return attempt(`Could not delete ${item.key}`, () => deleteProject(item.id))
  }

  async function copy(item: Project) {
    const text = backlogCopyText(item, window.location.origin)
    try {
      await navigator.clipboard.writeText(text)
      toast.add({ title: `${item.key} copied`, description: 'Paste it into any chat.', icon: 'i-lucide-clipboard-check', color: 'success' })
    } catch {
      // Refused (an insecure origin, a denied prompt): show it, to copy by hand.
      toast.add({ title: 'Could not copy', description: text, icon: 'i-lucide-clipboard-x', color: 'warning' })
    }
  }

  return { add, reword, remove, copy }
}
