// The session sweeper: the one thing that closes a herdr pane once the
// session in it is finished with — and Reopen, the way back.
//
// Every SWEEP_TICK_MS it reads the herdr bridge's join of pane ⇄ ledger
// session, asks jTicket's own records whether each session's task is over
// (app/utils/sessionSweep.ts — a ticket done or merged, a job's report in),
// and closes the panes that are finished AND have sat quiet for the wait: ten
// minutes, thirty for a pane the human works in. A session merely stopped —
// waiting on a test run or a background task with its ticket still open — is
// never closed. It keeps asking: a pane still writing its last reply when its
// task closed is taken on a later pass, which is what the auto loop's old
// once-per-step cleanup missed.
//
// What it never closes: a working or blocked pane, a session jTicket did not
// dispatch (adopted ones are the human's), one the human reopened, a pane
// herdr doesn't report the session running in, and a review's panes (the
// review watcher's). Before each close it reads the pane from herdr again —
// the mirror is a copy — and closes under the dispatch lock, so a close never
// lands inside a dispatch's workspace → pane → claude sequence.
//
// Reopen (POST /api/sessions/:id/reopen) starts `claude --resume <id>` in a
// new tab of the session's project workspace, transcript loaded; a reopened
// session is the human's to close.
//
// State: .data/jticket/session-sweep.json — the closes (newest last, capped),
// the reopened sessions, and the quiet clocks (kept across a restart shorter
// than QUIET_TRUST_MS). JTICKET_SESSION_SWEEP=off|dry|on overrides the
// default: on with the engines, off in a sandbox. Machine-local.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { appDataFile } from '@jsuite/data'
import { herdrJson, herdrSessionName, invalidateHerdrState, renamePane, resumeClaudeIn, withHerdrLock } from '@jsuite/herdr'
import {
  advanceQuiet,
  isBusy,
  quietKey,
  SWEEP_GRACE_MS,
  SWEEP_HUMAN_IDLE_MS,
  SWEEP_TICK_MS,
  sweepVerdict,
  taskState,
  withClosed,
  type ClosedSession,
  type SweepRow,
  type SweepVerdict,
  type SweepWorld,
  type TaskState,
} from '../../app/utils/sessionSweep'
import { projectRepoPath } from './codebases'
import { createJobTab, ensureHerdrWorkspace, ensureProjectWorkspace } from './herdr'
import { joinedPanes, mirrorOf, noteDispatch, onHerdrChange } from './herdrBridge'
import { enginesEnabled, sessionClaudeArgs } from './sandbox'
import { loadSessions, SESSIONS_FILE, type SessionRecord } from './sessions'
import { findKnownRepo, loadStore, type Store } from './store'
import { tourAgentsOut } from './tourJobs'
import { cwdSlug, findTranscriptPath } from './transcripts'

/** A restart shorter than this keeps the quiet clocks; a longer gap starts them over. */
const QUIET_TRUST_MS = 3 * 60_000

export type SweepMode = 'on' | 'dry' | 'off'

/** on = closes; dry = judges and logs, closes nothing; off = not running. */
export function sweepMode(): SweepMode {
  const env = process.env.JTICKET_SESSION_SWEEP
  if (env === 'on' || env === 'dry' || env === 'off') return env
  return enginesEnabled() ? 'on' : 'off'
}

// ── State (.data/jticket/session-sweep.json) ─────────────────────────────────

interface SweepFile {
  closed: ClosedSession[]
  /** session id → when the human reopened it, and into which pane. */
  reopened: Record<string, { at: string; paneId: string }>
  quiet: { at: number; since: Record<string, number> }
}

const FILE = () => appDataFile('jticket', 'session-sweep.json')
let fileCache: SweepFile | null = null

function readFile(): SweepFile {
  if (fileCache) return fileCache
  let raw: any = {}
  try {
    if (existsSync(FILE())) raw = JSON.parse(readFileSync(FILE(), 'utf8'))
  } catch { /* unreadable — start over */ }
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {})
  fileCache = {
    closed: Array.isArray(raw.closed) ? raw.closed.filter((c: any) => c && typeof c.sessionId === 'string' && typeof c.at === 'string') : [],
    reopened: obj(raw.reopened),
    quiet: { at: Number(raw.quiet?.at) || 0, since: obj(raw.quiet?.since) },
  }
  return fileCache
}

