// herdr ⇄ jTicket, the pure part (DOC-92). Two readings:
//
//   join        — which herdr pane is which jTicket session, ticket and
//                 project. Joined on the claude session id (herdr's
//                 `agent_session`, when its claude integration reports one;
//                 else the `session` token jTicket wrote on the pane; else the
//                 pane jTicket recorded at dispatch), never on labels.
//   projection  — what herdr should show for them: each pane's title, display
//                 name, state labels and tokens, each project workspace's
//                 tokens, the workspace renames jTicket owes. The bridge diffs
//                 it against what it last sent and sends only the changes.
//
// Plus the readings the herdr plugin asks for: untracked claude panes, what
// is waiting on the human (the inbox), and the next pane to jump to.
// See tests/herdrProjection.test.ts.
import { isPaused, type LocalPr, type Project, type Ticket } from './tracker'
import type { HerdrMirror, MirrorPane } from './herdrMirror'
import { projectTypeLabel } from './projectType'
import type { ProjectRun } from './projectRuns'

/** herdr's limits on display metadata. */
export const HERDR_TEXT_MAX = 80
export const HERDR_TOKEN_NAME = /^[A-Za-z0-9_-]{1,32}$/
export const HERDR_TOKENS_MAX = 16
/** The longest a report may live — re-sent well before it runs out. */
export const HERDR_TTL_MS = 86_400_000
/** The source every report of jTicket's carries. */
export const HERDR_SOURCE = 'plugin:jticket'

/** The tokens jTicket owns, pane and workspace — a projection always names each one (null = clear it). */
export const PANE_TOKENS = ['ticket', 'project', 'role', 'tstatus', 'pr', 'run', 'needs', 'session'] as const
export const WORKSPACE_TOKENS = ['project', 'ptype', 'phase', 'progress', 'waiting', 'rollup', 'codebase'] as const

/** A ledger row, as much of it as the join reads. */
export interface LedgerRow {
  id: string
  role: string
  ticketKey: string
  tickets: string[]
  projectKey: string
  dispatchedAt: string
  /** The herdr agent it was started as ('' when none was recorded). */
  agent?: string
}

/** jTicket's machine-local record of herdr ids (.data/jticket/herdr.json). */
export interface HerdrLinks {
  /** project key → the workspace it lives in. `created`: jTicket made it, so jTicket may rename it. */
  workspaces: Record<string, { session: string; workspaceId: string; label: string; created: boolean; at: string }>
  /** claude session id → the pane it was dispatched into (kept current through moves). */
  panes: Record<string, { session: string; paneId: string; at: string }>
  /** `session/paneId` → what a hand-started pane was adopted as. */
  adopted: Record<string, { projectKey: string; ticketKey: string; sessionId: string; at: string }>
  /** Session ids and `session/paneId`s the human said to stop offering. */
  ignored: string[]
  /** herdr session → the agent view last chosen. */
  views: Record<string, string>
}

export function emptyLinks(): HerdrLinks {
  return { workspaces: {}, panes: {}, adopted: {}, ignored: [], views: {} }
}

export function coerceLinks(raw: unknown): HerdrLinks {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<HerdrLinks>
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {})
  return {
    workspaces: obj(r.workspaces),
    panes: obj(r.panes),
    adopted: obj(r.adopted),
    ignored: Array.isArray(r.ignored) ? r.ignored.filter((x): x is string => typeof x === 'string') : [],
    views: obj(r.views),
  }
}

export const paneRef = (session: string, paneId: string) => `${session}/${paneId}`

/** One pane, joined. */
export interface JoinedPane {
  session: string
  pane: MirrorPane
  /** The claude session in it ('' when unknown). */
  sessionId: string
  row: LedgerRow | null
  projectKey: string
  ticketKey: string
  /** Dispatched by jTicket, or adopted — jTicket describes it in herdr. */
  tracked: boolean
  adopted: boolean
}

