// Monitors — a codebase's repeatable checks of what it runs on and of itself.
//
// A **monitor** is a per-codebase record holding a recipe: how an agent checks
// one thing — a service the codebase uses (its hosting, its error tracker, its
// security scanner…) or the code itself (a hygiene sweep) — and what counts as
// normal there. jTicket gives none of those tools a meaning: a Fable 5.2 setup
// session explores the codebase, works out how it reaches the thing, proves
// the check once and writes the recipe (prompt kinds `monitor:setup` and
// `monitor:discover`, skill `jmonitor-setup`).
//
// **Running** a monitor makes a new project of mode `monitor` — the run's
// record (`project.monitorRun`) — and dispatches one session on the recipe
// (prompt kind `monitor:run`, skill `jmonitor-run`). The session reports back
// `{status, summary, findings}`; each finding becomes a record-only ticket on
// the run's project (`ticket.monitorFinding`), marked new or recurring against
// the monitor's previous reported run by its fingerprint. Nothing in a monitor
// project is ever dispatched.
//
// **Triage**: the run also gives each finding a **priority** — how soon it is
// worth acting on here: critical, high, medium or low — beside its severity
// (how bad the tool or the rule says it is; left unsaid, the priority is read
// off the severity). The ticket is tagged `priority:<level>`, and the run's
// **Move to build** files the findings at a level and up as work on a new
// build project (app/utils/monitorPromote.ts).
//
// Pure (no Nuxt, no store, no I/O): tests/monitors.test.ts. The store half is
// server/utils/monitors.ts, the herdr half server/utils/monitorSessions.ts.
// Machine-local like worktree guides — never on the sync wire.

// ── The monitor ─────────────────────────────────────────────────────────────

/** A repo file the recipe rests on, hashed at save (the worktree guide's mechanism). */
export interface MonitorSource {
  path: string
  hash: string
}

/** A herdr session out for a monitor — its setup, or a run. */
export interface MonitorSession {
  agent: string
  paneId: string
  /** Its claude session id — the ledger's key, and its transcript's name. */
  sessionId: string
  startedAt: string
}

export interface Monitor {
  id: string
  key: string // MON-1
  /** The codebase it belongs to — a resolved repo path. */
  repo: string
  name: string
  /** One line: what it watches, in the human's words. A draft has only this. */
  purpose: string
  /** What it reads — "Sentry", "DigitalOcean", "the code" — free text, '' when unsaid. */
  tool: string
  /** Markdown, for agents: how to run the check and what counts as ok, warn and alert. '' = a draft. */
  recipe: string
  /** How the check authenticates, by name only — a CLI login, an env var's name, an MCP server. Never a secret. */
  access: string
  sources: MonitorSource[]
  /** The setup session ran the check once for real. */
  verified: boolean
  author: string
  /** The setup session out writing (or rewriting) the recipe; null when none is. */
  setup: MonitorSession | null
  createdAt: string
  updatedAt: string
}

export const MONITOR_KEY = /^MON-\d+$/
export const MONITOR_NAME_CAP = 80
export const MONITOR_PURPOSE_CAP = 600
export const MONITOR_RECIPE_CAP = 20_000
export const MONITOR_ACCESS_CAP = 2_000
const TOOL_CAP = 60

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')
/** One line: a prompt is typed into a terminal, where a newline submits it early. */
export const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim()

function coerceSession(raw: unknown): MonitorSession | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.agent !== 'string' || !r.agent) return null
  return { agent: r.agent, paneId: str(r.paneId, 200), sessionId: str(r.sessionId, 200), startedAt: str(r.startedAt, 64) }
}

function coerceSources(raw: unknown): MonitorSource[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({ path: String(s.path ?? ''), hash: String(s.hash ?? '') }))
    .filter((s) => s.path)
}

/** What a store file may hold, coerced; null when it isn't a monitor (no id, key or repo). */
export function coerceMonitor(raw: unknown): Monitor | null {
  const m = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!m || typeof m.id !== 'string' || !m.id || typeof m.key !== 'string' || !MONITOR_KEY.test(m.key)) return null
  const repo = str(m.repo, 2000)
  if (!repo) return null
  return {
    id: m.id,
    key: m.key,
    repo,
    name: str(m.name, MONITOR_NAME_CAP) || m.key,
    purpose: str(m.purpose, MONITOR_PURPOSE_CAP),
    tool: str(m.tool, TOOL_CAP),
    recipe: str(m.recipe, MONITOR_RECIPE_CAP),
    access: str(m.access, MONITOR_ACCESS_CAP),
    sources: coerceSources(m.sources),
    verified: m.verified === true,
    author: str(m.author, 80),
    setup: coerceSession(m.setup),
    createdAt: str(m.createdAt, 64),
    updatedAt: str(m.updatedAt, 64),
  }
}

