// Monitors on the store: a codebase's monitor records, the projects their
// runs are, and the finding tickets a run's report becomes. The rules and the
// shapes are app/utils/monitors.ts; this file applies them to a Store the
// caller loaded and saves. The herdr half — the setup, discovery and run
// sessions — is monitorSessions.ts.
//
// Explicit imports, no Nitro globals: tests/monitorStore.test.ts runs these
// over a plain Store object.
import {
  cleanMonitorReport,
  compareToPrevious,
  deriveRunStatus,
  findingPriority,
  isReportedRun,
  monitorFindingDescription,
  monitorFindingLabels,
  monitorNameFrom,
  monitorRunTitle,
  monitorState,
  type GoneFinding,
  type Monitor,
  type MonitorFields,
  type MonitorPriority,
  type MonitorRun,
  type MonitorRunStatus,
  type MonitorRunSummary,
  type MonitorSeverity,
  type MonitorView,
  type PreviousFinding,
  MONITOR_SEVERITIES,
} from '../../app/utils/monitors'
import { findByRef } from './ids'
import { mintTicket } from './reviewTickets'
import { newId, nextKey, type Project, type Store, type Ticket } from './store'
import { changedSources, hashSource, normalizeSourcePath } from './worktrees'

const SOURCES_CAP = 50
/** How many runs a monitor's row carries; `runCount` says how many there are. */
export const MONITOR_RUNS_SHOWN = 20

// ── Monitors ────────────────────────────────────────────────────────────────

/** The monitor `ref` names — its id or its key (MON-n). */
export function findMonitor(store: Pick<Store, 'monitors'>, ref: unknown): Monitor | undefined {
  return findByRef(store.monitors, ref)
}

/** A codebase's monitors, in the order they were made. */
export function monitorsOfRepo(store: Pick<Store, 'monitors'>, repoPath: string): Monitor[] {
  return store.monitors.filter((m) => m.repo === repoPath)
}

/**
 * Apply a write's fields to a monitor: absent fields stay, sources are
 * resolved against the repo, deduped and hashed now. A written recipe is what
 * a setup session is out for, so it takes the setup mark off. Returns an
 * error string instead of throwing so the handler owns the status code.
 */
export function writeMonitorFields(monitor: Monitor, fields: MonitorFields, at: string): string | null {
  let sources = monitor.sources
  if (fields.sources !== undefined) {
    const seen = new Set<string>()
    sources = []
    for (const raw of fields.sources) {
      const rel = normalizeSourcePath(monitor.repo, raw)
      if (!rel) return `source is not a file inside the repo: ${raw}`
      if (seen.has(rel)) continue
      seen.add(rel)
      sources.push({ path: rel, hash: hashSource(monitor.repo, rel) })
    }
    if (sources.length > SOURCES_CAP) return `at most ${SOURCES_CAP} sources`
  } else if (fields.recipe !== undefined) {
    // A rewritten recipe with the same sources was written against them as they are now.
    sources = sources.map((s) => ({ path: s.path, hash: hashSource(monitor.repo, s.path) }))
  }
  if (fields.name !== undefined && fields.name) monitor.name = fields.name
  if (fields.purpose !== undefined) monitor.purpose = fields.purpose
  if (fields.tool !== undefined) monitor.tool = fields.tool
  if (fields.access !== undefined) monitor.access = fields.access
  if (fields.author !== undefined) monitor.author = fields.author
  if (fields.recipe !== undefined) {
    monitor.recipe = fields.recipe
    // A recipe nobody says they ran is unverified, whatever the last one was.
    monitor.verified = fields.verified === true
    if (fields.recipe) monitor.setup = null
  } else if (fields.verified !== undefined) {
    monitor.verified = fields.verified
  }
  monitor.sources = sources
  monitor.updatedAt = at
  return null
}

/**
 * A new monitor on `store` (the caller saves). With a `recipe` it is ready to
 * run; with only what it should watch (`purpose`) it is a draft for its setup
 * session to fill. It needs one or the other.
 */
