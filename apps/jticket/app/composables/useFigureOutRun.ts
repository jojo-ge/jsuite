// Grill Figure-outs from the page's side: the button's and the strip's calls.
// The queue itself is auto mode with `queue: 'figure-out'` set, driven on the server
// (server/plugins/autoLoop.ts); every change lands in project.auto and
// reaches the page over /api/stream.
import type { Project, Ticket } from '~/composables/useTracker'
import type { AutoLoop } from '~/utils/autoLoop'
import { isPlanFigureOut } from '~/utils/decisionDocs'
import { FIGURE_OUT_RUN_LABEL, figureOutRunPick, type FigureOutRunTicket } from '~/utils/figureOutRun'

/** The project's tickets as the queue's readers see them — `all` so a blocker in another project still blocks. */
export function figureOutRunTicketsOf(project: Project, tickets: Ticket[], all: Ticket[]): FigureOutRunTicket[] {
  return tickets.map((t) => ({ key: t.key, status: t.status, frontier: isFrontier(t, all, project), paused: t.labels.includes('paused') }))
}

/** The open Figure-outs a press would grill, in key order — the server's own pick (it re-reads the store when asked). */
export function figureOutPickOf(project: Project, tickets: Ticket[]): string[] {
  return figureOutRunPick(tickets.map((t) => ({
    key: t.key,
    status: t.status,
    figureOut: isPlanFigureOut(t, project),
    paused: t.labels.includes('paused'),
    ours: !peerNameOf(t, project) && !t.transfer,
  })))
}

export function useFigureOutRun() {
  const { refresh } = useTracker()
  const toast = useToast()
  const busy = useState<string>('jticket-figure-out-run-busy', () => '')

  async function post(project: Project, body: Record<string, unknown>, what: string): Promise<AutoLoop | null> {
    busy.value = `${what}:${project.id}`
    try {
      const auto = await $fetch<AutoLoop>(`/api/projects/${project.id}/figure-out-run`, { method: 'POST', body })
      await refresh()
      return auto
    } catch (err: any) {
      toast.add({
        title: FIGURE_OUT_RUN_LABEL,
        description: String(err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? err),
        icon: 'i-lucide-triangle-alert',
        color: 'error',
      })
      throw err
    } finally {
      busy.value = ''
    }
  }

  return {
    busy,
    isBusy: (project: Project, what: string) => busy.value === `${what}:${project.id}`,
    // The plan's open Figure-outs, one grilling at a time — the set is fixed by this call.
    start: (p: Project) => post(p, {}, 'start'),
    // No further Figure-out starts; the grilling in flight finishes and the queue ends.
    stop: (p: Project) => post(p, { stop: true }, 'stop'),
    keepGoing: (p: Project) => post(p, { stop: false }, 'stop'),
    retry: (p: Project) => post(p, { retry: true }, 'retry'),
  }
}
