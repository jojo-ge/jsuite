// The retro backlog: every finding the projects' retros reported, kept once
// however many retros raise it, on the codebase that must make the fix.
//
// That codebase is the finding's **owner**. The session names it in its report
// (a tnt retro often finds what jSuite has to change); with none named it is
// the codebase that reported the finding. A codebase's backlog is the findings
// it owns, whichever codebase's retros saw them.
//
// A retro (app/utils/projectDone.ts) reports what should change in the
// agents' environment. The same change comes up retro after retro — the tnt
// retros raised one finding nine times — so each reported finding is matched
// against the backlog before it is kept: a finding seen before (the entry the
// session named in `matches`, whoever owns it, or one of the same owner with
// the same `fingerprint`) adds a **sighting** to that entry — "seen again in
// PROJ-n" — instead of a new one; the entry keeps the owner it has. The retro
// session reads every codebase's open entries first
// (GET /api/retros?project=) so it can name the match and reuse the
// fingerprint.
//
// The operator can move a finding to another owner (PATCH /api/retros/:id
// {owner}), and that holds: the entry remembers the owners it had, so a report
// that still names one of them finds it there instead of raising it afresh
// under the old owner, and so does one that names none, from a codebase that
// reported it.
//
// An entry is worked like an inbox: **File as ticket** makes a ticket on a
// project the operator picks and links it; **Dismiss** sets it aside. The link
// is the ticket's: `ticket.retroFindings` lists the keys of every finding it
// covers, on any ticket (PATCH /api/tickets/:id {retroFindings}), and a finding
// is in the list of one ticket at a time. An entry's status is read, never
// stored — one whose ticket is finished is `fixed` (retroFindingStatus), so
// closing the ticket is what marks every finding it lists.
//
// Pure (no Nuxt, no store): the server half is server/utils/retroBacklog.ts.
// Machine-local like the retros themselves — never on the sync wire.
import { isRecordOnlyMode } from './reviewFindings'
import { RETRO_CATEGORIES, RETRO_FINGERPRINT_CAP, RETRO_SEVERITIES, type RetroCategory, type RetroSeverity } from './projectDone'

/** A project whose retro reported the finding. */
export interface RetroSighting {
  projectId: string
  projectKey: string
  /** The finding's id in that project's retro report. */
  findingId: string
  /** When that retro reported it (the latest report, on a rerun). */
  at: string
  /** What that project's sessions showed — its report's evidence. */
  evidence: string
}

/** One finding in a codebase's backlog (`store.retroFindings`). */
export interface RetroBacklogFinding {
  id: string
  /** `RF-n` — what people and prompts use. */
  key: string
  /** The codebase whose retro first reported it, by path. */
  repo: string
  /** The codebase that must make the fix, by path — whose backlog it is in. */
  owner: string
  /** The codebases that owned it before the operator moved it, oldest first — a report naming one still finds it (matchRetroFinding). */
  pastOwners: string[]
  /** `<category>:<the file or rule it names>` — how a later report is matched to it (retroFingerprint). */
  fingerprint: string
  category: RetroCategory
  /** The most severe any sighting reported. */
  severity: RetroSeverity
  /** As first reported. */
  title: string
  detail: string
  suggestion: string
  /** One per project, oldest first. */
  sightings: RetroSighting[]
  dismissedAt: string | null
  createdAt: string
  updatedAt: string
}

/**
 * open = nobody has acted on it; filed = its ticket is open; fixed = its
 * ticket is finished; dismissed = set aside. Open and filed are the
 * **open** findings — the ones a new retro is matched against first.
 */
export type RetroFindingStatus = 'open' | 'filed' | 'fixed' | 'dismissed'
export const RETRO_FINDING_STATUSES: readonly RetroFindingStatus[] = ['open', 'filed', 'fixed', 'dismissed']