/** A name for a monitor made from only what it should watch: the first few words of it. */
export function monitorNameFrom(purpose: string): string {
  const words = oneLine(purpose).replace(/[.!?:;,]+$/, '').split(' ').filter(Boolean)
  const name = words.slice(0, 6).join(' ')
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, MONITOR_NAME_CAP)
}

/**
 * The fields a monitor write may carry — a create (POST) or the setup
 * session's PUT. Absent fields are left as they are; `problems` are what makes
 * the write a 400. Sources are passed through for the server to resolve and
 * hash (they are repo files).
 */
export interface MonitorFields {
  name?: string
  purpose?: string
  tool?: string
  recipe?: string
  access?: string
  verified?: boolean
  author?: string
  sources?: string[]
}

export function cleanMonitorFields(raw: unknown): { fields: MonitorFields; problems: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const fields: MonitorFields = {}
  const problems: string[] = []
  const text = (name: 'name' | 'purpose' | 'tool' | 'recipe' | 'access' | 'author', cap: number) => {
    if (b[name] === undefined) return
    if (typeof b[name] !== 'string') return void problems.push(`${name} must be text`)
    const value = (b[name] as string).trim()
    if (value.length > cap) return void problems.push(`${name} is over ${cap} characters`)
    fields[name] = value
  }
  text('name', MONITOR_NAME_CAP)
  text('purpose', MONITOR_PURPOSE_CAP)
  text('tool', TOOL_CAP)
  text('recipe', MONITOR_RECIPE_CAP)
  text('access', MONITOR_ACCESS_CAP)
  text('author', 80)
  if (b.verified !== undefined) fields.verified = b.verified === true
  if (b.sources !== undefined) {
    if (!Array.isArray(b.sources)) problems.push('sources must be a list of repo-relative paths')
    else fields.sources = b.sources.map((s) => (typeof s === 'string' ? s : typeof (s as any)?.path === 'string' ? (s as any).path : '')).filter(Boolean)
  }
  return { fields, problems }
}

/**
 * Where a monitor stands: a `draft` has no recipe yet (it can't run), `stale`
 * means a file its recipe rests on changed since it was written (it still
 * runs — re-run setup to bring it up to date), `ready` is neither.
 */
export type MonitorState = 'draft' | 'ready' | 'stale'

export function monitorState(monitor: Pick<Monitor, 'recipe'>, changed: readonly string[]): MonitorState {
  if (!monitor.recipe.trim()) return 'draft'
  return changed.length ? 'stale' : 'ready'
}

// ── A run ───────────────────────────────────────────────────────────────────

/** How a reported run came out. `error` = the check itself could not run (no access, tool unreachable). */
export const REPORT_STATUSES = ['ok', 'warn', 'alert', 'error'] as const
export type MonitorReportStatus = (typeof REPORT_STATUSES)[number]
/** A run's status: out (`running`), reported, or `cancelled` before it reported. */
export type MonitorRunStatus = 'running' | MonitorReportStatus | 'cancelled'
const RUN_STATUSES: readonly string[] = ['running', ...REPORT_STATUSES, 'cancelled']

export const MONITOR_SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const
export type MonitorSeverity = (typeof MONITOR_SEVERITIES)[number]

/**
 * A finding's **priority** — the run's triage: how soon it is worth acting on
 * in this codebase, most urgent first. Four levels and no `info`: a finding
 * that is only a note is `low`. Severity is what the tool or the recipe's rule
 * says of the problem; priority is what to do about it, and is what Move to
 * build picks by.
 */
export const MONITOR_PRIORITIES = ['critical', 'high', 'medium', 'low'] as const
export type MonitorPriority = (typeof MONITOR_PRIORITIES)[number]

/** The priority of a finding nobody triaged: its severity, an `info` one as `low`. */
export function priorityFromSeverity(severity: MonitorSeverity): MonitorPriority {
  return severity === 'info' ? 'low' : severity
}