function writeFile(mutate: (f: SweepFile) => void): void {
  const next = structuredClone(readFile())
  mutate(next)
  try {
    mkdirSync(dirname(FILE()), { recursive: true })
    writeFileSync(FILE(), JSON.stringify(next, null, 2) + '\n', 'utf8')
    fileCache = next
  } catch (err) {
    console.error('[jticket] session sweep: could not save its state:', (err as Error)?.message ?? err)
  }
}

// ── The ledger, whole rows, read when it changes ─────────────────────────────

let rowsCache: { mtimeMs: number; rows: Map<string, SessionRecord> } | null = null
function ledgerRows(): Map<string, SessionRecord> {
  let mtimeMs = 0
  try {
    mtimeMs = statSync(SESSIONS_FILE).mtimeMs
  } catch { /* no ledger yet */ }
  if (rowsCache && rowsCache.mtimeMs === mtimeMs) return rowsCache.rows
  const rows = new Map<string, SessionRecord>()
  for (const s of mtimeMs ? loadSessions() : []) rows.set(s.id, s)
  rowsCache = { mtimeMs, rows }
  return rows
}

const sweepRow = (s: SessionRecord): SweepRow => ({ id: s.id, role: s.role, ticketKey: s.ticketKey, tickets: s.tickets, projectKey: s.projectKey, dispatchedAt: s.dispatchedAt, agent: s.agent, source: s.source, loop: s.loop, stepKind: s.stepKind })

/** What jTicket's records say, as the rules read them. */
export function sweepWorld(store: Store): SweepWorld {
  const connectedAt = new Map<string, string>()
  for (const p of store.projects) {
    const branch = (p.integrationBranch ?? '').trim()
    const path = branch ? projectRepoPath(p) : ''
    const link = path ? findKnownRepo(store, path)?.worktreeLinks.find((l) => l.branch === branch) : undefined
    if (link?.linkedAt) connectedAt.set(p.key, link.linkedAt)
  }
  return {
    tickets: new Map(store.tickets.map((t) => [t.key, t])),
    projects: new Map(store.projects.map((p) => [p.key, p as any])),
    monitorSetups: new Set(store.monitors.map((m) => m.setup?.sessionId ?? '').filter(Boolean)),
    tourAgents: new Set(tourAgentsOut()),
    connectedAt,
  }
}

// ── Looking ──────────────────────────────────────────────────────────────────

let quiet: Record<string, number> | null = null

/** The clocks: kept across a short restart, started over after a long one (nobody watched meanwhile). */
function clocks(now: number): Record<string, number> {
  if (quiet) return quiet
  const saved = readFile().quiet
  quiet = now - saved.at <= QUIET_TRUST_MS ? { ...saved.since } : {}
  return quiet
}

/** The dispatch session's panes that hold a session, joined; null while the bridge isn't connected to it. */
function tracked() {
  const dispatch = herdrSessionName()
  if (!mirrorOf(dispatch)) return null
  return joinedPanes().filter((j) => j.session === dispatch && j.sessionId)
}

/** One look at the panes: move the quiet clocks on. Cheap — run on every herdr change, so a short burst of work is never missed. */
function observe(now = Date.now()): void {
  const panes = tracked()
  if (!panes) return
  quiet = advanceQuiet(clocks(now), panes.map((j) => ({ key: quietKey(j.session, j.pane.paneId, j.sessionId), status: j.pane.status })), now)
}

export interface SweepLine {
  session: string
  paneId: string
  sessionId: string
  status: string
  agent: string
  role: string
  ticketKey: string
  projectKey: string
  task: TaskState | null
  quietSince: string | null
  verdict: SweepVerdict
}

