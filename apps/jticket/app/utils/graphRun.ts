// A graph's run — its builds started one after another without the operator
// at every step (PROJ-126). One press on the graph's page; from there:
//
//  - Each build starts when the build before it has SHIPPED: its own run ended
//    with its whole-branch final review, its push and its stacked roll-up PR.
//    Starting a build is what the operator did by hand before: move on into
//    it, take the upstream's work into its branch (Sync from upstream — a
//    local merge), give it its slot, have its run plan written, start it.
//  - Nothing merges to the default branch, and every build still has its own
//    PR: the run only removes the waits between builds.
//  - Questions come before the start (graphQuestions.ts): while a build it will
//    still start has an open HITL ticket the operator may be asked about, one
//    session asks first and no build is touched until it reports. From then on
//    the run asks nothing.
//  - It builds on without waiting for a check: a cut made for `verify` or
//    `risk`, and a `release:check` ticket, hold the RELEASE of the build they
//    are on — its pull request stays a draft that says why (contracts.ts) —
//    until the operator presses Checked, or closes the ticket.
//  - It waits for one thing planned: a contract build's `contract:approval`
//    ticket. The builds after it start by themselves once the operator closes it.
//  - It stops only where something is wrong: an upstream whose run ended
//    without a push (a tip that isn't green among them); an AFK ticket a build
//    before left open; a HITL
//    ticket it left open that holds AFK work of a later build — the rule a
//    build's own run goes by (hitlHoldsRun, hitlHold.ts), asked here over the
//    builds still to come. Any other HITL ticket left open is told, once, a
//    review's advisory notes aside, and the run carries on (openTicketStops). Continue passes a stop; a build
//    whose own run is paused or waiting on a HITL ticket is that build's to
//    answer, on its own page.
//  - The slot is the graph's, not each build's: one, picked in the Run graph
//    modal and kept until the run ends, and others only while that many builds
//    have work side by side (graphSlots.ts). At most GRAPH_BUILDS_MAX builds of
//    a graph run at once; the next one, and one with no slot to go into, waits
//    its turn and starts by itself.
//  - A build several builds lead into is a CONVERGENCE. It starts once all of
//    them have shipped: its branch is cut from what they share (stackBase), and
//    the run merges each one's pull request into it on GitHub, in order; a
//    conflict goes to one merge session. Only one whose upstreams share no build
//    is never started.
//  - A fix lands where it was reviewed. When a build ships again after the
//    builds below it took its work in, the run merges it down: each build
//    below, in order, takes its upstreams in (the same local merge), has the
//    codebase's full gate run on the merged tip, and is pushed once green.
//
// The run keeps no copy of what a build's own run knows: every tick it reads
// each build's state off its project (graphRunNodes) and acts on what it
// finds, so a jTicket restart, or a build started or fixed by hand, is just
// the next reading. What it stores — on the graph, `graph.run` — is what only
// it knows: the stops the operator passed, what it did for each build, and
// what it is held on.
//
// Pure: no Nuxt, no I/O — tests/graphRun.test.ts. The server half (the facts,
// the steps, the tick) is server/utils/graphRun.ts.
import { coerceGraphRunSlots, graphBuildsMax, type GraphRunSlots, type SecondSlot } from './graphSlots'
import { coerceGraphRunQuestions, mayAsk, questionsOpen, questionsText, type GraphQuestion, type GraphRunQuestions } from './graphQuestions'
import { CONTRACT_LABEL, DECISIONS_LABEL } from './contractMarks'
import { alsoTakes, graphLayers, lanesInto, noSharedBase, stackBase, upstreamIds, downstreamIds, type Graph, type GraphNode } from './graphs'
import { afkBehind, hitlHoldsRun, type HoldTicket } from './hitlHold'

// ── The stored shape (graph.run) ────────────────────────────────────────────

/** How each build's run is planned: a `/jrunplan` session writes its run plan, unattended — or the jButton's plain loop. */
export type GraphRunPlanner = 'runplan' | 'loop'

/** What a run can be held on — cleared by Retry. */
export type GraphRunHoldReason =
  /** The build has no tickets: nothing to run. */
  | 'no-tickets'
  /** No integration branch, and it couldn't be cut. */
  | 'branch'
  /** Taking the upstream in conflicted, or the branch's worktree is dirty. */
  | 'sync'
  /** The run's slot can't be used and no other can: the operator picks one. */
  | 'no-slot'
  /** The run-plan session ended without a plan that runs. */
  | 'plan'
  /** The build's run was refused when started. */
  | 'start'
  /** Moving on into the node failed. */
  | 'enter'
  /** A lane's pull request couldn't be merged into the convergence. */
  | 'converge'
  /** Merge-down: the merged tip's gate came back red, skipped or not at all. */
  | 'checks'
  /** Merge-down: the push failed. */
  | 'push'

export interface GraphRunHold {
  reason: GraphRunHoldReason
  detail: string
  at: string
}

/** A build below a build that shipped again: taking that work in, checking the merged tip, pushing it. */
export interface GraphRunMergeDown {
  /** The upstream build it takes in, by key. */
  from: string
  at: string
  /** owed = not merged yet; check = merged, the gate sweep still to send; checking = the sweep is out; push = green, the push still to make. */
  step: 'owed' | 'check' | 'checking' | 'push'
  /** The gate sweep's id (its dispatch time), '' until it is out. */
  sweep: string
}

/** A lane being merged into its convergence, when the first try didn't do it. */
export interface GraphRunConverging {
  /** The lane's node id. */
  lane: string
  /** The session settling a conflict on the lane's branch ('' = none was needed), and its pane. */
  agent: string
  paneId: string
  since: string
  /** When that session was first seen stopped with the conflict still there ('' = it is working). */
  stoppedSince: string
  /** Tries that failed for another reason than a conflict: GitHub hasn't worked out yet whether it can merge. */
  tries: number
}

