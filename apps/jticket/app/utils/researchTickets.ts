// A research project's tickets: each one a question, worked by one /jresearch
// session that publishes ONE findings document and records it on the ticket.
// Two facts live on such a ticket, beside the usual fields:
//
//   findingsDoc — the doc (DOC-n) its findings were published as: a doc on the
//                 ticket's own project, its pool document tagged `research`.
//                 Set with PATCH /api/tickets/:id {findingsDoc: "DOC-n"}
//                 (null clears it); the key and the reader's address are kept
//                 beside the id so the API answer is itself the link.
//   followUpOf  — the research ticket whose findings led to this one: a
//                 follow-up is a research ticket on the SAME project, filed by
//                 a session with POST /api/tickets {projectId, title,
//                 followUpOf: "TICK-n"}, and labelled FOLLOW_UP_LABEL.
//
// A research ticket finishes only through the findings gate (findingsGate):
// it has a findings document, and that document passes the documents
// package's sources check. The server refuses `done` without it, and the
// jresearch skill's script runs the same function before the session marks
// the ticket done — one rule, two callers.
//
// Client-safe: its one import is the documents package's pure sources check.
// The server (server/utils/research.ts), the ticket modal and the jresearch
// skill's script — run by plain node, which strips the types — read it alike,
// so it stays free of Nuxt auto-imports and non-erasable TypeScript.
import { checkSources, wellFormedSources, type SourcedDocument } from '@jsuite/documents/sources'

/** The findings document a research ticket's session published. */
export interface TicketFindingsDoc {
  /** The tracker doc — the id is what's looked up, the key is for display. */
  docId: string
  docKey: string
  /** Its document in the shared pool, and where the reader shows it. */
  documentKey: string
  url: string
  at: string
}

/** The research ticket a follow-up came from. */
export interface TicketFollowUpOf {
  ticketId: string
  ticketKey: string
}

/** Every follow-up research ticket carries this label. */
export const FOLLOW_UP_LABEL = 'research:follow-up'

/** The document tag a findings document must carry (`@jsuite/documents/tags`). */
export const FINDINGS_TAG = 'research'

/** Where the reader shows a pool document — `base` is this jTicket's public address (a sandbox's own). */
export const findingsUrl = (documentKey: string, base = 'https://jticket.local'): string =>
  documentKey ? `${base.replace(/\/+$/, '')}/e/${documentKey}` : ''

type ProjectLike = { id: string; key: string; mode?: string }
type DocLike = { id: string; key: string; documentKey: string; projectId: string | null }
type TicketLike = { id: string; key: string; projectId: string | null }

/**
 * Why `doc` can't be recorded as `ticket`'s findings — null when it can.
 * `tags` are its pool document's (null: the document is missing).
 */
export function findingsDocProblem(
  ticket: TicketLike,
  project: ProjectLike | null | undefined,
  doc: DocLike,
  tags: readonly string[] | null,
): string | null {
  if (project?.mode !== 'research') return `${ticket.key} is not in a research project — only a research ticket records a findings document`
  if (doc.projectId !== project.id) return `${doc.key} is not a doc on ${project.key} — publish the findings as a doc on the ticket's project (POST /api/docs {project: "${project.key}", …})`
  if (tags === null) return `${doc.key}'s document ${doc.documentKey || '(none)'} is missing from the pool`
  if (!tags.includes(FINDINGS_TAG)) return `${doc.key}'s document is not tagged "${FINDINGS_TAG}" — a findings document carries that tag (PATCH /api/documents/${doc.documentKey} {tags: ["${FINDINGS_TAG}"]})`
  return null
}

/** The record a findings document leaves on its ticket. */
export function findingsDocOf(doc: DocLike, at: string, base?: string): TicketFindingsDoc {
  return { docId: doc.id, docKey: doc.key, documentKey: doc.documentKey, url: findingsUrl(doc.documentKey, base), at }
}

/**
 * Why a ticket in `projectId` can't be a follow-up of `parent` — null when it
 * can. A follow-up stays in its parent's research project.
 */
export function followUpProblem(
  projectId: string | null,
  project: ProjectLike | null | undefined,
  parent: TicketLike,
  selfId = '',
): string | null {
  if (selfId && parent.id === selfId) return 'a ticket cannot be a follow-up of itself'
  if (!project || project.mode !== 'research') return `a follow-up is a research ticket — ${project ? `${project.key} is not a research project` : 'send the research project (projectId)'}`
  if (parent.projectId !== projectId) return `${parent.key} is not a ${project.key} ticket — a follow-up is filed on the same research project as the ticket it came from`
  return null
}

