// jTicket's live copy of one herdr session — its workspaces, tabs and panes —
// seeded from `session.snapshot` and kept current by herdr's pushed events.
// The bridge (server/utils/herdrBridge.ts) owns the socket; this file is the
// pure part: snapshot in, events applied, a mirror out. See
// tests/herdrMirror.test.ts.
//
// herdr names its events two ways (`pane_created`, `pane.agent_status_changed`);
// they are normalised to the underscore form before matching.

export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'

export interface MirrorWorkspace {
  workspaceId: string
  label: string
  focused: boolean
  number: number
  tokens: Record<string, string>
}

export interface MirrorTab {
  tabId: string
  workspaceId: string
  label: string
  focused: boolean
}

export interface MirrorPane {
  paneId: string
  workspaceId: string
  tabId: string
  cwd: string
  /** The recognised agent kind ('claude', …), '' for a plain shell. */
  agent: string
  /** herdr's live agent name ('' when none, or not read yet — see `named`). */
  name: string
  /**
   * Whether `name` was read from herdr since this pane's agent was detected.
   * herdr's pushed events carry panes, and a pane object has no name: only an
   * agent object does (the snapshot's `agents`, `agent.list`). So an agent
   * that starts after the snapshot is nameless here until the list is read.
   */
  named: boolean
  status: HerdrAgentStatus
  /** The terminal's own title, escape-stripped. */
  terminalTitle: string
  focused: boolean
  /** Display metadata as herdr holds it (any source). */
  title: string
  tokens: Record<string, string>
  /** The claude session id, when an official integration reported one. */
  agentSessionId: string
  /** herdr's state-change counter, for "most recent first". */
  seq: number
}

export interface HerdrMirror {
  session: string
  workspaces: Record<string, MirrorWorkspace>
  tabs: Record<string, MirrorTab>
  panes: Record<string, MirrorPane>
  focusedPaneId: string
}

const STATUSES = new Set<HerdrAgentStatus>(['idle', 'working', 'blocked', 'done', 'unknown'])
const statusOf = (v: unknown): HerdrAgentStatus => (STATUSES.has(v as HerdrAgentStatus) ? (v as HerdrAgentStatus) : 'unknown')
const str = (v: unknown) => (typeof v === 'string' ? v : '')
function tokensOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val
  return out
}

export function emptyMirror(session: string): HerdrMirror {
  return { session, workspaces: {}, tabs: {}, panes: {}, focusedPaneId: '' }
}

function workspaceFrom(w: any, prev?: MirrorWorkspace): MirrorWorkspace {
  return {
    workspaceId: str(w.workspace_id),
    label: w.label !== undefined ? str(w.label) : prev?.label ?? '',
    focused: w.focused !== undefined ? !!w.focused : prev?.focused ?? false,
    number: Number(w.number ?? prev?.number ?? 0),
    tokens: w.tokens !== undefined ? tokensOf(w.tokens) : prev?.tokens ?? {},
  }
}

function tabFrom(t: any, prev?: MirrorTab): MirrorTab {
  return {
    tabId: str(t.tab_id),
    workspaceId: str(t.workspace_id) || prev?.workspaceId || '',
    label: t.label !== undefined ? str(t.label) : prev?.label ?? '',
    focused: t.focused !== undefined ? !!t.focused : prev?.focused ?? false,
  }
}

/** A pane record from herdr's pane (or agent) object, keeping what the object leaves out. */
function paneFrom(p: any, prev?: MirrorPane): MirrorPane {
  const session = p.agent_session && typeof p.agent_session === 'object' && p.agent_session.kind !== 'path' ? str(p.agent_session.value) : ''
  return {
    paneId: str(p.pane_id),
    workspaceId: str(p.workspace_id) || prev?.workspaceId || '',
    tabId: str(p.tab_id) || prev?.tabId || '',
    cwd: str(p.cwd) || prev?.cwd || '',
    agent: p.agent !== undefined ? str(p.agent) : prev?.agent ?? '',
    name: p.name !== undefined ? str(p.name) : prev?.name ?? '',
    named: p.name !== undefined ? true : prev?.named ?? false,
    status: p.agent_status !== undefined ? statusOf(p.agent_status) : prev?.status ?? 'unknown',
    terminalTitle: p.terminal_title_stripped !== undefined ? str(p.terminal_title_stripped) : prev?.terminalTitle ?? '',
    focused: p.focused !== undefined ? !!p.focused : prev?.focused ?? false,
    title: p.title !== undefined ? str(p.title) : prev?.title ?? '',
    tokens: p.tokens !== undefined ? tokensOf(p.tokens) : prev?.tokens ?? {},
    agentSessionId: session || prev?.agentSessionId || '',
    seq: Number(p.state_change_seq ?? prev?.seq ?? 0),
  }
}

