// Deploys: the two standing projects every codebase has, and the record of
// each deploy that went out of it.
//
// **Standing projects.** A codebase has ONE Pre-deploy and ONE Post-deploy
// project — made by get-or-create (POST /api/projects/standing {repo}), never
// marked done. They are build projects (mode 'standard') carrying
// `project.standing`, so their tickets are ordinary tickets: implemented,
// merged and reviewed like any build's. Pre-deploy holds what must be settled
// before the next deploy; Post-deploy holds what waits until after it, or can
// only be done once it is live. What used to land in a project per audit run
// (mode 'predeploy', retired) or in a `PROJ-n follow ups` project lands in
// one of the two.
//
// **Reproduce tickets.** A ticket labelled `reproduce` is a suspected bug to
// prove, not to fix: its hand-off is /jreproduce whatever build project it
// sits in, a run never takes it, and a reproduction that holds takes the
// label off — from there it is a build ticket like the rest.
//
// **Deploy records** (`store.deploys`, key DEP-n). A codebase's own audit
// opens one before it sweeps (POST /api/deploys {repo, head}) — the door that
// refuses while the last one is unanswered or post-deploy tickets are still
// due. The operator then answers it: it went out, or it didn't (POST
// /api/deploys/:key/mark). Marked as gone out, every post-deploy ticket open
// at that moment becomes **due** for that deploy, one session inspects it and
// another writes its release notes.
//
// Pure (no Nuxt, no store): the server half is server/utils/deploys.ts and
// deploySessions.ts. Machine-local — never on the sync wire.

// ── Standing projects ───────────────────────────────────────────────────────

export const STANDING = ['predeploy', 'postdeploy'] as const
export type Standing = (typeof STANDING)[number]

export const STANDING_META: Record<Standing, { title: string; label: string; noun: string; icon: string; blurb: string; description: string }> = {
  predeploy: {
    title: 'Pre-deploy',
    label: 'Pre-deploy',
    noun: 'pre-deploy',
    icon: 'i-lucide-shield-alert',
    blurb: 'What must be settled before the next deploy.',
    description:
      "The codebase's standing pre-deploy list: everything that must be settled before the next deploy — what the pre-deploy audit suspects, " +
      'and any follow-up that cannot wait for a later release. A ticket labelled `reproduce` is a suspected bug, proved with /jreproduce before anyone fixes it; ' +
      'every other ticket is built like any build ticket. Never marked done: tickets come and go, the list stays.',
  },
  postdeploy: {
    title: 'Post-deploy',
    label: 'Post-deploy',
    noun: 'post-deploy',
    icon: 'i-lucide-rocket',
    blurb: 'What waits until after the next deploy, or can only be done once it is live.',
    description:
      "The codebase's standing post-deploy list: work that does not block a deploy and waits until after it, and checks that can only be made once a deploy is live " +
      '(type `verification`). When a deploy is marked as gone out, every ticket open here becomes due for it, and the next audit will not start until those are closed. ' +
      'Never marked done: tickets come and go, the list stays.',
  },
}

export function isStanding(v: unknown): v is Standing {
  return v === 'predeploy' || v === 'postdeploy'
}

/** The stored marker, or null for anything else. */
export function coerceStanding(raw: unknown): Standing | null {
  return isStanding(raw) ? raw : null
}

/** Which standing project this is — null for every other project. */
export function standingOf(project: { standing?: string | null } | null | undefined): Standing | null {
  return coerceStanding(project?.standing)
}

/** Why a standing project can't be marked done — null for any other project. */
export function standingDoneBlocker(project: { key: string; standing?: string | null }): string | null {
  const which = standingOf(project)
  if (!which) return null
  return `${project.key} is its codebase's standing ${STANDING_META[which].noun} list — tickets come and go, it is never finished`
}

// ── Reproduce tickets ───────────────────────────────────────────────────────

/** The label that makes a ticket a reproduction: proved with /jreproduce, never handed to a run. */
export const REPRODUCE_LABEL = 'reproduce'