/** The labels a follow-up carries: its own, plus FOLLOW_UP_LABEL once. */
export function withFollowUpLabel(labels: readonly string[]): string[] {
  return labels.includes(FOLLOW_UP_LABEL) ? [...labels] : [...labels, FOLLOW_UP_LABEL]
}

/** The labels of a ticket that is no longer a follow-up: FOLLOW_UP_LABEL dropped. */
export function withoutFollowUpLabel(labels: readonly string[]): string[] {
  return labels.filter((l) => l !== FOLLOW_UP_LABEL)
}

/**
 * A ticket's type and labels once a PATCH has settled its follow-up:
 * `current` is the ticket as the PATCH's other fields left it, `was` its
 * followUpOf before, `next` after, `sent` whether the PATCH carried followUpOf.
 * Only a followUpOf sent in this PATCH makes the ticket research and labels
 * it, as POST does; a follow-up left as it was keeps whatever type and labels
 * the PATCH gave it — a type or labels edit is not undone. A follow-up that
 * stops being one (cleared, or moved out of its project) loses the label.
 */
export function followUpPatchKind<T extends string>(
  current: { type: T; labels: readonly string[] },
  was: TicketFollowUpOf | null | undefined,
  next: TicketFollowUpOf | null,
  sent: boolean,
): { type: T | 'research'; labels: string[] } {
  if (sent && next) return { type: 'research', labels: withFollowUpLabel(current.labels) }
  if (!next && was) return { type: current.type, labels: withoutFollowUpLabel(current.labels) }
  return { type: current.type, labels: [...current.labels] }
}

/** A stored findingsDoc as read: anything malformed reads as none. */
export function coerceFindingsDoc(v: unknown): TicketFindingsDoc | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const s = (x: unknown) => (typeof x === 'string' ? x : '')
  if (!s(r.docId)) return null
  return { docId: s(r.docId), docKey: s(r.docKey), documentKey: s(r.documentKey), url: s(r.url) || findingsUrl(s(r.documentKey)), at: s(r.at) }
}

/** A stored followUpOf as read: anything malformed reads as none. */
export function coerceFollowUpOf(v: unknown): TicketFollowUpOf | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  return typeof r.ticketId === 'string' && r.ticketId ? { ticketId: r.ticketId, ticketKey: typeof r.ticketKey === 'string' ? r.ticketKey : '' } : null
}

// ── The findings gate ───────────────────────────────────────────────────────

/** Which half of the gate a research ticket failed. */
export type FindingsGateFailure = 'no-findings-doc' | 'document-missing' | 'sources'

export type FindingsGate = { ok: true; why?: undefined; failed?: undefined } | { ok: false; failed: FindingsGateFailure; why: string }

/**
 * Whether a research ticket may finish: it has a findings document, and that
 * document passes the documents package's sources check (`checkSources` — at
 * least one well-formed source, or a no-sources reason that is real text).
 * `document` is its pool document as read — null when it is missing, ignored
 * when the ticket has none. When it can't, `failed` says which half and `why`
 * says what to do. Whether a no-sources reason is a GOOD one is the
 * operator's to judge; this only refuses a missing or placeholder one.
 */
export function findingsGate(
  ticket: { key: string; findingsDoc?: TicketFindingsDoc | null },
  document: SourcedDocument | null | undefined,
): FindingsGate {
  const f = ticket.findingsDoc
  if (!f) {
    return {
      ok: false,
      failed: 'no-findings-doc',
      why: `${ticket.key} has no findings document — publish the findings as a doc tagged "${FINDINGS_TAG}" on its project, record it (PATCH /api/tickets/${ticket.key} {findingsDoc: "DOC-n"}), then mark it done`,
    }
  }
  if (!document) {
    return { ok: false, failed: 'document-missing', why: `${ticket.key}'s findings document ${f.docKey} (${f.documentKey || 'no pool document'}) is missing — publish it again and record the new doc` }
  }
  const sources = checkSources(document)
  if (!sources.ok) return { ok: false, failed: 'sources', why: `${ticket.key}'s findings document ${f.docKey} fails the sources check: ${sources.why}` }
  return { ok: true }
}

/** The no-sources reason a findings document gives, for showing beside it — '' when it cites sources or gives none. */
export function noSourcesReasonOf(document: SourcedDocument | null | undefined): string {
  if (!document || wellFormedSources(document).length) return ''
  return typeof document.noSourcesReason === 'string' ? document.noSourcesReason.trim() : ''
}
