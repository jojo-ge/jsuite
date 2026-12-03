// A tagged doc recorded on a ticket — the one shape behind a research
// ticket's findings document (researchTickets.ts) and a plan Figure-out
// ticket's decision doc (decisionDocs.ts).
//
// Such a ticket names a doc (DOC-n) on its own project whose pool document
// carries a given tag; the record keeps the doc's key and the reader's address
// beside its id, so the API answer is itself the link. Each kind is a
// TicketDocKind — the project mode it belongs to, the tag, and the words its
// refusals use — and the record, its coercion and the doc check are written
// once, here.
//
// Client-safe and pure, and free of non-erasable TypeScript: the jresearch
// skill's script loads researchTickets.ts — and so this file — with plain node.

/** The doc a ticket recorded: findings, a decision, … */
export interface TicketDoc {
  /** The tracker doc — the id is what's looked up, the key is for display. */
  docId: string
  docKey: string
  /** Its document in the shared pool, and where the reader shows it. */
  documentKey: string
  url: string
  at: string
}

/** One kind of recorded doc: where it may live and how its refusals read. */
export interface TicketDocKind {
  /** The ticket field it is recorded in, and PATCHed through — e.g. `findingsDoc`. */
  field: string
  /** The project mode whose tickets record it. */
  mode: string
  /** The document tag it must carry (`@jsuite/documents/tags`). */
  tag: string
  /** "is not in {projectNoun}" — e.g. `a research project`. */
  projectNoun: string
  /** "only {recorder} records {docNoun}" — e.g. `a research ticket`. */
  recorder: string
  /** Its name with an article — e.g. `a findings document`. */
  docNoun: string
  /** How the doc is made before it is recorded — e.g. `publish the findings`. */
  makeIt: string
  /** What to do when the doc sits on another project, `projectKey` being the ticket's. */
  wrongProjectHint: (projectKey: string) => string
}

type ProjectLike = { id: string; key: string; mode?: string }
type DocLike = { id: string; key: string; documentKey: string; projectId: string | null }

/** Where the reader shows a pool document — `base` is this jTicket's public address (a sandbox's own). */
export const docReaderUrl = (documentKey: string, base = 'https://jticket.local'): string =>
  documentKey ? `${base.replace(/\/+$/, '')}/e/${documentKey}` : ''

/**
 * Why `doc` can't be recorded on `ticket` as `kind` — null when it can.
 * `tags` are its pool document's (null: the document is missing).
 */
export function ticketDocProblem(
  kind: TicketDocKind,
  ticket: { key: string },
  project: ProjectLike | null | undefined,
  doc: DocLike,
  tags: readonly string[] | null,
): string | null {
  if (project?.mode !== kind.mode) return `${ticket.key} is not in ${kind.projectNoun} — only ${kind.recorder} records ${kind.docNoun}`
  if (doc.projectId !== project.id) return `${doc.key} is not a doc on ${project.key} — ${kind.wrongProjectHint(project.key)}`
  if (tags === null) return `${doc.key}'s document ${doc.documentKey || '(none)'} is missing from the pool`
  if (!tags.includes(kind.tag)) return `${doc.key}'s document is not tagged "${kind.tag}" — ${kind.docNoun} carries that tag (PATCH /api/documents/${doc.documentKey} {tags: ["${kind.tag}"]})`
  return null
}

/** The record a doc leaves on its ticket. */
export function ticketDocOf(doc: DocLike, at: string, base?: string): TicketDoc {
  return { docId: doc.id, docKey: doc.key, documentKey: doc.documentKey, url: docReaderUrl(doc.documentKey, base), at }
}

/** A stored record as read: anything malformed reads as none. */
export function coerceTicketDoc(v: unknown): TicketDoc | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const s = (x: unknown) => (typeof x === 'string' ? x : '')
  if (!s(r.docId)) return null
  return { docId: s(r.docId), docKey: s(r.docKey), documentKey: s(r.documentKey), url: s(r.url) || docReaderUrl(s(r.documentKey)), at: s(r.at) }
}
