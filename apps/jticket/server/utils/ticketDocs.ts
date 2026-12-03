// A tagged doc recorded on a ticket, server side — resolving the ref a session
// sends and reading the pool document a gate needs. The rules are
// app/utils/ticketDocs.ts; research.ts (findings documents) and
// decisionDocs.ts (decision docs) call these with their kind.
import { createError } from 'h3'
import { readDoc } from '@jsuite/documents/store'
import { ticketDocOf, ticketDocProblem, type TicketDoc, type TicketDocKind } from '../../app/utils/ticketDocs'
import { findByRef } from './ids'
import { JTICKET_PUBLIC } from './sandbox'
import { now, type Store, type Ticket } from './store'

/**
 * PATCH /api/tickets/:id {<kind.field>} — the doc (id or DOC key) to record on
 * the ticket as `kind`, checked: a doc on the ticket's project of the kind's
 * mode, whose pool document carries the kind's tag. null or '' clears it; a
 * ref that fails the check is a 400 naming the rule.
 */
export async function resolveTicketDoc(store: Store, ticket: Ticket, raw: unknown, kind: TicketDocKind): Promise<TicketDoc | null> {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'string') throw createError({ statusCode: 400, statusMessage: `${kind.field} is a doc key (DOC-n) or id, or null` })
  const doc = findByRef(store.docs, raw.trim())
  if (!doc) throw createError({ statusCode: 400, statusMessage: `unknown doc: ${raw} — ${kind.makeIt} with POST /api/docs first, then send its DOC key` })
  const project = store.projects.find((p) => p.id === ticket.projectId)
  const document = doc.documentKey ? await readDoc(doc.documentKey) : null
  const problem = ticketDocProblem(kind, ticket, project, doc, document ? (document.tags ?? []) : null)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  return ticketDocOf(doc, now(), JTICKET_PUBLIC)
}

/** The pool document a recorded doc points at — null when there is no record or the document is gone. */
export async function recordedDocument(record: TicketDoc | null | undefined): Promise<Awaited<ReturnType<typeof readDoc>> | null> {
  const key = record?.documentKey
  return key ? await readDoc(key) : null
}
