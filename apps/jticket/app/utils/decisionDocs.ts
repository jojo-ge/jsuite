// A plan's Figure-out tickets and the decision docs they end in.
//
// A plan's tickets are Figure-out bundles: "Figure out: account deletion" is a
// feature's worth of related decisions, grilled with the human in one sitting
// (/jplan). Working one ends in a **decision doc** on the plan — a doc whose
// pool document is tagged `decision` — saying what was decided, why, and what
// it rules out. That doc is the decision's one home: the ticket's resolution
// links it, the map's Decisions so far gists it, later steps read it, and the
// plan's last step turns it into an ADR.
//
//   decisionDoc — the doc (DOC-n) a Figure-out ticket's decisions were written
//                 as: a doc on the ticket's own plan project, tagged `decision`.
//                 Set with PATCH /api/tickets/:id {decisionDoc: "DOC-n"} (null
//                 clears it); the key and the reader's address are kept beside
//                 the id so the API answer is itself the link.
//
// A plan's Figure-out ticket finishes only with its decision doc
// (decisionGate); the server refuses `done` without it. A ticket ruled out of
// scope (labelled OUT_OF_SCOPE_LABEL) and a ticket-plan draft are exempt —
// neither is a decision walked on the route.
//
// Client-safe and pure: the server (server/utils/decisionDocs.ts), the ticket
// modal and the plan's Overview read it alike.
import { isDecisionGrilling } from './prompts'
import { findingsUrl } from './researchTickets'

/** The decision doc a plan's Figure-out ticket ended in. */
export interface TicketDecisionDoc {
  /** The tracker doc — the id is what's looked up, the key is for display. */
  docId: string
  docKey: string
  /** Its document in the shared pool, and where the reader shows it. */
  documentKey: string
  url: string
  at: string
}

/** The document tag a decision doc must carry (`@jsuite/documents/tags`). */
export const DECISION_TAG = 'decision'

/** A plan ticket closed because it sits past the destination (the jplan skill's label). */
export const OUT_OF_SCOPE_LABEL = 'plan:out-of-scope'

type ProjectLike = { id: string; key: string; mode?: string }
type DocLike = { id: string; key: string; documentKey: string; projectId: string | null }
type TicketLike = {
  key: string
  title?: string
  type?: string
  labels?: readonly string[]
  plannedFor?: string | null
}

/**
 * Whether `ticket` is a plan's Figure-out ticket — one that finishes only
 * with a decision doc: on a plan project, a Figure-out ticket (titled
 * "Figure out: …", or a HITL `decision` ticket — isDecisionGrilling), not a
 * ticket-plan draft and not ruled out of scope.
 */
export function isPlanFigureOut(ticket: TicketLike, project: { mode?: string } | null | undefined): boolean {
  if (project?.mode !== 'plan') return false
  if (ticket.plannedFor) return false
  const labels = ticket.labels ?? []
  if (labels.includes(OUT_OF_SCOPE_LABEL)) return false
  return isDecisionGrilling({ labels: [...labels], type: ticket.type as never, title: ticket.title })
}

/**
 * Why `doc` can't be recorded as `ticket`'s decision doc — null when it can.
 * `tags` are its pool document's (null: the document is missing).
 */
export function decisionDocProblem(
  ticket: TicketLike,
  project: ProjectLike | null | undefined,
  doc: DocLike,
  tags: readonly string[] | null,
): string | null {
  if (project?.mode !== 'plan') return `${ticket.key} is not in a plan project — only a plan's ticket records a decision doc`
  if (doc.projectId !== project.id) return `${doc.key} is not a doc on ${project.key} — write the decision doc on the plan (POST /api/docs {project: "${project.key}", tags: ["${DECISION_TAG}"], …})`
  if (tags === null) return `${doc.key}'s document ${doc.documentKey || '(none)'} is missing from the pool`
  if (!tags.includes(DECISION_TAG)) return `${doc.key}'s document is not tagged "${DECISION_TAG}" — a decision doc carries that tag (PATCH /api/documents/${doc.documentKey} {tags: ["${DECISION_TAG}"]})`
  return null
}

