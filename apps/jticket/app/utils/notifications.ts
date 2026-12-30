// System notifications: what is worth telling the human about, worked out from
// two consecutive saves of the store (like the run journal) and from herdr's
// list of agents.
//
// Nothing in the engine calls this. The store's save path snapshots what it is
// about to write (noticeSnapshot), diffs it against the snapshot before
// (storeEvents), and the server batches the events for a moment and turns
// them into notices (noticesFor) — so four tickets dispatched in a row are one
// notification, not four. A herdr agent that sits `blocked` — claude asking a
// question, or for a permission — is the other source (agentWaits).
//
// Pure: states in, notices out. Delivery is server/utils/notify.ts.
// See tests/notifications.test.ts.
import { isDecisionsTicket, YOU_STOPPED } from './contractPage'
import { hitlStandstill, humanWait, pauseClearsItself, pauseNeedsYou, type AutoLoop } from './autoLoop'
import { holdTickets, type HoldTicket } from './hitlHold'
import { waitsOnHuman } from './prompts'
import type { ContractSummary } from './contractPage'
import type { ProjectMode, TicketStatus } from './tracker'

// ── Settings ────────────────────────────────────────────────────────────────

export type NoticeCategory = 'started' | 'finished' | 'waiting' | 'claude' | 'run'

export const NOTICE_CATEGORIES: ReadonlyArray<{ key: NoticeCategory; label: string; hint: string }> = [
  { key: 'waiting', label: 'Waiting on you', hint: 'A run waits on a HITL ticket or a gate, or pauses on something only you can clear.' },
  { key: 'claude', label: 'Claude asks a question', hint: 'A session in herdr stops to ask you something, or for a permission. A click takes you to its pane.' },
  { key: 'started', label: 'Ticket started', hint: 'A ticket is picked up — dispatched, claimed, or moved to in progress.' },
  { key: 'finished', label: 'Ticket finished', hint: 'A ticket is marked done.' },
  { key: 'run', label: 'Run ended', hint: 'A jButton run or run plan ends, with how its push went.' },
]

export interface NotificationSettings {
  enabled: boolean
  /** A sound on the notices that wait on the human; the rest are always silent. */
  sound: boolean
  kinds: Record<NoticeCategory, boolean>
  /** The mark the notifier app wears (app/utils/logos.ts) — '' = the default one. */
  logo: string
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  sound: true,
  kinds: { started: true, finished: true, waiting: true, claude: true, run: true },
  logo: '',
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** Settings as stored or sent, with everything missing or mistyped at its default. */
export function cleanNotificationSettings(raw: unknown, base: NotificationSettings = DEFAULT_NOTIFICATION_SETTINGS): NotificationSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const kinds = (r.kinds && typeof r.kinds === 'object' ? r.kinds : {}) as Record<string, unknown>
  return {
    enabled: bool(r.enabled, base.enabled),
    sound: bool(r.sound, base.sound),
    kinds: Object.fromEntries(NOTICE_CATEGORIES.map((c) => [c.key, bool(kinds[c.key], base.kinds[c.key])])) as Record<NoticeCategory, boolean>,
    logo: typeof r.logo === 'string' ? r.logo.trim().slice(0, 60) : base.logo,
  }
}

// ── The store, as far as notifications care ─────────────────────────────────

export interface SnapProject {
  id: string
  key: string
  title: string
  /** Auto mode is on. */
  on: boolean
  phase: string
  pause: { reason: string; detail: string } | null
  /** The open HITL tickets the phase in progress waits on (humanWait). */
  wait: string[]
  /**
   * The waited tickets the engine will tell as one standstill (hitl-waiting) a
   * tick later — not ticket by ticket. Only those hitlStandstill covers: never a
   * queue run's, a fix phase's, or a ticket paused by hand, which are still told
   * one by one (standstillWait).
   */
  waitAsStandstill: string[]
  /** The HITL tickets the run stands still on — nothing else of it can move (auto.hitlWait). */
  stuck: string[]
  /** Why the last run ended ('' = none has). */
  ended: string
  shipped: { ok: boolean; url: string; created: boolean; why: string; refused?: boolean } | null
  /** A contract's decisions: when they were ready to be made (contractPage.ts), how many, and what keeps an agent from preparing them. */
  contract: { preparedAt: string; total: number; problem: string }
}

export interface SnapTicket {
  id: string
  key: string
  title: string
  projectId: string | null
  started: boolean
  finished: boolean
}

