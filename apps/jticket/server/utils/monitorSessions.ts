// The sessions a codebase's monitors run, in herdr: discovery and setup (one
// Fable 5.2 session each — it explores the codebase's tooling and writes a
// recipe) and a run (one Opus 5.5 session on the recipe, reporting into the
// run's own project). The records and their rules are monitors.ts and
// app/utils/monitors.ts; this file only dispatches, marks and cancels.
//
// Every session goes into the codebase's own herdr workspace (the worktree
// kickoff's), one tab each, named so the tab says what it is:
//   monitors · discover      MON-3 · setup      MON-3 · run · PROJ-12
// A run's tab is closed when the monitor's next run starts — the last run's
// session stays open to read, and tabs don't stack up run after run.
import type { Monitor, MonitorSession } from '../../app/utils/monitors'
import { monitorRunBlocker } from '../../app/utils/monitors'
import type { Project, Store } from './store'

/** How long a run with no session yet is taken to be mid-dispatch rather than abandoned. */
const DISPATCH_GRACE_MS = 2 * 60_000

const setupTab = (monitor: Pick<Monitor, 'key'>) => `${monitor.key} · setup`
const runTab = (monitor: Pick<Monitor, 'key'>, project: Pick<Project, 'key'>) => `${monitor.key} · run · ${project.key}`

/** The codebase a monitor session runs in — a remembered repo, or just the path when it was forgotten. */
function codebaseFor(store: Store, repoPath: string): { path: string; slug?: string } {
  return findKnownRepo(store, repoPath) ?? { path: repoPath }
}

/** A codebase path from a `repo` value (a path, ~/… or slug), or a 400/404. */
export function monitorRepoParam(store: Store, raw: unknown): string {
  const path = resolveRepoParam(store, raw)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'repo is required — the codebase (a path, ~/… or owner/name)' })
  if (!findKnownRepo(store, path)) throw createError({ statusCode: 404, statusMessage: `not a known codebase: ${path}` })
  return path
}

/** The monitor `ref` names (MON-n or its id), or a 404. */
export function monitorByRef(store: Store, ref: unknown): Monitor {
  const monitor = findMonitor(store, ref)
  if (!monitor) throw createError({ statusCode: 404, statusMessage: `monitor ${String(ref ?? '')} not found` })
  return monitor
}

/**
 * herdr's named agents, asked only when a monitor has something out (a setup
 * mark or a running run) — a page of idle monitors costs no herdr call.
 */
export async function monitorAgents(store: Store, monitors: Monitor[]): Promise<Map<string, string> | null> {
  const ids = new Set(monitors.map((m) => m.id))
  const anythingOut =
    monitors.some((m) => m.setup) ||
    store.projects.some((p) => p.mode === 'monitor' && p.monitorRun?.status === 'running' && ids.has(p.monitorRun.monitorId))
  return anythingOut ? herdrAgents() : new Map()
}

/** Close the panes of the tabs named `labels` whose agent isn't working or blocked. Best-effort. Shared with a deploy's sessions (deploySessions.ts). */
export async function closeCodebaseTabs(labels: Set<string>, opts: { evenIfBusy?: boolean } = {}): Promise<void> {
  if (!labels.size) return
  try {
    const [tabList, paneList] = await Promise.all([herdrJson<any>(['tab', 'list']), herdrJson<any>(['pane', 'list'])])
    const tabLabel = new Map<string, string>((tabList?.result?.tabs ?? []).map((t: any) => [t.tab_id, String(t.label ?? '')]))
    let closed = 0
    for (const p of paneList?.result?.panes ?? []) {
      if (!labels.has(tabLabel.get(p.tab_id) ?? '')) continue
      if (!opts.evenIfBusy && (p.agent_status === 'working' || p.agent_status === 'blocked')) continue
      try {
        await herdrJson(['pane', 'close', p.pane_id])
        closed++
      } catch { /* already gone */ }
    }
    if (closed) invalidateHerdrState()
  } catch { /* herdr down — the tabs stay, nothing depends on them */ }
}

// ── Discovery and setup ─────────────────────────────────────────────────────

/**
 * POST /api/monitors/discover {repo} — one Fable 5.2 session that explores
 * what the codebase runs on, proposes monitors to the human in its pane and
 * sets up the ones they pick (it POSTs each to /api/monitors). HITL, so it
 * leaves no mark: nothing waits on it.
 */
export async function startMonitorDiscovery(repoRef: unknown) {
  const store = loadStore()
  const path = monitorRepoParam(store, repoRef)
  const prompt = monitorPrompt(store, 'monitor:discover', path)
  const res = await dispatchCodebaseSession(codebaseFor(store, path), 'monitors · discover', prompt, {
    agent: 'monitor-discover',
    role: 'monitor-setup',
    model: MONITOR_SETUP_MODEL,
    effort: MONITOR_SETUP_EFFORT,
  })
  return { ...res, repo: path }
}

/**
 * POST /api/monitors/:key/setup — one Fable 5.2 session that writes (or
 * rewrites) the monitor's recipe: it works out how this codebase reaches what
 * the monitor should watch, proves the check once and PUTs the recipe, which
 * takes the mark off. 409 while a setup session herdr still lists is out; one
 * whose session is gone is replaced.
 */
