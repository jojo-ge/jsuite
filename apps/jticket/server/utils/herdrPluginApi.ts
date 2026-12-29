// What the jticket herdr plugin asks jTicket (DOC-92). The plugin is a thin
// client — apps/jticket/herdr-plugin — so every decision is made here: which
// herdr session a call comes from, what a pane is, what is waiting on the
// human and what each of those rows may do, where `next-waiting` jumps, and
// what tracking a hand-started session makes.
//
// The inbox offers exactly the Running page's buttons (Continue, Retry step,
// Launch / Unpause, Dismiss, Stop) plus going to the pane and opening it in
// jTicket — nothing else drives a run from herdr.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { herdrJson, herdrSessionForSocket } from '@jsuite/herdr'
import { inboxRows, nextWaitingPane, paneRef, untrackedPanes, type InboxRow } from '../../app/utils/herdrProjection'
import { backlogHoldsNothing, isBacklogItem } from '../../app/utils/backlog'
import { projectTypeLabel } from '../../app/utils/projectType'
import { sortRuns } from '../../app/utils/projectRuns'
import { isPaused } from '../../app/composables/useTracker'
import { joinedPanes, ledgerMap, linkWorkspace, mirrorOf, projectionContext, readLinks, scheduleProjection, watchedSessions, writeLinks } from './herdrBridge'
import { notifierApp } from './notifierApp'
import { JTICKET_BASE, JTICKET_PUBLIC } from './sandbox'
import { loadSessions, recordSession, sessionRow } from './sessions'
import { loadStore } from './store'
import { readNotificationSettings } from './notify'

const pExecFile = promisify(execFile)

/** The herdr session a plugin call comes from, by its socket — 404 unless this jTicket watches it. */
export function pluginSession(socket: unknown): string {
  const session = herdrSessionForSocket(String(socket ?? ''))
  if (!session || !watchedSessions().includes(session)) {
    throw createError({ statusCode: 404, statusMessage: "jTicket isn't watching this herdr session" })
  }
  return session
}

const url = (path: string) => `${JTICKET_PUBLIC}${path}`
const projectUrl = (key: string) => url(`/projects/${key}`)
const ticketUrl = (key: string, _projectKey = '') => url(`/tickets/${key}`)

// ── A pane, as jTicket knows it ──────────────────────────────────────────────

export function paneContext(session: string, paneId: string) {
  const m = mirrorOf(session)
  const j = joinedPanes().find((x) => x.session === session && x.pane.paneId === paneId) ?? null
  const store = loadStore()
  const workspaceProject = (() => {
    if (!m || !j) return ''
    for (const [key, w] of Object.entries(readLinks().workspaces)) if (w.session === session && w.workspaceId === j.pane.workspaceId) return key
    return m.workspaces[j.pane.workspaceId]?.tokens.project ?? ''
  })()
  const projectKey = j?.projectKey || workspaceProject
  const project = store.projects.find((p) => p.key === projectKey) ?? null
  const ticket = j?.ticketKey ? store.tickets.find((t) => t.key === j.ticketKey) ?? null : null
  return {
    session,
    pane: j ? { paneId: j.pane.paneId, workspaceId: j.pane.workspaceId, tabId: j.pane.tabId, status: j.pane.status, agent: j.pane.agent, cwd: j.pane.cwd, title: j.pane.terminalTitle } : null,
    sessionId: j?.sessionId || null,
    tracked: !!j?.tracked,
    role: j?.row?.role ?? (j?.adopted ? 'adopted' : null),
    ticket: ticket ? { key: ticket.key, title: ticket.title, status: ticket.status, url: ticketUrl(ticket.key, project?.key ?? '') } : null,
    project: project ? { key: project.key, title: project.title, type: projectTypeLabel(project.mode), url: projectUrl(project.key) } : null,
    url: ticket ? ticketUrl(ticket.key, project?.key ?? '') : project ? projectUrl(project.key) : url('/running'),
  }
}

// ── Opening a jTicket page ───────────────────────────────────────────────────

/**
 * Show a jTicket URL in the jTicket tab already open (the notifier app's
 * --open, run through `open -a` so macOS asks about the browser for jTicket),
 * else open it the usual way.
 */
