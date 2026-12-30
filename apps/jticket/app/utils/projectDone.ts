// A project's Done mark, and the retro collected when it is pressed.
//
// A project is done when someone says so, and only then: `project.doneAt` is
// the explicit mark — set by the Mark done button (the project page's header,
// or a Recently finished row of its type's page; POST
// /api/projects/:id/done), cleared by Reopen (DELETE). A marked project is
// done whatever its tickets say. One nobody marked whose tickets are all
// finished is not done, it is **finished**: its type's page lists it under
// Recently finished, which is the list of projects waiting for the mark.
//
// Marking a project done launches its **retro**: one session on the global
// `/retro` skill (prompt kind `retro`) that reads the project's sessions —
// jTicket's harness capture, then the transcripts — and reports its findings
// back (POST /api/projects/:id/retro/findings). They are kept on
// `project.retro` and shown on the project's Retro tab.
//
// Pure (no Nuxt, no store): the server half is server/utils/projectRetro.ts.
// Machine-local like `auto` and `prompts` — never on the sync wire.
import { standingDoneBlocker, standingOf } from './deploys'

/** What a finding proposes to change — the retro skill's categories. */
export const RETRO_CATEGORIES = ['navigation', 'checks', 'standards', 'agents-md', 'tool-economy', 'no-ops', 'information-access', 'other'] as const
export type RetroCategory = (typeof RETRO_CATEGORIES)[number]

export const RETRO_CATEGORY_META: Record<RetroCategory, { label: string; icon: string; hint: string }> = {
  navigation: { label: 'Navigation', icon: 'i-lucide-compass', hint: 'Finding the right files took too long — a pointer would help' },
  checks: { label: 'Automated checks', icon: 'i-lucide-shield-check', hint: 'A lint, type, test or CI check that would have caught a mistake' },
  standards: { label: 'Coding standards', icon: 'i-lucide-ruler', hint: 'A rule for the reviewer to enforce, or one to drop or clarify' },
  'agents-md': { label: 'CLAUDE.md / AGENTS.md', icon: 'i-lucide-file-cog', hint: 'Steering that belongs in standards or a check instead' },
  'tool-economy': { label: 'Tool economy', icon: 'i-lucide-gauge', hint: 'Expensive tool calls that could be streamlined' },
  'no-ops': { label: 'No-ops', icon: 'i-lucide-eraser', hint: 'Instructions that change nothing an agent does' },
  'information-access': { label: 'Information access', icon: 'i-lucide-key-round', hint: 'Something the agent needed and could not reach' },
  other: { label: 'Other', icon: 'i-lucide-circle-dot', hint: 'Fits none of the above' },
}

export const RETRO_SEVERITIES = ['high', 'medium', 'low'] as const
export type RetroSeverity = (typeof RETRO_SEVERITIES)[number]

export interface RetroFinding {
  id: string
  category: RetroCategory
  severity: RetroSeverity
  /** One line: what to change. */
  title: string
  /** What happened in the sessions, and why it cost something. */
  detail: string
  /** Where it was seen — session ids, ticket keys, files, quoted errors. */
  evidence: string
  /** The concrete change proposed. */
  suggestion: string
  /** `<category>:<the file or rule it names>` — how the codebase's retro backlog matches it (app/utils/retroBacklog.ts); '' on a finding stored before the backlog. */
  fingerprint: string
  /** The backlog entry it was kept as, and whether an earlier retro had reported it — null before the backlog. */
  backlog: { id: string; key: string; seenBefore: boolean } | null
}

/**
 * A finding as a session reports it: with what only the backlog reads, to
 * match it. Recording it (recordSightings) gives the RetroFinding the project
 * keeps, which has none of this.
 */
export interface ReportedRetroFinding extends RetroFinding {
  /** The backlog entry (RF-n or id) the session says this is another sighting of. */
  matches?: string
  /** The claude session that showed the problem of a fixed entry again, named only when it ran with the fix — what it opened again keeps it (RetroComeback). */
  session?: string
  /** The codebase that must make the fix, as the session named it (its path or slug); absent = the project's own. The backlog entry holds the owner. */
  owner?: string
}

/** The session collecting a retro, while one is out. */
export interface RetroSession {
  agent: string
  paneId: string
  /** Its claude session id — the ledger's key, and its transcript's name. */
  sessionId: string
  startedAt: string
}

export interface ProjectRetro {
  /** The session out collecting it; null once it reported back (or was cancelled). */
  running: RetroSession | null
  /** When the findings below were reported; null until a session has. */
  reportedAt: string | null
  /** The session that reported them ('' when they were posted with none out). */
  sessionId: string
  summary: string
  /** Most severe first, in the order the session ranked them within a severity. */
  findings: RetroFinding[]
}

