// Deploys on the store: a codebase's two standing projects, its deploy
// records, the audit's door, the answer, the reports its sessions send back,
// and the one-time fold of the old per-audit and follow-ups projects. The
// rules and the shapes are app/utils/deploys.ts; this file applies them to a
// Store the caller loaded and saves. The herdr half — the inspection and
// release-notes sessions — and the git half (what a window changed) are
// deploySessions.ts and deployChanges.ts.
//
// Explicit imports, no Nitro globals: tests/deploys.test.ts runs these over a
// plain Store object. Nothing here starts anything.
import {
  DEPLOY_NOTE_CAP,
  DEPLOY_SUMMARY_CAP,
  REPRODUCE_LABEL,
  STANDING_META,
  auditBlocker,
  cleanChecks,
  cleanSha,
  coerceVerdict,
  deployCounts,
  deployStateText,
  dueFor,
  dueTickets,
  foldPlan,
  foldedLabels,
  inspectionStatusOf,
  lastDeployed,
  markBlocker,
  pendingDeploy,
  sameCommit,
  briefSha,
  sortDeploys,
  standingOf,
  type AuditBlocker,
  type Deploy,
  type DeployInspection,
  type DeployNotes,
  type DeployView,
  type DeploysSnapshot,
  type FoldResult,
  type FoldSource,
  type Standing,
  type StandingSummary,
  type TicketLine,
} from '../../app/utils/deploys'
import { projectRepoPath } from './codebases'
import { findByRef } from './ids'
import { isFinishedStatus, newId, nextKey, type Doc, type Project, type Store, type Ticket } from './store'

type Refusal = { ok: false; status: number; error: string; data?: Record<string, unknown> }
const refuse = (status: number, error: string, data?: Record<string, unknown>): Refusal => ({ ok: false, status, error, ...(data ? { data } : {}) })

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')
const isOpen = (t: Pick<Ticket, 'status'>) => !isFinishedStatus(t.status)
const keyNumber = (key: string) => Number(key.split('-').pop()) || 0
const byKey = (a: { key: string }, b: { key: string }) => keyNumber(a.key) - keyNumber(b.key)

// ── Standing projects ───────────────────────────────────────────────────────

/** The codebase's standing project of this kind, if it exists. Oldest wins, so a duplicate can never make get-or-create flip. */
export function findStanding(store: Pick<Store, 'projects'>, repoPath: string, which: Standing): Project | undefined {
  return store.projects
    .filter((p) => standingOf(p) === which && projectRepoPath(p) === repoPath)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
}

export interface StandingProjects {
  predeploy: Project
  postdeploy: Project
  /** Which of the two this call made — [] when both were there. */
  created: Standing[]
}

/**
 * Get-or-create the codebase's Pre-deploy and Post-deploy projects (the
 * caller saves when `created` isn't empty). Idempotent: an agent calls it
 * before filing without checking first.
 */
export function ensureStanding(store: Store, repoPath: string, at = new Date().toISOString()): StandingProjects {
  const created: Standing[] = []
  const one = (which: Standing): Project => {
    const existing = findStanding(store, repoPath, which)
    if (existing) return existing
    const meta = STANDING_META[which]
    const project: Project = {
      id: newId('proj'),
      key: nextKey(store, 'project'),
      title: meta.title,
      description: meta.description,
      mode: 'standard',
      standing: which,
      repo: repoPath,
      integrationBranch: '',
      integrationBase: '',
      starred: false,
      position: null,
      hidden: false,
      share: null,
      prompts: {},
      createdAt: at,
      updatedAt: at,
    }
    store.projects.push(project)
    created.push(which)
    return project
  }
  const predeploy = one('predeploy')
  const postdeploy = one('postdeploy')
  return { predeploy, postdeploy, created }
}

// ── Deploy records ──────────────────────────────────────────────────────────

export const deploysOf = (store: Pick<Store, 'deploys'>): Deploy[] => store.deploys ?? []

/** The deploy `ref` names — its id or its key (DEP-n). */
export function findDeploy(store: Pick<Store, 'deploys'>, ref: unknown): Deploy | undefined {
  // DEP-n however it was typed: a key in a URL arrives in whatever case the caller used.
  return findByRef(deploysOf(store), typeof ref === 'string' && /^dep-\d+$/i.test(ref.trim()) ? ref.trim().toUpperCase() : ref)
}