/** What the run did for one build node. */
export interface GraphRunNode {
  /** When the run started this build's own run ('' = it hasn't). */
  startedAt: string
  /** When its branch last took its upstream in through the run ('' = never), and from which branch. */
  syncedAt: string
  syncedFrom: string
  /** The slot of the run's it was given (graph.run.slots); null = none (the codebase has none jTicket can read). */
  slot: { slotVar: string; value: string } | null
  /** The slot question was settled for this start: it has one, or the codebase has none. */
  slotChecked: boolean
  /** The `/jrunplan` session the run sent to plan it. */
  planning: { agent: string; since: string } | null
  hold: GraphRunHold | null
  /** No slot for it yet: asked for again every tick, and it starts by itself. */
  waiting: { why: string; at: string } | null
  mergeDown: GraphRunMergeDown | null
  /** When a merge-down last pushed this build ('' = never) — what the builds below it read to know it moved. */
  mergedDownAt: string
  /** A convergence: the lanes merged into its branch, by node id → when. */
  converged: Record<string, string>
  converging: GraphRunConverging | null
  /** What its pull request was last made to say of its release (rollupNotice, server/utils/releases.ts); '' = never written. */
  release: string
}

export interface GraphRunEvent {
  at: string
  /** '' = the run as a whole. */
  nodeId: string
  kind: string
  detail: string
}

export interface GraphRun {
  enabled: boolean
  startedAt: string
  planner: GraphRunPlanner
  /** The slots the run keeps; null = the codebase has none, or a run stored before it had any. */
  slots: GraphRunSlots | null
  /** What it asks before its first build; null = nothing to ask, or a run stored before runs asked. */
  questions: GraphRunQuestions | null
  /** Every ticket a run of this graph has asked about: its key → since when. Kept from run to run, so an answer is not lost to a Stop (withAnswered). */
  asked: Record<string, string>
  /** The stops the operator continued past: nodeId → when. */
  passed: Record<string, string>
  /** The builds whose `verify` or `risk` cut the operator has checked: nodeId → when. Kept from run to run. */
  checked: Record<string, string>
  nodes: Record<string, GraphRunNode>
  ended: { reason: 'complete' | 'stopped'; at: string } | null
  /** What the operator was last told each build stands still on (nodeId → its state and why), so a standstill is told once. */
  told: Record<string, string>
  /** What the run did, oldest first, capped (GRAPH_RUN_LOG_CAP). */
  log: GraphRunEvent[]
}

export const GRAPH_RUN_LOG_CAP = 200

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strings = (v: unknown): Record<string, string> => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]))

export const newGraphRunNode = (): GraphRunNode => ({
  startedAt: '',
  syncedAt: '',
  syncedFrom: '',
  slot: null,
  slotChecked: false,
  planning: null,
  hold: null,
  waiting: null,
  mergeDown: null,
  mergedDownAt: '',
  converged: {},
  converging: null,
  release: '',
})

export function coerceGraphRunNode(raw: any): GraphRunNode {
  const n = newGraphRunNode()
  if (!raw || typeof raw !== 'object') return n
  return {
    startedAt: str(raw.startedAt),
    syncedAt: str(raw.syncedAt),
    syncedFrom: str(raw.syncedFrom),
    slot: raw.slot && typeof raw.slot === 'object' && str(raw.slot.value) ? { slotVar: str(raw.slot.slotVar), value: str(raw.slot.value) } : null,
    slotChecked: raw.slotChecked === true,
    planning: raw.planning && typeof raw.planning === 'object' ? { agent: str(raw.planning.agent), since: str(raw.planning.since) } : null,
    hold: raw.hold && typeof raw.hold === 'object' && str(raw.hold.reason) ? { reason: raw.hold.reason, detail: str(raw.hold.detail), at: str(raw.hold.at) } : null,
    waiting: raw.waiting && typeof raw.waiting === 'object' ? { why: str(raw.waiting.why), at: str(raw.waiting.at) } : null,
    mergeDown:
      raw.mergeDown && typeof raw.mergeDown === 'object'
        ? { from: str(raw.mergeDown.from), at: str(raw.mergeDown.at), step: (['check', 'checking', 'push'] as const).find((x) => x === raw.mergeDown.step) ?? 'owed', sweep: str(raw.mergeDown.sweep) }
        : null,
    mergedDownAt: str(raw.mergedDownAt),
    converged: strings(raw.converged),
    converging: raw.converging && typeof raw.converging === 'object' && str(raw.converging.lane)
      ? { lane: str(raw.converging.lane), agent: str(raw.converging.agent), paneId: str(raw.converging.paneId), since: str(raw.converging.since), stoppedSince: str(raw.converging.stoppedSince), tries: Number(raw.converging.tries) || 0 }
      : null,
    release: str(raw.release),
  }
}