/** Every tracked pane with what the sweeper makes of it; null while the bridge is down (nothing is judged then). */
export function sweepLines(now = Date.now()): SweepLine[] | null {
  const panes = tracked()
  if (!panes) return null
  const rows = ledgerRows()
  const world = sweepWorld(loadStore())
  const reopened = readFile().reopened
  const since = clocks(now)
  const dispatch = herdrSessionName()
  return panes.map((j) => {
    const record = rows.get(j.sessionId)
    const row = record ? sweepRow(record) : null
    const task = row ? taskState(row, j.pane.paneId, world) : null
    const quietSince = since[quietKey(j.session, j.pane.paneId, j.sessionId)] ?? null
    const verdict = sweepVerdict({
      pane: { session: j.session, paneId: j.pane.paneId, sessionId: j.sessionId, status: j.pane.status, verified: !!j.pane.agent && j.pane.agentSessionId === j.sessionId },
      row,
      task,
      quietSince,
      reopened: !!reopened[j.sessionId],
      dispatchSession: dispatch,
      now,
    })
    return {
      session: j.session,
      paneId: j.pane.paneId,
      sessionId: j.sessionId,
      status: j.pane.status,
      agent: j.pane.name,
      role: row?.role ?? '',
      ticketKey: row?.ticketKey ?? j.ticketKey,
      projectKey: row?.projectKey ?? j.projectKey,
      task,
      quietSince: quietSince === null ? null : new Date(quietSince).toISOString(),
      verdict,
    }
  })
}

/** GET /api/herdr/sweep — what the sweeper sees and would do, and what it has closed. */
export function sweepView(now = Date.now()) {
  const lines = sweepLines(now)
  return {
    mode: sweepMode(),
    running: started,
    bridge: lines !== null,
    graceMs: SWEEP_GRACE_MS,
    humanIdleMs: SWEEP_HUMAN_IDLE_MS,
    tickMs: SWEEP_TICK_MS,
    panes: lines ?? [],
    closed: readFile().closed.slice(-50).reverse(),
  }
}

// ── Closing ──────────────────────────────────────────────────────────────────

/**
 * Close the panes a pass said to close. herdr is read once more first, under
 * the dispatch lock: only a pane that still holds the session, with claude
 * running and neither working nor asking, goes. Returns what was closed.
 */
async function closePanes(due: SweepLine[], now: number): Promise<ClosedSession[]> {
  return withHerdrLock(async () => {
    const list = await herdrJson<any>(['pane', 'list'], { timeoutMs: 10_000 })
    const live = new Map<string, any>((list?.result?.panes ?? []).map((p: any) => [String(p.pane_id), p]))
    const closed: ClosedSession[] = []
    for (const line of due) {
      const p = live.get(line.paneId)
      const held = p?.agent_session && p.agent_session.kind !== 'path' ? String(p.agent_session.value ?? '') : ''
      if (!p?.agent || held !== line.sessionId || isBusy(String(p.agent_status ?? ''))) continue
      try {
        await herdrJson(['pane', 'close', line.paneId])
      } catch {
        continue // already gone, or herdr refused — the next pass asks again
      }
      closed.push({
        sessionId: line.sessionId,
        paneId: line.paneId,
        at: new Date(now).toISOString(),
        reason: line.verdict.action === 'close' ? line.verdict.reason : '',
        role: line.role,
        ticketKey: line.ticketKey,
        projectKey: line.projectKey,
      })
    }
    if (closed.length) invalidateHerdrState()
    return closed
  })
}

let sweeping = false