/** A codebase's deploys, oldest first. */
export function deploysOfRepo(store: Pick<Store, 'deploys'>, repoPath: string): Deploy[] {
  return sortDeploys(deploysOf(store).filter((d) => d.repo === repoPath))
}

/** Why an audit can't start in this codebase now — null when it can. */
export function auditBlockerFor(store: Store, repoPath: string): AuditBlocker | null {
  return auditBlocker(deploysOfRepo(store, repoPath), store.tickets, findStanding(store, repoPath, 'postdeploy')?.id)
}

export interface DeployFields {
  head?: unknown
  base?: unknown
  verdict?: unknown
  summary?: unknown
  reportDoc?: unknown
  gateUrl?: unknown
  /** The pre-deploy tickets this audit filed (keys or ids) — replaces the list. */
  tickets?: unknown
  /** …or adds to it. */
  addTickets?: unknown
}

function ticketIds(store: Pick<Store, 'tickets'>, raw: unknown): { ids: string[]; unknown: string[] } {
  const ids: string[] = []
  const unknown: string[] = []
  for (const ref of Array.isArray(raw) ? raw : []) {
    const t = findByRef(store.tickets, ref)
    if (!t) unknown.push(String(ref))
    else if (!ids.includes(t.id)) ids.push(t.id)
  }
  return { ids, unknown }
}

/**
 * Apply a write's fields to a deploy: absent fields stay. The window (base,
 * head) moves only while the deploy is unanswered — an audit that is run
 * again at a newer commit is the same deploy. Returns an error string instead
 * of throwing so the handler owns the status code.
 */
export function writeDeployFields(store: Pick<Store, 'tickets' | 'docs'>, deploy: Deploy, fields: DeployFields, at: string): string | null {
  for (const name of ['head', 'base'] as const) {
    if (fields[name] === undefined) continue
    const sha = cleanSha(fields[name])
    if (!sha) return `${name} is not a commit — send its sha (7 to 40 hex characters)`
    if (deploy.status !== 'pending' && !sameCommit(sha, deploy[name])) return `${deploy.key} was answered — its window (${briefSha(deploy.base)}..${briefSha(deploy.head)}) no longer moves`
    deploy[name] = sha
  }
  if (sameCommit(deploy.base, deploy.head)) return `${deploy.key}'s window is empty: base and head are both ${briefSha(deploy.head)}`
  if (fields.verdict !== undefined) deploy.verdict = coerceVerdict(fields.verdict)
  if (fields.summary !== undefined) deploy.summary = str(fields.summary, DEPLOY_SUMMARY_CAP)
  if (fields.gateUrl !== undefined) deploy.gateUrl = str(fields.gateUrl, 1000)
  if (fields.reportDoc !== undefined) {
    const ref = str(fields.reportDoc, 200)
    const doc = ref ? findByRef(store.docs, ref) : null
    if (ref && !doc) return `unknown doc: ${ref} — reportDoc names the audit's report, a DOC-n`
    deploy.reportDoc = doc?.key ?? ''
  }
  if (fields.tickets !== undefined || fields.addTickets !== undefined) {
    const named = ticketIds(store, fields.tickets !== undefined ? fields.tickets : fields.addTickets)
    if (named.unknown.length) return `unknown ticket${named.unknown.length === 1 ? '' : 's'}: ${named.unknown.join(', ')}`
    deploy.tickets = fields.tickets !== undefined ? named.ids : [...new Set([...deploy.tickets, ...named.ids])]
  }
  deploy.updatedAt = at
  return null
}

/**
 * POST /api/deploys {repo, head, base?, …} — the audit's door. It makes the
 * codebase's standing projects when they aren't there, refuses (409, with
 * `data.failed` and the tickets in the way) while the last deploy is
 * unanswered or post-deploy tickets are still due, and otherwise opens the
 * record the audit works on. The base is the last deploy that went out; the
 * first one names it. The caller saves.
 */
