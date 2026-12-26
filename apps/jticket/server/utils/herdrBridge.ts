// The herdr bridge (DOC-92): jTicket's live mirror of herdr, and the
// projection of jTicket's state back into it.
//
//   herdr → jTicket   one socket per watched herdr session, seeded from
//                     `session.snapshot` and kept current by pushed events
//                     (app/utils/herdrMirror.ts). Readers that used to poll
//                     `herdr agent list` read the mirror instead
//                     (bridgeAgents), and the browser hears of every change on
//                     the SSE stream (onHerdrChange).
//   jTicket → herdr   on every store save and every mirror change, the pure
//                     projection (app/utils/herdrProjection.ts) says what each
//                     jTicket pane and project workspace should show; only
//                     the difference from what was last sent goes out. herdr
//                     forgets tokens when it restarts, so everything is sent
//                     again on the plugin's startup hello, on a reconnect,
//                     and every few hours (the reports live at most 24h).
//
// Watched sessions: JTICKET_HERDR_SESSIONS (comma-separated), else the
// dispatch session plus herdr's `default` — a sandbox watches only its own.
//
// All of it is the `herdr` CLI's. With the Herdr app as the backend
// (JTICKET_HERDR_BACKEND=app) the bridge is never started: no mirror, no
// projection, no plugin. Its readers then take their fallbacks — agents from
// `agent list` (bridgeAgents), a project's workspace from the listing
// (linkedWorkspace) — which the app backend answers.
// The projection writes only to panes jTicket dispatched or adopted, and only
// to workspaces linked to a project.
//
// Machine-local state lives in .data/jticket/herdr.json (HerdrLinks): which
// workspace is which project, which pane each session was dispatched into,
// adoptions, ignores, the chosen agent view. Never synced.
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { appDataFile } from '@jsuite/data'
import { herdrBackend, herdrConfigDir, herdrJson, herdrRequest, herdrSessionName, herdrSocketPath, herdrState, subscribeHerdr, type HerdrPushedEvent } from '@jsuite/herdr'
import { agentPaneKey, agentStatusSubscriptions, applyAgentList, applyHerdrEvent, emptyMirror, MIRROR_SUBSCRIPTIONS, mirrorAgents, mirrorFromSnapshot, mirrorKnowsAgents, type HerdrMirror } from '../../app/utils/herdrMirror'
import {
  AGENT_VIEWS,
  coerceLinks,
  emptyLinks,
  herdrProjection,
  joinMirror,
  nextView,
  paneClearReport,
  paneReport,
  workspaceReport,
  type HerdrLinks,
  type HerdrProjection,
  type JoinedPane,
  type LedgerRow,
  type PaneMeta,
  type WorkspaceMeta,
} from '../../app/utils/herdrProjection'
import { projectRun, type ProjectRun } from '../../app/utils/projectRuns'
import { isDraftTicket } from '../../app/utils/ticketPlan'
import { IN_SANDBOX, JTICKET_BASE } from './sandbox'
import { loadSessions, SESSIONS_FILE } from './sessions'
import { loadStore, type Store } from './store'

const pExecFile = promisify(execFile)

/** How long a burst of events or saves settles before the projection runs. */
const SETTLE_MS = 250
const RECONNECT_MIN_MS = 2_000
const RECONNECT_MAX_MS = 30_000
/** Re-send everything this often, well inside herdr's 24h report lifetime. */
const REASSERT_MS = 6 * 60 * 60_000

// ── Links (.data/jticket/herdr.json) ─────────────────────────────────────────

const LINKS_FILE = () => appDataFile('jticket', 'herdr.json')
let linksCache: HerdrLinks | null = null

export function readLinks(): HerdrLinks {
  if (linksCache) return linksCache
  try {
    linksCache = existsSync(LINKS_FILE()) ? coerceLinks(JSON.parse(readFileSync(LINKS_FILE(), 'utf8'))) : emptyLinks()
  } catch {
    linksCache = emptyLinks()
  }
  return linksCache
}

export function writeLinks(mutate: (links: HerdrLinks) => void): HerdrLinks {
  const links = structuredClone(readLinks())
  mutate(links)
  // Dispatch locations older than 30 days are history nobody reads.
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString()
  for (const [id, at] of Object.entries(links.panes)) if (at.at < cutoff) delete links.panes[id]
  writeFileSync(LINKS_FILE(), JSON.stringify(links, null, 2) + '\n', 'utf8')
  linksCache = links
  return links
}