/** A mirror from `session.snapshot`'s result (or its `.snapshot`). */
export function mirrorFromSnapshot(session: string, result: any): HerdrMirror {
  const snap = result?.snapshot ?? result ?? {}
  const m = emptyMirror(session)
  for (const w of snap.workspaces ?? []) m.workspaces[str(w.workspace_id)] = workspaceFrom(w)
  for (const t of snap.tabs ?? []) m.tabs[str(t.tab_id)] = tabFrom(t)
  for (const p of snap.panes ?? []) m.panes[str(p.pane_id)] = paneFrom(p)
  // The agents list carries the agent name, kind and status the panes list may not.
  for (const a of snap.agents ?? []) {
    const id = str(a.pane_id)
    m.panes[id] = paneFrom(a, m.panes[id])
  }
  m.focusedPaneId = str(snap.focused_pane_id)
  return m
}

function dropWorkspace(m: HerdrMirror, workspaceId: string) {
  delete m.workspaces[workspaceId]
  for (const [id, t] of Object.entries(m.tabs)) if (t.workspaceId === workspaceId) delete m.tabs[id]
  for (const [id, p] of Object.entries(m.panes)) if (p.workspaceId === workspaceId) delete m.panes[id]
}

/**
 * Apply one pushed event. Returns whether anything changed — an unknown event,
 * or one about something the mirror never saw, changes nothing. Mutates `m`.
 */
export function applyHerdrEvent(m: HerdrMirror, event: string, data: any): boolean {
  const name = String(event || data?.type || '').replace(/\./g, '_')
  switch (name) {
    case 'workspace_created':
    case 'workspace_updated':
    case 'workspace_metadata_updated': {
      const w = data?.workspace
      if (!w?.workspace_id) return false
      m.workspaces[w.workspace_id] = workspaceFrom(w, m.workspaces[w.workspace_id])
      return true
    }
    case 'workspace_renamed': {
      const w = m.workspaces[str(data?.workspace_id)]
      if (!w) return false
      w.label = str(data.label)
      return true
    }
    case 'workspace_closed': {
      const id = str(data?.workspace_id) || str(data?.workspace?.workspace_id)
      if (!m.workspaces[id]) return false
      dropWorkspace(m, id)
      return true
    }
    case 'workspace_focused': {
      const id = str(data?.workspace_id) || str(data?.workspace?.workspace_id)
      for (const w of Object.values(m.workspaces)) w.focused = w.workspaceId === id
      return !!id
    }
    case 'tab_created':
    case 'tab_updated': {
      const t = data?.tab
      if (!t?.tab_id) return false
      m.tabs[t.tab_id] = tabFrom(t, m.tabs[t.tab_id])
      return true
    }
    case 'tab_renamed': {
      const t = m.tabs[str(data?.tab_id)]
      if (!t) return false
      t.label = str(data.label)
      return true
    }
    case 'tab_closed': {
      const id = str(data?.tab_id) || str(data?.tab?.tab_id)
      if (!m.tabs[id]) return false
      delete m.tabs[id]
      for (const [pid, p] of Object.entries(m.panes)) if (p.tabId === id) delete m.panes[pid]
      return true
    }
    case 'tab_moved': {
      const t = data?.tab
      if (!t?.tab_id) return false
      m.tabs[t.tab_id] = tabFrom(t, m.tabs[t.tab_id])
      for (const p of Object.values(m.panes)) if (p.tabId === t.tab_id && t.workspace_id) p.workspaceId = t.workspace_id
      return true
    }
    case 'pane_created':
    case 'pane_updated': {
      const p = data?.pane
      if (!p?.pane_id) return false
      m.panes[p.pane_id] = paneFrom(p, m.panes[p.pane_id])
      return true
    }
    case 'pane_moved': {
      // A pane moved into another workspace gets a new id; carry what we knew.
      const r = data?.move_result ?? data
      const p = r?.pane
      const prevId = str(r?.previous_pane_id)
      if (!p?.pane_id) return false
      const prev = m.panes[prevId] ?? m.panes[p.pane_id]
      if (prevId && prevId !== p.pane_id) delete m.panes[prevId]
      m.panes[p.pane_id] = paneFrom(p, prev)
      return true
    }
    case 'pane_closed': {
      const id = str(data?.pane_id)
      const pane = m.panes[id]
      if (!pane) return false
      delete m.panes[id]
      // herdr closes a tab with its last pane, and sends no tab close for it:
      // an emptied tab left here is a tab that no longer exists.
      const tabId = pane.tabId
      if (tabId && m.tabs[tabId] && !Object.values(m.panes).some((p) => p.tabId === tabId)) delete m.tabs[tabId]
      return true
    }
    case 'pane_exited': {
      const p = m.panes[str(data?.pane_id)]
      if (!p) return false
      p.agent = ''
      p.name = ''
      p.named = false
      p.status = 'unknown'
      return true
    }
    case 'pane_agent_detected': {
      const p = m.panes[str(data?.pane_id)]
      if (!p) return false
      p.agent = str(data.agent)
      // Whoever runs here now, the name we held was the last agent's.
      p.name = ''
      p.named = false
      return true
    }
    case 'pane_agent_status_changed': {
      const p = m.panes[str(data?.pane_id)]
      if (!p) return false
      p.status = statusOf(data.agent_status)
      if (data.agent !== undefined) p.agent = str(data.agent)
      p.seq += 1
      return true
    }
    case 'pane_focused': {
      const id = str(data?.pane_id) || str(data?.pane?.pane_id)
      if (!id) return false
      m.focusedPaneId = id
      for (const p of Object.values(m.panes)) p.focused = p.paneId === id
      return true
    }
    default:
      return false
  }
}