/** One pass. Never throws; returns the sessions it closed (those it would close, in dry mode). */
export async function sweepSessions(now = Date.now()): Promise<ClosedSession[]> {
  if (sweeping) return []
  sweeping = true
  try {
    const mode = sweepMode()
    observe(now)
    const lines = sweepLines(now)
    if (!lines) return []
    const due = lines.filter((l) => l.verdict.action === 'close')
    let closed: ClosedSession[] = []
    if (due.length && mode === 'dry') {
      for (const l of due) console.log(`[jticket] session sweep (dry): would close ${l.paneId} — ${l.ticketKey || l.role} of ${l.projectKey || 'the codebase'}: ${(l.verdict as any).reason}`)
    } else if (due.length && mode === 'on') {
      closed = await closePanes(due, now)
      for (const c of closed) console.log(`[jticket] session sweep: closed ${c.paneId} — ${c.ticketKey || c.role} of ${c.projectKey || 'the codebase'}: ${c.reason}`)
    }
    writeFile((f) => {
      for (const c of closed) f.closed = withClosed(f.closed, c)
      f.quiet = { at: now, since: quiet ?? {} }
    })
    return closed
  } catch (err) {
    console.error('[jticket] session sweep failed:', (err as Error)?.message ?? err)
    return []
  } finally {
    sweeping = false
  }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

let started = false
let stopFns: Array<() => void> = []

/** Start sweeping (idempotent). Needs the herdr bridge: while it is down, nothing is judged. */
export function startSessionSweep(): () => void {
  if (started) return stopSessionSweep
  started = true
  const timer = setInterval(() => void sweepSessions(), SWEEP_TICK_MS)
  timer.unref?.()
  const off = onHerdrChange(() => observe())
  stopFns = [() => clearInterval(timer), off]
  return stopSessionSweep
}

export function stopSessionSweep(): void {
  // Keep the clocks for the server that comes up next: a reload must not start every wait over.
  if (started && quiet) {
    const since = quiet
    writeFile((f) => {
      f.quiet = { at: Date.now(), since }
    })
  }
  started = false
  for (const fn of stopFns) fn()
  stopFns = []
  quiet = null
}

// ── Sessions, for the pages ──────────────────────────────────────────────────

export interface SessionLine {
  id: string
  role: string
  ticketKey: string
  tickets: string[]
  projectKey: string
  agent: string
  model: string
  dispatchedAt: string
  /** The pane it is open in now; null when it has none. */
  live: { session: string; paneId: string; status: string; agent: string } | null
  /** jTicket's close of its pane, when the sweeper closed it. */
  closed: { at: string; reason: string } | null
  reopenedAt: string
  /** Reopen would work: no pane holds it, and its transcript is still on disk. */
  canReopen: boolean
  /** Why not, when it can't ('' otherwise). */
  why: string
}

/**
 * The directory a transcript belongs to. claude finds a session to resume
 * only from the directory whose slug names the transcript's folder — usually
 * the one the session was dispatched in, but a session can end up filed under
 * another (a worktree), and then the transcript's own `cwd` lines say which.
 */
function transcriptCwd(path: string, row: SessionRecord): string {
  const slug = basename(dirname(path))
  if (row.cwd && cwdSlug(row.cwd) === slug) return row.cwd
  try {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.alloc(256 * 1024)
      const head = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0))
      for (const m of head.matchAll(/"cwd":"((?:[^"\\]|\\.)*)"/g)) {
        const cwd = JSON.parse(`"${m[1]}"`) as string
        if (cwdSlug(cwd) === slug) return cwd
      }
    } finally {
      closeSync(fd)
    }
  } catch { /* unreadable — the dispatch directory is the best guess left */ }
  return row.cwd
}

/** Where `claude --resume` must run for a session, or why it can't. */
function resumeTarget(row: SessionRecord): { cwd: string; why: string } {
  const path = findTranscriptPath(row.id)
  if (!path) return { cwd: '', why: 'its transcript is no longer on disk (claude keeps them 30 days)' }
  const cwd = transcriptCwd(path, row)
  if (!cwd || !existsSync(cwd)) return { cwd: '', why: `the directory it ran in is gone (${cwd || 'unrecorded'})` }
  return { cwd, why: '' }
}

function sessionLine(row: SessionRecord, live: SessionLine['live'], file: SweepFile): SessionLine {
  const closed = file.closed.findLast((c) => c.sessionId === row.id) ?? null
  const target = live ? { why: 'it is open in herdr' } : resumeTarget(row)
  return {
    id: row.id,
    role: row.role,
    ticketKey: row.ticketKey,
    tickets: row.tickets,
    projectKey: row.projectKey,
    agent: row.agent,
    model: row.model,
    dispatchedAt: row.dispatchedAt,
    live,
    // A close from before it was reopened is history, not its state.
    closed: closed && !live ? { at: closed.at, reason: closed.reason } : null,
    reopenedAt: file.reopened[row.id]?.at ?? '',
    canReopen: !target.why,
    why: target.why,
  }
}

/** The pane each live session is open in, by session id. */
function livePanes(): Map<string, NonNullable<SessionLine['live']>> {
  const out = new Map<string, NonNullable<SessionLine['live']>>()
  for (const j of joinedPanes()) {
    if (!j.sessionId || !j.pane.agent) continue
    out.set(j.sessionId, { session: j.session, paneId: j.pane.paneId, status: j.pane.status, agent: j.pane.name })
  }
  return out
}

/**
 * GET /api/sessions — a ticket's sessions (`ticket`), a project's (`project`),
 * or the ones the sweeper closed in a codebase (`closed`, newest close first,
 * `repo` narrows it). Newest dispatch first otherwise.
 */