// ── The ledger, read when it changes ─────────────────────────────────────────

let ledgerCache: { mtimeMs: number; map: Map<string, LedgerRow> } | null = null
export function ledgerMap(): Map<string, LedgerRow> {
  let mtimeMs = 0
  try {
    mtimeMs = statSync(SESSIONS_FILE).mtimeMs
  } catch { /* no ledger yet */ }
  if (ledgerCache && ledgerCache.mtimeMs === mtimeMs) return ledgerCache.map
  const map = new Map<string, LedgerRow>()
  for (const s of mtimeMs ? loadSessions() : []) map.set(s.id, { id: s.id, role: s.role, ticketKey: s.ticketKey, tickets: s.tickets, projectKey: s.projectKey, dispatchedAt: s.dispatchedAt })
  ledgerCache = { mtimeMs, map }
  return map
}

// ── Sessions ─────────────────────────────────────────────────────────────────

/** The herdr sessions this jTicket watches. */
export function watchedSessions(): string[] {
  const own = herdrSessionName()
  // The Herdr app has no sessions: the one name stands for its window.
  if (IN_SANDBOX || herdrBackend() === 'app') return [own]
  const env = process.env.JTICKET_HERDR_SESSIONS?.trim()
  const list = env ? env.split(',').map((s) => s.trim()).filter(Boolean) : [own, 'default']
  return [...new Set(list)]
}

interface Conn {
  session: string
  mirror: HerdrMirror
  connected: boolean
  since: string
  error: string
  events: { close(): void } | null
  statuses: { close(): void } | null
  agentKey: string
  backoff: number
  retry: ReturnType<typeof setTimeout> | null
  /** What jTicket last told herdr, per pane and workspace — the diff's base. */
  sentPanes: Map<string, PaneMeta>
  sentWorkspaces: Map<string, WorkspaceMeta>
  /** The pane statuses' resubscribe in progress (one at a time). */
  resubscribing: boolean
}

const conns = new Map<string, Conn>()
let started = false
let stopped = false
const changeListeners = new Set<() => void>()

export interface BridgeStatus {
  session: string
  connected: boolean
  since: string
  error: string
  panes: number
  workspaces: number
}

export function bridgeStatus(): BridgeStatus[] {
  return [...conns.values()].map((c) => ({ session: c.session, connected: c.connected, since: c.since, error: c.error, panes: Object.keys(c.mirror.panes).length, workspaces: Object.keys(c.mirror.workspaces).length }))
}

/** The live mirror of one session (null when the bridge isn't connected to it). */
export function mirrorOf(session: string): HerdrMirror | null {
  const c = conns.get(session)
  return c?.connected ? c.mirror : null
}

/** Every connected session's mirror. */
export function liveMirrors(): HerdrMirror[] {
  return [...conns.values()].filter((c) => c.connected).map((c) => c.mirror)
}

/** Every pane in every connected session, joined to the ledger. */
export function joinedPanes(): JoinedPane[] {
  const ledger = ledgerMap()
  const links = readLinks()
  return liveMirrors().flatMap((m) => joinMirror(m, ledger, links))
}

/**
 * The agents of the dispatch session, as `herdr agent list` gives them — from
 * the mirror while the bridge is connected, else from the CLI (the old path).
 *
 * Its readers look agents up by name and take a missing name for a session
 * that is gone (the watchdog closes that ticket), so the mirror answers only
 * when it holds every agent's name. herdr pushes no event when an agent is
 * named, so after a dispatch it doesn't: herdr is asked then, over the socket,
 * and its own list is the answer.
 */
export async function bridgeAgents(): Promise<Array<{ name: string; agent_status: string; terminal_title_stripped: string; pane_id: string; agent: string }>> {
  const c = conns.get(herdrSessionName())
  if (c?.connected) {
    if (mirrorKnowsAgents(c.mirror)) return mirrorAgents(c.mirror)
    const asked = await readAgents(c)
    if (asked) return asked
  }
  return (await herdrJson<any>(['agent', 'list'], { timeoutMs: 10_000 }))?.result?.agents ?? []
}