export async function openJticketUrl(raw: string): Promise<{ ok: boolean; via: 'tab' | 'open' }> {
  let target = String(raw ?? '').trim()
  if (!/^https?:\/\//.test(target)) throw createError({ statusCode: 400, statusMessage: 'send {"url": "https://jticket.local/…"}' })
  // The retired hostnames only redirect into jTicket: go straight there.
  target = target
    .replace(/^https:\/\/jexplain\.local\/e\//, `${JTICKET_PUBLIC}/e/`)
    .replace(/^https:\/\/jreview\.local\/r\//, `${JTICKET_PUBLIC}/reviews/`)
    .replace(/^https:\/\/jchart\.local\/c\//, `${JTICKET_PUBLIC}/charts/`)
  try {
    const app = await notifierApp(readNotificationSettings().logo)
    if (app) {
      const args = ['-g', '-n', '-a', app.app, '--args', '--open', target]
      if (JTICKET_BASE !== JTICKET_PUBLIC) args.push('--alt-origin', JTICKET_BASE)
      await pExecFile('open', args, { timeout: 10_000 })
      return { ok: true, via: 'tab' }
    }
  } catch { /* fall through to a plain open */ }
  await pExecFile('open', [target], { timeout: 10_000 })
  return { ok: true, via: 'open' }
}

// ── Focusing ─────────────────────────────────────────────────────────────────

/** Bring a pane to the front of its herdr session: through its agent, else its tab. */
export async function focusPane(session: string, paneId: string): Promise<boolean> {
  const m = mirrorOf(session)
  const p = m?.panes[paneId]
  const attempts: string[][] = [['agent', 'focus', paneId]]
  if (p?.tabId) attempts.push(['tab', 'focus', p.tabId])
  if (p?.workspaceId) attempts.push(['workspace', 'focus', p.workspaceId])
  for (const args of attempts) {
    try {
      await herdrJson(args, { session })
      return true
    } catch { /* next */ }
  }
  return false
}

// ── The inbox ────────────────────────────────────────────────────────────────

export function inbox(): InboxRow[] {
  const ctx = projectionContext()
  const runs = sortRuns([...ctx.runs.values()])
  return inboxRows({ joined: joinedPanes(), runs, tickets: ctx.store.tickets as any })
}

async function call(path: string, body: Record<string, unknown>): Promise<unknown> {
  return $fetch(path, { method: 'POST', body })
}

/** Do one inbox row's action. */
export async function actOnInbox(session: string, rowId: string, action: string): Promise<{ ok: boolean; message: string; close: boolean }> {
  const row = inbox().find((r) => r.id === rowId)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'that is no longer waiting on you' })
  if (!row.actions.some((a) => a.id === action)) throw createError({ statusCode: 400, statusMessage: `${row.title}: no "${action}" here` })
  const projectKey = row.project?.key ?? ''
  try {
    switch (action) {
      case 'focus': {
        const ok = row.session === session ? await focusPane(row.session, row.paneId) : false
        return { ok, message: ok ? `went to ${row.title}` : `that pane is in the herdr session "${row.session}"`, close: ok }
      }
      case 'open': {
        await openJticketUrl(row.ticket ? ticketUrl(row.ticket.key, projectKey) : projectUrl(projectKey))
        return { ok: true, message: 'opened in jTicket', close: false }
      }
      case 'continue':
        await call(`/api/projects/${projectKey}/auto`, { continue: true })
        return { ok: true, message: `${projectKey}: past the gate`, close: false }
      case 'retry':
        await call(`/api/projects/${projectKey}/auto`, { retry: true })
        return { ok: true, message: `${projectKey}: retrying the step`, close: false }
      case 'launch':
        await call(`/api/projects/${projectKey}/auto/hitl`, { tickets: [row.ticket!.key] })
        return { ok: true, message: `${row.ticket!.key}: launched`, close: false }
      case 'unpause': {
        const t = loadStore().tickets.find((x) => x.key === row.ticket!.key)
        if (!t || !isPaused(t)) return { ok: true, message: `${row.ticket!.key} is not paused`, close: false }
        await $fetch(`/api/tickets/${t.key}`, { method: 'PATCH', body: { labels: t.labels.filter((l) => l !== 'paused') } })
        return { ok: true, message: `${t.key}: unpaused`, close: false }
      }
      case 'dismiss':
        await call(`/api/projects/${projectKey}/research-run`, { dismiss: true })
        return { ok: true, message: `${projectKey}: dismissed`, close: false }
      case 'stop':
        await call(`/api/projects/${projectKey}/research-run`, { stop: true })
        return { ok: true, message: `${projectKey}: stopping the run`, close: false }
    }
  } catch (err: any) {
    return { ok: false, message: err?.data?.statusMessage ?? err?.statusMessage ?? err?.message ?? String(err), close: false }
  }
  return { ok: false, message: 'unknown action', close: false }
}

/** Jump to the next pane waiting on the human in this session (after `from`). */
export async function nextWaiting(session: string, from: string) {
  const rows = inbox()
  const target = nextWaitingPane(rows, session, from)
  const elsewhere = rows.filter((r) => !r.paneId).length
  if (!target) {
    return {
      ok: true,
      target: null,
      count: rows.length,
      message: rows.length ? `${rows.length} waiting on you, none in a pane here — open the inbox` : 'nothing is waiting on you',
    }
  }
  const ok = await focusPane(session, target.paneId)
  const here = rows.filter((r) => r.paneId && r.session === session).length
  return {
    ok,
    target: { paneId: target.paneId, workspaceId: target.workspaceId, title: target.title, why: target.why },
    count: rows.length,
    message: `${ok ? '' : 'could not focus: '}${target.title} — ${target.why}${here > 1 ? ` (${here} here)` : ''}${elsewhere ? ` · ${elsewhere} more in the inbox` : ''}`,
  }
}

// ── Tracking a hand-started session ─────────────────────────────────────────

const TRACK_MODES = ['standard', 'plan', 'research'] as const

/** The repo a cwd sits in, among the codebases jTicket knows (longest match). */
function repoFor(cwd: string, repos: Array<{ path: string }>): string {
  return repos
    .filter((r) => r.path && (cwd === r.path || cwd.startsWith(r.path.replace(/\/+$/, '') + '/')))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path ?? ''
}

export function trackSuggestion(session: string, paneId: string) {
  const m = mirrorOf(session)
  const pane = m?.panes[paneId]
  if (!m || !pane) throw createError({ statusCode: 404, statusMessage: `no pane ${paneId} in herdr session ${session}` })
  const store = loadStore()
  const ctx = paneContext(session, paneId)
  const repo = repoFor(pane.cwd, store.repos)
  const wsLabel = m.workspaces[pane.workspaceId]?.label ?? ''
  const title = (pane.terminalTitle && !/^[\w.-]+@[\w.-]+:/.test(pane.terminalTitle) ? pane.terminalTitle : '') || wsLabel || 'Untitled'
  const others = untrackedPanes(m, ledgerMap(), readLinks()).filter((u) => u.workspaceId === pane.workspaceId)
  return {
    pane: { paneId, workspaceId: pane.workspaceId, cwd: pane.cwd, title: pane.terminalTitle, status: pane.status, workspaceLabel: wsLabel },
    sessionId: ctx.sessionId,
    tracked: ctx.tracked ? { project: ctx.project, ticket: ctx.ticket } : null,
    suggestion: { title, repo, mode: 'standard' },
    workspacePanes: others.length,
    modes: TRACK_MODES.map((id) => ({ id, label: projectTypeLabel(id) })),
    projects: store.projects
      .filter((p) => !p.doneAt && !isBacklogItem(p) && (!repo || p.repo === repo || p.repo.replace(/^~/, process.env.HOME ?? '~') === repo))
      .slice(-30)
      .reverse()
      .map((p) => ({ key: p.key, title: p.title })),
  }
}

export interface TrackBody {
  pane?: string
  as?: 'project' | 'ticket' | 'ignore' | 'link'
  scope?: 'pane' | 'workspace'
  mode?: string
  title?: string
  repo?: string
  ticket?: string
  project?: string
}

/** Adopt a pane (or its whole workspace): a new project, a ticket, a project it belongs to, or never offered again. */
export async function track(session: string, body: TrackBody) {
  const paneId = String(body.pane ?? '').trim()
  const m = mirrorOf(session)
  const pane = m?.panes[paneId]
  if (!m || !pane) throw createError({ statusCode: 404, statusMessage: `no pane ${paneId} in herdr session ${session}` })
  const ctx = paneContext(session, paneId)
  const at = new Date().toISOString()

  if (body.as === 'ignore') {
    writeLinks((l) => {
      l.ignored = [...new Set([...l.ignored, ctx.sessionId || paneRef(session, paneId)])]
    })
    return { ok: true, message: 'jTicket will stop offering this session' }
  }

  // Which panes this adopts: the one, or every untracked claude pane in its workspace.
  const panes = body.scope === 'workspace'
    ? untrackedPanes(m, ledgerMap(), readLinks()).filter((u) => u.workspaceId === pane.workspaceId).map((u) => ({ paneId: u.paneId, sessionId: u.sessionId }))
    : [{ paneId, sessionId: ctx.sessionId ?? '' }]
  if (!panes.some((p) => p.paneId === paneId)) panes.push({ paneId, sessionId: ctx.sessionId ?? '' })

  const store = loadStore()
  type Adopter = { id: string; key: string; title: string; repo: string }
  let project: Adopter | null = null
  let ticketKey = ''
  if (body.as === 'project') {
    const title = String(body.title ?? '').trim()
    if (!title) throw createError({ statusCode: 400, statusMessage: 'a project needs a title' })
    const mode = TRACK_MODES.includes(body.mode as any) ? body.mode : 'standard'
    const repo = String(body.repo ?? '').trim() || repoFor(pane.cwd, store.repos)
    project = await $fetch<Adopter>('/api/projects', { method: 'POST', body: { title, mode, repo, description: `Tracked from herdr — ${m.workspaces[pane.workspaceId]?.label ?? ''} (${session}).` } })
  } else if (body.as === 'ticket') {
    const t = store.tickets.find((x) => x.key === String(body.ticket ?? '').trim().toUpperCase())
    if (!t) throw createError({ statusCode: 404, statusMessage: `no ticket ${body.ticket}` })
    ticketKey = t.key
    project = store.projects.find((p) => p.id === t.projectId) ?? null
    if (!project) throw createError({ statusCode: 400, statusMessage: `${t.key} has no project` })
  } else if (body.as === 'link') {
    project = store.projects.find((p) => p.key === String(body.project ?? '').trim().toUpperCase()) ?? null
    if (!project) throw createError({ statusCode: 404, statusMessage: `no project ${body.project}` })
    const refused = backlogHoldsNothing(store.projects.find((p) => p.id === project!.id))
    if (refused) throw createError({ statusCode: 409, statusMessage: refused })
  } else {
    throw createError({ statusCode: 400, statusMessage: 'as: project | ticket | link | ignore' })
  }

  const known = new Set(loadSessions().map((s) => s.id))
  writeLinks((l) => {
    for (const p of panes) l.adopted[paneRef(session, p.paneId)] = { projectKey: project!.key, ticketKey: p.paneId === paneId ? ticketKey : '', sessionId: p.sessionId, at }
  })
  // A session whose id herdr's claude integration reported joins the ledger,
  // so Analytics, the harness capture and the retro read it like a dispatch.
  let ledgered = 0
  for (const p of panes) {
    if (!p.sessionId || known.has(p.sessionId)) continue
    try {
      recordSession(sessionRow({
        id: p.sessionId,
        role: 'other',
        ticketKey: p.paneId === paneId ? ticketKey : '',
        projectId: project.id,
        projectKey: project.key,
        repo: project.repo || pane.cwd,
        cwd: m.panes[p.paneId]?.cwd ?? pane.cwd,
        agent: m.panes[p.paneId]?.name ?? '',
        source: 'adopted',
      }))
      ledgered++
    } catch (err) {
      console.error('[herdr] could not ledger an adopted session:', (err as Error)?.message ?? err)
    }
  }
  // The workspace becomes the project's — unless the project already lives in another.
  const existing = readLinks().workspaces[project.key]
  if (body.as === 'project' || !existing) linkWorkspace(project.key, session, pane.workspaceId, m.workspaces[pane.workspaceId]?.label ?? '', false)
  scheduleProjection()
  const what = ticketKey ? `${ticketKey} on ${project.key}` : project.key
  const unledgered = panes.filter((p) => !p.sessionId).length
  return {
    ok: true,
    project: { key: project.key, title: project.title, url: projectUrl(project.key) },
    ticket: ticketKey ? { key: ticketKey } : null,
    adopted: panes.length,
    ledgered,
    message: `tracked ${panes.length} pane${panes.length === 1 ? '' : 's'} as ${what}${unledgered ? ` — ${unledgered} without a session id (install herdr's claude integration to count them in Analytics)` : ''}`,
  }
}

