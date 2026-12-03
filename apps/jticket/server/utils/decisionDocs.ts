// A plan's Figure-out tickets, server side: recording the decision doc a
// grilling ended in, and refusing to finish one without it. The rules are
// app/utils/decisionDocs.ts; these resolve the refs a /jplan session sends,
// read the pool document the gate needs, and answer with the rule that refused.
import { createError } from 'h3'
import { readDoc } from '@jsuite/documents/store'
import { decisionDocOf, decisionDocProblem, decisionGate, isPlanFigureOut, type DecisionGate, type TicketDecisionDoc } from '../../app/utils/decisionDocs'
import { findByRef } from './ids'
import { JTICKET_PUBLIC } from './sandbox'
import { isFinishedStatus, now, type Store, type Ticket } from './store'
import type { TicketBefore } from './research'

/**
 * PATCH /api/tickets/:id {decisionDoc} — the doc (id or DOC key) the ticket's
 * decisions were written as, checked: a doc on the ticket's plan project whose
 * pool document is tagged `decision`. null or '' clears it.
 */
export async function resolveDecisionDoc(store: Store, ticket: Ticket, raw: unknown): Promise<TicketDecisionDoc | null> {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'string') throw createError({ statusCode: 400, statusMessage: 'decisionDoc is a doc key (DOC-n) or id, or null' })
  const doc = findByRef(store.docs, raw.trim())
  if (!doc) throw createError({ statusCode: 400, statusMessage: `unknown doc: ${raw} — write the decision doc with POST /api/docs first, then send its DOC key` })
  const project = store.projects.find((p) => p.id === ticket.projectId)
  const document = doc.documentKey ? await readDoc(doc.documentKey) : null
  const problem = decisionDocProblem(ticket, project, doc, document ? (document.tags ?? []) : null)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  return decisionDocOf(doc, now(), JTICKET_PUBLIC)
}

/** The decision gate for `ticket`, its decision doc's pool document looked up. */
export async function decisionGateFor(ticket: Pick<Ticket, 'key' | 'decisionDoc'>): Promise<DecisionGate> {
  const key = ticket.decisionDoc?.documentKey
  const document = key ? await readDoc(key) : null
  return decisionGate(ticket, !!document)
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