/** A report is a page, not a transcript. */
export const RETRO_FINDINGS_MAX = 40
const TITLE_CAP = 200
const TEXT_CAP = 3000
export const RETRO_SUMMARY_CAP = 2000
/** A fingerprint's subject (app/utils/retroBacklog.ts); a report's raw one is kept to twice this until it is slugged. */
export const RETRO_FINGERPRINT_CAP = 160

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')
/** A reported owner as text: one that isn't a string is kept, so it is refused by name rather than read as none. */
const ownerText = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

function coerceCategory(v: unknown): RetroCategory {
  const s = typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : ''
  if ((RETRO_CATEGORIES as readonly string[]).includes(s)) return s as RetroCategory
  // What the skill's own headings come out as when a session writes them down.
  if (s === 'automated-checks') return 'checks'
  if (s === 'coding-standards') return 'standards'
  if (s === 'global-agents.md' || s === 'agents.md' || s === 'claude.md' || s === 'agents') return 'agents-md'
  return 'other'
}

function coerceSeverity(v: unknown): RetroSeverity {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (s === 'critical') return 'high'
  return (RETRO_SEVERITIES as readonly string[]).includes(s) ? (s as RetroSeverity) : 'medium'
}

/** Most severe first; a stable sort, so the session's own ranking holds within a severity. */
export function sortRetroFindings<T extends { severity: RetroSeverity }>(findings: T[]): T[] {
  const rank = (f: T) => RETRO_SEVERITIES.indexOf(f.severity)
  return [...findings].sort((a, b) => rank(a) - rank(b))
}

/**
 * A session's reported findings, cleaned: anything without a title is dropped
 * (and counted), text is trimmed and capped, unknown categories land in
 * 'other', and the list is capped and sorted most severe first. `newId` mints
 * an id for a finding that came without one. A report's `backlog` link is
 * never taken — the backlog sets it when the report is recorded; only a
 * stored retro (`stored: true`) keeps its own, and has no report-only field.
 */
export function cleanRetroFindings(raw: unknown, newId: () => string): { findings: ReportedRetroFinding[]; dropped: number }
export function cleanRetroFindings(raw: unknown, newId: () => string, opts: { stored: true }): { findings: RetroFinding[]; dropped: number }
export function cleanRetroFindings(raw: unknown, newId: () => string, opts: { stored?: boolean } = {}): { findings: ReportedRetroFinding[]; dropped: number } {
  if (!Array.isArray(raw)) return { findings: [], dropped: 0 }
  const kept: ReportedRetroFinding[] = []
  let dropped = 0
  for (const item of raw) {
    const f = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const title = str(f.title, TITLE_CAP)
    if (!title || kept.length >= RETRO_FINDINGS_MAX) {
      dropped++
      continue
    }
    kept.push({
      id: str(f.id, 64) || newId(),
      category: coerceCategory(f.category),
      severity: coerceSeverity(f.severity),
      title,
      detail: str(f.detail, TEXT_CAP),
      evidence: str(f.evidence, TEXT_CAP),
      suggestion: str(f.suggestion, TEXT_CAP),
      fingerprint: str(f.fingerprint, RETRO_FINGERPRINT_CAP * 2),
      backlog: opts.stored ? coerceBacklogLink(f.backlog) : null,
      ...(opts.stored ? {} : reportOnly(f)),
    })
  }
  return { findings: sortRetroFindings(kept), dropped }
}

/** What a report's finding carries for the backlog alone, each only when it was sent. */
function reportOnly(f: Record<string, unknown>): Omit<ReportedRetroFinding, keyof RetroFinding> {
  const [matches, session, owner] = [str(f.matches, 64), str(f.session, 200), ownerText(f.owner)]
  return { ...(matches && { matches }), ...(session && { session }), ...(owner && { owner }) }
}

function coerceBacklogLink(raw: unknown): RetroFinding['backlog'] {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || !r.id) return null
  return { id: r.id, key: str(r.key, 64), seenBefore: r.seenBefore === true }
}

function coerceRetroSession(raw: unknown): RetroSession | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.agent !== 'string' || !r.agent) return null
  return { agent: r.agent, paneId: str(r.paneId, 200), sessionId: str(r.sessionId, 200), startedAt: str(r.startedAt, 64) }
}

/** The stored shape, defaults filled; null when there is nothing worth keeping. */
export function coerceProjectRetro(raw: unknown): ProjectRetro | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r) return null
  const running = coerceRetroSession(r.running)
  const reportedAt = str(r.reportedAt, 64) || null
  if (!running && !reportedAt) return null
  let n = 0
  return {
    running,
    reportedAt,
    sessionId: str(r.sessionId, 200),
    summary: str(r.summary, RETRO_SUMMARY_CAP),
    findings: cleanRetroFindings(r.findings, () => `finding-${++n}`, { stored: true }).findings,
  }
}