/** The session id a pane holds, by the join's order of trust. */
export function paneSessionId(session: string, pane: MirrorPane, links: HerdrLinks): string {
  if (pane.agentSessionId) return pane.agentSessionId
  if (pane.tokens.session) return pane.tokens.session
  for (const [id, at] of Object.entries(links.panes)) if (at.session === session && at.paneId === pane.paneId) return id
  return links.adopted[paneRef(session, pane.paneId)]?.sessionId ?? ''
}

export function joinPane(session: string, pane: MirrorPane, ledger: Map<string, LedgerRow>, links: HerdrLinks): JoinedPane {
  const sessionId = paneSessionId(session, pane, links)
  const row = sessionId ? ledger.get(sessionId) ?? null : null
  const adoption = links.adopted[paneRef(session, pane.paneId)]
  const projectKey = row?.projectKey || adoption?.projectKey || ''
  const ticketKey = row?.ticketKey || adoption?.ticketKey || ''
  return { session, pane, sessionId, row, projectKey, ticketKey, tracked: !!(row || adoption), adopted: !row && !!adoption }
}

export function joinMirror(mirror: HerdrMirror, ledger: Map<string, LedgerRow>, links: HerdrLinks): JoinedPane[] {
  return Object.values(mirror.panes).map((p) => joinPane(mirror.session, p, ledger, links))
}

/**
 * The claude session id a ticket's agent runs under, '' when unknown: what its
 * pane holds now, or, when no mirrored pane has that name (the bridge is down),
 * the last session dispatched for the ticket under it. A session dispatched for
 * no ticket (a merge sweep) is asked for with ''.
 */
export function agentSession(agent: string, ticketKey: string, panes: JoinedPane[], ledger: Map<string, LedgerRow>): string {
  const pane = panes.find((p) => p.pane.name === agent)
  if (pane) return pane.sessionId
  const rows = [...ledger.values()].filter((r) => r.agent === agent && (r.ticketKey === ticketKey || r.tickets.includes(ticketKey)))
  return rows.sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt))[0]?.id ?? ''
}

/** Which project a workspace is: the recorded link, else jTicket's own `project` token on it. */
export function workspaceProjectKey(session: string, workspaceId: string, mirror: HerdrMirror, links: HerdrLinks): string {
  for (const [key, w] of Object.entries(links.workspaces)) if (w.session === session && w.workspaceId === workspaceId) return key
  return mirror.workspaces[workspaceId]?.tokens.project ?? ''
}

// ── The projection ───────────────────────────────────────────────────────────

export interface PaneMeta {
  title: string
  display_agent: string
  state_labels: Record<string, string>
  tokens: Record<string, string | null>
}
export interface WorkspaceMeta {
  tokens: Record<string, string | null>
}
export interface HerdrProjection {
  panes: Record<string, PaneMeta>
  workspaces: Record<string, WorkspaceMeta>
  /** Workspaces jTicket created whose project was renamed since. */
  renames: Array<{ workspaceId: string; label: string }>
}

export interface ProjectionInput {
  mirror: HerdrMirror
  ledger: Map<string, LedgerRow>
  links: HerdrLinks
  projects: Project[]
  tickets: Ticket[]
  prs: LocalPr[]
  /** projectRun per project id, where it has one. */
  runs: Map<string, ProjectRun>
}

/** Cap a display string at herdr's limit, on a character boundary. */
export function clip(text: string, max = HERDR_TEXT_MAX): string {
  const chars = Array.from(String(text ?? '').replace(/\s+/g, ' ').trim())
  return chars.length <= max ? chars.join('') : chars.slice(0, max - 1).join('') + '…'
}

