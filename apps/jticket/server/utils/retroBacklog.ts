// The retro backlog, on the store: a retro report's findings matched into it
// (a sighting on an entry seen before, a new entry otherwise) under the
// codebase that owns each fix, the lists GET /api/retros answers, a ticket's
// links to findings, filing findings as a ticket, Dismiss and the change of owner. The
// rules — the owner, the fingerprint, the match, the status — are
// app/utils/retroBacklog.ts.
//
// Explicit imports, no Nitro globals: tests/retroBacklog.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code.
import type { RetroFinding } from '../../app/utils/projectDone'
import {
  addSighting,
  isOpenRetroStatus,
  keyList,
  matchRetroFinding,
  mixedOwnersProblem,
  moveToOwner,
  outlivesFix,
  retroFindingStatus,
  retroFingerprint,
  retroTicketDraft,
  retroTicketTargetBlocker,
  sortRetroBacklog,
  whyStillFixed,
  type RetroBacklogFinding,
  type RetroFindingStatus,
  type RetroFindingView,
} from '../../app/utils/retroBacklog'
import { mintTicket } from './reviewTickets'
import { projectIdsForRepo, projectRepoPath, resolveRepoParam } from './codebases'
import { findByRef } from './ids'
import { cleanLabels, isFinishedStatus, newId, nextKey, type Project, type Store, type Ticket } from './store'

const backlogOf = (store: Store): RetroBacklogFinding[] => (store.retroFindings ??= [])

/** The ticket that holds an entry: the one that lists it, while that one is on a project. */
const ticketOf = (store: Store, entry: RetroBacklogFinding): Ticket | undefined =>
  store.tickets.find((t) => t.projectId && t.retroFindings?.includes(entry.key))

/** That ticket while it is still open — where the entry is decided. */
function openTicketOf(store: Store, entry: RetroBacklogFinding): Ticket | undefined {
  const ticket = ticketOf(store, entry)
  return ticket && !isFinishedStatus(ticket.status) ? ticket : undefined
}

/** Whether a codebase's own retros ever reported an entry: they were the first to, or one of its projects is a sighting. */
function reportedBy(store: Store, repo: string): (entry: RetroBacklogFinding) => boolean {
  const own = projectIdsForRepo(store, repo)
  return (e) => e.repo === repo || e.sightings.some((s) => own.has(s.projectId))
}

/** When a ticket finished; null while it is open. */
const finishedAtOf = (ticket: Ticket): string | null => (isFinishedStatus(ticket.status) ? (ticket.completedAt ?? ticket.updatedAt) : null)

function statusOf(store: Store, entry: RetroBacklogFinding, ticket = ticketOf(store, entry)): RetroFindingStatus {
  return retroFindingStatus(entry, ticket ? { finishedAt: finishedAtOf(ticket) } : null)
}

/** A codebase a retro can name as a finding's owner. */
export interface RetroCodebase {
  path: string
  /** `owner/name`, '' when jTicket doesn't know it. */
  slug: string
}

/** The codebases a project's retro can name as owner: every one jTicket remembers, and the project's own. */
export function retroCodebases(store: Store, project: Pick<Project, 'repo'>): RetroCodebase[] {
  const known = store.repos.map((r) => ({ path: r.path, slug: r.slug }))
  const own = projectRepoPath(project)
  return !own || known.some((c) => c.path === own) ? known : [...known, { path: own, slug: '' }]
}

/** A codebase named by path, `~/…` or slug, as the path it is remembered under. */
const codebasePath = (store: Store, ref: string) => resolveRepoParam(store, ref.trim().replace(/(?<=.)\/+$/, ''))

/** The codebase a report's finding names as owner — the project's own when it names none, null for one jTicket doesn't know. */
function ownerPath(store: Store, project: Pick<Project, 'repo'>, finding: Pick<RetroFinding, 'owner'>): string | null {
  if (!finding.owner) return projectRepoPath(project)
  const path = codebasePath(store, finding.owner)
  return retroCodebases(store, project).some((c) => c.path === path) ? path : null
}