export function isReproduction(ticket: { labels?: readonly string[] } | null | undefined): boolean {
  return (ticket?.labels ?? []).includes(REPRODUCE_LABEL)
}

// ── Deploy records ──────────────────────────────────────────────────────────

/** `pending` = audited, nobody has said whether it went out; the other two are the answer. */
export const DEPLOY_STATUSES = ['pending', 'deployed', 'not-shipped'] as const
export type DeployStatus = (typeof DEPLOY_STATUSES)[number]

/** The audit's verdict: '' until it has one. */
export type DeployVerdict = 'ship' | 'no-ship' | ''

/** A session out for a deploy — its inspection, or its release notes. */
export interface DeploySession {
  agent: string
  paneId: string
  /** Its claude session id — the ledger's key, and what its report names. */
  sessionId: string
  startedAt: string
}

export const INSPECTION_STATUSES = ['ok', 'warn', 'alert', 'error'] as const
/** ok = everything checked held; warn = something to look at; alert = production is wrong; error = the inspection could not run. */
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number]

export const CHECK_RESULTS = ['held', 'failed', 'skipped'] as const
export type CheckResult = (typeof CHECK_RESULTS)[number]

/** One due ticket as the inspection left it. */
export interface DeployCheck {
  /** The ticket's key. */
  ticket: string
  result: CheckResult
  note: string
}

export interface DeployInspection {
  /** The session out inspecting; null once it reported (or was cancelled). */
  running: DeploySession | null
  reportedAt: string | null
  /** The session that reported ('' when a report came with none out). */
  sessionId: string
  status: InspectionStatus | ''
  /** The commit production was found running — '' when the session could not tell. */
  live: string
  summary: string
  checks: DeployCheck[]
}

export interface DeployNotes {
  /** The session out writing them; null once it reported (or was cancelled). */
  running: DeploySession | null
  reportedAt: string | null
  sessionId: string
  summary: string
  /** The release notes: a doc on the Post-deploy project, tagged `release-notes`. */
  docId: string
  docKey: string
  documentKey: string
}

export interface Deploy {
  id: string
  key: string // DEP-1
  /** The codebase — a resolved repo path. */
  repo: string
  /** The window: what was live before (the last deploy that went out), and the audited commit. */
  base: string
  head: string
  status: DeployStatus
  verdict: DeployVerdict
  /** The audit's verdict in a paragraph — what ships, what holds it. */
  summary: string
  /** The audit's report (a DOC key) and its gate (a URL) — '' when it has none. */
  reportDoc: string
  gateUrl: string
  /** Ids of the pre-deploy tickets this audit filed. */
  tickets: string[]
  /** Ids of the post-deploy tickets that were open when it was marked as gone out — due for it. */
  due: string[]
  /** What the operator said when answering. */
  note: string
  /** When it was answered — went out, or didn't. null while pending. */
  answeredAt: string | null
  inspection: DeployInspection | null
  notes: DeployNotes | null
  createdAt: string
  updatedAt: string
}

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')
const strs = (v: unknown, cap = 500): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()))].slice(0, cap) : [])

export const DEPLOY_SUMMARY_CAP = 4000
export const DEPLOY_NOTE_CAP = 2000
const CHECKS_MAX = 200

/** A commit as a caller names it: a hex sha, 7–40 characters, lowercased — '' for anything else. */
export function cleanSha(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return /^[0-9a-f]{7,40}$/.test(s) ? s : ''
}

/** A sha as people read it. */
export const briefSha = (sha: string) => sha.slice(0, 7)

/** Whether two shas name the same commit, as far as their shorter one says. */
export function sameCommit(a: string, b: string): boolean {
  if (!a || !b) return false
  const n = Math.min(a.length, b.length)
  return a.slice(0, n) === b.slice(0, n)
}

export function coerceVerdict(raw: unknown): DeployVerdict {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s_]+/g, '-') : ''
  if (s === 'ship' || s === 'yes') return 'ship'
  if (s === 'no-ship' || s === 'no' || s === 'dont-ship' || s === 'do-not-ship') return 'no-ship'
  return ''
}