export function openDeploy(
  store: Store,
  repoPath: string,
  fields: DeployFields,
  at: string,
): { ok: true; deploy: Deploy; projects: StandingProjects } | Refusal {
  const head = cleanSha(fields.head)
  if (!head) return refuse(400, 'head is required — the commit being audited (its sha, 7 to 40 hex characters)')
  const projects = ensureStanding(store, repoPath)
  const blocked = auditBlockerFor(store, repoPath)
  if (blocked) return refuse(409, blocked.message, { failed: blocked.failed, deploy: blocked.deploy, tickets: blocked.tickets })
  const live = lastDeployed(deploysOfRepo(store, repoPath))
  const base = fields.base !== undefined && fields.base !== '' && fields.base !== null ? cleanSha(fields.base) : (live?.head ?? '')
  if (!base) {
    return refuse(400, fields.base ? 'base is not a commit — send its sha (7 to 40 hex characters)' : 'base is required for a codebase with no deploy on record — the commit that is live now')
  }
  if (sameCommit(base, head)) return refuse(400, `nothing to audit: ${briefSha(head)} is what is live already`)
  const deploy: Deploy = {
    id: newId('deploy'),
    key: '',
    repo: repoPath,
    base,
    head,
    status: 'pending',
    verdict: '',
    summary: '',
    reportDoc: '',
    gateUrl: '',
    tickets: [],
    due: [],
    note: '',
    answeredAt: null,
    inspection: null,
    notes: null,
    createdAt: at,
    updatedAt: at,
  }
  const problem = writeDeployFields(store, deploy, { ...fields, head: undefined, base: undefined }, at)
  if (problem) return refuse(400, problem)
  deploy.key = nextKey(store, 'deploy')
  store.deploys = [...deploysOf(store), deploy]
  return { ok: true, deploy, projects }
}

const line = (t: Ticket): TicketLine => ({ id: t.id, key: t.key, title: t.title, type: t.type, status: t.status, labels: t.labels })

/** A standing project's own tickets, drafts left out, in key order. */
function ticketsIn(store: Pick<Store, 'tickets'>, project: Project | undefined): Ticket[] {
  if (!project) return []
  return store.tickets.filter((t) => t.projectId === project.id && !t.plannedFor).sort(byKey)
}

/**
 * POST /api/deploys/:key/mark {deployed, head?, note?} — the answer. Gone
 * out: every ticket open in the Post-deploy project right now becomes due for
 * this deploy (the next audit waits on them), and the caller starts the
 * inspection and the release notes. Not shipped: nothing becomes due, and the
 * next audit starts from the same base. Only the codebase's newest deploy is
 * ever answered again. The caller saves.
 */
export function markDeploy(
  store: Store,
  deploy: Deploy,
  body: { deployed?: unknown; head?: unknown; note?: unknown },
  at: string,
): { ok: true; deploy: Deploy; due: TicketLine[]; openPredeploy: TicketLine[] } | Refusal {
  if (typeof body.deployed !== 'boolean') return refuse(400, 'send deployed: true (it went out) or false (it did not ship)')
  const blocked = markBlocker(deploy, deploysOfRepo(store, deploy.repo))
  if (blocked) return refuse(409, blocked)
  if (body.head !== undefined && body.head !== '' && body.head !== null) {
    const head = cleanSha(body.head)
    if (!head) return refuse(400, 'head is not a commit — send the sha that went out (7 to 40 hex characters)')
    if (sameCommit(head, deploy.base)) return refuse(400, `${briefSha(head)} is what was live before — nothing went out`)
    deploy.head = head
  }
  const { predeploy, postdeploy } = ensureStanding(store, deploy.repo)
  deploy.note = body.note === undefined ? deploy.note : str(body.note, DEPLOY_NOTE_CAP)
  deploy.answeredAt = at
  deploy.updatedAt = at
  if (body.deployed) {
    deploy.status = 'deployed'
    // What an earlier deploy already made due stays that deploy's: a ticket is due once.
    const taken = new Set(deploysOfRepo(store, deploy.repo).filter((d) => d.id !== deploy.id).flatMap((d) => d.due))
    deploy.due = ticketsIn(store, postdeploy).filter((t) => isOpen(t) && !taken.has(t.id)).map((t) => t.id)
  } else {
    deploy.status = 'not-shipped'
    deploy.due = []
  }
  return {
    ok: true,
    deploy,
    due: dueTickets(deploy, store.tickets, postdeploy.id).map((t) => line(t as Ticket)),
    openPredeploy: ticketsIn(store, predeploy).filter(isOpen).map(line),
  }
}