/** herdr's own agent list, folded into the mirror (names, a status that moved unseen); null when it can't be asked. */
async function readAgents(c: Conn): Promise<any[] | null> {
  const list = await herdrRequest(c.session, 'agent.list', {}).catch(() => null)
  if (!Array.isArray(list?.agents)) return null
  if (applyAgentList(c.mirror, list.agents)) changed()
  return list.agents
}

/** Be told whenever any mirror changes (settled). Returns the unsubscribe. */
export function onHerdrChange(cb: () => void): () => void {
  changeListeners.add(cb)
  return () => changeListeners.delete(cb)
}

let changeTimer: ReturnType<typeof setTimeout> | null = null
function changed() {
  if (changeTimer) return
  changeTimer = setTimeout(() => {
    changeTimer = null
    for (const cb of changeListeners) {
      try { cb() } catch (err) { console.error('[herdr-bridge] change listener threw:', err) }
    }
    scheduleProjection()
  }, SETTLE_MS)
}

// ── Connecting ───────────────────────────────────────────────────────────────

function newConn(session: string): Conn {
  return { session, mirror: emptyMirror(session), connected: false, since: '', error: '', events: null, statuses: null, agentKey: '', backoff: RECONNECT_MIN_MS, retry: null, sentPanes: new Map(), sentWorkspaces: new Map(), resubscribing: false }
}

function dropConnection(c: Conn, why: string) {
  c.events?.close()
  c.statuses?.close()
  c.events = null
  c.statuses = null
  const was = c.connected
  c.connected = false
  c.error = why
  c.agentKey = ''
  if (was) changed()
  if (stopped) return
  if (c.retry) clearTimeout(c.retry)
  c.retry = setTimeout(() => void connect(c), c.backoff)
  c.retry.unref?.()
  c.backoff = Math.min(c.backoff * 2, RECONNECT_MAX_MS)
}

async function connect(c: Conn): Promise<void> {
  c.retry = null
  if (stopped) return
  try {
    const snap = await herdrRequest(c.session, 'session.snapshot', {})
    c.mirror = mirrorFromSnapshot(c.session, snap)
    c.events = await subscribeHerdr(
      c.session,
      MIRROR_SUBSCRIPTIONS.map((type) => ({ type })),
      (e) => onEvent(c, e),
      (reason) => dropConnection(c, reason === 'events_lost' ? 'herdr dropped events — reseeding' : `herdr connection ${reason}`),
    )
    c.connected = true
    c.since = new Date().toISOString()
    c.error = ''
    c.backoff = RECONNECT_MIN_MS
    // herdr forgets tokens on restart, and we can't know what it kept: send it all.
    c.sentPanes.clear()
    c.sentWorkspaces.clear()
    await resubscribeStatuses(c)
    void applyView(c.session)
    writePluginSessions()
    changed()
  } catch (err: any) {
    dropConnection(c, err?.code === 'server_not_running' ? 'not running' : String(err?.message ?? err))
  }
}

/** herdr only pushes status changes per pane: subscribe again when the agent panes change. */
async function resubscribeStatuses(c: Conn): Promise<void> {
  const key = agentPaneKey(c.mirror)
  if (key === c.agentKey || c.resubscribing) return
  c.resubscribing = true
  try {
    const subs = agentStatusSubscriptions(c.mirror)
    const old = c.statuses
    c.statuses = subs.length
      ? await subscribeHerdr(c.session, subs, (e) => onEvent(c, e), () => {
          // Lost on its own (events_lost): subscribe again; a dead server is the main connection's to notice.
          if (!c.connected || stopped) return
          c.statuses = null
          c.agentKey = ''
          void resubscribeStatuses(c)
        })
      : null
    old?.close()
    c.agentKey = key
    // A status that changed between the snapshot and this subscription, and the
    // names of agents that started since: read the agents once.
    if (subs.length) await readAgents(c)
  } catch (err) {
    console.error(`[herdr-bridge] ${c.session}: status subscription failed:`, (err as Error)?.message ?? err)
  } finally {
    c.resubscribing = false
  }
  // The set may have moved on while we were subscribing.
  if (agentPaneKey(c.mirror) !== c.agentKey) void resubscribeStatuses(c)
}