export interface NoticeSnapshot {
  projects: SnapProject[]
  tickets: SnapTicket[]
}

export interface SnapshotProjectInput {
  id: string
  key: string
  title: string
  mode?: ProjectMode
  auto?: AutoLoop | null
  /** Null for a project that is not shared. Never optional: without it a peer's ticket reads as the run's own work, and a wait goes untold. */
  share: { side: string } | null
  contract?: ContractSummary | null
}

export interface SnapshotTicketInput {
  id: string
  key: string
  title: string
  projectId: string | null
  status: TicketStatus
  labels?: readonly string[]
  blockedBy?: readonly string[]
  assignee?: string
  owner?: string
  transfer?: string
  pickedUpAt?: string | null
}

const isDone = (status: string) => status === 'done' || status === 'merged'

/** A project's tickets as the hold rule reads them (holdTickets), but for `hitl`: by waitsOnHuman (humanWait). `held` is the rule's own, by heldFromAgents (hitlStandstill). */
interface WorldTicket extends HoldTicket {
  held: boolean
}

/**
 * Of a phase's waited tickets (humanWait), the ones the engine
 * will record as its standstill (hitlStandstill → auto.hitlWait) — told then,
 * as one hitl-waiting notice. Asked of hitlStandstill itself, over the
 * engine's own idea of who holds a ticket (heldFromAgents), so the two can't
 * drift: a queue run, a fix phase, a paused run and a ticket paused by hand
 * are never in it, and their waits are told ticket by ticket. So is a wait
 * beside a ticket that can still start: the frontier is read as the engine
 * reads it (ticketIsFrontier, server/utils/store.ts — but for a ticket plan's
 * drafts, which no run holds).
 */
function standstillWait(auto: AutoLoop, waited: readonly string[], world: readonly WorldTicket[]): string[] {
  const engineWorld = world.map((t) => ({ ...t, hitl: t.held, frontier: t.frontier !== false && t.status === 'todo' && !t.claimed && !t.blockers.length }))
  const still = new Set([...hitlStandstill(auto, engineWorld), ...(auto.hitlWait?.tickets ?? [])])
  return waited.filter((k) => still.has(k))
}

/** What the store holds right now, cut down to what a notification could be about. Holds no reference into the store. */
export function noticeSnapshot(projects: readonly SnapshotProjectInput[], tickets: readonly SnapshotTicketInput[]): NoticeSnapshot {
  // Who a ticket waits on depends on its project's mode (waitsOnHuman), so each project reads its own world.
  const worldOf = (p: SnapshotProjectInput): WorldTicket[] => {
    const mine = tickets.filter((t) => t.projectId === p.id)
    return holdTickets(p.mode, mine, tickets, p.share).map((t, i) => ({ ...t, hitl: waitsOnHuman(p.mode, mine[i]!), held: t.hitl }))
  }
  const byContract = new Set(tickets.filter((t) => isDecisionsTicket(t)).map((t) => t.key))
  return {
    projects: projects.map((p) => {
      const auto = p.auto ?? null
      const on = !!auto?.enabled
      const world = on ? worldOf(p) : []
      const wait = on ? humanWait(auto, world) : null
      return {
        id: p.id,
        key: p.key,
        title: p.title,
        on,
        phase: auto?.phase ?? 'idle',
        // A run waiting its turn for a slot starts by itself: nothing to tell until it can't.
        pause: on && pauseNeedsYou(auto!) ? { reason: auto!.paused!.reason, detail: auto!.paused!.detail } : null,
        // A contract's decisions have a notice of their own, once they are ready.
        wait: (wait?.tickets ?? []).filter((k) => !byContract.has(k)),
        waitAsStandstill: on && wait ? standstillWait(auto!, wait.tickets, world).filter((k) => !byContract.has(k)) : [],
        stuck: on ? (auto!.hitlWait?.tickets ?? []).filter((k) => !byContract.has(k)) : [],
        ended: auto?.ended?.reason ?? '',
        shipped: auto?.shipped ? { ok: auto.shipped.ok, url: auto.shipped.url, created: auto.shipped.created, why: auto.shipped.why, refused: auto.shipped.refused } : null,
        contract: { preparedAt: p.contract?.preparedAt ?? '', total: p.contract?.total ?? 0, problem: p.contract?.problem ?? '' },
      }
    }),
    tickets: tickets.map((t) => ({
      id: t.id,
      key: t.key,
      title: t.title,
      projectId: t.projectId,
      started: !!t.pickedUpAt || t.status === 'in_progress' || isDone(t.status),
      finished: isDone(t.status),
    })),
  }
}

