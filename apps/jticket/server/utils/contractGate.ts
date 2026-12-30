// What may close a contract's own two tickets. The page behind them is
// contractPage.ts; this stands alone because every write of a ticket asks it.
import { createError } from 'h3'
import { CONTRACT_LABEL, DECISIONS_LABEL } from '../../app/utils/contractMarks'
import { isFinishedStatus, type Store, type Ticket } from './store'

const conflict = (statusMessage: string) => createError({ statusCode: 409, statusMessage })

export const contractPath = (key: string): string => `/projects/${key}?tab=contract`

/**
 * Refuse (409) a write that finishes a contract's decisions ticket while its
 * page still has a decision open, or its approval while the decisions are.
 * Call before saveStore.
 */
export function assertContractCanFinish(store: Store, ticket: Pick<Ticket, 'key' | 'status' | 'labels' | 'projectId'>, before: { status: Ticket['status'] } | null): void {
  if (!isFinishedStatus(ticket.status) || (before && isFinishedStatus(before.status))) return
  const project = store.projects.find((p) => p.id === ticket.projectId)
  if (!project) return
  const s = project.contract
  if (ticket.labels.includes(DECISIONS_LABEL) && s?.preparedAt && !s.settledAt) {
    throw conflict(`${s.total - s.settled} of ${project.key}'s ${s.total} contract decisions are still open — settle them on its Contract tab (${contractPath(project.key)}), which closes ${ticket.key}`)
  }
  const open = ticket.labels.includes(CONTRACT_LABEL) ? store.tickets.find((t) => t.projectId === project.id && t.labels.includes(DECISIONS_LABEL) && !isFinishedStatus(t.status)) : undefined
  if (open) throw conflict(`${project.key}'s contract can't be approved while its decisions are open (${open.key}) — settle them on its Contract tab (${contractPath(project.key)})`)
}