export async function startMonitorSetup(ref: unknown): Promise<{ monitor: Monitor; agent: string; paneId: string; sessionId: string; workspace: string }> {
  let store = loadStore()
  let monitor = monitorByRef(store, ref)
  if (monitor.setup) {
    const agents = await herdrAgents()
    if (agents?.has(monitor.setup.agent) ?? true) {
      throw createError({ statusCode: 409, statusMessage: `a session is already setting up ${monitor.key} (since ${monitor.setup.startedAt}) — cancel it first to start over` })
    }
  }
  const prompt = monitorPrompt(store, 'monitor:setup', monitor.repo, { monitor })
  const res = await dispatchCodebaseSession(codebaseFor(store, monitor.repo), setupTab(monitor), prompt, {
    agent: `monitor-setup-${monitor.key}`,
    role: 'monitor-setup',
    model: MONITOR_SETUP_MODEL,
    effort: MONITOR_SETUP_EFFORT,
  })
  // Re-read: the dispatch took seconds and the store may have moved on.
  store = loadStore()
  monitor = monitorByRef(store, monitor.id)
  monitor.setup = { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, startedAt: now() }
  saveStore(store)
  return { monitor, agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, workspace: res.workspace }
}

/** DELETE /api/monitors/:key/setup — close the setup session's tab and take the mark off. What it wrote stays. */
export async function cancelMonitorSetup(ref: unknown): Promise<boolean> {
  const store = loadStore()
  const monitor = monitorByRef(store, ref)
  const was = monitor.setup
  if (!was) return false
  monitor.setup = null
  saveStore(store)
  await closeCodebaseTabs(new Set([setupTab(monitor)]), { evenIfBusy: true })
  return true
}

// ── Runs ────────────────────────────────────────────────────────────────────

/** Whether a running run still has someone behind it: its session in herdr, or a dispatch seconds old. */
function runIsLive(project: Project, agents: Map<string, string> | null): boolean {
  const run = project.monitorRun!
  if (run.session) return agents?.has(run.session.agent) ?? true
  return Date.now() - Date.parse(run.startedAt) < DISPATCH_GRACE_MS
}

/**
 * POST /api/monitors/:key/runs — run the monitor: a new project of mode
 * `monitor` is the run's record, and one Opus 5.5 high session follows the
 * recipe and reports into it (POST /api/projects/:id/monitor-run/report).
 * 409 for a draft (no recipe yet) and while a run herdr still lists is out; a
 * run whose session went away without reporting is closed as `error` and
 * replaced. A dispatch that fails takes its project back out.
 */
export async function startMonitorRun(ref: unknown): Promise<{ monitor: string; project: Project; agent: string; paneId: string; sessionId: string; workspace: string }> {
  let store = loadStore()
  const monitor = monitorByRef(store, ref)
  const blocked = monitorRunBlocker(monitor)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })

  const earlier = monitorRuns(store, monitor)
  const out = earlier.filter((p) => p.monitorRun.status === 'running')
  if (out.length) {
    const agents = await herdrAgents()
    const live = out.find((p) => runIsLive(p, agents))
    if (live) throw createError({ statusCode: 409, statusMessage: `${monitor.key} is already running (${live.key}, since ${live.monitorRun.startedAt}) — wait for it to report, or cancel it` })
    for (const p of out) endMonitorRun(p, 'error', 'The run’s session ended without reporting.', now())
  }
  const project = createMonitorRunProject(store, monitor, now())
  saveStore(store)

  // Earlier runs' tabs are done with once a new run starts.
  await closeCodebaseTabs(new Set(earlier.map((p) => runTab(monitor, p))))

  const prompt = monitorPrompt(store, 'monitor:run', monitor.repo, { monitor, run: project })
  let res: Awaited<ReturnType<typeof dispatchCodebaseSession>>
  try {
    res = await dispatchCodebaseSession(codebaseFor(store, monitor.repo), runTab(monitor, project), prompt, {
      agent: `monitor-${project.key}`,
      role: 'monitor-run',
      model: MONITOR_MODEL,
      effort: MONITOR_EFFORT,
      project,
    })
  } catch (err) {
    // No session, no run: a project that records nothing would only be clutter.
    store = loadStore()
    const made = store.projects.find((p) => p.id === project.id)
    if (made) {
      deleteMonitorRun(store, made, now())
      saveStore(store)
    }
    throw err
  }
  store = loadStore()
  const fresh = store.projects.find((p) => p.id === project.id)
  const session: MonitorSession = { agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, startedAt: now() }
  if (fresh?.monitorRun) {
    fresh.monitorRun.session = session
    fresh.updatedAt = now()
    saveStore(store)
  }
  return { monitor: monitor.key, project: fresh ?? project, agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, workspace: res.workspace }
}

/**
 * DELETE /api/projects/:id/monitor-run — cancel a run that is still out: its
 * tab is closed and the run is marked cancelled (the project stays, as the
 * record that a run was started). False when the run had already ended.
 */
export async function cancelMonitorRun(projectRef: unknown): Promise<{ cancelled: boolean; project: Project }> {
  const store = loadStore()
  const project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  if (project.mode !== 'monitor' || !project.monitorRun) throw createError({ statusCode: 409, statusMessage: `${project.key} is not a monitor run` })
  if (project.monitorRun.status !== 'running') return { cancelled: false, project }
  endMonitorRun(project, 'cancelled', '', now())
  saveStore(store)
  await closeCodebaseTabs(new Set([runTab({ key: project.monitorRun.monitorKey }, project)]), { evenIfBusy: true })
  return { cancelled: true, project }
}

/** The tabs a monitor's sessions may still hold — closed when the monitor is deleted. */
export async function closeMonitorTabs(monitor: Pick<Monitor, 'key'>, runProjects: string[]): Promise<void> {
  await closeCodebaseTabs(new Set([setupTab(monitor), ...runProjects.map((key) => runTab(monitor, { key }))]), { evenIfBusy: true })
}
