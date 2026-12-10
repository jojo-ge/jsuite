// The claude sessions jTicket dispatched, as the pages show them — open in a
// herdr pane, closed by the session sweeper, or just gone — and Reopen, the
// way back to one: `claude --resume` in a new herdr tab, transcript loaded
// (GET /api/sessions, POST /api/sessions/:id/reopen; server/utils/sessionSweep.ts).
import { herdrErrorText } from './useHerdr'

export interface SessionLine {
  id: string
  role: string
  ticketKey: string
  tickets: string[]
  projectKey: string
  agent: string
  model: string
  dispatchedAt: string
  /** The pane it is open in now; null when it has none. */
  live: { session: string; paneId: string; status: string; agent: string } | null
  /** jTicket's close of its pane, and why. */
  closed: { at: string; reason: string } | null
  reopenedAt: string
  canReopen: boolean
  /** Why it can't be reopened ('' when it can). */
  why: string
}

interface Reopened {
  sessionId: string
  already: boolean
  session: string
  workspaceId: string
  tabId: string
  paneId: string
  agent: string
  ready: boolean
}

/** Reopen a session (or go to it, when it is open already) and bring its pane to the front. */
export function useSessionReopen(after?: () => unknown) {
  const toast = useToast()
  const busy = ref('')

  async function focus(target: { session?: string; agent?: string; tab?: string; workspace?: string }) {
    try {
      await $fetch('/api/herdr/focus', { method: 'POST', body: target })
    } catch (err) {
      toast.add({ title: 'Could not bring its pane to the front', description: herdrErrorText(err), color: 'warning' })
    }
  }

  async function goTo(line: SessionLine) {
    if (!line.live) return
    await focus({ session: line.live.session, agent: line.live.agent || line.live.paneId })
  }

  async function reopen(line: Pick<SessionLine, 'id'>) {
    if (busy.value) return
    busy.value = line.id
    try {
      const r = await $fetch<Reopened>(`/api/sessions/${line.id}/reopen`, { method: 'POST' })
      toast.add(
        r.already
          ? { title: 'Already open', description: 'Its pane is in herdr — brought to the front.', color: 'info' }
          : r.ready
            ? { title: 'Session reopened', description: 'Its transcript is loaded in a new herdr tab. It stays open until you close it.', color: 'success' }
            : { title: 'Session reopened — claude is asking something', description: 'Answer its startup screen in the pane.', color: 'warning' },
      )
      await focus({ session: r.session, agent: r.agent || r.paneId, tab: r.tabId, workspace: r.workspaceId })
      await after?.()
    } catch (err) {
      toast.add({ title: 'Could not reopen the session', description: herdrErrorText(err), color: 'error' })
    } finally {
      busy.value = ''
    }
  }

  return { busy, reopen, goTo }
}