function onEvent(c: Conn, e: HerdrPushedEvent) {
  const name = e.event.replace(/\./g, '_')
  if (name === 'pane_moved') notePaneMoved(c.session, e.data)
  if (!applyHerdrEvent(c.mirror, e.event, e.data)) return
  if (name === 'pane_closed' || name === 'workspace_closed' || name === 'tab_closed') forgetSent(c)
  if (name === 'pane_created' || name === 'pane_closed' || name === 'pane_agent_detected' || name === 'pane_exited' || name === 'pane_moved' || name === 'workspace_closed' || name === 'tab_closed') {
    void resubscribeStatuses(c)
  }
  changed()
}

/** A moved pane has a new id: keep the dispatch record pointing at it. */
function notePaneMoved(session: string, data: any) {
  const r = data?.move_result ?? data
  const prev = String(r?.previous_pane_id ?? '')
  const next = String(r?.pane?.pane_id ?? '')
  if (!prev || !next || prev === next) return
  const links = readLinks()
  const hit = Object.entries(links.panes).filter(([, at]) => at.session === session && at.paneId === prev)
  const adopted = links.adopted[`${session}/${prev}`]
  if (!hit.length && !adopted) return
  writeLinks((l) => {
    for (const [id] of hit) l.panes[id] = { ...l.panes[id]!, paneId: next }
    if (adopted) {
      l.adopted[`${session}/${next}`] = adopted
      delete l.adopted[`${session}/${prev}`]
    }
  })
}

function forgetSent(c: Conn) {
  for (const id of c.sentPanes.keys()) if (!c.mirror.panes[id]) c.sentPanes.delete(id)
  for (const id of c.sentWorkspaces.keys()) if (!c.mirror.workspaces[id]) c.sentWorkspaces.delete(id)
}

// ── Projecting ───────────────────────────────────────────────────────────────

let projectTimer: ReturnType<typeof setTimeout> | null = null
let projecting = false
let projectAgain = false

export function scheduleProjection() {
  if (!started || projectTimer) return
  projectTimer = setTimeout(() => {
    projectTimer = null
    void project()
  }, SETTLE_MS)
}

function runsByProject(store: Store): Map<string, ProjectRun> {
  const byProject = new Map<string, typeof store.tickets>()
  for (const t of store.tickets) {
    if (!t.projectId || isDraftTicket(t as any)) continue
    const list = byProject.get(t.projectId)
    if (list) list.push(t)
    else byProject.set(t.projectId, [t])
  }
  const runs = new Map<string, ProjectRun>()
  for (const p of store.projects) {
    try {
      const run = projectRun(p as any, (byProject.get(p.id) ?? []) as any, store.prs as any)
      if (run) runs.set(p.id, run)
    } catch { /* one project's odd state never sinks the rest */ }
  }
  return runs
}

/** Everything a projection needs that isn't the mirror. */
export function projectionContext() {
  const store = loadStore()
  return { store, runs: runsByProject(store), ledger: ledgerMap(), links: readLinks() }
}

async function project(force = false): Promise<void> {
  if (projecting) {
    projectAgain = true
    return
  }
  projecting = true
  try {
    const ctx = projectionContext()
    for (const c of conns.values()) {
      if (!c.connected) continue
      const proj = herdrProjection({ mirror: c.mirror, ledger: ctx.ledger, links: ctx.links, projects: ctx.store.projects as any, tickets: ctx.store.tickets as any, prs: ctx.store.prs as any, runs: ctx.runs })
      await send(c, proj, force)
    }
  } catch (err) {
    console.error('[herdr-bridge] projection failed:', (err as Error)?.message ?? err)
  } finally {
    projecting = false
    if (projectAgain) {
      projectAgain = false
      scheduleProjection()
    }
  }
}