/** The first owner a report names that is no codebase jTicket knows, as sent — null when every one is. The report is refused whole for it, before recordSightings. */
export function unknownRetroOwner(store: Store, project: Pick<Project, 'repo'>, findings: readonly RetroFinding[]): string | null {
  return findings.find((f) => ownerPath(store, project, f) === null)?.owner ?? null
}

export interface RecordedSightings {
  /** Findings kept as a new backlog entry. */
  created: Array<{ title: string; key: string }>
  /** Findings that were another sighting of an entry an earlier retro reported. */
  seenAgain: Array<{ title: string; key: string; projects: number }>
  /** Fixed entries this report opened again, each with the ticket whose fix did not hold. */
  reopened: Array<{ title: string; key: string; ticket: string; fixedAt: string }>
  /** Fixed entries it counted a sighting on that stay fixed, and why. */
  stillFixed: Array<{ title: string; key: string; ticket: string; why: string }>
}

/** When a claude session started: '' when that isn't known, null for one that isn't in the ledger. */
export type SessionStart = (sessionId: string) => string | null

/**
 * Match a project's freshly reported findings into the backlog (the caller
 * saves). Each finding gets its fingerprint and the entry it was kept as
 * (`finding.backlog`): another sighting of an entry — the one the session
 * named in `matches` (resolved by findByRef), whichever codebase owns it, else
 * the one of the finding's owner with its fingerprint, else one the operator
 * moved away from that owner, a fixed one last (matchRetroFinding)
 * — or a new `RF-n` entry under that owner. A matched entry keeps the owner
 * it has. Findings of one report that land on one entry make one sighting,
 * their evidence joined.
 *
 * An entry whose ticket is finished opens again when the finding names a
 * `session` that `sessionStart` says began after that; otherwise it stays
 * fixed with the sighting counted, and `stillFixed` says why.
 *
 * A rerun of the project's retro takes the project's sighting off every entry
 * it no longer reports, whichever codebase owns it, and an entry left with none
 * — on no ticket's list, never dismissed — goes; one that was open again on
 * this project's word alone is fixed. An entry it still reports stays open,
 * session named or not: it is an open finding by then.
 * A project with no repo keeps no backlog (its retro can't run anyway). The
 * caller has refused a report with an unknown owner (unknownRetroOwner).
 * Mutates `findings` and the store.
 */
