// Produce outcome — what a research project ends in, on the operator's word.
//
// A research project keeps a free-form outcome instruction (research.ts). Its
// **Produce outcome** button never runs by itself: pressing it shows what is
// about to happen (outcomeConfirmation) — the instruction verbatim, the
// findings documents the session will read, the tickets still open or never
// run (what the outcome will be missing), the build tickets its questions were
// copied up from (which the session amends from the findings), the model —
// and only on confirm is
// ONE session dispatched (prompt kind `research:outcome`, Opus 5.6 high). It
// reads the brief, the instruction and every findings document with their
// sources, does what the instruction asks (a summary document, a PRD, a plan
// project, a build project with tickets, anything) and reports back what it
// made: a summary and the documents and projects. Each report is kept on the
// project (`project.researchOutcomes.records`) and a later outcome adds to
// them — never replaces. A project the session creates is created and nothing
// more: no run, no auto mode, no branch.
//
//   researchOutcomes.running  the session out ({agent, paneId, sessionId,
//                             startedAt}) — a card on the Running page; the
//                             button is refused while it is set
//   researchOutcomes.records  one per report, oldest first
//
// Client-safe and import-light: the server (server/utils/researchOutcome.ts),
// the confirmation modal and the Overview tab read it alike. See
// tests/researchOutcome.test.ts.
import { byTicketKey as byKey, isTicketFinished } from './ticketState'
import type { CopySource } from './planningWork'
import { isDraftTicket } from './ticketDraft'

/** The outcome session out — what Cancel closes. */
export interface OutcomeSession {
  agent: string
  paneId: string
  sessionId: string
  startedAt: string
}

/** One thing an outcome session made: a document or a project, linked. */
export interface OutcomeProduct {
  kind: 'document' | 'project'
  /** DOC-n / PROJ-n — or a pool document's key when it has no tracker doc. */
  key: string
  title: string
  /** Where it opens in jTicket: /e/<documentKey> or /projects/<key>. */
  url: string
}

/** One outcome session's report. */
export interface OutcomeRecord {
  id: string
  reportedAt: string
  /** When its session was dispatched ('' = not the session out, e.g. one reporting after a cancel). */
  startedAt: string
  /** The session that reported — as the report named it when it was not the one out. */
  sessionId: string
  summary: string
  products: OutcomeProduct[]
}

export interface ResearchOutcomes {
  running: OutcomeSession | null
  records: OutcomeRecord[]
}

export const OUTCOME_SUMMARY_CAP = 4000
/** Products kept per report — refused past it, never truncated. */
export const OUTCOME_PRODUCTS_MAX = 50

const str = (v: unknown, cap = 500): string => (typeof v === 'string' ? v.trim().slice(0, cap) : '')

// ── What the confirmation says ──────────────────────────────────────────────

type ProjectLike = {
  key: string
  mode?: string
  repo?: string
  research?: { outcome?: string } | null
  auto?: { enabled?: boolean; queue?: unknown } | null
  share?: { side?: string } | null
  researchOutcomes?: ResearchOutcomes | null
}

type TicketLike = {
  key: string
  title: string
  status: string
  pickedUpAt?: string | null
  findingsDoc?: { docId: string; docKey: string; documentKey: string; url: string } | null
}

type DocLike = { id: string; key: string; title: string; documentKey: string }

/** A findings document the session will read. */
export interface OutcomeFinding {
  docKey: string
  title: string
  documentKey: string
  url: string
  /** The research tickets it answers, in key order. */
  tickets: string[]
}

/**
 * A ticket whose findings the outcome will be missing:
 *   open        still open — it may yet be researched
 *   never-run   finished without ever being picked up (closed by hand)
 *   no-findings finished after a session, but recorded no findings document
 */
export interface OutcomeMissing {
  key: string
  title: string
  why: 'open' | 'never-run' | 'no-findings'
}

export interface OutcomeConfirmation {
  /** The outcome instruction, verbatim. */
  instruction: string
  findings: OutcomeFinding[]
  missing: OutcomeMissing[]
  /**
   * The build tickets, still open on a build nobody marked done, that the
   * project's research questions were copied up from — each with its copy's
   * findings document. The session amends each (researchCopySources,
   * app/utils/planningWork.ts; POST …/outcome/amend).
   */
  sources: CopySource[]
  model: string
  effort: string
  /** Why it can't be produced right now (a 409) — null when it can. */
  blocker: string | null
}

/**
 * A research project's tickets — the ones its outcome is made from: its own,
 * ticket-plan drafts left out (isDraftTicket). The one selection the Produce
 * outcome confirmation and the graph briefing's research facts both read, so
 * the two never disagree about a project's findings or what it is missing.
 */
export function researchTicketsOf<T extends { projectId: string | null; plannedFor?: string | null }>(tickets: readonly T[], project: { id: string }): T[] {
  return tickets.filter((t) => t.projectId === project.id && !isDraftTicket(t))
}

/**
 * The findings documents the session will read: every findings document a
 * ticket of the project recorded, once each (two tickets may share one),
 * titled from the tracker doc when it still exists, in key order.
 */