export const RETRO_STATUS_META: Record<RetroFindingStatus, { label: string; icon: string; color: 'warning' | 'primary' | 'success' | 'neutral' }> = {
  open: { label: 'Open', icon: 'i-lucide-circle-dot', color: 'warning' },
  filed: { label: 'Filed', icon: 'i-lucide-ticket', color: 'primary' },
  fixed: { label: 'Fixed', icon: 'i-lucide-circle-check-big', color: 'success' },
  dismissed: { label: 'Dismissed', icon: 'i-lucide-archive-x', color: 'neutral' },
}

export const isOpenRetroStatus = (s: RetroFindingStatus) => s === 'open' || s === 'filed'

const EVIDENCE_CAP = 1000
/** A stored fingerprint: the category, a colon, the subject (capped at RETRO_FINGERPRINT_CAP). */
const STORED_FINGERPRINT_CAP = RETRO_FINGERPRINT_CAP + 32

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[`'"“”‘’]/g, '')
    .replace(/[^a-z0-9/._@~-]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-')

/**
 * A finding's fingerprint: its category, then the file or rule it names —
 * the session's own `fingerprint` (a leading `<category>:` is dropped: the
 * category is always the finding's own). A finding sent without one falls
 * back to its title, never to a path it mentions: two different changes to
 * one file must not merge into one entry, and a duplicate is the cheaper
 * mistake. Lower-cased and slugged, so spacing and quoting never split a match.
 */
export function retroFingerprint(f: { category: RetroCategory; fingerprint?: unknown; title?: string }): string {
  let subject = str(f.fingerprint, RETRO_FINGERPRINT_CAP * 2)
  if (subject) {
    const colon = subject.indexOf(':')
    if (colon > 0 && !subject.slice(0, colon).includes('/')) subject = subject.slice(colon + 1)
  } else {
    subject = f.title ?? ''
  }
  const s = slug(subject).replace(/^[./~]+/, '').slice(0, RETRO_FINGERPRINT_CAP)
  return `${f.category}:${s || 'unnamed'}`
}

/**
 * Where an entry stands, given the state of the ticket that holds it:
 * 'finished' (done or merged), 'open', or null when none does. A ticket that
 * holds it decides, dismissed or not.
 */
export function retroFindingStatus(f: Pick<RetroBacklogFinding, 'dismissedAt'>, ticket: 'open' | 'finished' | null): RetroFindingStatus {
  if (ticket) return ticket === 'finished' ? 'fixed' : 'filed'
  return f.dismissedAt ? 'dismissed' : 'open'
}

/** A ticket's stored `retroFindings`: finding keys, each once. */
export function coerceRetroLinks(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((k): k is string => typeof k === 'string' && !!k))] : []
}

/**
 * A store saved before tickets held the links kept one on the finding
 * (`ticket: {ticketId, …}`): each goes on the list of the ticket it names,
 * unless a ticket lists the finding already. One whose ticket was deleted goes
 * nowhere. Mutates `tickets`; `rawFindings` are the findings as saved.
 */
export function adoptStoredRetroLinks(tickets: Array<{ id: string; retroFindings?: string[] }>, rawFindings: unknown): void {
  for (const raw of Array.isArray(rawFindings) ? rawFindings : []) {
    const key = raw?.key
    const ticketId = raw?.ticket?.ticketId
    if (typeof key !== 'string' || !key || typeof ticketId !== 'string') continue
    if (tickets.some((t) => t.retroFindings?.includes(key))) continue
    const ticket = tickets.find((t) => t.id === ticketId)
    if (ticket) ticket.retroFindings = [...(ticket.retroFindings ?? []), key]
  }
}

/** The most severe of two. */
export const moreSevere = (a: RetroSeverity, b: RetroSeverity): RetroSeverity =>
  RETRO_SEVERITIES.indexOf(a) <= RETRO_SEVERITIES.indexOf(b) ? a : b

/**
 * The entry a reported finding is another sighting of, or null for a new
 * one. A finding is matched to an entry that isn't fixed — a fix that didn't
 * hold is a new finding — first by the entry the session named (`named`:
 * the one its `matches` resolved to, by the caller's findByRef), whichever
 * codebase owns it, then by fingerprint: among the entries `owner` (the
 * codebase the report says must make the fix) owns now, then among those the
 * operator moved away from it. For a report that named no owner (`owner` is
 * then the reporting codebase) the caller sends `reportedHere`, whether that
 * codebase's retros reported an entry: one they did and the operator moved is
 * found too, whoever had owned it. A dismissed entry still matches: dismissing it means "don't bring this up", and a new sighting
 * is counted on it rather than raised afresh.
 */
export function matchRetroFinding<E extends Pick<RetroBacklogFinding, 'id' | 'fingerprint' | 'owner' | 'pastOwners'>>(
  backlog: ReadonlyArray<{ entry: E; status: RetroFindingStatus }>,
  finding: { fingerprint: string; owner: string; named?: E | null; reportedHere?: (entry: E) => boolean },
): E | null {
  const live = backlog.filter((b) => b.status !== 'fixed')
  if (finding.named) {
    const hit = live.find((b) => b.entry.id === finding.named!.id)
    if (hit) return hit.entry
  }
  const same = live.map((b) => b.entry).filter((e) => e.fingerprint === finding.fingerprint)
  return (
    same.find((e) => e.owner === finding.owner) ??
    same.find((e) => e.pastOwners.includes(finding.owner)) ??
    same.find((e) => e.pastOwners.length && finding.reportedHere?.(e)) ??
    null
  )
}

/** Give an entry another owner, keeping the one it had in `pastOwners`. Mutates `entry`. */
export function moveToOwner(entry: Pick<RetroBacklogFinding, 'owner' | 'pastOwners'>, owner: string): void {
  entry.pastOwners = [...new Set([...entry.pastOwners, entry.owner])].filter((o) => o !== owner)
  entry.owner = owner
}

/**
 * Record that `sighting.projectId` reported the entry: a project counts once —
 * a rerun of its retro updates its sighting (when, evidence, finding id)
 * rather than adding another. Mutates `entry`.
 */
export function addSighting(entry: RetroBacklogFinding, sighting: RetroSighting, severity: RetroSeverity): 'added' | 'updated' {
  const s = { ...sighting, evidence: sighting.evidence.slice(0, EVIDENCE_CAP) }
  const had = entry.sightings.findIndex((x) => x.projectId === s.projectId)
  entry.severity = moreSevere(entry.severity, severity)
  entry.updatedAt = s.at
  if (had >= 0) {
    entry.sightings[had] = s
    return 'updated'
  }
  entry.sightings.push(s)
  return 'added'
}

/** One entry as GET /api/retros answers it. */
export interface RetroFindingView extends RetroBacklogFinding {
  status: RetroFindingStatus
  /** How many projects' retros reported it. */
  projects: number
  /** The ticket that holds it, as it stands now — null when none does. */
  ticketNow: { key: string; status: string; projectKey: string } | null
}

/**
 * The backlog as the pages list it: open ones first (the most-seen first,
 * then the most severe, then the latest), then the rest the same way.
 */
export function sortRetroBacklog<V extends Pick<RetroFindingView, 'status' | 'projects' | 'severity' | 'updatedAt'>>(rows: readonly V[]): V[] {
  const sev = (v: V) => RETRO_SEVERITIES.indexOf(v.severity)
  return [...rows].sort(
    (a, b) =>
      Number(isOpenRetroStatus(b.status)) - Number(isOpenRetroStatus(a.status)) ||
      b.projects - a.projects ||
      sev(a) - sev(b) ||
      b.updatedAt.localeCompare(a.updatedAt),
  )
}

/**
 * Why a project can't take a filed retro finding — null when it can. Its
 * tickets have to be worked and finishable as plain tasks: not a record-only
 * project, not a research project (a ticket there can't finish without a
 * findings document), not one marked done.
 */
export function retroTicketTargetBlocker(project: { key: string; mode: string; doneAt?: string | null }): string | null {
  if (project.mode === 'backlog') return `${project.key} is a backlog item — it holds no tickets`
  if (isRecordOnlyMode(project.mode)) return `${project.key} is record-only — pick a project whose tickets get worked`
  if (project.mode === 'research') return `${project.key} is a research project — its tickets finish with a findings document, so the finding would never read fixed`
  if (project.doneAt) return `${project.key} is marked done — pick an open project`
  return null
}

/** A ticket's fields for a filed entry: one that stands on its own for whoever picks it up. `base` is jTicket's public URL. */
export function retroTicketDraft(
  f: Pick<RetroBacklogFinding, 'key' | 'title' | 'detail' | 'suggestion' | 'category' | 'severity' | 'sightings'>,
  opts: { agency: 'afk' | 'hitl'; base: string },
): { title: string; description: string; acceptanceCriteria: string[]; labels: string[]; type: 'task' } {
  const seen = f.sightings.map((s) => s.projectKey).join(', ')
  const lines = [
    `Retro finding ${f.key} (${f.category}, ${f.severity}) — reported by the retro${f.sightings.length === 1 ? '' : 's'} of ${seen || 'no project on record'}.`,
    '',
  ]
  if (f.detail) lines.push('**What happened:** ' + f.detail, '')
  if (f.suggestion) lines.push('**Change:** ' + f.suggestion, '')
  const evidence = f.sightings.filter((s) => s.evidence)
  if (evidence.length) {
    lines.push('**Evidence:**', '')
    for (const s of evidence) lines.push(`- ${s.projectKey}: ${s.evidence}`)
    lines.push('')
  }
  lines.push(`Backlog: ${opts.base.replace(/\/$/, '')}/retros — finishing this ticket marks ${f.key} fixed.`)
  return {
    title: f.title,
    description: lines.join('\n').trimEnd(),
    acceptanceCriteria: f.suggestion ? [`The change ${f.key} proposes is made: ${f.suggestion.split('\n')[0]!.slice(0, 300)}`] : [],
    labels: [opts.agency, 'retro:finding'],
    type: 'task',
  }
}

function coerceSighting(raw: unknown): RetroSighting | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.projectId !== 'string' || !r.projectId) return null
  return { projectId: r.projectId, projectKey: str(r.projectKey, 64), findingId: str(r.findingId, 64), at: str(r.at, 64), evidence: str(r.evidence, EVIDENCE_CAP) }
}

/** The stored shape, defaults filled — one stored before owners is owned by the codebase that reported it; null for a record with no id, key or repo. */
export function coerceRetroBacklogFinding(raw: unknown): RetroBacklogFinding | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || !r.id || typeof r.key !== 'string' || !r.key || typeof r.repo !== 'string' || !r.repo) return null
  const category: RetroCategory = (RETRO_CATEGORIES as readonly unknown[]).includes(r.category) ? (r.category as RetroCategory) : 'other'
  const severity: RetroSeverity = (RETRO_SEVERITIES as readonly unknown[]).includes(r.severity) ? (r.severity as RetroSeverity) : 'medium'
  return {
    id: r.id,
    key: r.key,
    repo: r.repo,
    owner: typeof r.owner === 'string' && r.owner ? r.owner : r.repo,
    pastOwners: Array.isArray(r.pastOwners) ? [...new Set(r.pastOwners.filter((o): o is string => typeof o === 'string' && !!o))] : [],
    fingerprint: str(r.fingerprint, STORED_FINGERPRINT_CAP) || retroFingerprint({ category, title: str(r.title, 200) }),
    category,
    severity,
    title: str(r.title, 200),
    detail: str(r.detail, 3000),
    suggestion: str(r.suggestion, 3000),
    sightings: (Array.isArray(r.sightings) ? r.sightings : []).map(coerceSighting).filter((s): s is RetroSighting => !!s),
    dismissedAt: str(r.dismissedAt, 64) || null,
    createdAt: str(r.createdAt, 64),
    updatedAt: str(r.updatedAt, 64),
  }
}
