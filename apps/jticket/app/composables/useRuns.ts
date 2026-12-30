// Every run in the selected codebase, read off the tracker — what the Running
// page (/running) draws as cards and the sidebar's Running badge counts. Every
// project type is read (projectRun decides, per type, what counts as a run:
// review projects too, never a monitor or the TODO list), so this reads the
// scoped projects, not the board's.
import type { Ticket } from '~/composables/useTracker'
import { isDraftTicket } from '~/utils/ticketDraft'
import { projectRun, sortRuns, type ProjectRun } from '~/utils/projectRuns'

export function useRuns() {
  const { scopedProjects, scopedTickets, scopedPrs } = useCodebase()
  // Blockers may sit in any project, of any codebase.
  const { tickets: allTickets } = useTracker()

  // A plan's ticket-plan drafts aren't work yet — they count nowhere until approve moves them.
  const ticketsByProject = computed(() => {
    const by = new Map<string, Ticket[]>()
    for (const t of scopedTickets.value) {
      if (!t.projectId || isDraftTicket(t)) continue
      const list = by.get(t.projectId)
      if (list) list.push(t)
      else by.set(t.projectId, [t])
    }
    return by
  })
  const ticketsFor = (projectId: string): Ticket[] => ticketsByProject.value.get(projectId) ?? []

  // The ones standing still for the human first, then the manual order.
  const runs = computed<ProjectRun[]>(() =>
    sortRuns(scopedProjects.value.flatMap((p) => projectRun(p, ticketsFor(p.id), scopedPrs.value, allTickets.value) ?? [])),
  )
  const waitingOnYou = computed(() => runs.value.filter((r) => r.needsYou).length)

  return { runs, waitingOnYou, ticketsFor, tickets: scopedTickets }
}