// ── What the sessions send back ─────────────────────────────────────────────

const emptyInspection = (): DeployInspection => ({ running: null, reportedAt: null, sessionId: '', status: '', live: '', summary: '', checks: [] })
const emptyNotes = (): DeployNotes => ({ running: null, reportedAt: null, sessionId: '', summary: '', docId: '', docKey: '', documentKey: '' })

/**
 * Whether a report may land: one that names a session other than the one out
 * is a replaced session finishing anyway, and is refused. A report naming no
 * session is taken (a session isn't told its own id), and so is any report
 * with none out.
 */
function fromLiveSession(running: { sessionId: string } | null | undefined, session: string): boolean {
  return !session || !running || !running.sessionId || running.sessionId === session
}

/**
 * POST /api/deploys/:key/inspection/report {session?, status?, live?,
 * summary?, checks?} — what the inspection found. A report from a session
 * other than the one out (a cancelled one finishing anyway) is refused, so it
 * can't overwrite what the live one will say. The caller saves.
 */
export function recordInspection(deploy: Deploy, body: Record<string, unknown>, at: string): { ok: true; inspection: DeployInspection } | Refusal {
  if (deploy.status !== 'deployed') return refuse(409, `${deploy.key} has not gone out — there is nothing to inspect`)
  const session = str(body.session, 200)
  const was = deploy.inspection ?? emptyInspection()
  if (!fromLiveSession(was.running, session)) return refuse(409, `another inspection of ${deploy.key} is out (since ${was.running!.startedAt}) — this report is not its`)
  const checks = cleanChecks(body.checks)
  deploy.inspection = {
    running: null,
    reportedAt: at,
    sessionId: session || was.running?.sessionId || '',
    status: inspectionStatusOf(body.status, checks),
    live: cleanSha(body.live),
    summary: str(body.summary, DEPLOY_SUMMARY_CAP),
    checks,
  }
  deploy.updatedAt = at
  return { ok: true, inspection: deploy.inspection }
}

/**
 * POST /api/deploys/:key/release-notes/report {session?, doc, summary?} —
 * the release notes are written: `doc` names them, a doc on the codebase's
 * Post-deploy project. The caller saves.
 */
export function recordNotes(store: Pick<Store, 'docs'>, deploy: Deploy, body: Record<string, unknown>, at: string): { ok: true; notes: DeployNotes; doc: Doc } | Refusal {
  if (deploy.status !== 'deployed') return refuse(409, `${deploy.key} has not gone out — release notes are written for a deploy that did`)
  const session = str(body.session, 200)
  const was = deploy.notes ?? emptyNotes()
  if (!fromLiveSession(was.running, session)) return refuse(409, `another session is writing ${deploy.key}'s release notes (since ${was.running!.startedAt}) — this report is not its`)
  const ref = str(body.doc, 200)
  const doc = ref ? findByRef(store.docs, ref) : undefined
  if (!doc) return refuse(400, ref ? `unknown doc: ${ref}` : 'doc is required — the release notes, a DOC-n')
  deploy.notes = {
    running: null,
    reportedAt: at,
    sessionId: session || was.running?.sessionId || '',
    summary: str(body.summary, DEPLOY_SUMMARY_CAP),
    docId: doc.id,
    docKey: doc.key,
    documentKey: doc.documentKey,
  }
  deploy.updatedAt = at
  return { ok: true, notes: deploy.notes, doc }
}

// ── Reading ─────────────────────────────────────────────────────────────────


export function deployView(store: Store, deploy: Deploy): DeployView {
  const postdeploy = findStanding(store, deploy.repo, 'postdeploy')
  const counts = deployCounts(deploy, store.tickets, postdeploy?.id)
  const filed = new Set(deploy.tickets)
  return {
    ...deploy,
    counts,
    state: deployStateText(deploy, counts),
    filed: store.tickets.filter((t) => filed.has(t.id)).sort(byKey).map(line),
    dueTickets: dueTickets(deploy, store.tickets, postdeploy?.id).map((t) => line(t as Ticket)),
  }
}