/** A stored run with its load-time defaults; null when there is none. */
export function coerceGraphRun(raw: any): GraphRun | null {
  if (!raw || typeof raw !== 'object') return null
  const nodes: Record<string, GraphRunNode> = {}
  if (raw.nodes && typeof raw.nodes === 'object') for (const [id, n] of Object.entries(raw.nodes)) nodes[id] = coerceGraphRunNode(n)
  const passed: Record<string, string> = {}
  if (raw.passed && typeof raw.passed === 'object') for (const [id, at] of Object.entries(raw.passed)) if (str(at)) passed[id] = str(at)
  return {
    enabled: raw.enabled === true,
    startedAt: str(raw.startedAt),
    planner: raw.planner === 'loop' ? 'loop' : 'runplan',
    slots: coerceGraphRunSlots(raw.slots),
    questions: coerceGraphRunQuestions(raw.questions),
    asked: Object.fromEntries(Object.entries(raw.asked && typeof raw.asked === 'object' ? raw.asked : {}).filter((e): e is [string, string] => typeof e[1] === 'string')),
    passed,
    checked: strings(raw.checked),
    nodes,
    ended: raw.ended && typeof raw.ended === 'object' && str(raw.ended.at) ? { reason: raw.ended.reason === 'complete' ? 'complete' : 'stopped', at: str(raw.ended.at) } : null,
    told: raw.told && typeof raw.told === 'object' ? Object.fromEntries(Object.entries(raw.told).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {},
    log: Array.isArray(raw.log)
      ? raw.log.filter((e: unknown) => !!e && typeof e === 'object').slice(-GRAPH_RUN_LOG_CAP).map((e: any) => ({ at: str(e.at), nodeId: str(e.nodeId), kind: str(e.kind), detail: str(e.detail) }))
      : [],
  }
}

/** A fresh run, on. What an earlier run did for each build is kept only where it still means something: its merge-downs, what its pull request says, and the cuts the operator has checked. */
export function newGraphRun(at: string, planner: GraphRunPlanner, prev: GraphRun | null = null, slots: GraphRunSlots | null = null): GraphRun {
  const nodes: Record<string, GraphRunNode> = {}
  for (const [id, n] of Object.entries(prev?.nodes ?? {})) {
    if (n.mergeDown || n.mergedDownAt || n.release) nodes[id] = { ...newGraphRunNode(), mergeDown: n.mergeDown, mergedDownAt: n.mergedDownAt, release: n.release }
  }
  return { enabled: true, startedAt: at, planner, slots, questions: null, asked: { ...prev?.asked }, passed: {}, checked: { ...prev?.checked }, nodes, ended: null, told: {}, log: (prev?.log ?? []).slice(-GRAPH_RUN_LOG_CAP) }
}

/** Append one event to the run's log (mutates). */
export function logGraphRun(run: GraphRun, at: string, nodeId: string, kind: string, detail = ''): void {
  run.log.push({ at, nodeId, kind, detail: detail.slice(0, 500) })
  if (run.log.length > GRAPH_RUN_LOG_CAP) run.log.splice(0, run.log.length - GRAPH_RUN_LOG_CAP)
}

/** The run's record for a node, made if it has none (mutates). */
export function runNodeOf(run: GraphRun, nodeId: string): GraphRunNode {
  return (run.nodes[nodeId] ??= newGraphRunNode())
}

// ── What the run reads about each build ─────────────────────────────────────

/**
 * An open ticket as the stops read it: whether it is the human's to work
 * (waitsOnHuman) and what it waits behind. `paused` is never set, unlike a
 * build's own run, which waits for Unpause: between builds a pause changes
 * nothing, and neither does a review's `review:advisory`.
 */
export type GraphHoldTicket = HoldTicket & {
  /** Its project's key. */
  project: string
  /** What the questions before the start read (questionTickets). */
  title?: string
  labels?: readonly string[]
}

/** One build node's project as the run reads it, already fetched. */
export interface RunBuildFact {
  nodeId: string
  /** '' while the node is proposed. */
  key: string
  title: string
  /** The node was moved on into. */
  entered: boolean
  /** Marked done by the operator. */
  done: boolean
  tickets: {
    total: number
    /** Open tickets, advisory ones left out — what the operator is told is still open. */
    open: string[]
    /** Open tickets an agent would take (not HITL, not paused). */
    afkOpen: number
  }
  auto: {
    enabled: boolean
    /** Its pause's reason ('' = not paused) and detail. */
    paused: string
    pausedDetail: string
    /** Standing still on HITL tickets, at a gate, or on a pause that needs the operator (pauseNeedsYou). */
    waitingOnYou: boolean
  }
  /** A contract build: its approval tickets still open, by key ([] = approved). Left out = it is no contract. */
  contract?: string[]
  /** A contract whose decisions are the next thing: what that waits for (decidingNow). Left out = nothing to decide now. */
  deciding?: { text: string; needsYou: boolean }
  /** Its own open tickets, as the stops read them. */
  openTickets?: GraphHoldTicket[]
  /** The open tickets of the graph's other projects that its own open tickets wait behind. */
  waitsBehind?: GraphHoldTicket[]
  /** How its last run's push went; null = no run of it ended itself since it was last started or turned off. */
  shipped: { at: string; ok: boolean; why: string; url: string } | null
  /** Why its last run ended ('' = it never ran, or is on). */
  ended: string
  branch: string
  /** Its slot variable's value ('' = unset, or the codebase names no slot variable). */
  slot: string
  /** It has a run plan that would run as built. */
  planReady: boolean
  /** A run-plan session is writing its plan. */
  planBuilding: boolean
}

// ── Each build's state ──────────────────────────────────────────────────────

export type GraphRunNodeState =
  /** Its run ended with the branch pushed and its roll-up PR open. */
  | 'shipped'
  /** Its own run is on. */
  | 'running'
  /** The graph's run is getting it ready: moving on, syncing, its slot, its plan. */
  | 'starting'
  /** A build before it hasn't shipped yet. */
  | 'waiting'
  /** A stop stands before it — Continue. */
  | 'stopped'
  /** The run couldn't get past something — Retry. */
  | 'held'
  /** Its run ended without a push. */
  | 'unshipped'
  /** Ready, but as many builds run as may, or no slot is free: it starts by itself. */
  | 'queued'

export const GRAPH_RUN_STATE_LABEL: Record<GraphRunNodeState, string> = {
  shipped: 'Shipped',
  running: 'Running',
  starting: 'Starting',
  waiting: 'Waiting',
  stopped: 'Stopped — continue?',
  held: 'Held',
  unshipped: 'Ended, not pushed',
  queued: 'Waiting its turn',
}

/** A reason the run stands before a build until the operator continues. */
export interface GraphRunStop {
  /** upstream-open = an AFK ticket left open; hitl = a HITL ticket left open that later AFK work is blocked by. */
  kind: 'upstream-unshipped' | 'upstream-open' | 'hitl'
  detail: string
}

/** The next thing the run does for a build it is starting. */
export type GraphRunStep =
  | { kind: 'enter'; stackOn: string | null }
  | { kind: 'cut'; base: string }
  | { kind: 'sync' }
  /** Merge the next lane's pull request into its branch. */
  | { kind: 'converge'; lane: string }
  /** The operator settles a contract's decisions; an agent prepares them first. */
  | { kind: 'decide' }
  | { kind: 'slot' }
  | { kind: 'plan' }
  | { kind: 'wait-plan' }
  | { kind: 'start'; plan: boolean }
  | { kind: 'hold'; reason: GraphRunHoldReason; detail: string }

export interface GraphRunNodeView {
  nodeId: string
  projectKey: string | null
  title: string
  state: GraphRunNodeState
  /** One line: why it is in this state. */
  why: string
  /** The run stands still here for the operator. */
  needsYou: boolean
  /** What the operator can press on it. */
  action: 'continue' | 'retry' | null
  stops: GraphRunStop[]
  /** Starting: what the run does next. */
  step: GraphRunStep | null
  /** The build it stacks on (node id), or null. */
  upstream: string | null
  /** The builds directly before it (node ids). */
  after: string[]
  /** It waits for the operator to approve a contract: that build's key and the tickets to close. */
  approve: { projectKey: string; tickets: string[] } | null
  /** The operator settles its contract's decisions now, on its Contract tab. */
  decide: boolean
  /** A merge-down in flight, in words ('' = none). */
  mergeDown: string
}

/** Is this build's work pushed, as far as the run is concerned? Marked done counts: the operator closed it. */
export const factShipped = (f: RunBuildFact): boolean => f.done || (!f.auto.enabled && !!f.shipped?.ok)

const MERGE_DOWN_HOLDS: readonly GraphRunHoldReason[] = ['checks', 'push']

/** The build nodes of a graph in the order work flows: by layer, then node order. */
export function buildNodesInOrder(graph: Pick<Graph, 'nodes' | 'edges'>): GraphNode[] {
  const layer = graphLayers(graph)
  return graph.nodes
    .map((n, i) => ({ n, i }))
    .filter((x) => x.n.mode === 'standard')
    .sort((a, b) => (layer[a.n.id] ?? 0) - (layer[b.n.id] ?? 0) || a.i - b.i)
    .map((x) => x.n)
}

/** The builds directly before a build node, in node order. What it stacks on is stackBase (graphs.ts). */
export function upstreamBuilds(graph: Pick<Graph, 'nodes' | 'edges'>, nodeId: string): GraphNode[] {
  const ids = new Set(upstreamIds(graph, nodeId))
  return graph.nodes.filter((n) => ids.has(n.id) && n.mode === 'standard')
}

/** The builds directly after a build node, in node order. */
export function downstreamBuilds(graph: Pick<Graph, 'nodes' | 'edges'>, nodeId: string): GraphNode[] {
  const ids = new Set(downstreamIds(graph, nodeId))
  return graph.nodes.filter((n) => ids.has(n.id) && n.mode === 'standard')
}

/** Has the run begun on this build — given it its slot, or sent for its plan — without its own run being on yet? It keeps its place and its slot. */
export const runBegan = (rn: GraphRunNode | undefined, f: RunBuildFact | undefined): boolean =>
  !!rn && !!f && !f.auto.enabled && !factShipped(f) && !rn.startedAt && !rn.hold && (rn.slotChecked || !!rn.planning)

/** The builds a run started now would still start: not shipped or marked done, no run of their own on, and not one whose upstreams share no build, which it never starts. */
export function buildsToStart(graph: Pick<Graph, 'nodes' | 'edges'>, facts: ReadonlyMap<string, RunBuildFact>): GraphNode[] {
  return buildNodesInOrder(graph).filter((node) => {
    const f = facts.get(node.id)
    return !(f && (f.auto.enabled || factShipped(f))) && !noSharedBase(graph, node.id)
  })
}

/**
 * The tickets a run asks the operator about before its first build: the open
 * HITL ones of the builds it will still start (mayAsk leaves out advisory
 * notes, paused ones and reproductions), build by build. Any = a session is
 * due, and this is the list it reads (GET /api/graphs/:id/questions).
 */
export function questionTickets(graph: Pick<Graph, 'nodes' | 'edges'>, facts: ReadonlyMap<string, RunBuildFact>): GraphQuestion[] {
  return buildsToStart(graph, facts).flatMap((node) =>
    (facts.get(node.id)?.openTickets ?? []).filter((t) => t.hitl && mayAsk(t)).map((t) => ({ key: t.key, title: t.title ?? '', project: t.project })))
}

/** Could two builds still to ship ever be ready at once — neither coming after the other? What slots beside the run's own are for. */
export function graphForks(graph: Pick<Graph, 'nodes' | 'edges'>, facts: ReadonlyMap<string, RunBuildFact>): boolean {
  const left = buildNodesInOrder(graph).filter((n) => { const f = facts.get(n.id); return !f || !factShipped(f) })
  const below = new Map(left.map((n) => [n.id, new Set(buildsBelow(graph, n.id).map((b) => b.id))]))
  return left.some((a, i) => left.slice(i + 1).some((b) => !below.get(a.id)!.has(b.id) && !below.get(b.id)!.has(a.id)))
}

/** A build with a slot of its own set, which the run doesn't go by: it gives the build one of the run's. */
export interface OwnSlotBuild {
  nodeId: string
  key: string
  /** Its slot variable's value, as the slot has it, and that slot's name. */
  value: string
  name: string
  /** It names a slot of the codebase; one that names none can't be kept. */
  known: boolean
}

/**
 * The builds a run started now would give a slot that have one set already —
 * picked in Move on, say. Not a shipped one or one whose run is on, which stay
 * where they are, nor one the run never starts (noSharedBase).
 * `find` reads a variable's value as a slot (null = it names none).
 */
export function ownSlotBuilds(
  graph: Pick<Graph, 'nodes' | 'edges'>,
  facts: ReadonlyMap<string, RunBuildFact>,
  find: (value: string) => { value: string; name: string } | null,
): OwnSlotBuild[] {
  return buildsToStart(graph, facts).flatMap((node) => {
    const f = facts.get(node.id)
    if (!f?.slot) return []
    const slot = find(f.slot)
    return [{ nodeId: node.id, key: f.key, value: slot?.value ?? f.slot, name: slot?.name ?? f.slot, known: !!slot }]
  })
}

/**
 * What the Run graph modal says before a run replaces those slots ('' =
 * nothing to say), for the slots picked in it: `slot` ('' = the next that
 * comes free) and `second` ('none' too when the graph has no fork). Which of
 * its slots a fork's build gets turns on what is running then, and which one
 * comes free isn't known yet: such a build's slot MAY be replaced.
 */
export function replacedSlotsText(own: readonly OwnSlotBuild[], pick: { slot: string; second: SecondSlot }, slotName: (value: string) => string): string {
  const { slot, second } = pick
  const kept = (b: OwnSlotBuild) => b.value === slot && second === 'none'
  const sure = (b: OwnSlotBuild) => !b.known || (!!slot && second !== 'auto' && b.value !== slot && b.value !== second)
  const list = (builds: readonly OwnSlotBuild[]) => builds.map((b) => `${b.key} (${b.name})`).join(', ')
  const will = own.filter(sure)
  const may = own.filter((b) => !sure(b) && !kept(b))
  if (!will.length && !may.length) return ''
  const beside = second === 'none' ? '' : `, or in ${second === 'auto' ? 'another slot' : slotName(second)} while builds have work side by side`
  return [
    will.length && `The run replaces the slot already set for ${list(will)}.`,
    may.length && `The run may replace the slot already set for ${list(may)}.`,
    `It puts each build in ${slot ? slotName(slot) : 'the slot that comes free'}${beside}.`,
  ].filter(Boolean).join(' ')
}

const namesOf = (tickets: readonly GraphHoldTicket[]) => tickets.map((t) => `${t.key} of ${t.project}`).join(', ')
const isAre = (tickets: readonly unknown[]) => (tickets.length === 1 ? 'is' : 'are')

/**
 * The open tickets that stop the run before a build. Of the builds before it:
 * every AFK ticket left open, and a HITL one that holds the run by the one rule
 * (hitlHoldsRun) — AFK work of this build, or of one below it still to ship, is
 * blocked by it. Of any other project of the graph: one that this build's own
 * AFK work is blocked by, so a build further down doesn't start on an answer
 * it still needs because the stop above it was continued. A contract's approval
 * is none of these: the builds after it wait for it (graphRunNodes); nor is a
 * `release:check` ticket, which holds the release, unless AFK work is blocked by it.
 */
export function openTicketStops(graph: Pick<Graph, 'nodes' | 'edges'>, node: GraphNode, facts: ReadonlyMap<string, RunBuildFact>): GraphRunStop[] {
  const left = upstreamBuilds(graph, node.id).flatMap((up) => facts.get(up.id)?.openTickets ?? []).filter((t) => !t.labels?.includes(CONTRACT_LABEL) && !t.labels?.includes(DECISIONS_LABEL))
  const toCome = (n: GraphNode) => { const f = facts.get(n.id); return (f && !factShipped(f) && f.openTickets) || [] }
  const mine = toCome(node)
  const later = [...mine, ...buildsBelow(graph, node.id).flatMap(toCome)]
  const stops: GraphRunStop[] = []

  const afk = left.filter((t) => !t.hitl)
  if (afk.length) stops.push({ kind: 'upstream-open', detail: `${namesOf(afk)} ${isAre(afk)} still open — AFK work ${upstreamBuilds(graph, node.id).length > 1 ? 'the builds before' : 'the build before'} left` })
  const elsewhere = (facts.get(node.id)?.waitsBehind ?? []).filter((t) => !left.some((l) => l.key === t.key))
  const blockedBy = (holder: GraphHoldTicket, behind: readonly GraphHoldTicket[]) => {
    const held = afkBehind(holder.key, behind)
    stops.push({ kind: holder.hitl ? 'hitl' : 'upstream-open', detail: `${namesOf(held)} ${isAre(held)} blocked by ${namesOf([holder])}, ${holder.hitl ? 'a HITL ticket' : 'an AFK ticket'} still open` })
  }
  for (const t of left) if (hitlHoldsRun(t.key, [t, ...later])) blockedBy(t, later)
  for (const t of elsewhere) if (t.hitl ? hitlHoldsRun(t.key, [t, ...mine]) : afkBehind(t.key, mine).length) blockedBy(t, mine)
  return stops
}

const nameOf = (f: RunBuildFact | undefined, node: GraphNode) => (f?.key ? f.key : node.title || 'a proposed build')

/**
 * Every build node's state in the run, in the order work flows — and, for the
 * ones the run is starting, its next step. `run` null reads as a run about to
 * start (what pressing Start would do). `slotVar` is the variable the
 * codebase's worktree guide reads a slot from ('' = it has no slots).
 */
export function graphRunNodes(
  graph: Pick<Graph, 'nodes' | 'edges'>,
  run: GraphRun | null,
  facts: ReadonlyMap<string, RunBuildFact>,
  opts: { slotVar?: string } = {},
): GraphRunNodeView[] {
  const planner = run?.planner ?? 'runplan'
  const slotVar = (opts.slotVar ?? '').trim()
  const out = new Map<string, GraphRunNodeView>()
  const max = graphBuildsMax(run?.slots, !!slotVar)
  const begun = (nodeId: string) => runBegan(run?.nodes[nodeId], facts.get(nodeId))
  // The questions before the start hold every build to come; the first one shows it.
  const asking = run?.enabled && questionsOpen(run.questions) ? run.questions : null
  let askShown = false
  let places = max - buildNodesInOrder(graph).filter((n) => facts.get(n.id)?.auto.enabled || begun(n.id)).length
  for (const node of buildNodesInOrder(graph)) {
    const f = facts.get(node.id)
    const rn = run?.nodes[node.id] ?? newGraphRunNode()
    const ups = upstreamBuilds(graph, node.id)
    const up = stackBase(graph, node.id)
    const upFact = up ? facts.get(up.id) : undefined
    const view = (state: GraphRunNodeState, why: string, more: Partial<GraphRunNodeView> = {}): GraphRunNodeView => ({
      nodeId: node.id,
      projectKey: f?.key || null,
      title: f?.title || node.title,
      state,
      why,
      needsYou: false,
      action: null,
      stops: [],
      step: null,
      upstream: up?.id ?? null,
      after: ups.map((u) => u.id),
      approve: null,
      decide: false,
      mergeDown: rn.mergeDown ? MERGE_DOWN_WORDS[rn.mergeDown.step](rn.mergeDown.from) : '',
      ...more,
    })
    const set = (v: GraphRunNodeView) => out.set(node.id, v)

    if (f && factShipped(f)) {
      if (rn.hold && MERGE_DOWN_HOLDS.includes(rn.hold.reason)) set(view('held', rn.hold.detail, { needsYou: true, action: 'retry' }))
      else if (rn.hold && rn.mergeDown) set(view('held', rn.hold.detail, { needsYou: true, action: 'retry' }))
      else set(view('shipped', `${f.done && !f.shipped?.ok ? 'marked done' : f.shipped?.url ? `pushed — ${f.shipped.url}` : 'pushed'}${f.tickets.open.length ? ` · still open: ${f.tickets.open.join(', ')}` : ''}`))
      continue
    }
    if (f?.auto.enabled) {
      const why = f.auto.paused ? f.auto.pausedDetail || `paused: ${f.auto.paused}` : f.auto.waitingOnYou ? 'its run is waiting on you' : 'its run is on'
      set(view('running', why, { needsYou: f.auto.waitingOnYou }))
      continue
    }
    if (f && rn.startedAt) {
      // The run started it and its run is over without a push.
      const why = f.shipped?.why || (f.ended ? `its run ended (${f.ended}) without a push` : 'its run ended without a push')
      set(view('unshipped', why, { needsYou: true, action: 'retry' }))
      continue
    }
    if (noSharedBase(graph, node.id)) {
      set(view('held', `${ups.length} builds lead into it that come from no build in common — there is nothing to cut its branch from, so the run doesn't start it`, { needsYou: true }))
      continue
    }

    if (asking) {
      const first = !askShown
      askShown = true
      if (asking.hold && first) set(view('held', asking.hold.detail, { needsYou: true, action: 'retry' }))
      else set(view('waiting', asking.hold ? 'the questions before the start are held' : questionsText(asking), { needsYou: first && !!asking.session && !asking.hold }))
      continue
    }

    // What stands between the builds before it and this one: all of them shipped, and a contract among them approved.
    const pending = ups.filter((u) => !['shipped', 'unshipped'].includes(out.get(u.id)?.state ?? ''))
    if (pending.length) {
      const words = pending.map((u) => { const v = out.get(u.id); return `${nameOf(facts.get(u.id), u)}${v ? ` (${GRAPH_RUN_STATE_LABEL[v.state].toLowerCase()})` : ''}` })
      set(view('waiting', `waiting for ${words.join(', ')}`))
      continue
    }
    const contract = ups.map((u) => facts.get(u.id)).find((u) => u?.contract?.length)
    if (contract) {
      const approve = { projectKey: contract.key, tickets: contract.contract! }
      // The lanes of one contract wait for one answer: the first of them asks.
      const asked = [...out.values()].some((v) => v.approve?.projectKey === contract.key)
      set(view('waiting', `waiting for you to approve ${contract.key}'s contract (${approve.tickets.join(', ')})`, { needsYou: !asked, approve }))
      continue
    }
    const stops: GraphRunStop[] = ups
      .filter((u) => out.get(u.id)!.state === 'unshipped')
      .map((u) => ({ kind: 'upstream-unshipped', detail: `${nameOf(facts.get(u.id), u)} isn't pushed: ${out.get(u.id)!.why}` }))
    stops.push(...openTicketStops(graph, node, facts))
    if (stops.length && !run?.passed[node.id]) {
      set(view('stopped', stops.map((s) => s.detail).join(' · '), { needsYou: true, action: 'continue', stops }))
      continue
    }
    if (rn.hold) {
      set(view('held', rn.hold.detail, { needsYou: true, action: 'retry', stops }))
      continue
    }

    // A contract is decided once its branch holds what it builds on, and before it takes a slot or a plan is written for it.
    // That takes nobody's turn: the other builds go on meanwhile.
    const lane = [...lanesInto(graph, node.id), ...alsoTakes(graph, node.id)].find((l) => !rn.converged[l.id])
    if (f?.deciding && f.entered && f.branch && (!up || rn.syncedAt) && !lane) {
      set(view('starting', f.deciding.text, { needsYou: f.deciding.needsYou, decide: f.deciding.needsYou, stops, step: { kind: 'decide' } }))
      continue
    }

    // So many builds at once: the rest wait their turn, in the order work flows. One the run has begun on keeps its place.
    if (!begun(node.id)) {
      if (places <= 0) {
        set(view('queued', max === 1 ? 'one build runs at a time — it starts when the one running has shipped' : `${max} builds of the graph are running — it starts when one has shipped`, { stops }))
        continue
      }
      places--
    }

    // Starting: the next step, in the order the operator did them by hand.
    let step: GraphRunStep
    if (!f || !f.key || !f.entered) step = { kind: 'enter', stackOn: up && ups.some((u) => u.id === up.id) ? up.id : null }
    else if (!f.tickets.total) step = { kind: 'hold', reason: 'no-tickets', detail: `${f.key} has no tickets — nothing to run` }
    else if (!f.branch) step = up && !upFact?.branch ? { kind: 'hold', reason: 'branch', detail: `${nameOf(upFact, up)} has no integration branch to cut ${f.key}'s from` } : { kind: 'cut', base: upFact?.branch ?? '' }
    else if (up && !rn.syncedAt) step = { kind: 'sync' }
    else if (lane) step = { kind: 'converge', lane: lane.id }
    else if (slotVar && !rn.slotChecked) step = { kind: 'slot' }
    else if (planner === 'runplan' && f.tickets.afkOpen > 0 && !f.planReady) {
      if (f.planBuilding) step = { kind: 'wait-plan' }
      else if (rn.planning) step = { kind: 'hold', reason: 'plan', detail: `the run-plan session for ${f.key} ended without a plan that runs — Retry sends another, or write the plan in its Run setup tab` }
      else step = { kind: 'plan' }
    } else step = { kind: 'start', plan: planner === 'runplan' && f.planReady && f.tickets.afkOpen > 0 }

    if (step.kind === 'hold') set(view('held', step.detail, { needsYou: true, action: 'retry', stops, step }))
    else if (step.kind === 'slot' && rn.waiting) set(view('queued', `waiting for a slot — ${rn.waiting.why}`, { stops, step }))
    else if (step.kind === 'converge') {
      const name = nameOf(facts.get(step.lane), graph.nodes.find((n) => n.id === (step as { lane: string }).lane)!)
      set(view('starting', rn.converging?.lane === step.lane && rn.converging.agent ? `a session (${rn.converging.agent}) is settling the conflicts between ${name} and its branch` : `merging ${name}'s pull request into its branch`, { stops, step }))
    } else set(view('starting', STEP_WORDS[step.kind], { stops, step }))
  }
  return [...out.values()]
}

const MERGE_DOWN_WORDS: Record<GraphRunMergeDown['step'], (from: string) => string> = {
  owed: (from) => `${from} moved — taking it in`,
  check: (from) => `merged ${from} in — the gate is about to run on the merged tip`,
  checking: (from) => `merged ${from} in — the gate is running on the merged tip`,
  push: (from) => `merged ${from} in and green — pushing`,
}

const STEP_WORDS: Record<Exclude<GraphRunStep['kind'], 'hold' | 'converge' | 'decide'>, string> = {
  enter: 'moving on into it',
  cut: 'cutting its integration branch',
  sync: 'taking the build before it into its branch',
  slot: 'giving it its slot',
  plan: 'sending a session to write its run plan',
  'wait-plan': 'its run plan is being written',
  start: 'starting its run',
}

// ── The run as a whole ──────────────────────────────────────────────────────

export interface GraphRunSummary {
  total: number
  shipped: number
  running: number
  /** Nodes the run stands still on for the operator. */
  needsYou: number
  /** Every build shipped and nothing being merged down. */
  complete: boolean
}

export function graphRunSummary(nodes: readonly GraphRunNodeView[]): GraphRunSummary {
  const shipped = nodes.filter((n) => n.state === 'shipped').length
  return {
    total: nodes.length,
    shipped,
    running: nodes.filter((n) => n.state === 'running' || n.state === 'starting').length,
    needsYou: nodes.filter((n) => n.needsYou).length,
    complete: nodes.length > 0 && shipped === nodes.length && nodes.every((n) => !n.mergeDown),
  }
}

/** Why a graph's run can't start — '' when it can. */
export function graphRunBlocker(graph: Pick<Graph, 'key' | 'repo' | 'run'>, nodes: readonly GraphRunNodeView[]): string {
  if (graph.run?.enabled) return `${graph.key}'s run is already on`
  if (!graph.repo.trim()) return `${graph.key} has no codebase — its builds have nowhere to run`
  if (!nodes.length) return `${graph.key} has no builds — a graph's run starts its builds one after another`
  if (nodes.every((n) => n.state === 'shipped')) return `every build of ${graph.key} has shipped — there is nothing left to start`
  return ''
}

// ── Merge-down ──────────────────────────────────────────────────────────────

/** When a build's branch last moved on origin, as the run knows it: its last push, or its last merge-down. */
export function movedAt(f: RunBuildFact | undefined, rn: GraphRunNode | undefined): string {
  const a = f?.shipped?.ok ? f.shipped.at : ''
  const b = rn?.mergedDownAt ?? ''
  return a > b ? a : b
}

/** The builds whose branches a build holds: the one it stacks on, a convergence's lanes, and what it takes in beside them. */
export function takesIn(graph: Pick<Graph, 'nodes' | 'edges'>, nodeId: string): GraphNode[] {
  const base = stackBase(graph, nodeId)
  return base ? [base, ...lanesInto(graph, nodeId), ...alsoTakes(graph, nodeId)] : []
}

/**
 * The builds that owe a merge-down: one with an upstream (takesIn) that moved
 * (shipped again, or was itself merged down) after it last took it in. Only a build
 * with work of its own that the run can see — started by it, or shipped — and
 * never one whose run, or whose upstream's run, is on. A build the run never
 * synced is measured from the run's start, so a run started on a graph half
 * built by hand doesn't merge down everything at once.
 */
export function mergeDownsOwed(graph: Pick<Graph, 'nodes' | 'edges'>, run: GraphRun, facts: ReadonlyMap<string, RunBuildFact>): Array<{ nodeId: string; from: string }> {
  const owed: Array<{ nodeId: string; from: string }> = []
  for (const node of buildNodesInOrder(graph)) {
    const f = facts.get(node.id)
    const rn = run.nodes[node.id]
    if (!f?.key || !f.branch || f.auto.enabled || rn?.mergeDown) continue
    if (!rn?.startedAt && !factShipped(f)) continue
    const ups = takesIn(graph, node.id)
    if (!ups.length || ups.some((up) => !facts.get(up.id)?.key || facts.get(up.id)!.auto.enabled || run.nodes[up.id]?.mergeDown)) continue
    const since = (rn?.syncedAt ?? '') > run.startedAt ? rn!.syncedAt : run.startedAt
    const moved = ups.filter((up) => movedAt(facts.get(up.id), run.nodes[up.id]) > since)
    if (moved.length) owed.push({ nodeId: node.id, from: moved.map((up) => facts.get(up.id)!.key).join(' and ') })
  }
  return owed
}

/** Every build below a node, in the order a merge-down reaches them. */
export function buildsBelow(graph: Pick<Graph, 'nodes' | 'edges'>, nodeId: string): GraphNode[] {
  const below = new Set<string>()
  let wave = [nodeId]
  while (wave.length) {
    const next: string[] = []
    for (const id of wave) {
      for (const d of downstreamBuilds(graph, id)) {
        if (below.has(d.id)) continue
        below.add(d.id)
        next.push(d.id)
      }
    }
    wave = next
  }
  return buildNodesInOrder(graph).filter((n) => below.has(n.id))
}

// ── Telling the operator ────────────────────────────────────────────────────

/** A standstill worth a notification: the run needs the operator on this build, and it is the run's own to answer (a button here). */
export interface GraphRunTelling {
  nodeId: string
  /** What it stands on — told again only when this changes. */
  signature: string
  title: string
  body: string
  /** Where a click leads; left out = the build on the graph's page. */
  path?: string
  /** Something to know, not something to answer: the run carries on. */
  fyi?: boolean
}

/**
 * What to tell the operator now, and the record to keep so each standstill is
 * told once: a build the run stopped before, is held on, or that ended without
 * a push. A build whose own run is paused or waiting on a HITL ticket is told
 * by that run's own notifications, not here. A build no longer standing still
 * drops out of the record, so the next standstill on it is told again.
 *
 * And, once the run goes on to a build after it, a build that shipped with
 * tickets still open (`leftovers`: nodeId → their keys): told, not asked. It
 * doesn't say that nothing waits on them: the other side of a fork may.
 */
export function graphRunTellings(graphKey: string, nodes: readonly GraphRunNodeView[], told: Readonly<Record<string, string>>, leftovers: ReadonlyMap<string, readonly string[]> = new Map()): { tell: GraphRunTelling[]; told: Record<string, string> } {
  const next: Record<string, string> = {}
  const tell: GraphRunTelling[] = []
  for (const n of nodes) {
    const open = n.state === 'shipped' ? (leftovers.get(n.nodeId) ?? []) : []
    if (open.length) {
      const signature = `open: ${open.join(', ')}`
      const after = nodes.filter((d) => d.after.includes(n.nodeId) && ['starting', 'queued', 'running'].includes(d.state))
      // Kept once told; told when the run is going on past it.
      if (told[n.nodeId] === signature) next[n.nodeId] = signature
      else if (after.length) {
        next[n.nodeId] = signature
        const name = n.projectKey ?? n.title
        tell.push({ nodeId: n.nodeId, signature, title: `${name} shipped with ${open.length === 1 ? 'a ticket' : `${open.length} tickets`} open`, body: `${open.join(', ')} — ${graphKey} carries on with ${after.map((d) => d.projectKey ?? d.title).join(', ')}.`, fyi: true })
      }
      continue
    }
    if (!n.needsYou || (!n.approve && !['stopped', 'held', 'unshipped'].includes(n.state))) continue
    const signature = `${n.state}: ${n.why}`
    next[n.nodeId] = signature
    if (told[n.nodeId] === signature) continue
    const name = n.projectKey ?? n.title
    tell.push({
      nodeId: n.nodeId,
      signature,
      title: n.approve ? `Approve ${n.approve.projectKey}'s contract` : n.state === 'stopped' ? `${graphKey} stopped before ${name}` : n.state === 'held' ? `${graphKey} is held on ${name}` : `${name} ended without a push`,
      body: n.approve ? `${graphKey} has written the contract. Approve it on its Contract tab, and every build after it starts.` : n.why,
      ...(n.approve ? { path: `/projects/${n.approve.projectKey}?tab=contract` } : {}),
    })
  }
  return { tell, told: next }
}