export function coerceDoneAt(raw: unknown): string | null {
  return typeof raw === 'string' && raw ? raw : null
}

// ── Is it done? ─────────────────────────────────────────────────────────────

/**
 * Where a project stands: 'done' = someone pressed Mark done — the only way a
 * project is done; 'finished' = nobody did, but it has tickets and every one
 * is finished, so it waits for the mark (its type page's Recently
 * finished); null = still open. An empty, unmarked project is open — nothing
 * is finished about it, it just hasn't been broken down — and so is a TODO
 * list with every todo ticked: it is never finished, and can't be marked. Nor
 * is a codebase's standing Pre-deploy or Post-deploy project (`standing`):
 * tickets come and go there, and an empty list is not a finished one.
 */
export type DoneState = 'done' | 'finished' | null

export function projectDoneState(project: { doneAt?: string | null; mode?: string | null; standing?: string | null }, tickets: Array<{ status: string }>): DoneState {
  if (project.doneAt) return 'done'
  if (project.mode === 'todo' || standingOf(project)) return null
  return tickets.length > 0 && tickets.every((t) => t.status === 'done' || t.status === 'merged') ? 'finished' : null
}

/**
 * The projects waiting for the mark, most recently finished first — by the
 * last change to any of their tickets, which for a finished project is when
 * its last ticket closed (or was touched since). `ticketsOf` gives a
 * project's own tickets, counted the way the board counts them.
 */
export function sortRecentlyFinished<P extends { id: string }>(projects: readonly P[], ticketsOf: (project: P) => ReadonlyArray<{ updatedAt: string }>): P[] {
  const at = new Map(projects.map((p) => [p.id, ticketsOf(p).reduce((max, t) => (t.updatedAt > max ? t.updatedAt : max), '')]))
  return [...projects].sort((a, b) => (at.get(b.id) ?? '').localeCompare(at.get(a.id) ?? ''))
}

/** A ticket a project still has open when it is marked done. */
export interface OpenAtDone {
  key: string
  title: string
  status: string
}

/**
 * What marking a project done leaves unfinished: its tickets that are neither
 * done nor merged, in key order. The mark never waits on them — this is what
 * the confirmation shows and the endpoint answers, so a ticket still in
 * progress is seen when the project is closed over it, not weeks later.
 * Counted the way ticket totals are: a ticket-plan draft (`plannedFor`) is
 * not work yet, and a record-only project's tickets (a plan review's
 * findings, a monitor run's) are records, never work.
 */
export function openAtDone(
  tickets: ReadonlyArray<{ key: string; title: string; status: string; plannedFor?: string | null }>,
  projectMode?: string | null,
): OpenAtDone[] {
  if (projectMode === 'planreview' || projectMode === 'monitor') return []
  const n = (k: string) => Number(k.split('-').pop()) || 0
  return tickets
    .filter((t) => t.status !== 'done' && t.status !== 'merged' && !t.plannedFor)
    .map((t) => ({ key: t.key, title: t.title, status: t.status }))
    .sort((a, b) => n(a.key) - n(b.key) || a.key.localeCompare(b.key))
}

/** The confirmation's one-line warning over those tickets — '' when there are none. */
export function openAtDoneWarning(open: readonly OpenAtDone[]): string {
  if (!open.length) return ''
  return `${open.length} ticket${open.length === 1 ? ' is' : 's are'} still open`
}

/** Why a project can't be marked done — null when it can. */
export function doneBlocker(project: { key: string; mode: string; standing?: string | null; auto?: { enabled?: boolean } | null }): string | null {
  const standing = standingDoneBlocker(project)
  if (standing) return standing
  if (project.mode === 'todo') return `${project.key} is its codebase's running TODO list — it is never finished`
  if (project.mode === 'monitor') return `${project.key} is one run of a monitor — a report, with nothing to finish`
  if (project.mode === 'backlog') return `${project.key} is a backlog item — promoting it is what marks it done`
  if (project.auto?.enabled && project.mode === 'research') return `${project.key}'s research run is on — Stop it (or let it finish) before marking it done`
  if (project.auto?.enabled) return `${project.key} is in auto mode — turn it off (or let the run finish) before marking it done`
  return null
}

/** Why a project's retro can't be dispatched — null when it can. */
export function retroBlocker(project: { key: string; mode: string; repo: string }): string | null {
  if (project.mode === 'todo') return `${project.key} is a TODO list — it has no sessions to look back on`
  if (project.mode === 'monitor') return `${project.key} is one run of a monitor — a single session, with nothing to look back on`
  if (project.mode === 'backlog') return `${project.key} is a backlog item — it has no sessions to look back on`
  if (!project.repo.trim()) return `${project.key} has no repo — set one first; the retro session runs in it and reads its sessions`
  return null
}