export function recordSightings(
  store: Store,
  project: Pick<Project, 'id' | 'key' | 'repo'>,
  findings: RetroFinding[],
  ts: string,
  sessionStart: SessionStart = () => null,
): RecordedSightings {
  const out: RecordedSightings = { created: [], seenAgain: [], reopened: [], stillFixed: [] }
  const repo = projectRepoPath(project)
  const backlog = backlogOf(store)
  const reportedHere = reportedBy(store, repo)
  const rows = (repo ? backlog : []).map((entry) => {
    const ticket = ticketOf(store, entry)
    const finishedAt = ticket ? finishedAtOf(ticket) : null
    const fix = ticket && finishedAt !== null ? { ticket: ticket.key, finishedAt } : null
    return { entry, fix, status: statusOf(store, entry, ticket) }
  })
  /** Entries this report landed on — once each. */
  const touched = new Set<string>()
  /** Fixed entries it landed on: the finding's title, and why it didn't open the entry. */
  const unopened = new Map<string, { title: string; why: string }>()
  for (const f of findings) {
    f.fingerprint = retroFingerprint(f)
    const named = f.matches ? (findByRef(backlog, f.matches) ?? null) : null
    const owner = ownerPath(store, project, f)
    if (owner === null) throw new Error(`retro finding owner ${f.owner} is not a known codebase — refuse the report with unknownRetroOwner first`)
    const ownerNamed = !!f.owner
    const session = f.session
    delete f.matches
    delete f.owner
    delete f.session
    f.backlog = null
    if (!repo) continue
    const sighting = { projectId: project.id, projectKey: project.key, findingId: f.id, at: ts, evidence: f.evidence }
    const hit = matchRetroFinding(rows, { fingerprint: f.fingerprint, owner, named, ...(ownerNamed ? {} : { reportedHere }) })
    if (hit) {
      // Seen before = reported by some other project's retro (a rerun of this one's own retro is not "again").
      const seenBefore = hit.sightings.some((s) => s.projectId !== project.id)
      if (touched.has(hit.id)) {
        const own = hit.sightings.find((s) => s.projectId === project.id)!
        addSighting(hit, { ...own, evidence: [own.evidence, f.evidence].filter(Boolean).join('\n') }, f.severity)
      } else {
        addSighting(hit, sighting, f.severity)
        if (seenBefore) out.seenAgain.push({ title: f.title, key: hit.key, projects: hit.sightings.length })
      }
      touched.add(hit.id)
      f.backlog = { id: hit.id, key: hit.key, seenBefore }
      const row = rows.find((r) => r.entry === hit)!
      if (row.fix) {
        const { ticket, finishedAt } = row.fix
        const startedAt = session ? sessionStart(session) : null
        const why = whyStillFixed(ticket, finishedAt, session, startedAt)
        if (why) {
          if (!unopened.has(hit.id) || session) unopened.set(hit.id, { title: f.title, why })
        } else if (!hit.cameBack.some((c) => c.projectId === project.id && outlivesFix(c, finishedAt))) {
          hit.cameBack.push({ ticketKey: ticket, fixedAt: finishedAt, projectId: project.id, projectKey: project.key, sessionId: session!, sessionAt: startedAt!, at: ts })
          const was = row.status
          row.status = statusOf(store, hit)
          if (was === 'fixed' && row.status === 'open') out.reopened.push({ title: f.title, key: hit.key, ticket, fixedAt: finishedAt })
        }
      }
      continue
    }
    const entry: RetroBacklogFinding = {
      id: newId('retrofinding'),
      key: nextKey(store, 'retroFinding'),
      repo,
      owner,
      pastOwners: [],
      fingerprint: f.fingerprint,
      category: f.category,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      suggestion: f.suggestion,
      sightings: [],
      cameBack: [],
      dismissedAt: null,
      createdAt: ts,
      updatedAt: ts,
    }
    addSighting(entry, sighting, f.severity)
    backlog.push(entry)
    rows.push({ entry, fix: null, status: 'open' })
    touched.add(entry.id)
    f.backlog = { id: entry.id, key: entry.key, seenBefore: false }
    out.created.push({ title: f.title, key: entry.key })
  }
  for (const { entry, fix, status } of rows) {
    const left = unopened.get(entry.id)
    if (fix && left && status === 'fixed') out.stillFixed.push({ title: left.title, key: entry.key, ticket: fix.ticket, why: left.why })
    // What this project's earlier report raised and this one doesn't: no longer its sighting.
    if (touched.has(entry.id) || !entry.sightings.some((s) => s.projectId === project.id)) continue
    entry.sightings = entry.sightings.filter((s) => s.projectId !== project.id)
    // Nor its word that the fix there is now did not hold — unless the operator dismissed it since. A comeback after an earlier fix is history.
    if (fix && !entry.dismissedAt) entry.cameBack = entry.cameBack.filter((c) => c.projectId !== project.id || !outlivesFix(c, fix.finishedAt))
    entry.updatedAt = ts
  }
  // A list on a ticket with no project keeps its entries too: the key it holds has to keep naming one.
  const linked = new Set(store.tickets.flatMap((t) => t.retroFindings ?? []))
  store.retroFindings = backlog.filter((e) => e.sightings.length || linked.has(e.key) || e.dismissedAt)
  return out
}

/** One entry as the API answers it. */
export function retroFindingView(store: Store, entry: RetroBacklogFinding): RetroFindingView {
  const ticket = ticketOf(store, entry)
  const projectKey = ticket ? (store.projects.find((p) => p.id === ticket.projectId)?.key ?? '') : ''
  return {
    ...entry,
    status: statusOf(store, entry, ticket),
    projects: new Set(entry.sightings.map((s) => s.projectId)).size,
    ticketNow: ticket ? { key: ticket.key, status: ticket.status, projectKey, finishedAt: finishedAtOf(ticket) } : null,
  }
}

