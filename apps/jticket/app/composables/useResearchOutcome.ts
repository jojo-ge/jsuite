// Produce outcome from the page's side: read what the confirmation shows,
// confirm, cancel. The session and its record live on the server
// (server/utils/researchOutcome.ts); every change lands in
// project.researchOutcomes and reaches the page over /api/stream.
import type { Project } from '~/composables/useTracker'
import type { OutcomeConfirmation, OutcomeRecord, OutcomeSession } from '~/utils/researchOutcome'

export type OutcomeView = OutcomeConfirmation & { running: OutcomeSession | null; records: OutcomeRecord[] }

export function useResearchOutcome() {
  const { refresh } = useTracker()
  const toast = useToast()
  const busy = useState<string>('jticket-research-outcome-busy', () => '')

  async function call<T>(project: Project, what: string, run: () => Promise<T>): Promise<T | null> {
    busy.value = `${what}:${project.id}`
    try {
      const res = await run()
      await refresh()
      return res
    } catch (err: any) {
      toast.add({
        title: 'Produce outcome',
        description: String(err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? err),
        icon: 'i-lucide-triangle-alert',
        color: 'error',
      })
      return null
    } finally {
      busy.value = ''
    }
  }

  return {
    busy,
    isBusy: (project: Project, what: string) => busy.value === `${what}:${project.id}`,
    // What the confirmation shows — nothing is dispatched by reading it.
    read: (p: Project) => $fetch<OutcomeView>(`/api/projects/${p.id}/outcome`),
    // The operator's confirmation: the one call that dispatches the session.
    confirm: (p: Project) => call(p, 'start', () => $fetch(`/api/projects/${p.id}/outcome`, { method: 'POST', body: { confirm: true } })),
    cancel: (p: Project) => call(p, 'cancel', () => $fetch(`/api/projects/${p.id}/outcome`, { method: 'DELETE' })),
  }
}
