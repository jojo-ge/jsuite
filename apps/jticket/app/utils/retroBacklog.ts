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
// session reads every codebase's open and fixed entries first
// (GET /api/retros?project=), as short rows (RetroFindingRow) since that list
// only grows, so it can name the match and reuse the fingerprint.
//
// The operator can move a finding to another owner (PATCH /api/retros/:id
// {owner}), and that holds: the entry remembers the owners it had, so a report
// that still names one of them finds it there instead of raising it afresh
// under the old owner, and so does one that names none, from a codebase that
// reported it.
//
// An entry is worked like an inbox: the operator files it as a ticket, alone or
// with others of the same owner, on a project they pick, or **dismisses** it. A
// retro only reports: it never files a ticket or proposes one. The link
// is the ticket's: `ticket.retroFindings` lists the keys of every finding it
// covers, on any ticket (PATCH /api/tickets/:id {retroFindings}), and a finding
// is in the list of one ticket at a time. An entry's status is read, never
// stored — one whose ticket is finished is `fixed` (retroFindingStatus), so
// closing the ticket is what marks every finding it lists.
//
// A fixed entry opens again when its problem comes back: a report that matches
// it names a session that ran with the fix (`session`), and that session
// started after the ticket finished. The entry keeps its history — each time
// it came back is on `cameBack`, with the ticket whose fix did not hold — and
// that ticket, until it is filed again. A ticket finishes when it merges into
// its build's branch, so other sessions can still run the old code: whether one
// had the fix is the retro's to judge, and the start time is all jTicket checks.
// A report that names no session adds its sighting and leaves the entry fixed.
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

/** One time a fixed finding was seen again on code that had the fix. */
export interface RetroComeback {
  /** The ticket whose fix did not hold, and when it had finished. */
  ticketKey: string
  fixedAt: string
  /** The project whose retro reported it. */
  projectId: string
  projectKey: string
  /** The session that showed the problem, and when it started — after `fixedAt`. */
  sessionId: string
  sessionAt: string
  /** When that retro reported it. */
  at: string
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
  /** Every time it came back after a fix, oldest first — kept when it is filed again. */
  cameBack: RetroComeback[]
  dismissedAt: string | null
  createdAt: string
  updatedAt: string
}

/**
 * open = nobody has acted on it, or its fix did not hold; filed = its ticket is
 * open; fixed = its ticket is finished; dismissed = set aside. Open and filed
 * are the **open** findings.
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

/** The ticket that holds an entry, as far as its status goes: when it finished, or null while it is open. */
export interface RetroTicketState {
  finishedAt: string | null
}

/** Whether a comeback stands against a fix that finished at `finishedAt`: its session started after it. */
const outlivesFix = (c: Pick<RetroComeback, 'sessionAt'>, finishedAt: string) => c.sessionAt > finishedAt

/**
 * Where an entry stands, given the ticket that holds it (null when none does).
 * An open ticket decides, dismissed or not, and so does a finished one until
 * the entry comes back on code that had its fix: then it is open again, or
 * dismissed when it was set aside.
 */
export function retroFindingStatus(f: Pick<RetroBacklogFinding, 'dismissedAt' | 'cameBack'>, ticket: RetroTicketState | null): RetroFindingStatus {
  if (ticket) {
    const { finishedAt } = ticket
    if (finishedAt === null) return 'filed'
    if (!f.cameBack.some((c) => outlivesFix(c, finishedAt))) return 'fixed'
  }
  return f.dismissedAt ? 'dismissed' : 'open'
}

/** The session a report names as having hit the problem with the fix in its code. `startedAt` is '' when its start isn't known, null when it isn't in the ledger. */
export interface RetroWitness {
  id: string
  startedAt: string | null
}