/** A reported priority, read; null when it names none of the four (the caller falls back on the severity). */
export function coercePriority(v: unknown): MonitorPriority | null {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if ((MONITOR_PRIORITIES as readonly string[]).includes(s)) return s as MonitorPriority
  if (s === 'p0' || s === 'urgent' || s === 'blocker') return 'critical'
  if (s === 'p1') return 'high'
  if (s === 'p2' || s === 'normal') return 'medium'
  if (s === 'p3' || s === 'p4' || s === 'info' || s === 'none') return 'low'
  return null
}

/** A finding's priority as stored — a ticket filed before runs triaged reads by its severity. */
export function findingPriority(f: { priority?: unknown; severity: MonitorSeverity }): MonitorPriority {
  return coercePriority(f.priority) ?? priorityFromSeverity(f.severity)
}

/** Whether `priority` is at `level` or more urgent — `high` is at `medium` and up, `low` is not. */
export function atOrAbove(priority: MonitorPriority, level: MonitorPriority): boolean {
  return MONITOR_PRIORITIES.indexOf(priority) <= MONITOR_PRIORITIES.indexOf(level)
}

/** A finding the previous run had and this one no longer reports. */
export interface GoneFinding {
  fingerprint: string
  title: string
  severity: MonitorSeverity
}

/** `project.monitorRun` — what a monitor project records about its run. */
export interface MonitorRun {
  monitorId: string
  /** Kept beside the id so a run still reads right after its monitor is renamed or deleted. */
  monitorKey: string
  monitorName: string
  status: MonitorRunStatus
  /** The session that ran it (kept after it reports, for the pane and the transcript). */
  session: MonitorSession | null
  startedAt: string
  reportedAt: string | null
  summary: string
  /** The commit the checkout was on when a check of the code read it; '' for a service check. */
  headOid: string
  /** The run this one's findings were compared against (PROJ-n); '' = the monitor's first report. */
  comparedTo: string
  gone: GoneFinding[]
}

export const MONITOR_SUMMARY_CAP = 2000
export const MONITOR_FINDINGS_MAX = 60
const TITLE_CAP = 200
const TEXT_CAP = 4000
const FINGERPRINT_CAP = 160

function coerceSeverity(v: unknown): MonitorSeverity {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if ((MONITOR_SEVERITIES as readonly string[]).includes(s)) return s as MonitorSeverity
  if (s === 'blocker' || s === 'fatal') return 'critical'
  if (s === 'error' || s === 'major') return 'high'
  if (s === 'warning' || s === 'warn' || s === 'moderate') return 'medium'
  if (s === 'minor') return 'low'
  if (s === 'informational' || s === 'note') return 'info'
  return 'medium'
}

function coerceGone(raw: unknown): GoneFinding[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((g): g is Record<string, unknown> => !!g && typeof g === 'object')
    .map((g) => ({ fingerprint: str(g.fingerprint, FINGERPRINT_CAP), title: str(g.title, TITLE_CAP), severity: coerceSeverity(g.severity) }))
    .filter((g) => g.fingerprint)
}

/** The stored shape, defaults filled; null when the project records no run. */
export function coerceMonitorRun(raw: unknown): MonitorRun | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.monitorId !== 'string' || !r.monitorId) return null
  return {
    monitorId: r.monitorId,
    monitorKey: str(r.monitorKey, 40),
    monitorName: str(r.monitorName, MONITOR_NAME_CAP),
    status: RUN_STATUSES.includes(r.status as string) ? (r.status as MonitorRunStatus) : 'cancelled',
    session: coerceSession(r.session),
    startedAt: str(r.startedAt, 64),
    reportedAt: str(r.reportedAt, 64) || null,
    summary: str(r.summary, MONITOR_SUMMARY_CAP),
    headOid: str(r.headOid, 64),
    comparedTo: str(r.comparedTo, 40),
    gone: coerceGone(r.gone),
  }
}

export const isMonitorProject = (p: { mode?: string } | null | undefined) => p?.mode === 'monitor'
/** A run that has reported (ok, warn, alert or error) — what the next run is compared against. */
export const isReportedRun = (run: Pick<MonitorRun, 'status' | 'reportedAt'> | null | undefined) =>
  !!run?.reportedAt && (REPORT_STATUSES as readonly string[]).includes(run.status)

