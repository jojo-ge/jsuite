// The retro backlog, on the store: a retro report's findings matched into it
// (a sighting on an entry seen before, a new entry otherwise) under the
// codebase that owns each fix, the lists GET /api/retros answers, File as
// ticket and Dismiss. The rules — the owner, the fingerprint, the match, the
// status — are app/utils/retroBacklog.ts.
//
// Explicit imports, no Nitro globals: tests/retroBacklog.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code.
import type { RetroFinding } from '../../app/utils/projectDone'
import {
  addSighting,
  isOpenRetroStatus,
  matchRetroFinding,
  retroFindingStatus,
  retroFingerprint,
  retroTicketDraft,
  retroTicketTargetBlocker,
  sortRetroBacklog,
  type RetroBacklogFinding,
  type RetroFindingStatus,
  type RetroFindingView,
} from '../../app/utils/retroBacklog'
import { mintTicket } from './reviewTickets'
import { projectRepoPath, resolveRepoParam } from './codebases'
import { findByRef } from './ids'
import { cleanLabels, isFinishedStatus, newId, nextKey, type Project, type Store, type Ticket } from './store'

const backlogOf = (store: Store): RetroBacklogFinding[] => (store.retroFindings ??= [])

/** The ticket an entry was filed as, while it still exists. */
const ticketOf = (store: Store, entry: RetroBacklogFinding): Ticket | undefined =>
  entry.ticket ? store.tickets.find((t) => t.id === entry.ticket!.ticketId) : undefined

function statusOf(store: Store, entry: RetroBacklogFinding, ticket = ticketOf(store, entry)): RetroFindingStatus {
  return retroFindingStatus(entry, ticket ? (isFinishedStatus(ticket.status) ? 'finished' : 'open') : null)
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

/** The codebase a report's finding names as owner — the project's own when it names none, null for one jTicket doesn't know. */
function ownerPath(store: Store, project: Pick<Project, 'repo'>, finding: Pick<RetroFinding, 'owner'>): string | null {
  if (!finding.owner) return projectRepoPath(project)
  const path = resolveRepoParam(store, finding.owner.replace(/(?<=.)\/+$/, ''))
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
}

/**
 * Match a project's freshly reported findings into the backlog (the caller
 * saves). Each finding gets its fingerprint and the entry it was kept as
 * (`finding.backlog`): another sighting of an entry that isn't fixed — the
 * one the session named in `matches` (resolved by findByRef), whichever
 * codebase owns it, else the one of the finding's owner with its fingerprint
 * — or a new `RF-n` entry under that owner. A matched entry keeps the owner
 * it has. Findings of one report that land on one entry make one sighting,
 * their evidence joined. A rerun of the project's retro then takes the
 * project's sighting off every entry it no longer reports, whichever codebase
 * owns it, and an entry left with none — never filed, never dismissed — goes.
 * A project with no repo keeps no backlog (its retro can't run anyway). The
 * caller has refused a report with an unknown owner (unknownRetroOwner).
 * Mutates `findings` and the store.
 */
export function recordSightings(store: Store, project: Pick<Project, 'id' | 'key' | 'repo'>, findings: RetroFinding[], ts: string): RecordedSightings {
  const out: RecordedSightings = { created: [], seenAgain: [] }
  const repo = projectRepoPath(project)
  const backlog = backlogOf(store)
  const rows = repo ? backlog.map((entry) => ({ entry, status: statusOf(store, entry) })) : []
  /** Entries this report landed on — once each. */
  const touched = new Set<string>()
  for (const f of findings) {
    f.fingerprint = retroFingerprint(f)
    const named = f.matches ? (findByRef(backlog, f.matches) ?? null) : null
    const owner = ownerPath(store, project, f)
    if (owner === null) throw new Error(`retro finding owner ${f.owner} is not a known codebase — refuse the report with unknownRetroOwner first`)
    delete f.matches
    delete f.owner
    f.backlog = null
    if (!repo) continue
    const sighting = { projectId: project.id, projectKey: project.key, findingId: f.id, at: ts, evidence: f.evidence }
    const hit = matchRetroFinding(rows, { fingerprint: f.fingerprint, owner, named })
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
      continue
    }
    const entry: RetroBacklogFinding = {
      id: newId('retrofinding'),
      key: nextKey(store, 'retroFinding'),
      repo,
      owner,
      fingerprint: f.fingerprint,
      category: f.category,
      severity: f.severity,
      title: f.title,
      detail: f.detail,
      suggestion: f.suggestion,
      sightings: [],
      ticket: null,
      dismissedAt: null,
      createdAt: ts,
      updatedAt: ts,
    }
    addSighting(entry, sighting, f.severity)
    backlog.push(entry)
    rows.push({ entry, status: 'open' })
    touched.add(entry.id)
    f.backlog = { id: entry.id, key: entry.key, seenBefore: false }
    out.created.push({ title: f.title, key: entry.key })
  }
  // What this project's earlier report raised and this one doesn't: no longer its sighting.
  for (const { entry } of rows) {
    if (touched.has(entry.id) || !entry.sightings.some((s) => s.projectId === project.id)) continue
    entry.sightings = entry.sightings.filter((s) => s.projectId !== project.id)
    entry.updatedAt = ts
  }
  store.retroFindings = backlog.filter((e) => e.sightings.length || e.ticket || e.dismissedAt)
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
    ticketNow: ticket ? { key: ticket.key, status: ticket.status, projectKey } : null,
  }
}