function coerceSession(raw: unknown): DeploySession | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.agent !== 'string' || !r.agent) return null
  return { agent: r.agent, paneId: str(r.paneId, 200), sessionId: str(r.sessionId, 200), startedAt: str(r.startedAt, 64) }
}

/** A report's checks, cleaned: one per ticket (the last said wins), an unknown result reads as skipped. */
export function cleanChecks(raw: unknown): DeployCheck[] {
  if (!Array.isArray(raw)) return []
  const byTicket = new Map<string, DeployCheck>()
  for (const item of raw) {
    const c = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const ticket = str(c.ticket, 64).toUpperCase()
    if (!ticket) continue
    const result = (CHECK_RESULTS as readonly string[]).includes(String(c.result)) ? (c.result as CheckResult) : 'skipped'
    byTicket.set(ticket, { ticket, result, note: str(c.note, 1000) })
  }
  return [...byTicket.values()].slice(0, CHECKS_MAX)
}

/** The status a report reads as when it names none: failed checks alert, skipped ones warn, otherwise ok. */
export function inspectionStatusOf(raw: unknown, checks: readonly DeployCheck[]): InspectionStatus {
  if ((INSPECTION_STATUSES as readonly string[]).includes(String(raw))) return raw as InspectionStatus
  if (checks.some((c) => c.result === 'failed')) return 'alert'
  if (checks.some((c) => c.result === 'skipped')) return 'warn'
  return 'ok'
}

function coerceInspection(raw: unknown): DeployInspection | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r) return null
  const running = coerceSession(r.running)
  const reportedAt = str(r.reportedAt, 64) || null
  if (!running && !reportedAt) return null
  const checks = cleanChecks(r.checks)
  return {
    running,
    reportedAt,
    sessionId: str(r.sessionId, 200),
    status: reportedAt ? inspectionStatusOf(r.status, checks) : '',
    live: cleanSha(r.live),
    summary: str(r.summary, DEPLOY_SUMMARY_CAP),
    checks,
  }
}

function coerceNotes(raw: unknown): DeployNotes | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r) return null
  const running = coerceSession(r.running)
  const reportedAt = str(r.reportedAt, 64) || null
  if (!running && !reportedAt) return null
  return {
    running,
    reportedAt,
    sessionId: str(r.sessionId, 200),
    summary: str(r.summary, DEPLOY_SUMMARY_CAP),
    docId: str(r.docId, 200),
    docKey: str(r.docKey, 64),
    documentKey: str(r.documentKey, 300),
  }
}

/** The stored shape, defaults filled; null for something that is no deploy record. */
export function coerceDeploy(raw: unknown): Deploy | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || !r.id || typeof r.repo !== 'string' || !r.repo) return null
  const key = str(r.key, 64)
  const base = cleanSha(r.base)
  const head = cleanSha(r.head)
  // A deploy is a window between two commits: without one there is nothing to answer.
  if (!key || !base || !head) return null
  const status = (DEPLOY_STATUSES as readonly string[]).includes(String(r.status)) ? (r.status as DeployStatus) : 'pending'
  return {
    id: r.id,
    key,
    repo: r.repo,
    base,
    head,
    status,
    verdict: coerceVerdict(r.verdict),
    summary: str(r.summary, DEPLOY_SUMMARY_CAP),
    reportDoc: str(r.reportDoc, 64),
    gateUrl: str(r.gateUrl, 1000),
    tickets: strs(r.tickets),
    due: status === 'deployed' ? strs(r.due) : [],
    note: str(r.note, DEPLOY_NOTE_CAP),
    answeredAt: status === 'pending' ? null : str(r.answeredAt, 64) || null,
    inspection: coerceInspection(r.inspection),
    notes: coerceNotes(r.notes),
    createdAt: str(r.createdAt, 64),
    updatedAt: str(r.updatedAt, 64),
  }
}