export function outcomeFindings(tickets: readonly TicketLike[], docs: readonly DocLike[]): OutcomeFinding[] {
  const byDoc = new Map<string, OutcomeFinding>()
  for (const t of [...tickets].sort((a, b) => byKey(a.key, b.key))) {
    const f = t.findingsDoc
    if (!f?.docId) continue
    const seen = byDoc.get(f.docId)
    if (seen) {
      seen.tickets.push(t.key)
      continue
    }
    const doc = docs.find((d) => d.id === f.docId)
    byDoc.set(f.docId, {
      docKey: doc?.key ?? f.docKey,
      title: doc?.title || f.docKey,
      documentKey: doc?.documentKey ?? f.documentKey,
      url: f.url,
      tickets: [t.key],
    })
  }
  return [...byDoc.values()]
}

/** The tickets whose findings the outcome will be missing, in key order. */
export function outcomeMissing(tickets: readonly TicketLike[]): OutcomeMissing[] {
  return tickets
    // Open whatever it recorded so far; finished, only when it left no findings.
    .filter((t) => !isTicketFinished(t) || !t.findingsDoc?.docId)
    .map((t): OutcomeMissing => ({
      key: t.key,
      title: t.title,
      why: !isTicketFinished(t) ? 'open' : t.pickedUpAt ? 'no-findings' : 'never-run',
    }))
    .sort((a, b) => byKey(a.key, b.key))
}

export const OUTCOME_MISSING_LABEL: Record<OutcomeMissing['why'], string> = {
  open: 'still open',
  'never-run': 'never run',
  'no-findings': 'no findings recorded',
}

/**
 * Why Produce outcome can't start on `project` — null when it can. `findings`
 * is how many findings documents it would read. Every refusal is a 409.
 */
export function outcomeBlocker(project: ProjectLike, findings: number): string | null {
  if (project.mode !== 'research') return `Produce outcome is a research project's — ${project.key} is not one`
  if (!project.repo?.trim()) return `${project.key} has no repo — the outcome session runs in its codebase's checkout`
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — only its creator's side can produce its outcome`
  if (project.auto?.enabled) return `a research run is on for ${project.key} — let it finish, or Stop it first`
  const out = project.researchOutcomes?.running
  if (out) return `an outcome session of ${project.key} is already out (since ${out.startedAt}) — cancel it first to start over`
  if (!project.research?.outcome?.trim()) return `${project.key} has no outcome instruction — say what the research should end in (Edit project → Outcome instruction)`
  if (!findings) return `${project.key} has no findings document yet — run its research first`
  return null
}

/** Everything the confirmation shows, and whether it may be confirmed. */
export function outcomeConfirmation(
  project: ProjectLike,
  tickets: readonly TicketLike[],
  docs: readonly DocLike[],
  runner: { model: string; effort: string },
  sources: readonly CopySource[] = [],
): OutcomeConfirmation {
  const findings = outcomeFindings(tickets, docs)
  return {
    instruction: project.research?.outcome ?? '',
    findings,
    missing: outcomeMissing(tickets),
    sources: [...sources],
    model: runner.model,
    effort: runner.effort,
    blocker: outcomeBlocker(project, findings.length),
  }
}

// ── The record ──────────────────────────────────────────────────────────────

function coerceSession(v: unknown): OutcomeSession | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const startedAt = str(r.startedAt, 64)
  if (!startedAt) return null
  return { agent: str(r.agent, 200), paneId: str(r.paneId, 200), sessionId: str(r.sessionId, 200), startedAt }
}

function coerceProduct(v: unknown): OutcomeProduct | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const kind = r.kind === 'project' ? 'project' : r.kind === 'document' ? 'document' : null
  const key = str(r.key, 200)
  if (!kind || !key) return null
  return { kind, key, title: str(r.title) || key, url: str(r.url, 1000) }
}

function coerceRecord(v: unknown, n: number): OutcomeRecord | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const reportedAt = str(r.reportedAt, 64)
  if (!reportedAt) return null
  return {
    id: str(r.id, 200) || `outcome-${n}`,
    reportedAt,
    startedAt: str(r.startedAt, 64),
    sessionId: str(r.sessionId, 200),
    summary: str(r.summary, OUTCOME_SUMMARY_CAP),
    products: (Array.isArray(r.products) ? r.products : []).map(coerceProduct).filter((p): p is OutcomeProduct => !!p),
  }
}

/** A stored record as read: null when nothing is out and nothing was reported. */
export function coerceResearchOutcomes(raw: unknown): ResearchOutcomes | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const running = coerceSession(r.running)
  let n = 0
  const records = (Array.isArray(r.records) ? r.records : []).map((x) => coerceRecord(x, ++n)).filter((x): x is OutcomeRecord => !!x)
  return running || records.length ? { running, records } : null
}

/**
 * The refs a report names, checked for shape: `{session?, summary?, documents?:
 * [ref], projects?: [ref]}`. `session` is the reporting session's id — the
 * outcome prompt hands it over — and is what ties the report to the mark.
 */