export interface RetroListOptions {
  all?: boolean
  status?: RetroFindingStatus | null
}

/** Entries as rows: those of one `status`, every one with `all`, else those `byDefault` takes. */
function listed(store: Store, entries: readonly RetroBacklogFinding[], opts: RetroListOptions, byDefault: (s: RetroFindingStatus) => boolean = isOpenRetroStatus): RetroFindingView[] {
  const rows = entries
    .map((e) => retroFindingView(store, e))
    .filter((v) => (opts.status ? v.status === opts.status : opts.all || byDefault(v.status)))
  return sortRetroBacklog(rows)
}

function counted(store: Store, entries: readonly RetroBacklogFinding[]): Record<RetroFindingStatus, number> {
  const counts: Record<RetroFindingStatus, number> = { open: 0, filed: 0, fixed: 0, dismissed: 0 }
  for (const e of entries) counts[statusOf(store, e)]++
  return counts
}

const ownedBy = (store: Store, repo: string) => backlogOf(store).filter((e) => e.owner === repo)

/**
 * GET /api/retros?repo= — a codebase's backlog, the findings it must fix
 * whichever codebase reported them: the open ones (open or filed) by default,
 * every one with `all`, or those of one `status`; most-seen first.
 */
export function listRetroFindings(store: Store, repo: string, opts: RetroListOptions = {}): RetroFindingView[] {
  return listed(store, ownedBy(store, repo), opts)
}

/**
 * What a codebase's own retros reported for others: the findings another
 * codebase owns that its retros ever reported (reportedBy), a rerun that has
 * since left one out included. Every status, the open ones first — the Retros
 * page's second section.
 */
export function listReportedForOthers(store: Store, repo: string): RetroFindingView[] {
  const reported = reportedBy(store, repo)
  return listed(store, backlogOf(store).filter((e) => e.owner !== repo && reported(e)), { all: true })
}

/** Counts per status for a codebase — the page's filter chips. */
export function retroBacklogCounts(store: Store, repo: string): Record<RetroFindingStatus, number> {
  return counted(store, ownedBy(store, repo))
}

/**
 * GET /api/retros?project= — what a project's retro matches against: every
 * codebase's findings, each with its owner, and the codebases the session can
 * name as one. By default the open ones, then the fixed ones, each with its
 * ticket and when that finished: a problem seen again is reported on them, not
 * as a new finding. The whole backlog, a forgotten codebase's findings included:
 * those can still be matched by key.
 */
export function retroBacklogForProject(store: Store, project: Pick<Project, 'repo'>, opts: RetroListOptions = {}) {
  const entries = backlogOf(store)
  return { codebases: retroCodebases(store, project), findings: listed(store, entries, opts, (s) => isOpenRetroStatus(s) || s === 'fixed'), counts: counted(store, entries) }
}

export function findRetroFinding(store: Store, ref: unknown): RetroBacklogFinding | undefined {
  return findByRef(backlogOf(store), ref)
}

/** GET /api/retros?ticket= — the findings a ticket lists, whatever their status, in the order it lists them. */
export function ticketRetroFindings(store: Store, ticket: Pick<Ticket, 'retroFindings'>): RetroFindingView[] {
  return (ticket.retroFindings ?? []).flatMap((key) => findRetroFinding(store, key) ?? []).map((e) => retroFindingView(store, e))
}

/** Why `refs` can't be a ticket's `retroFindings` ('' = they can): a list of findings (RF-n or id) that all exist. */
export function retroLinksProblem(store: Store, refs: unknown): string {
  if (!Array.isArray(refs)) return 'retroFindings must be an array of retro findings (RF-n); [] removes every link'
  const unknown = refs.filter((r) => !findRetroFinding(store, r))
  return unknown.length ? `unknown retro finding${unknown.length === 1 ? '' : 's'}: ${unknown.map(String).join(', ')}` : ''
}