const keyNumber = (key: string) => Number(key.split('-').pop()) || 0
/** Oldest first, by key. */
export function sortDeploys<D extends { key: string }>(deploys: readonly D[]): D[] {
  return [...deploys].sort((a, b) => keyNumber(a.key) - keyNumber(b.key))
}

/** The codebase's deploy still waiting for its answer — there is at most one (the door refuses a second). */
export function pendingDeploy<D extends Pick<Deploy, 'key' | 'status'>>(deploys: readonly D[]): D | null {
  return sortDeploys(deploys).filter((d) => d.status === 'pending').pop() ?? null
}

/** The last deploy that went out — what is live, as far as jTicket was told. */
export function lastDeployed<D extends Pick<Deploy, 'key' | 'status'>>(deploys: readonly D[]): D | null {
  return sortDeploys(deploys).filter((d) => d.status === 'deployed').pop() ?? null
}

// ── Due tickets and the audit's door ────────────────────────────────────────

interface GateTicket {
  id: string
  key: string
  status: string
  projectId: string | null
}

const isOpen = (t: { status: string }) => t.status !== 'done' && t.status !== 'merged'
const byKey = (a: { key: string }, b: { key: string }) => keyNumber(a.key) - keyNumber(b.key) || a.key.localeCompare(b.key)

/**
 * The tickets a deploy made due, as they stand: those that were open in the
 * Post-deploy project when it was marked as gone out and are still there. One
 * moved out of the list since has been placed somewhere else and is no longer
 * this deploy's; one deleted is gone.
 */
export function dueTickets<T extends GateTicket>(deploy: Pick<Deploy, 'due' | 'status'>, tickets: readonly T[], postdeployId: string | null | undefined): T[] {
  if (deploy.status !== 'deployed' || !postdeployId) return []
  const due = new Set(deploy.due)
  return tickets.filter((t) => due.has(t.id) && t.projectId === postdeployId).sort(byKey)
}

/** A deploy's due tickets that are still open — what holds the next audit. */
export function dueOpen<T extends GateTicket>(deploy: Pick<Deploy, 'due' | 'status'>, tickets: readonly T[], postdeployId: string | null | undefined): T[] {
  return dueTickets(deploy, tickets, postdeployId).filter(isOpen)
}

/** The deploy a post-deploy ticket is due for (its key) — '' when it waits for the next one. */
export function dueFor(ticket: Pick<GateTicket, 'id'>, deploys: readonly Pick<Deploy, 'key' | 'due' | 'status'>[]): string {
  return sortDeploys(deploys).find((d) => d.status === 'deployed' && d.due.includes(ticket.id))?.key ?? ''
}

export interface AuditBlocker {
  /** `unanswered` = the last audit's deploy has no answer; `due` = post-deploy tickets from a deploy that went out are still open. */
  failed: 'unanswered' | 'due'
  message: string
  /** The deploy in the way (the first, when several hold due tickets). */
  deploy: string
  /** The due tickets still open, by key — [] for `unanswered`. */
  tickets: string[]
}

/**
 * Why a pre-deploy audit can't start in this codebase — null when it can.
 * Two rules, in order: the last audited deploy has to be answered (it went
 * out, or it didn't), and nothing left over from a deploy that already went
 * out may still be open. A post-deploy ticket filed since the last deploy
 * never holds an audit: it waits for the next one, and becomes due when that
 * is marked.
 */