// ── Events: what changed between two snapshots ──────────────────────────────

export type NoticeEventKind = 'ticket-started' | 'ticket-finished' | 'ticket-waiting' | 'hitl-waiting' | 'gate' | 'paused' | 'run-ended' | 'contract-ready' | 'contract-problem'

export interface NoticeEvent {
  kind: NoticeEventKind
  /** '' for a ticket in no project. */
  projectKey: string
  projectTitle: string
  /** '' when the event is about the run. */
  ticketKey: string
  ticketTitle: string
  /** The pause's reason, or why the run ended. */
  reason: string
  /** hitl-waiting: the tickets the run stands still on. */
  tickets?: string[]
  detail: string
}

const RUN_END: Record<string, string> = {
  complete: 'Out of work — the run is complete.',
  'plan-finished': 'The run plan finished.',
  stopped: 'Stopped where you asked it to.',
}

function runEndDetail(p: SnapProject): string {
  const s = p.shipped
  const push = !s ? '' : s.ok ? (s.url ? `Roll-up PR ${s.created ? 'opened' : 'updated'}.` : 'Branch pushed.') : s.refused ? `Not pushed: ${s.why}` : `The push failed: ${s.why}`
  return [RUN_END[p.ended] ?? 'The run ended.', push].filter(Boolean).join(' ')
}

/**
 * What happened between two snapshots of the store. Only what changed under a
 * record both snapshots hold counts: a ticket that arrives already started
 * (an import, a pull from a peer) started somewhere else.
 */
export function storeEvents(before: NoticeSnapshot, after: NoticeSnapshot): NoticeEvent[] {
  const out: NoticeEvent[] = []
  const projectById = new Map(after.projects.map((p) => [p.id, p]))
  const ticketByKey = new Map(after.tickets.map((t) => [t.key, t]))
  const of = (p: SnapProject | undefined) => ({ projectKey: p?.key ?? '', projectTitle: p?.title ?? '' })

  const ticketsBefore = new Map(before.tickets.map((t) => [t.id, t]))
  for (const t of after.tickets) {
    const was = ticketsBefore.get(t.id)
    if (!was) continue
    const kind: NoticeEventKind | null = !was.finished && t.finished ? 'ticket-finished' : !was.started && t.started ? 'ticket-started' : null
    if (kind) out.push({ kind, ...of(projectById.get(t.projectId ?? '')), ticketKey: t.key, ticketTitle: t.title, reason: '', detail: '' })
  }

  const projectsBefore = new Map(before.projects.map((p) => [p.id, p]))
  for (const p of after.projects) {
    const was = projectsBefore.get(p.id)
    const run = (kind: NoticeEventKind, reason: string, detail: string) => out.push({ kind, ...of(p), ticketKey: '', ticketTitle: '', reason, detail })

    // Told whether or not a run is on: a graph's run has its contract decided before the build's own run starts.
    if (was && p.contract.total && p.contract.preparedAt !== was.contract.preparedAt && p.contract.preparedAt) {
      run('contract-ready', '', `${p.contract.total} decision${p.contract.total === 1 ? '' : 's'} to make, each with an example. You can stop and come back.`)
    }
    if (was && p.contract.problem && !was.contract.problem && p.contract.problem !== YOU_STOPPED) run('contract-problem', '', p.contract.problem)

    if (was?.on && !p.on) {
      // Turned off by hand: the human was there, and nothing is pushed.
      if (p.ended !== 'turned-off') run('run-ended', p.ended, runEndDetail(p))
      continue
    }
    if (!p.on) continue

    // What was waited on and told. One kept back for a standstill the engine never recorded — it took a
    // ticket in instead, say — was not, and is told as soon as the run is seen to move.
    const waited = new Set(was?.on ? was.wait.filter((k) => !was.waitAsStandstill.includes(k) || was.stuck.includes(k)) : [])
    // A wait the engine records as its standstill a tick later (auto.hitlWait) is told once, as
    // hitl-waiting — not first ticket by ticket, then again. Every other wait is told ticket by ticket.
    const asStandstill = new Set(p.waitAsStandstill)
    for (const key of p.wait) {
      if (!waited.has(key) && !asStandstill.has(key)) out.push({ kind: 'ticket-waiting', ...of(p), ticketKey: key, ticketTitle: ticketByKey.get(key)?.title ?? '', reason: '', detail: '' })
    }
    // Standing still on the human — told when it starts, and again when a ticket joins it.
    const stuckBefore = new Set(was?.on ? (was.stuck ?? []) : [])
    if (p.stuck.some((k) => !stuckBefore.has(k))) {
      out.push({ kind: 'hitl-waiting', ...of(p), ticketKey: '', ticketTitle: '', reason: '', detail: '', tickets: [...p.stuck] })
    }
    if (p.phase === 'gate' && !(was?.on && was.phase === 'gate')) run('gate', '', 'The run plan is at a gate — press Continue when you are ready.')
    const wasPaused = was?.on ? was.pause : null
    // A waiting-human pause rewrites its detail as tickets close; it is one wait, told once.
    // So does a wait for the slot (TICK-1308), whose detail follows its connect session.
    // …but once every HITL ticket it stood still on is finished and it still waits on the human, it asks for something else (an Unpause): told.
    const asksElse = p.pause?.reason === 'waiting-human' && stuckBefore.size > 0 && !p.stuck.length
    if (p.pause && (asksElse || wasPaused?.reason !== p.pause.reason || (!pauseClearsItself(p.pause.reason) && wasPaused?.detail !== p.pause.detail))) {
      run('paused', p.pause.reason, p.pause.detail)
    }
  }
  return out
}

