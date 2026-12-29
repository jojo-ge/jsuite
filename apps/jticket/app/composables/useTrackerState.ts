// useTracker(): the tracker's records as the pages hold them, and the calls that
// change them. On its own because it needs Nuxt's app-side auto-imports: the
// types and helpers of useTracker.ts are read by server code too, whose
// typecheck has none of them.
import { isPaused, type Doc, type LocalPr, type Project, type Ticket } from './useTracker'

// How long a ticket stays ringed after it moves under you.
export const CHANGE_HIGHLIGHT_MS = 10_000

export function useTracker() {
  const projects = useState<Project[]>('jticket-projects', () => [])
  const tickets = useState<Ticket[]>('jticket-tickets', () => [])
  const docs = useState<Doc[]>('jticket-docs', () => [])
  const prs = useState<LocalPr[]>('jticket-prs', () => [])
  // Ids of tickets that moved in the last live update (see useLiveTracker).
  // Cards ring themselves while an id is in here, so a change somebody *else*
  // made — an agent, another tab — is visible without re-reading the board.
  // Entries expire on their own; nothing has to clear them.
  const changed = useState<Record<string, number>>('jticket-changed', () => ({}))

  // Replaced wholesale rather than mutated: useState is backed by Nuxt's
  // *shallow*-reactive payload state, so writing a key into the object it holds
  // changes nothing on screen — only setting .value does.
  function markChanged(ids: string[]) {
    if (!ids.length) return
    const at = Date.now()
    const next = { ...changed.value }
    for (const id of ids) next[id] = at
    changed.value = next

    for (const id of ids) {
      // Keyed on `at` so a ticket that moves again mid-fade keeps the newer
      // highlight instead of having it cut short by the older timer.
      setTimeout(() => {
        if (changed.value[id] !== at) return
        const after = { ...changed.value }
        delete after[id]
        changed.value = after
      }, CHANGE_HIGHLIGHT_MS)
    }
  }

  async function refresh() {
    const [p, t, d, pr] = await Promise.all([
      $fetch<Project[]>('/api/projects'),
      $fetch<Ticket[]>('/api/tickets'),
      $fetch<Doc[]>('/api/docs'),
      $fetch<LocalPr[]>('/api/prs'),
    ])
    projects.value = p
    tickets.value = t
    docs.value = d
    prs.value = pr
  }

  // ── Projects ──
  async function createProject(input: Partial<Project>) {
    const created = await $fetch<Project>('/api/projects', { method: 'POST', body: input })
    await refresh()
    return created
  }
  // Answers the PATCH: the project, plus `connect` when a slot variable set or
  // changed dispatched the connect session (TICK-1307).
  async function updateProject(id: string, input: Partial<Project>) {
    const res = await $fetch<Project & { connect?: { dispatched: boolean; why: string } }>(`/api/projects/${id}`, { method: 'PATCH', body: input })
    await refresh()
    return res
  }
  // Drag-to-reorder: renumber a list, top first. Applied locally first so the
  // dropped row doesn't snap back while the write lands.
  async function reorderProjects(ids: string[]) {
    const at = new Map(ids.map((id, i) => [id, i]))
    projects.value = projects.value.map((p) => (at.has(p.id) ? { ...p, position: at.get(p.id)! } : p))
    await $fetch('/api/projects/order', { method: 'PUT', body: { ids } })
    await refresh()
  }
  async function deleteProject(id: string) {
    await $fetch(`/api/projects/${id}`, { method: 'DELETE' })
    await refresh()
  }

  // ── Tickets ──
  async function createTicket(input: Partial<Ticket>) {
    await $fetch('/api/tickets', { method: 'POST', body: input })
    await refresh()
  }
  async function updateTicket(id: string, input: Partial<Ticket>) {
    await $fetch(`/api/tickets/${id}`, { method: 'PATCH', body: input })
    await refresh()
  }
  // Pause / unpause for the auto loop — flips the 'paused' label, nothing else.
  async function togglePaused(t: Ticket) {
    const labels = isPaused(t) ? t.labels.filter((l) => l !== 'paused') : [...t.labels, 'paused']
    await updateTicket(t.id, { labels })
  }
  async function deleteTicket(id: string) {
    await $fetch(`/api/tickets/${id}`, { method: 'DELETE' })
    await refresh()
  }
  async function addComment(ticketId: string, input: { author: string; body: string }) {
    await $fetch(`/api/tickets/${ticketId}/comments`, { method: 'POST', body: input })
    await refresh()
  }
  async function deleteComment(ticketId: string, commentId: string) {
    await $fetch(`/api/tickets/${ticketId}/comments/${commentId}`, { method: 'DELETE' })
    await refresh()
  }

  // ── Docs ──
  async function createDoc(input: Partial<Doc>): Promise<Doc> {
    const doc = await $fetch<Doc>('/api/docs', { method: 'POST', body: input })
    await refresh()
    return doc
  }
  async function updateDoc(id: string, input: Partial<Doc>) {
    await $fetch(`/api/docs/${id}`, { method: 'PATCH', body: input })
    await refresh()
  }
  async function deleteDoc(id: string) {
    await $fetch(`/api/docs/${id}`, { method: 'DELETE' })
    await refresh()
  }

  return {
    projects,
    tickets,
    docs,
    prs,
    changed,
    markChanged,
    refresh,
    createProject,
    updateProject,
    reorderProjects,
    deleteProject,
    createTicket,
    updateTicket,
    togglePaused,
    deleteTicket,
    addComment,
    deleteComment,
    createDoc,
    updateDoc,
    deleteDoc,
  }
}