export function auditBlocker(deploys: readonly Deploy[], tickets: readonly GateTicket[], postdeployId: string | null | undefined): AuditBlocker | null {
  const pending = pendingDeploy(deploys)
  if (pending) {
    return {
      failed: 'unanswered',
      deploy: pending.key,
      tickets: [],
      message: `${pending.key} (audited at ${briefSha(pending.head)}) has no answer yet — say whether it went out before auditing again: POST /api/deploys/${pending.key}/mark {deployed: true|false}`,
    }
  }
  const holding = sortDeploys(deploys)
    .map((d) => ({ deploy: d, open: dueOpen(d, tickets, postdeployId) }))
    .filter((x) => x.open.length)
  if (!holding.length) return null
  const keys = holding.flatMap((x) => x.open.map((t) => t.key))
  const from = holding.map((x) => x.deploy.key).join(', ')
  return {
    failed: 'due',
    deploy: holding[0]!.deploy.key,
    tickets: keys,
    message: `${keys.length} post-deploy ticket${keys.length === 1 ? ' is' : 's are'} still open from ${from} (${keys.slice(0, 12).join(', ')}${keys.length > 12 ? ', …' : ''}) — close ${keys.length === 1 ? 'it' : 'them'} out before the next audit`,
  }
}

/** Why a deploy can't be answered (again) — null when it can. Only the codebase's newest record is ever re-answered. */
export function markBlocker(deploy: Pick<Deploy, 'key' | 'status'>, deploys: readonly Pick<Deploy, 'key' | 'status'>[]): string | null {
  if (deploy.status === 'pending') return null
  const newest = sortDeploys(deploys).pop()
  if (newest && newest.key !== deploy.key) return `${deploy.key} was answered and ${newest.key} came after it — only the newest deploy's answer can be changed`
  return null
}

// ── What a deploy reads as ──────────────────────────────────────────────────

export interface DeployCounts {
  /** The pre-deploy tickets its audit filed: how many, and how many still open. */
  filed: number
  filedOpen: number
  /** The post-deploy tickets due for it, and how many still open. */
  due: number
  dueOpen: number
}

export function deployCounts(deploy: Deploy, tickets: readonly GateTicket[], postdeployId: string | null | undefined): DeployCounts {
  const filed = new Set(deploy.tickets)
  const mine = tickets.filter((t) => filed.has(t.id))
  const due = dueTickets(deploy, tickets, postdeployId)
  return { filed: mine.length, filedOpen: mine.filter(isOpen).length, due: due.length, dueOpen: due.filter(isOpen).length }
}

/** One line on where a deploy stands, for a row or a card. */
export function deployStateText(deploy: Deploy, counts: DeployCounts): string {
  if (deploy.status === 'pending') {
    const verdict = deploy.verdict === 'ship' ? 'audit says ship' : deploy.verdict === 'no-ship' ? 'audit says do not ship' : 'audit in progress'
    return `${verdict} — waiting for your answer: did it go out?`
  }
  if (deploy.status === 'not-shipped') return 'did not ship'
  if (deploy.inspection?.running) return 'went out — inspection running'
  if (counts.dueOpen) return `went out — ${counts.dueOpen} of ${counts.due} post-deploy ticket${counts.due === 1 ? '' : 's'} still open`
  if (deploy.inspection?.status === 'alert' || deploy.inspection?.status === 'error') return `went out — inspection: ${deploy.inspection.status}`
  return counts.due ? `went out — all ${counts.due} post-deploy ticket${counts.due === 1 ? '' : 's'} closed` : 'went out'
}

// ── What the API answers ────────────────────────────────────────────────────

/** A ticket as a deploy lists it. */
export interface TicketLine {
  id: string
  key: string
  title: string
  type: string
  status: string
  labels: string[]
}

/** A deploy as GET /api/deploys/:key answers it: the record, plus what its tickets say now. */
export interface DeployView extends Deploy {
  counts: DeployCounts
  state: string
  /** The pre-deploy tickets its audit filed, as they stand. */
  filed: TicketLine[]
  /** The post-deploy tickets due for it, as they stand. */
  dueTickets: TicketLine[]
}

/** One of the two standing projects, counted. */
export interface StandingSummary {
  id: string
  key: string
  title: string
  standing: Standing
  /** Its open tickets, and of those the ones to reproduce and the ones waiting on a human. */
  open: number
  reproduce: number
  hitl: number
  /** Post-deploy only: open tickets due for a deploy that went out, and open ones waiting for the next. 0 on Pre-deploy. */
  due: number
  waiting: number
}