/**
 * Make `refs` the findings a ticket lists, replacing its list (the caller has
 * refused what retroLinksProblem names, and saves). A finding another ticket
 * lists leaves that one. A dismissed finding newly linked to a ticket that
 * holds it is taken off the dismissed pile: its ticket is where it is decided.
 */
export function setTicketRetroFindings(store: Store, ticket: Ticket, refs: readonly unknown[], ts: string): void {
  const entries = [...new Set(refs.flatMap((r) => findRetroFinding(store, r) ?? []))]
  const before = ticket.retroFindings ?? []
  const after = entries.map((e) => e.key)
  for (const other of store.tickets) {
    if (other === ticket || !other.retroFindings?.some((k) => after.includes(k))) continue
    other.retroFindings = other.retroFindings.filter((k) => !after.includes(k))
    other.updatedAt = ts
  }
  ticket.retroFindings = after
  for (const e of backlogOf(store)) {
    if (before.includes(e.key) === after.includes(e.key)) continue
    e.updatedAt = ts
    if (ticketOf(store, e) === ticket) e.dismissedAt = null
  }
}

type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

export interface FiledTicket {
  id: string
  key: string
  projectKey: string
}

/**
 * File findings as ONE ticket: a `task` on the project the operator picked (in
 * the codebase that owns them all; see retroTicketTargetBlocker), AFK unless
 * `agency: 'hitl'`, labelled `retro:finding`, that lists every one of them
 * (setTicketRetroFindings), so finishing it marks them all fixed. 400 for
 * findings with different owners; 409, naming each, while one has an open
 * ticket or is fixed — one that came back is filed again, its old ticket
 * staying on `cameBack`. Refused, it changes nothing. The caller saves.
 */
export function fileRetroFindings(
  store: Store,
  body: { findings?: unknown; project?: unknown; agency?: unknown },
  ts: string,
  base: string,
): Result<{ findings: RetroFindingView[]; ticket: FiledTicket }> {
  if (!Array.isArray(body.findings) || !body.findings.length) return { ok: false, status: 400, error: 'findings is required — the retro findings (RF-n) the ticket fixes' }
  const unknown = retroLinksProblem(store, body.findings)
  if (unknown) return { ok: false, status: 400, error: unknown }
  const entries = [...new Set(body.findings.map((r) => findRetroFinding(store, r)!))]
  if (typeof body.project !== 'string' || !body.project.trim()) return { ok: false, status: 400, error: 'project is required — the project (PROJ-n or id) the ticket goes on' }
  if (body.agency !== undefined && body.agency !== 'afk' && body.agency !== 'hitl') return { ok: false, status: 400, error: 'agency is afk (agents pick the ticket up) or hitl (a human looks first)' }
  const mixed = mixedOwnersProblem(entries)
  if (mixed) return { ok: false, status: 400, error: mixed }
  const project = findByRef(store.projects, body.project.trim())
  if (!project) return { ok: false, status: 404, error: `project ${body.project} not found` }
  const owner = entries[0]!.owner
  const keys = keyList(entries.map((e) => e.key))
  if (projectRepoPath(project) !== owner) return { ok: false, status: 400, error: `${project.key} is in another codebase — ${keys} ${entries.length === 1 ? 'is' : 'are'} for ${owner} to fix` }
  const blocked = retroTicketTargetBlocker(project)
  if (blocked) return { ok: false, status: 409, error: blocked }
  const decided = entries.flatMap((e) => {
    const held = ticketOf(store, e)
    const status = statusOf(store, e, held)
    if (status === 'filed') return `${e.key} is already filed as ${held!.key}, still open`
    return status === 'fixed' ? `${e.key} is fixed — ${held!.key} is finished` : []
  })
  if (decided.length) return { ok: false, status: 409, error: decided.join('; ') }
  const draft = retroTicketDraft(entries, { agency: body.agency === 'hitl' ? 'hitl' : 'afk', base })
  const ticket = mintTicket(store, project, { ...draft, labels: cleanLabels(draft.labels) }, ts)
  setTicketRetroFindings(store, ticket, entries.map((e) => e.id), ts)
  return { ok: true, value: { findings: entries.map((e) => retroFindingView(store, e)), ticket: { id: ticket.id, key: ticket.key, projectKey: project.key } } }
}