const ROLE_WORD: Record<string, string> = {
  implement: 'implement',
  research: 'research',
  batch: 'batch',
  orchestrate: 'orchestrate',
  merge: 'merge',
  'slice-report': 'slice report',
  'outcome-report': 'outcome',
  'runplan-build': 'run plan',
  'graph-questions': 'questions',
  contract: 'contract',
  'ticketplan-build': 'ticket plan',
  'plan-ready': 'ready builds',
  worktree: 'worktree',
  tour: 'tour',
  review: 'review',
  'arch-review': 'arch review',
  'review-triage': 'triage',
  'review-consensus': 'consensus',
  retro: 'retro',
  'research-outcome': 'outcome',
  'monitor-setup': 'monitor setup',
  'monitor-run': 'monitor',
  'deploy-inspect': 'inspect',
  'deploy-notes': 'notes',
  adopted: 'tracked',
  other: 'job',
}
const ROLE_WORKING: Record<string, string> = {
  implement: 'implementing',
  research: 'researching',
  batch: 'working the batch',
  orchestrate: 'orchestrating',
  merge: 'merging',
  'slice-report': 'writing the slice report',
  'outcome-report': 'writing the outcome report',
  'runplan-build': 'building the run plan',
  'graph-questions': 'asking before the graph runs',
  contract: 'on the contract',
  'ticketplan-build': 'drafting the ticket plan',
  'plan-ready': 'readying the builds',
  worktree: 'setting up worktrees',
  tour: 'writing the tour',
  review: 'reviewing',
  'arch-review': 'reviewing the architecture',
  'review-triage': 'triaging findings',
  'review-consensus': 'finding consensus',
  retro: 'writing the retro',
  'research-outcome': 'producing the outcome',
  'monitor-setup': 'setting up the monitor',
  'monitor-run': 'running the monitor',
  'deploy-inspect': 'inspecting the deploy',
  'deploy-notes': 'writing release notes',
}

export const roleWord = (role: string) => ROLE_WORD[role] ?? (role || 'job')
const TICKET_STATUS: Record<string, string> = { todo: 'todo', in_progress: 'in progress', done: 'done', merged: 'merged' }
const isOpenTicket = (t: Ticket | undefined) => !!t && (t.status === 'todo' || t.status === 'in_progress')