async function send(c: Conn, proj: HerdrProjection, force: boolean) {
  for (const [paneId, meta] of Object.entries(proj.panes)) {
    const params = paneReport(paneId, meta, c.sentPanes.get(paneId), force)
    if (!params) continue
    try {
      await herdrRequest(c.session, 'pane.report_metadata', params)
      c.sentPanes.set(paneId, meta)
    } catch (err: any) {
      if (err?.code !== 'pane_not_found') console.error(`[herdr-bridge] ${c.session} ${paneId}: metadata refused:`, err?.message ?? err)
    }
  }
  // A pane jTicket described that is no longer jTicket's: take its words back.
  for (const paneId of [...c.sentPanes.keys()]) {
    if (proj.panes[paneId]) continue
    c.sentPanes.delete(paneId)
    if (c.mirror.panes[paneId]) await herdrRequest(c.session, 'pane.report_metadata', paneClearReport(paneId)).catch(() => {})
  }
  for (const [workspaceId, meta] of Object.entries(proj.workspaces)) {
    const params = workspaceReport(workspaceId, meta, c.sentWorkspaces.get(workspaceId), force)
    if (!params) continue
    try {
      await herdrRequest(c.session, 'workspace.report_metadata', params)
      c.sentWorkspaces.set(workspaceId, meta)
    } catch (err: any) {
      console.error(`[herdr-bridge] ${c.session} ${workspaceId}: workspace metadata refused:`, err?.message ?? err)
    }
  }
  for (const r of proj.renames) {
    try {
      await herdrRequest(c.session, 'workspace.rename', { workspace_id: r.workspaceId, label: r.label })
      writeLinks((l) => {
        for (const w of Object.values(l.workspaces)) if (w.session === c.session && w.workspaceId === r.workspaceId) w.label = r.label
      })
    } catch { /* next pass */ }
  }
}

/** Send everything again — herdr restarted, or a plugin asked. */
export async function reassert(session?: string): Promise<number> {
  let n = 0
  for (const c of conns.values()) {
    if (session && c.session !== session) continue
    if (!c.connected) {
      await connect(c)
      if (!c.connected) continue
    }
    c.sentPanes.clear()
    c.sentWorkspaces.clear()
    await applyView(c.session)
    n++
  }
  await project(true)
  return n
}

// ── Dispatch hooks ───────────────────────────────────────────────────────────

/**
 * A session was just started in `paneId` of the dispatch session: remember
 * where, so the join holds before any token or integration report lands.
 */
export function noteDispatch(sessionId: string, paneId: string): void {
  if (!sessionId || !paneId) return
  try {
    writeLinks((l) => {
      l.panes[sessionId] = { session: herdrSessionName(), paneId, at: new Date().toISOString() }
    })
  } catch (err) {
    console.error('[herdr-bridge] could not record the dispatch pane:', (err as Error)?.message ?? err)
  }
  scheduleProjection()
}

/** Record that a project lives in a workspace. */
export function linkWorkspace(projectKey: string, session: string, workspaceId: string, label: string, created: boolean): void {
  writeLinks((l) => {
    const prev = l.workspaces[projectKey]
    l.workspaces[projectKey] = { session, workspaceId, label, created: prev?.workspaceId === workspaceId ? prev.created || created : created, at: new Date().toISOString() }
  })
  scheduleProjection()
}

/**
 * The workspace a project already lives in, in the dispatch session: the
 * recorded link (while that workspace still exists and still looks like it —
 * herdr reuses ids after a restart), else a workspace carrying the project's
 * token. null = fall back to the label (the old way).
 */
export async function linkedWorkspace(project: { key: string; title: string }): Promise<string | null> {
  const session = herdrSessionName()
  if (herdrBackend() === 'app') {
    // The app's space ids are never reused, so the recorded one is the project's while it is still there.
    const link = readLinks().workspaces[project.key]
    if (!link || link.session !== session) return null
    const state = await herdrState(true).catch(() => null)
    return state?.workspaces.some((w) => w.workspaceId === link.workspaceId) ? link.workspaceId : null
  }
  let m = mirrorOf(session)
  if (!m) {
    try {
      m = mirrorFromSnapshot(session, await herdrRequest(session, 'session.snapshot', {}))
    } catch {
      return null
    }
  }
  const link = readLinks().workspaces[project.key]
  if (link && link.session === session) {
    const w = m.workspaces[link.workspaceId]
    if (w && (w.label === link.label || w.label === project.title || w.tokens.project === project.key)) return w.workspaceId
  }
  const byToken = Object.values(m.workspaces).find((w) => w.tokens.project === project.key)
  return byToken?.workspaceId ?? null
}

// ── Agent views ──────────────────────────────────────────────────────────────

let pluginLinked: boolean | null = null
async function viewSource(session: string): Promise<string> {
  if (pluginLinked === null) {
    const list = await herdrRequest(session, 'plugin.list', {}).catch(() => null)
    pluginLinked = !!list?.plugins?.some((p: any) => p?.plugin_id === 'jticket' || p?.id === 'jticket')
  }
  return pluginLinked ? 'plugin:jticket' : 'user:jticket'
}