export interface RetroListOptions {
  all?: boolean
  status?: RetroFindingStatus | null
}

function listed(store: Store, entries: readonly RetroBacklogFinding[], opts: RetroListOptions): RetroFindingView[] {
  const rows = entries
    .map((e) => retroFindingView(store, e))
    .filter((v) => (opts.status ? v.status === opts.status : opts.all || isOpenRetroStatus(v.status)))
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

/** Counts per status for a codebase — the page's filter chips. */
export function retroBacklogCounts(store: Store, repo: string): Record<RetroFindingStatus, number> {
  return counted(store, ownedBy(store, repo))
}

/**
 * GET /api/retros?project= — what a project's retro matches against: every
 * codebase's findings, each with its owner, and the codebases the session can
 * name as one. The whole backlog, a forgotten codebase's findings included:
 * those can still be matched by key.
 */
export function retroBacklogForProject(store: Store, project: Pick<Project, 'repo'>, opts: RetroListOptions = {}) {
  const entries = backlogOf(store)
  return { codebases: retroCodebases(store, project), findings: listed(store, entries, opts), counts: counted(store, entries) }
}

export function findRetroFinding(store: Store, ref: unknown): RetroBacklogFinding | undefined {
  return findByRef(backlogOf(store), ref)
}

type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

/**
 * File as ticket: a `task` on the project the operator picked (in the
 * codebase that owns the finding; see retroTicketTargetBlocker), AFK unless
 * `agency: 'hitl'`, labelled `retro:finding`; the entry links it, and a
 * dismissed entry is taken off the dismissed pile. 409 while the entry's
 * ticket is still open, or once it is fixed. The caller saves.
 */
export function fileRetroTicket(
  store: Store,
  ref: unknown,
  body: { project?: unknown; agency?: unknown },
  ts: string,
  base: string,
): Result<{ finding: RetroFindingView; ticket: { id: string; key: string; projectKey: string } }> {
  const entry = findRetroFinding(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'retro finding not found' }
  if (typeof body.project !== 'string' || !body.project.trim()) return { ok: false, status: 400, error: 'project is required — the project (PROJ-n or id) the ticket goes on' }
  if (body.agency !== undefined && body.agency !== 'afk' && body.agency !== 'hitl') return { ok: false, status: 400, error: 'agency is afk (agents pick the ticket up) or hitl (a human looks first)' }
  const project = findByRef(store.projects, body.project.trim())
  if (!project) return { ok: false, status: 404, error: `project ${body.project} not found` }
  if (projectRepoPath(project) !== entry.owner) return { ok: false, status: 400, error: `${project.key} is in another codebase — ${entry.key} is for ${entry.owner} to fix` }
  const blocked = retroTicketTargetBlocker(project)
  if (blocked) return { ok: false, status: 409, error: blocked }
  const status = statusOf(store, entry)
  if (status === 'filed') return { ok: false, status: 409, error: `${entry.key} is already filed as ${entry.ticket!.ticketKey}, still open` }
  if (status === 'fixed') return { ok: false, status: 409, error: `${entry.key} is fixed — ${entry.ticket!.ticketKey} is finished` }
  const draft = retroTicketDraft(entry, { agency: body.agency === 'hitl' ? 'hitl' : 'afk', base })
  const ticket = mintTicket(store, project, { ...draft, labels: cleanLabels(draft.labels) }, ts)
  entry.ticket = { ticketId: ticket.id, ticketKey: ticket.key, projectId: project.id, at: ts }
  entry.dismissedAt = null
  entry.updatedAt = ts
  return { ok: true, value: { finding: retroFindingView(store, entry), ticket: { id: ticket.id, key: ticket.key, projectKey: project.key } } }
}

/** Dismiss (or, `dismissed: false`, restore) an entry. 409 for a filed one — its ticket is where it is decided. The caller saves. */
export function dismissRetroFinding(store: Store, ref: unknown, dismissed: unknown, ts: string): Result<RetroFindingView> {
  const entry = findRetroFinding(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'retro finding not found' }
  if (typeof dismissed !== 'boolean') return { ok: false, status: 400, error: 'send {dismissed: true} to dismiss, {dismissed: false} to restore' }
  if (dismissed && statusOf(store, entry) === 'filed') return { ok: false, status: 409, error: `${entry.key} is filed as ${entry.ticket!.ticketKey} — close or finish the ticket instead` }
  entry.dismissedAt = dismissed ? (entry.dismissedAt ?? ts) : null
  entry.updatedAt = ts
  return { ok: true, value: retroFindingView(store, entry) }
}