/** A run project's title: the monitor and when — `MON-3 Sentry errors · 2026-11-21 14:05`. */
export function monitorRunTitle(monitor: Pick<Monitor, 'key' | 'name'>, at: string): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  const when = Number.isNaN(d.getTime()) ? at : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${monitor.key} ${monitor.name} · ${when}`
}

/** Why a monitor can't be run — null when it can. */
export function monitorRunBlocker(monitor: Pick<Monitor, 'key' | 'recipe'>): string | null {
  if (!monitor.recipe.trim()) return `${monitor.key} is a draft — it has no recipe yet: run its setup first (POST /api/monitors/${monitor.key}/setup)`
  return null
}

// ── A run's report ──────────────────────────────────────────────────────────

/** A finding as the run session reports it, cleaned. */
export interface ReportedFinding {
  /** What makes it the same finding next run — the tool's own id for it, or `rule:path`. */
  fingerprint: string
  severity: MonitorSeverity
  /** The run's triage — how soon to act on it here. Read off the severity when the session gave none. */
  priority: MonitorPriority
  /** One line: why that priority, when it isn't simply the severity's. '' when unsaid. */
  priorityWhy: string
  /** One line: what is wrong. */
  title: string
  detail: string
  /** What shows it — numbers, quoted output, ids. */
  evidence: string
  /** What would put it right; the monitor itself changes nothing. */
  suggestion: string
  /** A link to it in the tool. */
  url: string
  /** Where it is — a file and line, a resource, an environment. */
  where: string
}

/** A fingerprint as stored: lower case, whitespace folded — so "Issue 42" and "issue  42" are one finding. */
export function normalFingerprint(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, FINGERPRINT_CAP)
}

/** The fingerprint of a finding that came with none: its title, as a slug. */
export function titleFingerprint(title: string): string {
  return `title:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`.slice(0, FINGERPRINT_CAP)
}

const httpUrl = (v: unknown) => {
  const s = str(v, 2000)
  return /^https?:\/\/\S+$/i.test(s) ? s : ''
}

export interface CleanReport {
  /** What the session said the run came to; null when it said nothing usable (deriveRunStatus decides). */
  status: MonitorReportStatus | null
  summary: string
  headOid: string
  findings: ReportedFinding[]
  /** Findings left out: no title, a fingerprint already reported, or past the cap. */
  dropped: number
}

/**
 * A run session's report, cleaned: a finding with no title is dropped, one
 * whose fingerprint was already reported in this same report is dropped (the
 * first stands), text is trimmed and capped, an unknown severity reads as
 * medium and a missing or unknown priority as the severity's. `error` =
 * `findings` isn't a list — the one thing that makes the report a 400.
 */
export function cleanMonitorReport(raw: unknown): { ok: true; report: CleanReport } | { ok: false; error: string } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (!Array.isArray(b.findings)) return { ok: false, error: 'findings must be a list — [] when the check found nothing' }
  const status = typeof b.status === 'string' ? b.status.trim().toLowerCase() : ''
  const findings: ReportedFinding[] = []
  const seen = new Set<string>()
  let dropped = 0
  for (const item of b.findings) {
    const f = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const title = oneLine(str(f.title, TITLE_CAP))
    const fingerprint = normalFingerprint(str(f.fingerprint, FINGERPRINT_CAP)) || (title ? titleFingerprint(title) : '')
    if (!title || seen.has(fingerprint) || findings.length >= MONITOR_FINDINGS_MAX) {
      dropped++
      continue
    }
    seen.add(fingerprint)
    const severity = coerceSeverity(f.severity)
    findings.push({
      fingerprint,
      severity,
      priority: coercePriority(f.priority) ?? priorityFromSeverity(severity),
      priorityWhy: oneLine(str(f.priorityWhy, 300)),
      title,
      detail: str(f.detail, TEXT_CAP),
      evidence: str(f.evidence, TEXT_CAP),
      suggestion: str(f.suggestion, TEXT_CAP),
      url: httpUrl(f.url),
      where: oneLine(str(f.where, 300)),
    })
  }
  return {
    ok: true,
    report: {
      status: (REPORT_STATUSES as readonly string[]).includes(status) ? (status as MonitorReportStatus) : null,
      summary: str(b.summary, MONITOR_SUMMARY_CAP),
      headOid: /^[0-9a-f]{7,64}$/i.test(str(b.headOid, 64)) ? str(b.headOid, 64) : '',
      findings: sortByPriority(findings),
      dropped,
    },
  }
}

/** Most severe first; a stable sort, so the session's own order holds within a severity. */
export function sortBySeverity<T extends { severity: MonitorSeverity }>(findings: T[]): T[] {
  const rank = (f: T) => MONITOR_SEVERITIES.indexOf(f.severity)
  return [...findings].sort((a, b) => rank(a) - rank(b))
}

/** Most urgent first, the more severe first within a priority; stable, so the session's order holds after that. */
export function sortByPriority<T extends { severity: MonitorSeverity; priority?: unknown }>(findings: T[]): T[] {
  const rank = (f: T) => MONITOR_PRIORITIES.indexOf(findingPriority(f)) * MONITOR_SEVERITIES.length + MONITOR_SEVERITIES.indexOf(f.severity)
  return [...findings].sort((a, b) => rank(a) - rank(b))
}

/**
 * What a run came to when its session didn't say: anything critical or high
 * is an alert, anything medium or low a warning, nothing (or only info) ok.
 * The session's own word wins — the recipe is what says what is normal.
 */
export function deriveRunStatus(said: MonitorReportStatus | null, findings: ReadonlyArray<{ severity: MonitorSeverity }>): MonitorReportStatus {
  if (said) return said
  if (findings.some((f) => f.severity === 'critical' || f.severity === 'high')) return 'alert'
  if (findings.some((f) => f.severity === 'medium' || f.severity === 'low')) return 'warn'
  return 'ok'
}

// ── Identity across runs ────────────────────────────────────────────────────

/** `ticket.monitorFinding` — what a finding ticket records. */
export interface TicketMonitorFinding {
  monitor: string // MON-n
  fingerprint: string
  severity: MonitorSeverity
  /** The run's triage. Absent on a ticket filed before runs triaged — read it with findingPriority. */
  priority?: MonitorPriority
  /** `new` = the previous reported run didn't have it; `recurring` = it did. */
  state: 'new' | 'recurring'
  /** When, and in which run (PROJ-n), the unbroken streak it is part of began. */
  firstSeenAt: string
  firstSeenRun: string
  url?: string
  where?: string
}

/** A finding of the previous run, as the next one is compared against it. */
export interface PreviousFinding {
  fingerprint: string
  title: string
  severity: MonitorSeverity
  /** What the run before triaged it as — the next run keeps it unless something changed. */
  priority?: MonitorPriority
  firstSeenAt: string
  firstSeenRun: string
}

export interface FindingStanding {
  state: 'new' | 'recurring'
  firstSeenAt: string
  firstSeenRun: string
}

/**
 * This run's findings against the previous reported run's, by fingerprint:
 * each is `recurring` (the previous run had it — its first-seen stamp carries
 * over) or `new` (first seen now, in `run`), and whatever the previous run
 * had that this one doesn't report is `gone`. A first run has no previous:
 * everything is new and nothing is gone.
 */
export function compareToPrevious(
  findings: ReadonlyArray<Pick<ReportedFinding, 'fingerprint'>>,
  previous: readonly PreviousFinding[],
  run: { key: string; at: string },
): { standing: Map<string, FindingStanding>; gone: GoneFinding[] } {
  const before = new Map(previous.map((p) => [p.fingerprint, p]))
  const standing = new Map<string, FindingStanding>()
  for (const f of findings) {
    const was = before.get(f.fingerprint)
    standing.set(
      f.fingerprint,
      was
        ? { state: 'recurring', firstSeenAt: was.firstSeenAt || run.at, firstSeenRun: was.firstSeenRun || run.key }
        : { state: 'new', firstSeenAt: run.at, firstSeenRun: run.key },
    )
  }
  const gone = previous
    .filter((p) => !standing.has(p.fingerprint))
    .map((p) => ({ fingerprint: p.fingerprint, title: p.title, severity: p.severity }))
  return { standing, gone: sortBySeverity(gone) }
}

// ── What a finding ticket carries ───────────────────────────────────────────

/** The label every monitor finding ticket carries. */
export const MONITOR_FINDING_LABEL = 'monitor:finding'
/** Labels a monitor finding owns on its ticket — replaced wholesale when a re-report updates it. */
const OWNED_LABEL = /^(severity|priority|monitor):/
/** The tag a finding ticket's priority shows as: `priority:high`. */
export const priorityLabel = (priority: MonitorPriority) => `priority:${priority}`

/** A finding ticket's labels. HITL, like every record: nothing takes it. `keep` are the ticket's current labels. */
export function monitorFindingLabels(f: { severity: MonitorSeverity; priority?: unknown }, state: 'new' | 'recurring', keep: readonly string[] = []): string[] {
  const own = ['hitl', MONITOR_FINDING_LABEL, `monitor:${state}`, priorityLabel(findingPriority(f)), `severity:${f.severity}`]
  return [...own, ...keep.filter((l) => l !== 'afk' && l !== 'hitl' && !OWNED_LABEL.test(l))]
}

/**
 * A stored finding ticket, read: one filed before runs triaged gets the
 * priority its severity implies, and the `priority:<level>` tag beside its
 * other labels. Anything else comes back as it is (the same objects).
 */
export function withFindingPriority<T extends { labels?: string[]; monitorFinding?: TicketMonitorFinding }>(ticket: T): T {
  const f = ticket.monitorFinding
  if (!f) return ticket
  const priority = findingPriority(f)
  const labels = ticket.labels ?? []
  const tagged = labels.includes(priorityLabel(priority))
  if (f.priority === priority && tagged) return ticket
  // Where a report would have put it: in front of the severity tag.
  const rest = labels.filter((l) => !l.startsWith('priority:'))
  const severityAt = rest.findIndex((l) => l.startsWith('severity:'))
  const at = severityAt < 0 ? rest.length : severityAt
  return { ...ticket, monitorFinding: { ...f, priority }, labels: [...rest.slice(0, at), priorityLabel(priority), ...rest.slice(at)] }
}

/** A finding ticket's description — markdown. `base` is jTicket's public URL. */
export function monitorFindingDescription(
  f: ReportedFinding,
  standing: FindingStanding,
  ctx: { monitor: Pick<Monitor, 'key' | 'name'>; run: string; base: string },
): string {
  const facts = [
    `**Priority:** ${f.priority}${f.priorityWhy ? ` — ${f.priorityWhy}` : ''}`,
    `**Severity:** ${f.severity}`,
    standing.state === 'new' ? '**New** this run' : `**Recurring** — first seen in ${standing.firstSeenRun}${standing.firstSeenAt ? ` (${standing.firstSeenAt.slice(0, 10)})` : ''}`,
    ...(f.where ? [`**Where:** \`${f.where.replace(/`/g, "'")}\``] : []),
    ...(f.url ? [`[Open in the tool](${f.url})`] : []),
  ]
  return [
    facts.join(' · '),
    ...(f.detail ? ['', f.detail] : []),
    ...(f.evidence ? ['', `**Evidence:** ${f.evidence}`] : []),
    ...(f.suggestion ? ['', `**Suggestion:** ${f.suggestion}`] : []),
    '',
    '---',
    `A record, not work: the monitor ${ctx.monitor.key} (${ctx.monitor.name}) reported this in its run [${ctx.run}](${ctx.base}/projects/${ctx.run}). Nothing in a monitor project is dispatched.`,
  ].join('\n')
}