/** File as ticket: one finding alone, by its key or id (404 for an unknown one) — the same rules as fileRetroFindings. */
export function fileRetroTicket(
  store: Store,
  ref: unknown,
  body: { project?: unknown; agency?: unknown },
  ts: string,
  base: string,
): Result<{ finding: RetroFindingView; ticket: FiledTicket }> {
  const entry = findRetroFinding(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'retro finding not found' }
  const res = fileRetroFindings(store, { ...body, findings: [entry.id] }, ts, base)
  return res.ok ? { ok: true, value: { finding: res.value.findings[0]!, ticket: res.value.ticket } } : res
}

/** Dismiss (or, `dismissed: false`, restore) an entry. 409 for a filed one — its ticket is where it is decided. The caller saves. */
export function dismissRetroFinding(store: Store, ref: unknown, dismissed: unknown, ts: string): Result<RetroFindingView> {
  const entry = findRetroFinding(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'retro finding not found' }
  if (typeof dismissed !== 'boolean') return { ok: false, status: 400, error: 'send {dismissed: true} to dismiss, {dismissed: false} to restore' }
  const held = openTicketOf(store, entry)
  if (dismissed && held) return { ok: false, status: 409, error: `${entry.key} is filed as ${held.key} — close or finish the ticket instead` }
  entry.dismissedAt = dismissed ? (entry.dismissedAt ?? ts) : null
  entry.updatedAt = ts
  return { ok: true, value: retroFindingView(store, entry) }
}

/**
 * The operator's change of owner: the entry goes on the backlog of `owner`, a
 * codebase jTicket knows (path, `~/…` or slug), with its sightings, and stays
 * there whatever a later report says (moveToOwner). 400 for an unknown one;
 * 409 while the entry's ticket is open, or when the new owner has a finding
 * with its fingerprint that isn't fixed — the operator dismisses one of the
 * two, nothing joins them. The owner it already has changes nothing. The
 * caller saves.
 */
export function changeRetroOwner(store: Store, ref: unknown, owner: unknown, ts: string): Result<RetroFindingView> {
  const entry = findRetroFinding(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'retro finding not found' }
  if (typeof owner !== 'string' || !owner.trim()) return { ok: false, status: 400, error: 'owner is the codebase that must make the fix, by path or slug' }
  const path = codebasePath(store, owner)
  if (!store.repos.some((r) => r.path === path)) return { ok: false, status: 400, error: `${owner} is not a codebase jTicket knows` }
  if (path === entry.owner) return { ok: true, value: retroFindingView(store, entry) }
  const held = openTicketOf(store, entry)
  if (held) return { ok: false, status: 409, error: `${entry.key} is filed as ${held.key}, still open — its owner can't change until that ticket is finished` }
  const twin = ownedBy(store, path).find((e) => e.fingerprint === entry.fingerprint && statusOf(store, e) !== 'fixed')
  if (twin) {
    const status = statusOf(store, twin)
    const way = status === 'dismissed' ? `restore it there, or dismiss ${entry.key} too` : 'dismiss one of the two'
    return { ok: false, status: 409, error: `${twin.key} (${status}) is the same finding in ${path} already — ${way}` }
  }
  moveToOwner(entry, path)
  entry.updatedAt = ts
  return { ok: true, value: retroFindingView(store, entry) }
}

/** PATCH /api/retros/:id — one change at a time: `{dismissed}` or `{owner}`. The caller saves. */
export function patchRetroFinding(store: Store, ref: unknown, body: { dismissed?: unknown; owner?: unknown }, ts: string): Result<RetroFindingView> {
  if (body.owner === undefined) return dismissRetroFinding(store, ref, body.dismissed, ts)
  if (body.dismissed !== undefined) return { ok: false, status: 400, error: 'send dismissed or owner, not both' }
  return changeRetroOwner(store, ref, body.owner, ts)
}