/** The record a decision doc leaves on its ticket. */
export function decisionDocOf(doc: DocLike, at: string, base?: string): TicketDecisionDoc {
  return { docId: doc.id, docKey: doc.key, documentKey: doc.documentKey, url: findingsUrl(doc.documentKey, base), at }
}

/** A stored decisionDoc as read: anything malformed reads as none. */
export function coerceDecisionDoc(v: unknown): TicketDecisionDoc | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const s = (x: unknown) => (typeof x === 'string' ? x : '')
  if (!s(r.docId)) return null
  return { docId: s(r.docId), docKey: s(r.docKey), documentKey: s(r.documentKey), url: s(r.url) || findingsUrl(s(r.documentKey)), at: s(r.at) }
}

// ── The decision gate ───────────────────────────────────────────────────────

/** Why a plan's Figure-out ticket failed the gate. */
export type DecisionGateFailure = 'no-decision-doc' | 'document-missing'

export type DecisionGate = { ok: true; why?: undefined; failed?: undefined } | { ok: false; failed: DecisionGateFailure; why: string }

/**
 * Whether a plan's Figure-out ticket may finish: it has a decision doc, and
 * that doc's pool document is still there. `documentExists` is whether the
 * pool document was found — ignored when the ticket has none. When it can't,
 * `failed` says why and `why` says what to do.
 */
export function decisionGate(
  ticket: { key: string; decisionDoc?: TicketDecisionDoc | null },
  documentExists: boolean,
): DecisionGate {
  const d = ticket.decisionDoc
  if (!d) {
    return {
      ok: false,
      failed: 'no-decision-doc',
      why:
        `${ticket.key} is a Figure-out ticket with no decision doc — write what was decided, why, and what it rules out ` +
        `as a doc tagged "${DECISION_TAG}" on its plan, record it (PATCH /api/tickets/${ticket.key} {decisionDoc: "DOC-n"}), ` +
        `link it from the resolution, then mark it done. A ticket ruled out of scope is closed with the "${OUT_OF_SCOPE_LABEL}" label in the same PATCH`,
    }
  }
  if (!documentExists) {
    return { ok: false, failed: 'document-missing', why: `${ticket.key}'s decision doc ${d.docKey} (${d.documentKey || 'no pool document'}) is missing — write it again and record the new doc` }
  }
  return { ok: true }
}

// ── The plan's decisions, beside the tickets that made them ─────────────────

export interface PlanDecisionRow {
  /** The Figure-out ticket. */
  ticketId: string
  ticketKey: string
  ticketTitle: string
  finished: boolean
  /** Its decision doc — null while the ticket has none yet. */
  doc: { docKey: string; title: string; url: string } | null
}

/**
 * A plan's decisions, one row per Figure-out ticket in key order: each with
 * the decision doc it ended in (titled from `docs` when the doc is there, by
 * its key otherwise), or none yet. A ticket with a decision doc is listed
 * whatever its title — the doc is what makes it a decision.
 */
export function planDecisionRows(
  project: { id: string; mode?: string },
  tickets: readonly (TicketLike & { id: string; projectId: string | null; status: string; decisionDoc?: TicketDecisionDoc | null })[],
  docs: readonly { id: string; key: string; title: string }[],
  isFinished: (status: string) => boolean,
): PlanDecisionRow[] {
  const n = (k: string) => Number(k.split('-').pop()) || 0
  return tickets
    .filter((t) => t.projectId === project.id && (t.decisionDoc || isPlanFigureOut(t, project)))
    .sort((a, b) => n(a.key) - n(b.key))
    .map((t) => {
      const d = t.decisionDoc
      const doc = d ? docs.find((x) => x.id === d.docId) : undefined
      return {
        ticketId: t.id,
        ticketKey: t.key,
        ticketTitle: t.title ?? '',
        finished: isFinished(t.status),
        doc: d ? { docKey: d.docKey, title: doc?.title || d.docKey, url: d.url } : null,
      }
    })
}