// ── Notices: events, grouped into what is shown ─────────────────────────────

export type NoticeClick =
  /** Show this jTicket path in the browser — in the jTicket tab already open, when there is one. */
  | { path: string }
  /** Go to this agent's pane in herdr. */
  | { focusAgent: string }

export interface Notice {
  category: NoticeCategory
  title: string
  subtitle: string
  body: string
  /** Notifications of one group stack together in Notification Center. */
  group: string
  /** It waits on the human — gets the sound. */
  attention: boolean
  click: NoticeClick | null
}

const LIST_MAX = 6

function keyList(keys: string[]): string {
  const shown = keys.slice(0, LIST_MAX).join(', ')
  return keys.length > LIST_MAX ? `${shown} +${keys.length - LIST_MAX} more` : shown
}

const TICKET_NOTICE: Record<'ticket-started' | 'ticket-finished' | 'ticket-waiting', { category: NoticeCategory; one: string; many: string; attention: boolean }> = {
  'ticket-waiting': { category: 'waiting', one: 'needs you', many: 'tickets need you', attention: true },
  'ticket-started': { category: 'started', one: 'started', many: 'tickets started', attention: false },
  'ticket-finished': { category: 'finished', one: 'finished', many: 'tickets finished', attention: false },
}

/**
 * The notices for a batch of events: a project's tickets of one kind share a
 * notice, and a ticket that started and finished inside the batch only finished.
 */