export interface OutcomeReportInput {
  /** The reporting session's id ('' when the report named none). */
  session: string
  summary: string
  documents: string[]
  projects: string[]
}

export function outcomeReportInput(body: unknown): ({ ok: true } & OutcomeReportInput) | { ok: false; why: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, why: 'send {session, summary, documents: ["DOC-n"], projects: ["PROJ-n"]}' }
  const b = body as Record<string, unknown>
  const refs = (field: 'documents' | 'projects'): string[] | string => {
    const v = b[field]
    if (v === undefined || v === null) return []
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) {
      return `${field} must be a list of ${field === 'documents' ? 'DOC keys (or pool document keys)' : 'project keys'} — [] when you made none`
    }
    return [...new Set(v.map((x: string) => x.trim()))]
  }
  const documents = refs('documents')
  if (typeof documents === 'string') return { ok: false, why: documents }
  const projects = refs('projects')
  if (typeof projects === 'string') return { ok: false, why: projects }
  if (documents.length + projects.length > OUTCOME_PRODUCTS_MAX) return { ok: false, why: `${documents.length + projects.length} products — at most ${OUTCOME_PRODUCTS_MAX} per report` }
  if (b.summary !== undefined && b.summary !== null && typeof b.summary !== 'string') return { ok: false, why: 'summary must be text' }
  if (b.session !== undefined && b.session !== null && typeof b.session !== 'string') return { ok: false, why: 'session must be text — the session id your prompt gave you' }
  const summary = str(b.summary, OUTCOME_SUMMARY_CAP + 1)
  if (summary.length > OUTCOME_SUMMARY_CAP) return { ok: false, why: `summary is over ${OUTCOME_SUMMARY_CAP} characters — keep it short; the documents carry the detail` }
  return { ok: true, session: str(b.session, 200), summary, documents, projects }
}

/**
 * A project the session created that broke the rule "created and nothing
 * more": made after the session started and with work started on it — auto
 * mode on, an integration branch cut, or a ticket in progress or picked up
 * (dispatched by hand). null when every project is fine.
 */
export function startedProjectProblem(
  projects: ReadonlyArray<{ id: string; key: string; createdAt: string; integrationBranch?: string; auto?: { enabled?: boolean } | null }>,
  since: string,
  tickets: ReadonlyArray<{ key: string; projectId: string | null; status: string; pickedUpAt?: string | null }>,
): string | null {
  if (!since) return null
  const problems: string[] = []
  const fixes = new Set<string>()
  for (const p of projects) {
    if (p.createdAt < since) continue
    const why: string[] = []
    if (p.auto?.enabled) {
      why.push('auto mode on')
      fixes.add('turn auto mode off (POST /api/projects/<key>/auto {"enabled": false})')
    }
    const branch = p.integrationBranch?.trim()
    if (branch) {
      why.push(`its integration branch cut (${branch})`)
      fixes.add('unset the branch (PATCH /api/projects/<key> {"integrationBranch": ""}) and delete it from git if you created it there')
    }
    const started = tickets.filter((t) => t.projectId === p.id && (t.status === 'in_progress' || !!t.pickedUpAt)).map((t) => t.key)
    if (started.length) {
      why.push(`${started.join(', ')} in progress or picked up`)
      fixes.add('stop that work; a ticket only marked in progress goes back with PATCH /api/tickets/<key> {"status": "todo"}, and a picked-up one cannot be unpicked — delete it (DELETE /api/tickets/<key>) and file it again')
    }
    if (why.length) problems.push(`${p.key} has ${why.join(', ')}`)
  }
  if (!problems.length) return null
  const fix = [...fixes].join('; ')
  return `${problems.join('; ')} — a project the outcome creates is created and nothing more: no run, no branch, no ticket started. ${fix.charAt(0).toUpperCase()}${fix.slice(1)}, then report again`
}

/**
 * Did the report come from the session the mark names? Only then is it the
 * live session's: it takes the mark off, is stamped from it, and links the
 * projects made since it started. Any other report — a cancelled session
 * finishing anyway, one with no mark out, one that names no session — is
 * kept, but touches neither the mark nor the graph: naming a project is not
 * proof of having made it.
 */
export function isOutcomeSessionReport(running: OutcomeSession | null | undefined, session: string): boolean {
  return !!running?.sessionId && running.sessionId === session
}

/**
 * The record after a report: the new one appended; the running mark off only
 * when the report came from the session it names (`fromLiveSession`,
 * isOutcomeSessionReport) — any other report leaves it as it is.
 */
export function withOutcomeRecord(prev: ResearchOutcomes | null | undefined, record: OutcomeRecord, fromLiveSession: boolean): ResearchOutcomes {
  return { running: fromLiveSession ? null : prev?.running ?? null, records: [...(prev?.records ?? []), record] }
}

/** The record after a cancel: the mark off, the reports kept (null when there are none). */
export function withoutOutcomeSession(prev: ResearchOutcomes | null | undefined): ResearchOutcomes | null {
  const records = prev?.records ?? []
  return records.length ? { running: null, records } : null
}