/** Every event type the bridge subscribes to session-wide (status changes are per pane — see agentStatusSubscriptions). */
export const MIRROR_SUBSCRIPTIONS = [
  'workspace.created', 'workspace.updated', 'workspace.metadata_updated', 'workspace.renamed', 'workspace.closed', 'workspace.focused',
  'tab.created', 'tab.closed', 'tab.renamed', 'tab.moved',
  'pane.created', 'pane.updated', 'pane.closed', 'pane.exited', 'pane.moved', 'pane.focused', 'pane.agent_detected',
] as const

/**
 * herdr only pushes agent status changes per pane (`pane_id` is required), so
 * the bridge subscribes again whenever the set of agent panes changes. The
 * key is that set — equal keys, no resubscribe.
 */
export function agentPaneKey(m: HerdrMirror): string {
  return Object.values(m.panes).filter((p) => p.agent).map((p) => p.paneId).sort().join(',')
}

export function agentStatusSubscriptions(m: HerdrMirror): Array<{ type: string; pane_id: string }> {
  return Object.values(m.panes).filter((p) => p.agent).map((p) => ({ type: 'pane.agent_status_changed', pane_id: p.paneId }))
}

/**
 * Fold `agent.list`'s answer into the mirror: the one way it learns the name
 * of an agent started after the snapshot. Only panes the mirror holds are
 * touched — the list was read a moment ago, and a pane closed since must not
 * come back. Returns whether anything changed. Mutates `m`.
 */
export function applyAgentList(m: HerdrMirror, agents: unknown): boolean {
  let changed = false
  for (const a of Array.isArray(agents) ? agents : []) {
    const prev = m.panes[str(a?.pane_id)]
    if (!prev) continue
    const next = paneFrom(a, prev)
    if (JSON.stringify(next) === JSON.stringify(prev)) continue
    m.panes[prev.paneId] = next
    changed = true
  }
  return changed
}

/**
 * Whether the mirror can answer for the agents by name: every agent pane's
 * name has been read from herdr. While one hasn't, a reader that looks an
 * agent up by name would take a live session for a gone one.
 */
export function mirrorKnowsAgents(m: HerdrMirror): boolean {
  return Object.values(m.panes).every((p) => !p.agent || p.named)
}

/**
 * The mirror's agents, as `herdr agent list` gives them (name, status, title)
 * — for readers that used to poll the CLI. The names are only all there while
 * mirrorKnowsAgents(m).
 */
export function mirrorAgents(m: HerdrMirror): Array<{ name: string; agent_status: HerdrAgentStatus; terminal_title_stripped: string; pane_id: string; agent: string }> {
  return Object.values(m.panes)
    .filter((p) => p.agent)
    .map((p) => ({ name: p.name, agent_status: p.status, terminal_title_stripped: p.terminalTitle, pane_id: p.paneId, agent: p.agent }))
}

// ── The boards' herdr shape, read off the mirror ─────────────────────────────

const STATUS_RANK: Record<HerdrAgentStatus, number> = { blocked: 4, working: 3, done: 2, idle: 1, unknown: 0 }
function rollUp(panes: MirrorPane[]): HerdrAgentStatus | null {
  const agents = panes.filter((p) => p.agent)
  if (!agents.length) return null
  return agents.reduce<HerdrAgentStatus>((best, p) => (STATUS_RANK[p.status] > STATUS_RANK[best] ? p.status : best), 'unknown')
}

/** GET /api/herdr's `workspaces`, as herdrState() gives them, from the mirror. */
export function mirrorWorkspaces(m: HerdrMirror) {
  const panes = Object.values(m.panes)
  return Object.values(m.workspaces)
    .sort((a, b) => a.number - b.number)
    .map((w) => {
      const own = panes.filter((p) => p.workspaceId === w.workspaceId)
      return {
        workspaceId: w.workspaceId,
        label: w.label,
        focused: w.focused,
        agentStatus: rollUp(own),
        tabs: Object.values(m.tabs)
          .filter((t) => t.workspaceId === w.workspaceId)
          .map((t) => {
            const inTab = own.filter((p) => p.tabId === t.tabId)
            return { tabId: t.tabId, label: t.label, paneCount: inTab.length, agentStatus: rollUp(inTab), focused: t.focused }
          }),
      }
    })
}