export function noticesFor(events: readonly NoticeEvent[]): Notice[] {
  const out: Notice[] = []
  const projects = [...new Set(events.map((e) => e.projectKey))]
  for (const projectKey of projects) {
    const mine = events.filter((e) => e.projectKey === projectKey)
    const projectTitle = mine[0]!.projectTitle
    const subtitle = projectKey ? `${projectKey} · ${projectTitle}` : 'No project'
    const projectPath = projectKey ? `/projects/${projectKey}` : '/running'
    const group = projectKey || 'jticket'
    const finished = new Set(mine.filter((e) => e.kind === 'ticket-finished').map((e) => e.ticketKey))
    // A run standing still on the human is one notice — its tickets aren't told again one by one.
    const stuck = mine.find((e) => e.kind === 'hitl-waiting')
    const stuckKeys = new Set(stuck?.tickets ?? [])
    if (stuck) {
      const keys = stuck.tickets ?? []
      const one = keys.length === 1 ? keys[0]! : null
      out.push({
        category: 'waiting',
        title: `${projectKey} is waiting only on you`,
        subtitle,
        body: `Nothing else in the run can start — it waits on you for ${one ?? keyList(keys)} (HITL).`,
        group,
        attention: true,
        click: { path: one ? `/tickets/${one}` : projectPath },
      })
    }

    for (const kind of ['ticket-waiting', 'ticket-started', 'ticket-finished'] as const) {
      const seen = new Set<string>()
      const tickets = mine.filter((e) => {
        if (e.kind !== kind || seen.has(e.ticketKey) || (kind !== 'ticket-finished' && finished.has(e.ticketKey)) || (kind === 'ticket-waiting' && stuckKeys.has(e.ticketKey))) return false
        seen.add(e.ticketKey)
        return true
      })
      if (!tickets.length) continue
      const spec = TICKET_NOTICE[kind]
      const one = tickets.length === 1 ? tickets[0]! : null
      out.push({
        category: spec.category,
        title: one ? `${one.ticketKey} ${spec.one}` : `${tickets.length} ${spec.many}`,
        subtitle,
        body: one ? one.ticketTitle : keyList(tickets.map((t) => t.ticketKey)),
        group,
        attention: spec.attention,
        click: { path: one ? `/tickets/${one.ticketKey}` : projectPath },
      })
    }

    const waitingOnTickets = mine.some((e) => e.kind === 'ticket-waiting' || e.kind === 'hitl-waiting')
    for (const e of mine) {
      if (e.kind === 'gate') {
        out.push({ category: 'waiting', title: `${projectKey} is at a gate`, subtitle: projectTitle, body: e.detail, group, attention: true, click: { path: projectPath } })
      } else if (e.kind === 'paused') {
        const human = e.reason === 'waiting-human'
        // The tickets it waits on were just named.
        if (human && waitingOnTickets) continue
        const title = human ? `${projectKey} is waiting on you` : e.reason === 'waiting-slot' ? `${projectKey} is waiting for its slot` : `${projectKey} paused`
        out.push({ category: 'waiting', title, subtitle: projectTitle, body: e.detail, group, attention: true, click: { path: projectPath } })
      } else if (e.kind === 'contract-ready' || e.kind === 'contract-problem') {
        const ready = e.kind === 'contract-ready'
        out.push({ category: 'waiting', title: ready ? `${projectKey}'s contract is ready for you` : `${projectKey}'s contract needs you`, subtitle: projectTitle, body: e.detail, group, attention: true, click: { path: `${projectPath}?tab=contract` } })
      } else if (e.kind === 'run-ended') {
        out.push({ category: 'run', title: `${projectKey} run ended`, subtitle: projectTitle, body: e.detail, group, attention: false, click: { path: projectPath } })
      }
    }
  }
  return out
}

// ── Claude waiting on an answer ─────────────────────────────────────────────

/** One herdr agent, as `herdr agent list` reports it. */
export interface AgentSeen {
  name: string
  /** idle | working | blocked | done */
  status: string
  /** The pane's terminal title — claude's own name for what it is doing. */
  title: string
}

/** Per agent: how many polls in a row it has been blocked, and whether that spell was told. */
export type AgentWatch = Record<string, { polls: number; notified: boolean }>

/**
 * Polls in a row an agent must be blocked before it counts as waiting on the
 * human: herdr reports `blocked` for a moment while claude starts up or
 * repaints, and jTicket answers the trust dialog itself.
 */
export const AGENT_WAIT_POLLS = 3

/**
 * One poll of herdr's agents: who has now been blocked long enough to tell
 * the human, once per spell. `watch` is null on the first poll after a start —
 * whoever is blocked then was blocked before, and is not news.
 */
export function agentWaits(watch: AgentWatch | null, agents: readonly AgentSeen[]): { watch: AgentWatch; waiting: AgentSeen[] } {
  const next: AgentWatch = {}
  const waiting: AgentSeen[] = []
  for (const a of agents) {
    if (a.status !== 'blocked') continue
    if (!watch) {
      next[a.name] = { polls: AGENT_WAIT_POLLS, notified: true }
      continue
    }
    const was = watch[a.name]
    const polls = (was?.polls ?? 0) + 1
    const tell = polls >= AGENT_WAIT_POLLS && !was?.notified
    if (tell) waiting.push(a)
    next[a.name] = { polls, notified: !!was?.notified || tell }
  }
  return { watch: next, waiting }
}

export function agentNotice(a: AgentSeen): Notice {
  return {
    category: 'claude',
    title: 'Claude is waiting on you',
    subtitle: a.title || a.name,
    body: `It stopped to ask in herdr pane ${a.name}.`,
    group: 'claude',
    attention: true,
    click: { focusAgent: a.name },
  }
}

/** The notice the settings page's Send test button sends. */
export const TEST_NOTICE: Notice = {
  category: 'waiting',
  title: 'jTicket notifications work',
  subtitle: 'Test',
  body: 'A click on this one shows Running.',
  group: 'jticket',
  attention: true,
  click: { path: '/running' },
}