/** Why a monitor project's ticket can't be dispatched. */
export function monitorRecordError(ticket: { key: string; monitorFinding?: unknown }, project: { key: string }): string {
  return ticket.monitorFinding
    ? `${ticket.key} is a monitor finding on ${project.key} — a record of what the run found, not work: it has no hand-off and is never dispatched`
    : `${ticket.key} is a note on ${project.key}, a monitor run — its tickets record what the run found, they are not work: it has no hand-off and is never dispatched`
}

// ── Reading it back ─────────────────────────────────────────────────────────

/** One run of a monitor, as the Monitors page lists it. */
export interface MonitorRunSummary {
  /** The run's project. */
  project: string
  projectId: string
  status: MonitorRunStatus
  startedAt: string
  reportedAt: string | null
  summary: string
  /** Findings this run reported: all of them, and how they stand against the run before. */
  findings: number
  fresh: number
  recurring: number
  gone: number
  /** The worst severity it reported; null with no findings. */
  worst: MonitorSeverity | null
  /** A running run only: whether herdr still lists its session (true when herdr can't be asked). */
  live?: boolean
}

/** A monitor with its standing and its runs — a row of GET /api/monitors. */
export interface MonitorView extends Monitor {
  state: MonitorState
  /** Source files changed since the recipe was written. */
  changed: string[]
  /** Whether herdr still lists the setup session `setup` names. */
  settingUp: boolean
  /** Newest first, capped; `runCount` is all of them. */
  runs: MonitorRunSummary[]
  runCount: number
  /** The newest run that reported — what Today and the page badge show. */
  lastRun: MonitorRunSummary | null
  /** The run out now, if any. */
  running: MonitorRunSummary | null
}