async function applyView(session: string): Promise<void> {
  const id = readLinks().views[session] ?? 'all'
  const view = AGENT_VIEWS.find((v) => v.id === id) ?? AGENT_VIEWS[0]!
  try {
    const source = await viewSource(session)
    if (view.params) await herdrRequest(session, 'agent.view.set', { source, ...view.params })
    else await herdrRequest(session, 'agent.view.clear', { source }).catch(() => {})
  } catch (err: any) {
    if (err?.code === 'plugin_not_found') {
      pluginLinked = false
      return applyView(session)
    }
    console.error(`[herdr-bridge] ${session}: agent view refused:`, err?.message ?? err)
  }
}

/** Cycle a session's agent view; the choice is remembered. */
export async function cycleView(session: string): Promise<{ id: string; label: string }> {
  const next = nextView(readLinks().views[session] ?? 'all')
  writeLinks((l) => { l.views[session] = next.id })
  pluginLinked = null
  await applyView(session)
  return { id: next.id, label: next.label }
}

// ── The plugin's session map ─────────────────────────────────────────────────

/** Where the jticket plugin keeps its config — herdr's answer, else the default place. */
async function pluginConfigDir(): Promise<string> {
  try {
    const { stdout } = await pExecFile(process.env.HERDR_BIN || 'herdr', ['plugin', 'config-dir', 'jticket'], { timeout: 5_000 })
    const dir = stdout.trim().split('\n').pop()?.trim()
    if (dir && dir.startsWith('/')) return dir
  } catch { /* not linked yet, or an older herdr */ }
  return join(herdrConfigDir(), 'plugins', 'config', 'jticket')
}

let pluginDir: string | null = null
/**
 * Tell the plugin which jTicket answers for which herdr session: one entry
 * per watched session (socket path → this jTicket's URL). A sandbox writes
 * only its own session's entry, and takes it back when it exits.
 */
export async function writePluginSessions(): Promise<void> {
  try {
    pluginDir ??= await pluginConfigDir()
    const file = join(pluginDir, 'sessions.json')
    mkdirSync(dirname(file), { recursive: true })
    let map: Record<string, { url: string; session: string }> = {}
    try { map = JSON.parse(readFileSync(file, 'utf8')) } catch { /* fresh */ }
    let dirty = false
    for (const session of watchedSessions()) {
      const socket = herdrSocketPath(session)
      if (map[socket]?.url !== JTICKET_BASE || map[socket]?.session !== session) {
        map[socket] = { url: JTICKET_BASE, session }
        dirty = true
      }
    }
    if (dirty) writeFileSync(file, JSON.stringify(map, null, 2) + '\n', 'utf8')
  } catch (err) {
    console.error('[herdr-bridge] could not write the plugin session map:', (err as Error)?.message ?? err)
  }
}

function retractPluginSessions() {
  if (!pluginDir) return
  try {
    const file = join(pluginDir, 'sessions.json')
    const map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { url: string }>
    for (const session of watchedSessions()) {
      const socket = herdrSocketPath(session)
      if (map[socket]?.url === JTICKET_BASE) delete map[socket]
    }
    if (Object.keys(map).length) writeFileSync(file, JSON.stringify(map, null, 2) + '\n', 'utf8')
    else unlinkSync(file)
  } catch { /* nothing to take back */ }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

/** Start watching (idempotent). Returns the stop function. */
export function startHerdrBridge(onStore: (cb: () => void) => () => void): () => void {
  if (started) return stopHerdrBridge
  started = true
  stopped = false
  for (const session of watchedSessions()) {
    const c = newConn(session)
    conns.set(session, c)
    void connect(c)
  }
  const offStore = onStore(() => scheduleProjection())
  const reassertTimer = setInterval(() => void reassert(), REASSERT_MS)
  reassertTimer.unref?.()
  stopFns = [offStore, () => clearInterval(reassertTimer)]
  if (IN_SANDBOX) process.once('exit', retractPluginSessions)
  return stopHerdrBridge
}

let stopFns: Array<() => void> = []
export function stopHerdrBridge(): void {
  stopped = true
  started = false
  for (const fn of stopFns) fn()
  stopFns = []
  for (const c of conns.values()) {
    if (c.retry) clearTimeout(c.retry)
    c.events?.close()
    c.statuses?.close()
  }
  conns.clear()
  if (IN_SANDBOX) retractPluginSessions()
}