function standingSummary(store: Store, project: Project | undefined, deploys: readonly Deploy[]): StandingSummary | null {
  const which = standingOf(project)
  if (!project || !which) return null
  const open = ticketsIn(store, project).filter(isOpen)
  const due = which === 'postdeploy' ? open.filter((t) => dueFor(t, deploys)).length : 0
  return {
    id: project.id,
    key: project.key,
    title: project.title,
    standing: which,
    open: open.length,
    reproduce: open.filter((t) => t.labels.includes(REPRODUCE_LABEL)).length,
    hitl: open.filter((t) => t.labels.includes('hitl')).length,
    due,
    waiting: which === 'postdeploy' ? open.length - due : 0,
  }
}


/** GET /api/deploys?repo= — everything the Deploys page shows for a codebase. Reads only. */
export function deploysSnapshot(store: Store, repoPath: string): DeploysSnapshot {
  const deploys = deploysOfRepo(store, repoPath)
  const blocker = auditBlockerFor(store, repoPath)
  return {
    repo: repoPath,
    projects: {
      predeploy: standingSummary(store, findStanding(store, repoPath, 'predeploy'), deploys),
      postdeploy: standingSummary(store, findStanding(store, repoPath, 'postdeploy'), deploys),
    },
    deploys: [...deploys].reverse().map((d) => deployView(store, d)),
    pending: pendingDeploy(deploys)?.key ?? '',
    live: lastDeployed(deploys)?.key ?? '',
    gate: { open: !blocker, blocker },
    fold: foldPlanFor(store, repoPath),
  }
}

// ── The fold ────────────────────────────────────────────────────────────────

/** What folding this codebase's old projects in would do (app/utils/deploys.ts foldPlan). Reads only. */
export function foldPlanFor(store: Store, repoPath: string): FoldSource[] {
  const projects = store.projects.filter((p) => projectRepoPath(p) === repoPath)
  return foldPlan(projects, store.tickets, store.prs)
}


/**
 * POST /api/deploys/fold-in {repo, projects?} — move the open tickets of the
 * codebase's old audit boards into its Pre-deploy project and those of its
 * follow-ups projects into Post-deploy, and mark each emptied project done
 * (its finished tickets and its docs stay with it as its record). A project
 * with work in flight is skipped whole, with why. `only` (project keys or
 * ids) folds just those. Nothing is started; the caller saves.
 */
export function foldIn(store: Store, repoPath: string, only: unknown, at: string): FoldResult {
  const standing = ensureStanding(store, repoPath)
  const named = Array.isArray(only) && only.length ? new Set(only.map((ref) => findByRef(store.projects, ref)?.id).filter(Boolean)) : null
  const result: FoldResult = { folded: [], skipped: [], projects: { predeploy: standing.predeploy.key, postdeploy: standing.postdeploy.key } }
  for (const source of foldPlanFor(store, repoPath)) {
    if (named && !named.has(source.projectId)) continue
    if (source.blocked) {
      result.skipped.push({ project: source.key, why: source.blocked })
      continue
    }
    const into = standing[source.to]
    const project = store.projects.find((p) => p.id === source.projectId)!
    const moving = new Set(source.move)
    for (const t of store.tickets) {
      if (t.projectId !== project.id || !moving.has(t.key)) continue
      t.projectId = into.id
      t.labels = foldedLabels(t.labels, source)
      // A branch cut off the old project's integration branch would carry that branch's commits into the new one's PR.
      if (t.status === 'todo') t.branch = ''
      t.updatedAt = at
    }
    project.description = `${project.description.trim()}\n\nFolded into ${into.key} (${into.title}) on ${at.slice(0, 10)}: ${source.move.length} open ticket${source.move.length === 1 ? '' : 's'} moved${source.move.length ? ` (${source.move.join(', ')})` : ''}.`.trim()
    project.doneAt = at
    project.updatedAt = at
    result.folded.push({ project: source.key, to: source.to, into: into.key, moved: source.move })
  }
  return result
}