export const RUN_STATUS_META: Record<MonitorRunStatus, { label: string; color: 'success' | 'warning' | 'error' | 'neutral' | 'info'; icon: string; text: string }> = {
  running: { label: 'Running', color: 'info', icon: 'i-lucide-loader-circle', text: 'text-info' },
  ok: { label: 'OK', color: 'success', icon: 'i-lucide-circle-check', text: 'text-success' },
  warn: { label: 'Warning', color: 'warning', icon: 'i-lucide-triangle-alert', text: 'text-warning' },
  alert: { label: 'Alert', color: 'error', icon: 'i-lucide-siren', text: 'text-error' },
  error: { label: 'Could not run', color: 'neutral', icon: 'i-lucide-circle-off', text: 'text-muted' },
  cancelled: { label: 'Cancelled', color: 'neutral', icon: 'i-lucide-circle-slash', text: 'text-muted' },
}

export const PRIORITY_META: Record<MonitorPriority, { label: string; color: 'error' | 'warning' | 'info' | 'neutral' }> = {
  critical: { label: 'Critical', color: 'error' },
  high: { label: 'High', color: 'error' },
  medium: { label: 'Medium', color: 'warning' },
  low: { label: 'Low', color: 'neutral' },
}

export const SEVERITY_META: Record<MonitorSeverity, { label: string; color: 'error' | 'warning' | 'info' | 'neutral' }> = {
  critical: { label: 'Critical', color: 'error' },
  high: { label: 'High', color: 'error' },
  medium: { label: 'Medium', color: 'warning' },
  low: { label: 'Low', color: 'info' },
  info: { label: 'Info', color: 'neutral' },
}