export function createMonitor(store: Store, repoPath: string, fields: MonitorFields, at: string): { ok: true; monitor: Monitor } | { ok: false; error: string } {
  const purpose = fields.purpose ?? ''
  if (!purpose && !fields.recipe) return { ok: false, error: 'send purpose (what the monitor should watch — its setup session writes the recipe) or recipe' }
  const monitor: Monitor = {
    id: newId('monitor'),
    key: '',
    repo: repoPath,
    name: fields.name || monitorNameFrom(purpose) || 'Monitor',
    purpose,
    tool: '',
    recipe: '',
    access: '',
    sources: [],
    verified: false,
    author: '',
    setup: null,
    createdAt: at,
    updatedAt: at,
  }
  const problem = writeMonitorFields(monitor, { ...fields, name: undefined }, at)
  if (problem) return { ok: false, error: problem }
  monitor.key = nextKey(store, 'monitor')
  store.monitors.push(monitor)
  return { ok: true, monitor }
}

// ── Runs ────────────────────────────────────────────────────────────────────

type RunProject = Project & { monitorRun: MonitorRun }
const isRunOf = (p: Project, monitorId: string): p is RunProject => p.mode === 'monitor' && p.monitorRun?.monitorId === monitorId

/** A monitor's run projects, newest first. */
export function monitorRuns(store: Pick<Store, 'projects'>, monitor: Pick<Monitor, 'id'>): RunProject[] {
  return store.projects
    .filter((p): p is RunProject => isRunOf(p, monitor.id))
    .sort((a, b) => b.monitorRun.startedAt.localeCompare(a.monitorRun.startedAt))
}

/** A run project's finding tickets. */
export function runFindingTickets(store: Pick<Store, 'tickets'>, project: Pick<Project, 'id'>): Array<Ticket & { monitorFinding: NonNullable<Ticket['monitorFinding']> }> {
  return store.tickets.filter((t): t is Ticket & { monitorFinding: NonNullable<Ticket['monitorFinding']> } => t.projectId === project.id && !!t.monitorFinding)
}

function worstSeverity(severities: MonitorSeverity[]): MonitorSeverity | null {
  return MONITOR_SEVERITIES.find((s) => severities.includes(s)) ?? null
}

/** One run as the Monitors page lists it. `live` is said only of a running run. */
export function runSummary(store: Pick<Store, 'tickets'>, project: RunProject, agents?: ReadonlyMap<string, string> | null): MonitorRunSummary {
  const run = project.monitorRun
  const findings = runFindingTickets(store, project)
  return {
    project: project.key,
    projectId: project.id,
    status: run.status,
    startedAt: run.startedAt,
    reportedAt: run.reportedAt,
    summary: run.summary,
    findings: findings.length,
    fresh: findings.filter((t) => t.monitorFinding.state === 'new').length,
    recurring: findings.filter((t) => t.monitorFinding.state === 'recurring').length,
    gone: run.gone.length,
    worst: worstSeverity(findings.map((t) => t.monitorFinding.severity)),
    // herdr unreachable (null) counts as live: a run is never written off on a guess.
    ...(run.status === 'running' ? { live: run.session ? (agents?.has(run.session.agent) ?? true) : false } : {}),
  }
}

/** A monitor with its standing and runs. `agents` = herdr's named agents (null when it can't be asked). */
export function monitorView(store: Pick<Store, 'projects' | 'tickets'>, monitor: Monitor, agents: ReadonlyMap<string, string> | null): MonitorView {
  const changed = changedSources(monitor.repo, monitor.sources)
  const all = monitorRuns(store, monitor)
  const runs = all.slice(0, MONITOR_RUNS_SHOWN).map((p) => runSummary(store, p, agents))
  const lastReported = all.find((p) => isReportedRun(p.monitorRun))
  const out = all.find((p) => p.monitorRun.status === 'running')
  return {
    ...monitor,
    state: monitorState(monitor, changed),
    changed,
    settingUp: !!monitor.setup && (agents?.has(monitor.setup.agent) ?? true),
    runs,
    runCount: all.length,
    lastRun: lastReported ? runSummary(store, lastReported, agents) : null,
    running: out ? runSummary(store, out, agents) : null,
  }
}

