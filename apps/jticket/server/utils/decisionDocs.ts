// A plan's Figure-out tickets, server side: recording the decision doc a
// grilling ended in, and refusing to finish one without it. The rules are
// app/utils/decisionDocs.ts; these resolve the refs a /jplan session sends,
// read the pool document the gate needs, and answer with the rule that refused.
import { createError } from 'h3'
import { DECISION_DOC, decisionGate, isPlanFigureOut, type DecisionGate, type TicketDecisionDoc } from '../../app/utils/decisionDocs'
import { isFinishedStatus, type Store, type Ticket } from './store'
import type { TicketBefore } from './research'
import { recordedDocument, resolveTicketDoc } from './ticketDocs'

/**
 * PATCH /api/tickets/:id {decisionDoc} — the doc (id or DOC key) the ticket's
 * decisions were written as, checked: a doc on the ticket's plan project whose
 * pool document is tagged `decision`. null or '' clears it.
 */
export function resolveDecisionDoc(store: Store, ticket: Ticket, raw: unknown): Promise<TicketDecisionDoc | null> {
  return resolveTicketDoc(store, ticket, raw, DECISION_DOC)
}

/** The decision gate for `ticket`, its decision doc's pool document looked up. */
export async function decisionGateFor(ticket: Pick<Ticket, 'key' | 'decisionDoc'>): Promise<DecisionGate> {
  return decisionGate(ticket, !!(await recordedDocument(ticket.decisionDoc)))
}

/**
 * Whether a write finishes a plan's Figure-out ticket: it ends the write in a
 * finished status as a Figure-out ticket of a plan (isPlanFigureOut), and
 * either was open before or has just moved into that plan. One already
 * finished there (a resolution edit with `done` sent again) is not finishing.
 */
export function finishesPlanFigureOut(
  store: Store,
  ticket: Pick<Ticket, 'key' | 'title' | 'type' | 'labels' | 'plannedFor' | 'status' | 'projectId'>,
  before: TicketBefore,
): boolean {
  if (!isFinishedStatus(ticket.status)) return false
  const project = ticket.projectId ? store.projects.find((p) => p.id === ticket.projectId) : undefined
  if (!isPlanFigureOut(ticket, project)) return false
  return !before || !isFinishedStatus(before.status) || before.projectId !== ticket.projectId
}

/**
 * Refuse (409, with the gate's reason) a write that would finish a plan's
 * Figure-out ticket without its decision doc. Call before saveStore — nothing
 * is written. Every other ticket finishes as before.
 */
export async function assertDecisionCanFinish(
  store: Store,
  ticket: Pick<Ticket, 'key' | 'title' | 'type' | 'labels' | 'plannedFor' | 'status' | 'projectId' | 'decisionDoc'>,
  before: TicketBefore,
): Promise<void> {
  if (!finishesPlanFigureOut(store, ticket, before)) return
  // Created (or imported) finished: it can't have a decision doc yet.
  const gate: DecisionGate = before
    ? await decisionGateFor(ticket)
    : { ok: false, failed: 'no-decision-doc', why: `a plan's Figure-out ticket can't be created ${ticket.status} — create it open, record its decision doc (PATCH {decisionDoc: "DOC-n"}), then mark it done` }
  if (!gate.ok) throw createError({ statusCode: 409, statusMessage: gate.why.slice(0, 900), data: { failed: gate.failed, why: gate.why } })
}