export function sessionLines(filter: { ticket?: string; project?: string; closed?: boolean; repo?: string; limit?: number }): SessionLine[] {
  const rows = ledgerRows()
  const file = readFile()
  const live = livePanes()
  const line = (r: SessionRecord) => sessionLine(r, live.get(r.id) ?? null, file)
  if (filter.closed) {
    const repo = filter.repo ?? ''
    return file.closed
      .toReversed()
      .map((c) => rows.get(c.sessionId))
      .filter((r): r is SessionRecord => !!r && (!repo || r.repo === repo))
      .map(line)
      .filter((l) => l.closed)
      .slice(0, filter.limit ?? 30)
  }
  const mine = [...rows.values()].filter((r) =>
    filter.ticket ? r.ticketKey === filter.ticket || r.tickets.includes(filter.ticket) : filter.project ? r.projectKey === filter.project : false,
  )
  return mine.sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt)).slice(0, filter.limit ?? 50).map(line)
}

// ── Reopen ───────────────────────────────────────────────────────────────────

const JOB_WORD: Record<string, string> = {
  merge: 'merge',
  'slice-report': 'slice report',
  'outcome-report': 'outcome report',
  'runplan-build': 'run plan',
  'ticketplan-build': 'ticket plan',
  'plan-ready': 'ready builds',
  'research-outcome': 'outcome',
  'monitor-setup': 'monitor setup',
  'monitor-run': 'monitor run',
}

export interface Reopened {
  sessionId: string
  /** It was open already — nothing was started; `paneId` is where. */
  already: boolean
  session: string
  workspaceId: string
  tabId: string
  paneId: string
  agent: string
  /** false = claude stopped at a startup screen: answer it in the pane. */
  ready: boolean
}

function httpError(statusCode: number, statusMessage: string): Error {
  return createError({ statusCode, statusMessage })
}

/**
 * POST /api/sessions/:id/reopen — bring a session back with its transcript:
 * `claude --resume <id>` in a new tab of its project's workspace (the
 * codebase's, for a session of no project), on the model it ran on. One
 * already open is answered as it is (`already`). 404 for a session jTicket
 * never ledgered; 409 when its transcript or its directory is gone. The
 * reopened session is the human's: the sweeper never closes it.
 */
export async function reopenSession(ref: string | undefined): Promise<Reopened> {
  const id = String(ref ?? '').trim()
  const row = ledgerRows().get(id)
  if (!row) throw httpError(404, 'no such session in jTicket\'s ledger')
  const open = livePanes().get(row.id)
  if (open) {
    const pane = joinedPanes().find((j) => j.sessionId === row.id && j.pane.paneId === open.paneId)?.pane
    return { sessionId: row.id, already: true, session: open.session, workspaceId: pane?.workspaceId ?? '', tabId: pane?.tabId ?? '', paneId: open.paneId, agent: open.agent, ready: true }
  }
  const target = resumeTarget(row)
  if (target.why) throw httpError(409, `can't reopen it: ${target.why}`)
  const cwd = target.cwd

  const store = loadStore()
  const project = row.projectKey ? store.projects.find((p) => p.key === row.projectKey) : undefined
  const what = row.ticketKey || JOB_WORD[row.role] || row.role
  const label = `${project ? `${project.key} · ` : ''}${what} · reopened`

  return withHerdrLock(async () => {
    const repo = findKnownRepo(store, row.repo)
    const { workspaceId, freshTab } = project
      ? await ensureProjectWorkspace(project, cwd)
      : await ensureHerdrWorkspace(repo?.slug || basename(row.repo || cwd), cwd)
    let tabId: string, paneId: string
    if (freshTab) {
      await herdrJson(['tab', 'rename', freshTab.tabId, label])
      ;({ tabId, paneId } = freshTab)
    } else {
      ;({ tabId, paneId } = await createJobTab(workspaceId, label, cwd))
    }
    await renamePane(paneId, label)
    // Mark it the human's before claude is up: no pass may judge it in between.
    writeFile((f) => {
      f.reopened[row.id] = { at: new Date().toISOString(), paneId }
    })
    const args = [...(row.model ? ['--model', row.model] : []), ...(row.effort ? ['--effort', row.effort] : []), ...sessionClaudeArgs()]
    // A name of its own: a watchdog looking for the ticket's agent must not take the reopened one for it.
    const { agent, ready } = await resumeClaudeIn(paneId, `re-${row.agent || row.role}`, row.id, { args })
    noteDispatch(row.id, paneId)
    return { sessionId: row.id, already: false, session: herdrSessionName(), workspaceId, tabId, paneId, agent, ready }
  })
}