/** GET /api/deploys?repo= — everything the Deploys page shows for a codebase. */
export interface DeploysSnapshot {
  repo: string
  /** The standing projects — null until the first get-or-create (or the first audit) makes them. */
  projects: { predeploy: StandingSummary | null; postdeploy: StandingSummary | null }
  /** Newest first. */
  deploys: DeployView[]
  /** The deploy waiting for its answer, and the last that went out — keys, '' for none. */
  pending: string
  live: string
  /** Whether an audit can start now, and what holds it when it can't. */
  gate: { open: boolean; blocker: AuditBlocker | null }
  /** The old per-audit and follow-ups projects still to fold in — [] once done. */
  fold: FoldSource[]
}

/** What POST /api/deploys/fold-in did. */
export interface FoldResult {
  folded: Array<{ project: string; to: Standing; into: string; moved: string[] }>
  skipped: Array<{ project: string; why: string }>
  projects: { predeploy: string; postdeploy: string }
}

// ── Folding the old projects in ─────────────────────────────────────────────

/** A follow-ups project by its title: "Follow ups", "PROJ-7 follow ups", "follow-ups". */
const FOLLOW_UPS_TITLE = /(^|\s)follow[\s-]*ups?\s*$/i
export function isFollowUpsTitle(title: string | null | undefined): boolean {
  return FOLLOW_UPS_TITLE.test(title ?? '')
}

/** The project a `PROJ-n follow ups` title names — '' for a bare "Follow ups". */
export function followUpsOrigin(title: string | null | undefined): string {
  return /^\s*(PROJ-\d+)\b/i.exec(title ?? '')?.[1]?.toUpperCase() ?? ''
}

interface FoldProject {
  id: string
  key: string
  title: string
  mode: string
  standing?: string | null
  doneAt?: string | null
  share?: unknown
  auto?: { enabled?: boolean } | null
}
interface FoldTicket extends GateTicket {
  labels?: readonly string[]
  plannedFor?: string | null
}
interface FoldPr {
  ticketId?: string | null
  projectId?: string | null
  status: string
}

export interface FoldSource {
  projectId: string
  key: string
  title: string
  /** `audit` = a project one audit run made (mode predeploy); `follow-ups` = a build project of out-of-scope findings. */
  kind: 'audit' | 'follow-ups'
  /** Where its open tickets go. */
  to: Standing
  /** The open tickets that would move, by key. */
  move: string[]
  /** How many finished tickets stay behind as its record. */
  stay: number
  /** Why it is left exactly as it is — null when it folds. */
  blocked: string | null
}

/**
 * What folding a codebase's old projects into its standing two would do: one
 * entry per project an audit run made (its open tickets go to Pre-deploy —
 * suspected bugs in code that is live now) and per follow-ups project (to
 * Post-deploy). A folded project keeps its finished tickets and its docs and
 * is marked done; one with work in flight is left alone, whole, with why.
 * `projects` are the codebase's; nothing here writes.
 */
export function foldPlan(projects: readonly FoldProject[], tickets: readonly FoldTicket[], prs: readonly FoldPr[]): FoldSource[] {
  const out: FoldSource[] = []
  for (const p of [...projects].sort(byKey)) {
    if (p.doneAt || standingOf(p)) continue
    const kind = p.mode === 'predeploy' ? 'audit' : p.mode === 'standard' && isFollowUpsTitle(p.title) ? 'follow-ups' : null
    if (!kind) continue
    const mine = tickets.filter((t) => t.projectId === p.id && !t.plannedFor)
    const open = mine.filter(isOpen).sort(byKey)
    const openPr = new Set(prs.filter((pr) => pr.projectId === p.id && (pr.status === 'open' || pr.status === 'conflicted')).map((pr) => pr.ticketId))
    let blocked: string | null = null
    if (p.share) blocked = 'it is shared with another machine'
    else if (p.auto?.enabled) blocked = 'its run is on'
    else if (kind === 'follow-ups') {
      // A reproduction holds no branch or PR, so an audit board's in-progress tickets move as they are; a build's don't.
      const inFlight = open.filter((t) => t.status === 'in_progress')
      const withPr = open.filter((t) => openPr.has(t.id))
      if (inFlight.length) blocked = `${inFlight.map((t) => t.key).join(', ')} ${inFlight.length === 1 ? 'is' : 'are'} in progress`
      else if (withPr.length) blocked = `${withPr.map((t) => t.key).join(', ')} ${withPr.length === 1 ? 'has' : 'have'} a local PR open`
    }
    out.push({
      projectId: p.id,
      key: p.key,
      title: p.title,
      kind,
      to: kind === 'audit' ? 'predeploy' : 'postdeploy',
      move: open.map((t) => t.key),
      stay: mine.length - open.length,
      blocked,
    })
  }
  return out
}

