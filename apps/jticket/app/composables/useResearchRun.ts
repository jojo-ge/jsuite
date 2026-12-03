// Run research from the page's side: the button's calls, and a research
// project's tickets read the way the run reads them. The run itself is auto
// mode with `queue: 'research'` set, driven on the server (server/plugins/autoLoop.ts);
// every change lands in project.auto and reaches the page over /api/stream.
import type { Project, Ticket } from '~/composables/useTracker'
import type { AutoLoop } from '~/utils/autoLoop'
import type { ResearchRunTicket } from '~/utils/researchRun'

/** The project's tickets as the run's readers see them — `all` so a blocker in another project still blocks. */
export function researchRunTicketsOf(project: Project, tickets: Ticket[], all: Ticket[]): ResearchRunTicket[] {
  return tickets.map((t) => ({
    key: t.key,
    status: t.status,
    hitl: heldFromAgents(project.mode, t),
    frontier: isFrontier(t, all, project),
    createdAt: t.createdAt,
  }))
}

export function useResearchRun() {
  const { refresh } = useTracker()
  const toast = useToast()
  const busy = useState<string>('jticket-research-run-busy', () => '')

  async function post(project: Project, body: Record<string, unknown>, what: string): Promise<AutoLoop | null> {
    busy.value = `${what}:${project.id}`
    try {
      const auto = await $fetch<AutoLoop>(`/api/projects/${project.id}/research-run`, { method: 'POST', body })
      await refresh()
      return auto
    } catch (err: any) {
      toast.add({
        title: 'Run research',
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
    // Every ticket open right now, 4 sessions at once — the set is fixed by this call.
    start: (p: Project) => post(p, {}, 'start'),
    // No further ticket starts; the sessions in flight finish and the run ends.
    stop: (p: Project) => post(p, { stop: true }, 'stop'),
    keepGoing: (p: Project) => post(p, { stop: false }, 'stop'),
    retry: (p: Project) => post(p, { retry: true }, 'retry'),
    // The last run's follow-ups are seen and aren't being run now.
    dismiss: (p: Project) => post(p, { dismiss: true }, 'dismiss'),
  }
}