/**
 * What the next run is compared against: the findings of the monitor's newest
 * reported run other than `except` (the run reporting now). A run that could
 * not run (`error`) found nothing either way, so it is skipped — the
 * comparison reaches back to the last run that actually read the thing.
 */
export function previousRunFindings(store: Pick<Store, 'projects' | 'tickets'>, monitor: Pick<Monitor, 'id'>, except?: string): { run: RunProject | null; findings: PreviousFinding[] } {
  const run = monitorRuns(store, monitor).find((p) => p.id !== except && isReportedRun(p.monitorRun) && p.monitorRun.status !== 'error') ?? null
  if (!run) return { run: null, findings: [] }
  return {
    run,
    findings: runFindingTickets(store, run).map((t) => ({
      fingerprint: t.monitorFinding.fingerprint,
      title: t.title,
      severity: t.monitorFinding.severity,
      priority: findingPriority(t.monitorFinding),
      firstSeenAt: t.monitorFinding.firstSeenAt,
      firstSeenRun: t.monitorFinding.firstSeenRun,
    })),
  }
}

/** A new run project on `store` (the caller saves): mode `monitor`, in the monitor's codebase, marked running. */
export function createMonitorRunProject(store: Store, monitor: Monitor, at: string): RunProject {
  const project: Project = {
    id: newId('proj'),
    key: nextKey(store, 'project'),
    title: monitorRunTitle(monitor, at),
    description: `One run of the monitor ${monitor.key} — ${monitor.name}${monitor.purpose ? `: ${monitor.purpose}` : ''}. Its findings are the tickets on this project: records of what the run found, never dispatched.`,
    mode: 'monitor',
    repo: monitor.repo,
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: null,
    hidden: false,
    share: null,
    prompts: {},
    monitorRun: {
      monitorId: monitor.id,
      monitorKey: monitor.key,
      monitorName: monitor.name,
      status: 'running',
      session: null,
      startedAt: at,
      reportedAt: null,
      summary: '',
      headOid: '',
      comparedTo: '',
      gone: [],
    },
    createdAt: at,
    updatedAt: at,
  }
  store.projects.push(project)
  return project as RunProject
}

/** A run that ended without reporting — cancelled, or its session went away. Mutates; the caller saves. */
export function endMonitorRun(project: Project, status: Extract<MonitorRunStatus, 'cancelled' | 'error'>, summary: string, at: string): void {
  if (!project.monitorRun) return
  project.monitorRun.status = status
  if (summary && !project.monitorRun.summary) project.monitorRun.summary = summary
  project.updatedAt = at
}

export interface MonitorReportResult {
  status: MonitorRunStatus
  /** Finding tickets by how they stand: made or updated this report. */
  findings: Array<{ ticket: string; fingerprint: string; state: 'new' | 'recurring'; severity: MonitorSeverity; priority: MonitorPriority }>
  gone: GoneFinding[]
  /** The run compared against ('' = the monitor's first report). */
  comparedTo: string
  /** Reported findings left out — no title, a repeated fingerprint, past the cap. */
  dropped: number
  /** Whether the run was still marked running when the report came. */
  wasRunning: boolean
}

/**
 * A run session's report, applied to the run's project (the caller saves):
 * each finding becomes a record-only ticket marked new or recurring against
 * the monitor's previous reported run and tagged with the priority the run
 * triaged it as, what that run had and this one doesn't
 * is kept as `gone`, and the run takes its status and summary. A second
 * report of the same run replaces the first: tickets are matched by
 * fingerprint and updated in place, ones no longer reported are removed.
 * Taken for a cancelled run too (a session that finished anyway).
 *
 * `base` is jTicket's public URL (the tickets link back to the run).
 */