/** Why a report leaves an entry fixed by `ticket` as it is — '' when the session it names opens it again. */
function whyStillFixed(ticket: string, finishedAt: string, session: RetroWitness | null): string {
  if (!session) return `the report names no session that ran with the fix of ${ticket}`
  if (session.startedAt === null) return `session ${session.id} is not in jTicket's ledger`
  if (!session.startedAt) return `jTicket does not know when session ${session.id} started`
  if (!outlivesFix({ sessionAt: session.startedAt }, finishedAt)) return `session ${session.id} started ${session.startedAt}, before ${ticket} finished (${finishedAt})`
  return ''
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
 * one: first the entry the session named (`named`: the one its `matches`
 * resolved to, by the caller's findByRef), whatever its status and whichever
 * codebase owns it. Then by fingerprint: among the entries `owner` (the
 * codebase the report says must make the fix) owns now, then among those the
 * operator moved away from it. For a report that named no owner (`owner` is
 * then the reporting codebase) the caller sends `reportedHere`, whether that
 * codebase's retros reported an entry: one they did and the operator moved is
 * found too, whoever had owned it. A dismissed entry still matches: dismissing
 * it means "don't bring this up", and a new sighting is counted on it rather
 * than raised afresh. A fixed one matches only when no other does, the newest
 * (last in `backlog`) first — an older one with its fingerprint was fixed before it was reported.
 */
export function matchRetroFinding<E extends Pick<RetroBacklogFinding, 'id' | 'fingerprint' | 'owner' | 'pastOwners'>>(
  backlog: ReadonlyArray<{ entry: E; status: RetroFindingStatus }>,
  finding: { fingerprint: string; owner: string; named?: E | null; reportedHere?: (entry: E) => boolean },
): E | null {
  if (finding.named) return finding.named
  const same = backlog.filter((b) => b.entry.fingerprint === finding.fingerprint)
  const nearest = (entries: E[]) =>
    entries.find((e) => e.owner === finding.owner) ??
    entries.find((e) => e.pastOwners.includes(finding.owner)) ??
    entries.find((e) => e.pastOwners.length && finding.reportedHere?.(e))
  const entries = (fixed: boolean) => same.filter((b) => (b.status === 'fixed') === fixed).map((b) => b.entry)
  return nearest(entries(false)) ?? nearest(entries(true).reverse()) ?? null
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

/** What a sighting did to an entry: where it stands now, whether that opened it again, and why it didn't when it is still fixed ('' when it isn't). */
export interface SightingOutcome {
  status: RetroFindingStatus
  reopened: boolean
  stillFixed: string
}

/**
 * Record a report's sighting on the entry it matched (addSighting), and open
 * the entry again when it was fixed by `ticket` (the one that holds it, null
 * for none) and `session` started after that: a comeback, one per project and
 * fix. On one that is open already the project's own word is kept beside the
 * others', and a dismissed one stays dismissed. Mutates `entry`.
 */
export function applySighting(
  entry: RetroBacklogFinding,
  seen: { sighting: RetroSighting; severity: RetroSeverity; session: RetroWitness | null },
  ticket: (RetroTicketState & { key: string }) | null,
): SightingOutcome {
  const { sighting, session } = seen
  addSighting(entry, sighting, seen.severity)
  const was = retroFindingStatus(entry, ticket)
  if (!ticket || ticket.finishedAt === null) return { status: was, reopened: false, stillFixed: '' }
  const { key: ticketKey, finishedAt: fixedAt } = ticket
  const { projectId, projectKey, at } = sighting
  const why = whyStillFixed(ticketKey, fixedAt, session)
  if (!why && !entry.cameBack.some((c) => c.projectId === projectId && outlivesFix(c, fixedAt))) {
    entry.cameBack.push({ ticketKey, fixedAt, projectId, projectKey, sessionId: session!.id, sessionAt: session!.startedAt!, at })
  }
  const status = retroFindingStatus(entry, ticket)
  return { status, reopened: was === 'fixed' && status === 'open', stillFixed: status === 'fixed' ? why : '' }
}

/**
 * Take back what a project's earlier report said of an entry its rerun no
 * longer reports: its sighting, and its word that the fix there is now
 * (`ticket`) did not hold — unless the operator dismissed the entry since. A
 * comeback after an earlier fix is history and stays. An entry it has no
 * sighting on is left as it is. Mutates `entry`.
 */
export function withdrawSighting(entry: RetroBacklogFinding, projectId: string, ticket: RetroTicketState | null, at: string): void {
  if (!entry.sightings.some((s) => s.projectId === projectId)) return
  entry.sightings = entry.sightings.filter((s) => s.projectId !== projectId)
  const fixedAt = ticket?.finishedAt ?? null
  if (fixedAt !== null && !entry.dismissedAt) entry.cameBack = entry.cameBack.filter((c) => c.projectId !== projectId || !outlivesFix(c, fixedAt))
  entry.updatedAt = at
}

/** One entry whole, as GET /api/retros answers it with `&full=1`. */
export interface RetroFindingView extends RetroBacklogFinding {
  status: RetroFindingStatus
  /** How many projects' retros reported it. */
  projects: number
  /** The ticket that holds it, as it stands now — null when none does. */
  ticketNow: { key: string; status: string; projectKey: string; /** null while it is open */ finishedAt: string | null } | null
}

/** One entry as GET /api/retros lists it: enough to match a finding against, a few hundred bytes however often it was seen. */
export type RetroFindingRow = Pick<RetroFindingView, 'key' | 'owner' | 'status' | 'category' | 'fingerprint' | 'title' | 'projects' | 'ticketNow'>

export const retroFindingRow = ({ key, owner, status, category, fingerprint, title, projects, ticketNow }: RetroFindingRow): RetroFindingRow =>
  ({ key, owner, status, category, fingerprint, title, projects, ticketNow })

/** What a page shows of the backlog: a codebase's (the Retros page), or the entries named by key or id (a project's Retro tab: those its report links). */
export type RetroBacklogScope = { repo: string } | { findings: readonly string[] }

/** The page's GET /api/retros query: whole entries, since both show the sightings, and a codebase's in every status, since that page filters. */
export const retroBacklogQuery = (of: RetroBacklogScope): Record<string, string> =>
  'repo' in of ? { repo: of.repo, all: '1', full: '1' } : { findings: of.findings.join(','), full: '1' }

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

/** `RF-1, RF-2 and RF-3`. */
export const keyList = (keys: readonly string[]) => (keys.length > 1 ? `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}` : (keys[0] ?? ''))

/**
 * Why these findings can't go on one ticket together — null when one codebase
 * owns them all. A ticket is on a project of one codebase, so one with another
 * owner would be fixed in the wrong place. `name` writes an owner's path.
 */
export function mixedOwnersProblem(findings: readonly Pick<RetroBacklogFinding, 'key' | 'owner'>[], name: (path: string) => string = (path) => path): string | null {
  const byOwner = new Map<string, string[]>()
  for (const f of findings) byOwner.set(f.owner, [...(byOwner.get(f.owner) ?? []), f.key])
  if (byOwner.size < 2) return null
  const parts = [...byOwner].map(([owner, keys]) => `${keyList(keys)} ${keys.length === 1 ? 'is' : 'are'} for ${name(owner)} to fix`)
  return `${parts.join(', ')} — one ticket takes the findings of one codebase`
}

type DraftedFinding = Pick<RetroBacklogFinding, 'key' | 'title' | 'detail' | 'suggestion' | 'category' | 'severity' | 'sightings' | 'cameBack'>

/** What one finding says in its ticket: who reported it, what happened, the change, the evidence. */
function findingLines(f: DraftedFinding): string[] {
  const seen = f.sightings.map((s) => s.projectKey).join(', ')
  const lines = [`Retro finding ${f.key} (${f.category}, ${f.severity}) — reported by the retro${f.sightings.length === 1 ? '' : 's'} of ${seen || 'no project on record'}.`, '']
  const back = f.cameBack.at(-1)
  if (back) lines.push(`**It came back:** ${back.ticketKey} fixed it on ${back.fixedAt.slice(0, 10)}, and session ${back.sessionId} of ${back.projectKey} hit it again after that. Find out why that fix did not hold.`, '')
  if (f.detail) lines.push('**What happened:** ' + f.detail, '')
  if (f.suggestion) lines.push('**Change:** ' + f.suggestion, '')
  const evidence = f.sightings.filter((s) => s.evidence)
  if (evidence.length) {
    lines.push('**Evidence:**', '')
    for (const s of evidence) lines.push(`- ${s.projectKey}: ${s.evidence}`)
    lines.push('')
  }
  return lines
}

/**
 * A ticket's fields for the findings filed on it (one or more): one that
 * stands on its own for whoever picks it up. Several get a section each, and
 * every finding its own acceptance criterion. `base` is jTicket's public URL.
 */
export function retroTicketDraft(
  findings: readonly DraftedFinding[],
  opts: { agency: 'afk' | 'hitl'; base: string },
): { title: string; description: string; acceptanceCriteria: string[]; labels: string[]; type: 'task' } {
  const first = findings[0]!
  const more = findings.length - 1
  const lines = more
    ? [`${findings.length} retro findings to fix together.`, '', ...findings.flatMap((f) => [`## ${f.key} · ${f.title}`, '', ...findingLines(f)])]
    : findingLines(first)
  lines.push(`Backlog: ${opts.base.replace(/\/$/, '')}/retros — finishing this ticket marks ${keyList(findings.map((f) => f.key))} fixed.`)
  return {
    title: more ? `${first.title} (and ${more} more retro finding${more === 1 ? '' : 's'})` : first.title,
    description: lines.join('\n').trimEnd(),
    acceptanceCriteria: findings.map((f) =>
      f.suggestion ? `The change ${f.key} proposes is made: ${f.suggestion.split('\n')[0]!.slice(0, 300)}` : `What ${f.key} reports no longer happens: ${f.title}`,
    ),
    labels: [opts.agency, 'retro:finding'],
    type: 'task',
  }
}

function coerceSighting(raw: unknown): RetroSighting | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.projectId !== 'string' || !r.projectId) return null
  return { projectId: r.projectId, projectKey: str(r.projectKey, 64), findingId: str(r.findingId, 64), at: str(r.at, 64), evidence: str(r.evidence, EVIDENCE_CAP) }
}

function coerceComeback(raw: unknown): RetroComeback | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r) return null
  const c = { ticketKey: str(r.ticketKey, 64), fixedAt: str(r.fixedAt, 64), projectId: str(r.projectId, 64), projectKey: str(r.projectKey, 64), sessionId: str(r.sessionId, 200), sessionAt: str(r.sessionAt, 64), at: str(r.at, 64) }
  return c.ticketKey && c.sessionAt ? c : null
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
    cameBack: (Array.isArray(r.cameBack) ? r.cameBack : []).map(coerceComeback).filter((c): c is RetroComeback => !!c),
    dismissedAt: str(r.dismissedAt, 64) || null,
    createdAt: str(r.createdAt, 64),
    updatedAt: str(r.updatedAt, 64),
  }
}