/** A ticket's PR worth naming: its open (or conflicted) one, else the last merged. */
export function ticketPr(ticket: Ticket | undefined, prs: LocalPr[]): LocalPr | null {
  if (!ticket) return null
  const mine = prs.filter((p) => p.ticketId === ticket.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return mine.find((p) => p.status === 'open' || p.status === 'conflicted') ?? mine.find((p) => p.status === 'merged') ?? null
}

const prWord = (pr: LocalPr | null) => (pr ? `${pr.key}${pr.status === 'conflicted' ? ' ✗' : pr.status === 'merged' ? ' ✓' : ''}` : null)

/** The run's place in one short line: "Loop 2 · Merging", "Step 3 of 7 · Gate". */
export function runWord(run: ProjectRun | undefined): string | null {
  if (!run) return null
  const parts = [run.where, run.phaseLabel || run.kindLabel].filter(Boolean)
  return parts.length ? clip(parts.join(' · '), 40) : null
}

/** What a joined pane is waiting on the human for ('' = nothing). */
export function paneNeeds(j: JoinedPane, ticket: Ticket | undefined, run: ProjectRun | undefined): string {
  if (j.pane.status === 'blocked') return 'asking you'
  if (ticket && run?.waiting.some((w) => w.ticket.id === ticket.id)) return 'waiting on you'
  if (ticket && run?.inFlight.some((w) => w.ticket.id === ticket.id && w.state === 'stopped') && isOpenTicket(ticket)) return 'stopped, ticket open'
  return ''
}

export function paneMeta(j: JoinedPane, ticket: Ticket | undefined, project: Project | undefined, run: ProjectRun | undefined, prs: LocalPr[]): PaneMeta {
  const role = j.row?.role || (j.adopted ? 'adopted' : 'other')
  const pr = ticketPr(ticket, prs)
  const finished = ticket ? `finished${pr ? ` · ${prWord(pr)}` : ''}` : 'finished'
  const idle = ticket ? (isOpenTicket(ticket) ? 'stopped — ticket still open' : finished) : 'ready'
  const needs = paneNeeds(j, ticket, run)
  const key = ticket?.key || j.ticketKey || j.projectKey
  const title = ticket ? `${ticket.key} · ${ticket.title}` : project ? `${project.key} · ${roleWord(role)} · ${project.title}` : key
  return {
    title: clip(title),
    display_agent: clip(`claude · ${roleWord(role)}`, 32),
    state_labels: {
      working: clip(ROLE_WORKING[role] ?? 'working'),
      blocked: 'asking you',
      idle: clip(idle),
      done: clip(ticket && isOpenTicket(ticket) ? 'stopped — ticket still open' : finished),
    },
    tokens: {
      ticket: ticket?.key || j.ticketKey || null,
      project: project?.key || j.projectKey || null,
      role: roleWord(role),
      tstatus: ticket ? TICKET_STATUS[ticket.status] ?? ticket.status : null,
      pr: prWord(pr),
      run: runWord(run),
      needs: needs || null,
      session: j.sessionId || null,
    },
  }
}

export function workspaceMeta(project: Project, tickets: Ticket[], run: ProjectRun | undefined, blockedPanes: number, codebase: string): WorkspaceMeta {
  const own = tickets.filter((t) => t.projectId === project.id && !t.plannedFor)
  const finished = own.filter((t) => t.status === 'done' || t.status === 'merged').length
  const waiting = (run?.needsYou ? 1 : 0) + blockedPanes
  const phase = run ? runWord(run) : project.doneAt ? 'done' : own.length && finished === own.length ? 'finished' : 'idle'
  return {
    tokens: {
      project: project.key,
      ptype: projectTypeLabel(project.mode),
      phase,
      progress: own.length ? `${finished}/${own.length}` : null,
      waiting: waiting ? `${waiting} need${waiting === 1 ? 's' : ''} you` : null,
      rollup: null,
      codebase: codebase || null,
    },
  }
}

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() ?? ''

/** What herdr should show for one session's mirror. */
export function herdrProjection(input: ProjectionInput): HerdrProjection {
  const { mirror, ledger, links, projects, tickets, prs, runs } = input
  const byKey = new Map(projects.map((p) => [p.key, p]))
  const ticketByKey = new Map(tickets.map((t) => [t.key, t]))
  const out: HerdrProjection = { panes: {}, workspaces: {}, renames: [] }

  const joined = joinMirror(mirror, ledger, links)
  const blockedByWorkspace = new Map<string, number>()
  for (const j of joined) {
    if (!j.tracked || !j.pane.agent) continue
    const project = byKey.get(j.projectKey)
    const ticket = ticketByKey.get(j.ticketKey)
    out.panes[j.pane.paneId] = paneMeta(j, ticket, project, project ? runs.get(project.id) : undefined, prs)
    if (j.pane.status === 'blocked') blockedByWorkspace.set(j.pane.workspaceId, (blockedByWorkspace.get(j.pane.workspaceId) ?? 0) + 1)
  }

  for (const w of Object.values(mirror.workspaces)) {
    const key = workspaceProjectKey(mirror.session, w.workspaceId, mirror, links)
    const project = key ? byKey.get(key) : undefined
    if (!project) continue
    out.workspaces[w.workspaceId] = workspaceMeta(project, tickets, runs.get(project.id), blockedByWorkspace.get(w.workspaceId) ?? 0, basename(project.repo))
    const link = links.workspaces[key]
    if (link?.created && link.session === mirror.session && link.workspaceId === w.workspaceId && project.title && w.label !== project.title) {
      out.renames.push({ workspaceId: w.workspaceId, label: project.title })
    }
  }
  return out
}

// ── Diffing what was sent ───────────────────────────────────────────────────

/** The params of one `pane.report_metadata`, or null when nothing changed since `prev`. */
export function paneReport(paneId: string, next: PaneMeta, prev: PaneMeta | undefined, force = false) {
  if (!force && prev && JSON.stringify(prev) === JSON.stringify(next)) return null
  return { pane_id: paneId, source: HERDR_SOURCE, agent: 'claude', title: next.title, display_agent: next.display_agent, state_labels: next.state_labels, tokens: next.tokens, ttl_ms: HERDR_TTL_MS }
}

export function workspaceReport(workspaceId: string, next: WorkspaceMeta, prev: WorkspaceMeta | undefined, force = false) {
  if (!force && prev && JSON.stringify(prev) === JSON.stringify(next)) return null
  return { workspace_id: workspaceId, source: HERDR_SOURCE, tokens: next.tokens, ttl_ms: HERDR_TTL_MS }
}

/** A pane jTicket described that is no longer jTicket's (or gone): clear what it set. */
export function paneClearReport(paneId: string) {
  return { pane_id: paneId, source: HERDR_SOURCE, clear_title: true, clear_display_agent: true, clear_state_labels: true, tokens: Object.fromEntries(PANE_TOKENS.map((k) => [k, null])) }
}

// ── Agent views ─────────────────────────────────────────────────────────────

export interface AgentView {
  id: string
  label: string
  /** null = clear the view (herdr's own order). */
  params: { filter?: unknown; sort?: unknown[]; label: string } | null
}

export const AGENT_VIEWS: AgentView[] = [
  { id: 'all', label: 'All agents', params: null },
  {
    id: 'needs',
    label: 'Needs me',
    params: {
      label: 'jTicket · needs me',
      filter: { op: 'any', filters: [{ op: 'eq', field: 'status', value: 'blocked' }, { op: 'exists', field: { token: 'needs' } }] },
      sort: [{ field: 'attention' }, { field: 'state_change_seq', order: 'desc' }],
    },
  },
  {
    id: 'project',
    label: 'This project',
    params: {
      label: 'jTicket · this project',
      filter: { op: 'eq', field: 'workspace_id', value: { context: 'current_workspace_id' } },
      sort: [{ field: 'attention' }, { field: 'pane_order' }],
    },
  },
  {
    id: 'jticket',
    label: 'jTicket work',
    params: {
      label: 'jTicket · work',
      filter: { op: 'exists', field: { token: 'role' } },
      sort: [{ field: 'attention' }, { field: 'workspace_order' }, { field: 'pane_order' }],
    },
  },
]

export function nextView(current: string): AgentView {
  const i = AGENT_VIEWS.findIndex((v) => v.id === current)
  return AGENT_VIEWS[(i + 1) % AGENT_VIEWS.length]!
}

// ── Untracked panes ─────────────────────────────────────────────────────────

export interface UntrackedPane {
  session: string
  paneId: string
  workspaceId: string
  workspaceLabel: string
  tabLabel: string
  cwd: string
  title: string
  status: string
  sessionId: string
}

/** Claude panes jTicket neither dispatched nor adopted, and nobody said to ignore. */
export function untrackedPanes(mirror: HerdrMirror, ledger: Map<string, LedgerRow>, links: HerdrLinks): UntrackedPane[] {
  const ignored = new Set(links.ignored)
  return joinMirror(mirror, ledger, links)
    .filter((j) => j.pane.agent === 'claude' && !j.tracked)
    .filter((j) => !ignored.has(paneRef(mirror.session, j.pane.paneId)) && !(j.sessionId && ignored.has(j.sessionId)))
    .map((j) => ({
      session: mirror.session,
      paneId: j.pane.paneId,
      workspaceId: j.pane.workspaceId,
      workspaceLabel: mirror.workspaces[j.pane.workspaceId]?.label ?? '',
      tabLabel: mirror.tabs[j.pane.tabId]?.label ?? '',
      cwd: j.pane.cwd,
      title: j.pane.terminalTitle,
      status: j.pane.status,
      sessionId: j.sessionId,
    }))
}

// ── What is waiting on the human ────────────────────────────────────────────

export type InboxKind = 'asking' | 'gate' | 'hitl' | 'paused' | 'follow-ups' | 'standing-still'
export interface InboxAction {
  id: 'focus' | 'continue' | 'retry' | 'launch' | 'unpause' | 'open' | 'dismiss' | 'stop'
  label: string
}
export interface InboxRow {
  id: string
  kind: InboxKind
  project: { key: string; title: string } | null
  ticket: { key: string; title: string } | null
  title: string
  why: string
  since: string
  /** Where the row's pane is, when it has one. */
  session: string
  paneId: string
  workspaceId: string
  actions: InboxAction[]
}

const OPEN: InboxAction = { id: 'open', label: 'Open in jTicket' }
const FOCUS: InboxAction = { id: 'focus', label: 'Go to pane' }

/**
 * Everything standing still for the human: every claude pane jTicket tracks
 * that is asking a question, then every run that needs them (the Running
 * page's needsYou), the same buttons the Running page offers and no others.
 */
export function inboxRows(input: { joined: JoinedPane[]; runs: ProjectRun[]; tickets: Ticket[] }): InboxRow[] {
  const ticketByKey = new Map(input.tickets.map((t) => [t.key, t]))
  const runByProject = new Map(input.runs.map((r) => [r.project.key, r]))
  const rows: InboxRow[] = []
  for (const j of input.joined) {
    if (j.pane.status !== 'blocked' || !j.pane.agent || !j.tracked) continue
    const ticket = ticketByKey.get(j.ticketKey)
    const project = runByProject.get(j.projectKey)?.project
    rows.push({
      id: `asking:${j.session}/${j.pane.paneId}`,
      kind: 'asking',
      project: project ? { key: project.key, title: project.title } : j.projectKey ? { key: j.projectKey, title: '' } : null,
      ticket: ticket ? { key: ticket.key, title: ticket.title } : null,
      title: ticket ? `${ticket.key} · ${ticket.title}` : `${j.projectKey || 'claude'} · ${roleWord(j.row?.role ?? '')}`,
      why: 'Claude stopped to ask you something.',
      since: '',
      session: j.session,
      paneId: j.pane.paneId,
      workspaceId: j.pane.workspaceId,
      actions: [FOCUS, OPEN],
    })
  }
  for (const run of input.runs) {
    const a = run.attention
    if (!run.needsYou || !a) continue
    const p = { key: run.project.key, title: run.project.title }
    const base = { project: p, title: `${p.key} · ${a.title}`, why: a.detail, since: a.since, session: '', paneId: '', workspaceId: '' }
    if (a.kind === 'gate') rows.push({ ...base, id: `gate:${p.key}`, kind: 'gate', ticket: null, actions: [{ id: 'continue', label: 'Continue' }, OPEN] })
    else if (a.kind === 'paused') rows.push({ ...base, id: `paused:${p.key}`, kind: 'paused', ticket: null, actions: a.retryable ? [{ id: 'retry', label: 'Retry step' }, OPEN] : [OPEN] })
    else if (a.kind === 'follow-ups') rows.push({ ...base, id: `follow-ups:${p.key}`, kind: 'follow-ups', ticket: null, actions: [OPEN, { id: 'dismiss', label: 'Dismiss' }] })
    else if (a.kind === 'standing-still') rows.push({ ...base, id: `standing-still:${p.key}`, kind: 'standing-still', ticket: null, actions: [OPEN, { id: 'stop', label: 'Stop the run' }] })
    else if (a.kind === 'hitl') {
      for (const w of run.waiting) {
        const paused = isPaused(w.ticket)
        rows.push({
          ...base,
          id: `hitl:${w.ticket.key}`,
          kind: 'hitl',
          ticket: { key: w.ticket.key, title: w.ticket.title },
          title: `${w.ticket.key} · ${w.ticket.title}`,
          actions: [paused ? { id: 'unpause', label: 'Unpause' } : { id: 'launch', label: 'Launch' }, OPEN],
        })
      }
    }
  }
  return rows
}

/**
 * Which pane `next-waiting` jumps to from `from`: the rows with a pane in this
 * session, in inbox order, the one after `from` (wrapping) — the first when
 * `from` isn't one of them.
 */
export function nextWaitingPane(rows: InboxRow[], session: string, from: string): InboxRow | null {
  const here = rows.filter((r) => r.paneId && r.session === session)
  if (!here.length) return null
  const i = here.findIndex((r) => r.paneId === from)
  return here[(i + 1) % here.length] ?? null
}