export function recordMonitorReport(
  store: Store,
  project: Project,
  body: unknown,
  base: string,
  at: string,
): { ok: true; result: MonitorReportResult } | { ok: false; status: number; error: string } {
  const run = project.mode === 'monitor' ? project.monitorRun : null
  if (!run) return { ok: false, status: 409, error: `${project.key} is not a monitor run — a monitor's report goes to the project its run made` }
  const cleaned = cleanMonitorReport(body)
  if (!cleaned.ok) return { ok: false, status: 400, error: cleaned.error }
  const { report } = cleaned

  const status = deriveRunStatus(report.status, report.findings)
  // A run that could not run found nothing: it is compared with nothing, so
  // what the run before had is neither "gone" nor carried.
  const previous = status === 'error' ? { run: null, findings: [] } : previousRunFindings(store, { id: run.monitorId }, project.id)
  const { standing, gone } = compareToPrevious(report.findings, previous.findings, { key: project.key, at })

  const mine = runFindingTickets(store, project)
  const byFingerprint = new Map(mine.map((t) => [t.monitorFinding.fingerprint, t]))
  const monitor = { key: run.monitorKey, name: run.monitorName }
  const filed: MonitorReportResult['findings'] = []
  for (const f of report.findings) {
    const stands = standing.get(f.fingerprint)!
    const description = monitorFindingDescription(f, stands, { monitor, run: project.key, base })
    let ticket: Ticket | undefined = byFingerprint.get(f.fingerprint)
    if (ticket) {
      ticket.title = f.title
      ticket.description = description
      ticket.labels = monitorFindingLabels(f, stands.state, ticket.labels)
      ticket.updatedAt = at
    } else {
      ticket = mintTicket(store, project, { title: f.title, description, acceptanceCriteria: [], labels: monitorFindingLabels(f, stands.state) }, at)
    }
    ticket.monitorFinding = {
      monitor: run.monitorKey,
      fingerprint: f.fingerprint,
      severity: f.severity,
      priority: f.priority,
      state: stands.state,
      firstSeenAt: stands.firstSeenAt,
      firstSeenRun: stands.firstSeenRun,
      ...(f.url ? { url: f.url } : {}),
      ...(f.where ? { where: f.where } : {}),
    }
    filed.push({ ticket: ticket.key, fingerprint: f.fingerprint, state: stands.state, severity: f.severity, priority: f.priority })
  }
  // A re-report that no longer raises one of its own earlier findings takes it back.
  const reported = new Set(report.findings.map((f) => f.fingerprint))
  const withdrawn = new Set(mine.filter((t) => !reported.has(t.monitorFinding.fingerprint)).map((t) => t.id))
  if (withdrawn.size) store.tickets = store.tickets.filter((t) => !withdrawn.has(t.id))

  const wasRunning = run.status === 'running'
  run.status = status
  run.reportedAt = at
  run.summary = report.summary
  run.headOid = report.headOid
  run.comparedTo = previous.run?.key ?? ''
  run.gone = gone
  project.updatedAt = at
  return { ok: true, result: { status, findings: filed, gone, comparedTo: run.comparedTo, dropped: report.dropped, wasRunning } }
}

// ── Deleting ────────────────────────────────────────────────────────────────

/**
 * Remove a run's project from `store` (the caller saves) along with the
 * finding tickets that are its record; anything a human added beside them (a
 * note ticket, a doc) is orphaned to the backlog like any deleted project's.
 */
export function deleteMonitorRun(store: Store, project: Project, at: string): void {
  store.projects = store.projects.filter((p) => p.id !== project.id)
  store.tickets = store.tickets.filter((t) => !(t.projectId === project.id && t.monitorFinding))
  for (const t of store.tickets) {
    if (t.projectId !== project.id) continue
    t.projectId = null
    t.updatedAt = at
  }
  for (const d of store.docs) {
    if (d.projectId !== project.id) continue
    d.projectId = null
    d.updatedAt = at
  }
  store.prs = store.prs.filter((pr) => pr.projectId !== project.id)
}

/** Remove a monitor and every run of it (the caller saves). Returns the run projects that went. */
export function deleteMonitor(store: Store, monitor: Monitor, at: string): string[] {
  const runs = monitorRuns(store, monitor)
  for (const run of runs) deleteMonitorRun(store, run, at)
  store.monitors = store.monitors.filter((m) => m.id !== monitor.id)
  return runs.map((p) => p.key)
}