/** The label a moved ticket gains, naming where it came from: `from:PROJ-7`. */
export const fromLabel = (projectKey: string) => `from:${projectKey}`

/**
 * A folded ticket's labels: where it came from, and — for an audit board's
 * ticket nobody has reproduced yet and an agent could — `reproduce`, which is
 * what its old project's mode used to say for it.
 */
export function foldedLabels(labels: readonly string[], source: Pick<FoldSource, 'kind' | 'key' | 'title'>): string[] {
  const out = [...labels]
  const add = (l: string) => {
    if (!out.includes(l)) out.push(l)
  }
  if (source.kind === 'audit') {
    const proved = out.some((l) => /^predeploy:(reproduced|flaky|not-reproduced|already-fixed|invalid|unclear|blocked)$/.test(l))
    if (!proved && !out.includes('hitl')) add(REPRODUCE_LABEL)
  }
  add(fromLabel(source.kind === 'follow-ups' ? followUpsOrigin(source.title) || source.key : source.key))
  return out
}

// ── The release notes' raw material ─────────────────────────────────────────

/** One commit on the deployed branch's own line, newest first in a digest. */
export interface ChangeCommit {
  sha: string
  subject: string
  author: string
  date: string
  /** The GitHub PR it merged, read off its subject — null for a direct commit. */
  pr: number | null
}

export interface ChangeTicket {
  key: string
  title: string
  type: string
  labels: string[]
  completedAt: string | null
}

/** A merged pull request in the window, joined to the jTicket project or ticket whose branch it carried. */
export interface ChangePr {
  number: number
  title: string
  url: string
  branch: string
  mergedAt: string
  /** The project whose integration branch this was — null when jTicket has none. */
  project: { key: string; title: string; type: string } | null
  /** That project's tickets finished by the merge (and after its previous one), or the one ticket whose own branch this was. */
  tickets: ChangeTicket[]
}

/** The PR number a commit subject names: GitHub's merge commit, or a squash merge's trailing (#n). */
export function prNumberOf(subject: string): number | null {
  const merge = /^Merge pull request #(\d+)\b/.exec(subject)
  if (merge) return Number(merge[1])
  const squash = /\(#(\d+)\)\s*$/.exec(subject)
  return squash ? Number(squash[1]) : null
}

/** The head branch a GitHub merge commit's subject names ("… from owner/branch") — '' for any other subject. */
export function mergedBranchOf(subject: string): string {
  return /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject)?.[1] ?? ''
}

/**
 * The tickets a project shipped in one merged PR: those finished by the time
 * it merged and after the project's previous merge — so a standing project,
 * whose branch lands again and again, credits each ticket to one release.
 * With no merge time on record, every finished ticket counts.
 */
export function ticketsShippedBy<T extends { completedAt: string | null; status: string }>(tickets: readonly T[], mergedAt: string, previousMergedAt = ''): T[] {
  return tickets.filter((t) => {
    if (t.status !== 'done' && t.status !== 'merged') return false
    if (!mergedAt || !t.completedAt) return true
    return t.completedAt <= mergedAt && (!previousMergedAt || t.completedAt > previousMergedAt)
  })
}