/** Monitors whose latest reported run needs a look — Today's row. */
export function monitorsNeedingAttention<T extends { lastRun: Pick<MonitorRunSummary, 'status'> | null }>(monitors: readonly T[]): T[] {
  return monitors.filter((m) => m.lastRun?.status === 'alert' || m.lastRun?.status === 'error')
}

/** How long ago, in the shortest words: 'just now', '12m ago', '3h ago', '4d ago'. '' for no time. */
export function runAgo(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return ''
  const mins = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000)
  if (!Number.isFinite(mins)) return ''
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  if (mins < 60 * 24) return `${Math.floor(mins / 60)}h ago`
  return `${Math.floor(mins / (60 * 24))}d ago`
}

/** A run's findings in a few words: '3 findings · 1 new · 2 recurring · 1 gone', or 'no findings'. */
export function runCountsText(run: Pick<MonitorRunSummary, 'findings' | 'fresh' | 'recurring' | 'gone'>): string {
  const parts = [run.findings ? `${run.findings} finding${run.findings === 1 ? '' : 's'}` : 'no findings']
  if (run.findings && run.fresh) parts.push(`${run.fresh} new`)
  if (run.recurring) parts.push(`${run.recurring} recurring`)
  if (run.gone) parts.push(`${run.gone} gone`)
  return parts.join(' · ')
}

/** A monitor Run can start now: it has a recipe, and no run of it is out. */
export function canRunMonitor(m: Pick<MonitorView, 'state' | 'running'>): boolean {
  return m.state !== 'draft' && !m.running?.live
}

/**
 * What the page's run button starts: the ticked monitors that can run, or
 * with nothing ticked every monitor that can. A tick on a monitor that has
 * since become unrunnable (or is gone) counts for nothing.
 */
export function monitorsToRun<M extends Pick<MonitorView, 'key' | 'state' | 'running'>>(monitors: M[], picked: string[]): { selected: boolean; monitors: M[] } {
  const runnable = monitors.filter(canRunMonitor)
  const ticked = runnable.filter((m) => picked.includes(m.key))
  return ticked.length ? { selected: true, monitors: ticked } : { selected: false, monitors: runnable }
}
