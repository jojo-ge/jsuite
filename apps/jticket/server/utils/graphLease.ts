// Which slot a build is in, and the slots a graph's run keeps — read and
// written on the store (the rules are app/utils/graphSlots.ts).
//
// "This build is in slot X" is one fact kept in four places: the project's slot
// variable, its run's slot check (`auto.slotGate.settled`), and, for a build of
// a graph whose run is on, what the run gave it (`run.nodes[id].slot`) and the
// slots the run keeps (`run.slots`). placeInSlot is its one writer: whoever sets
// a slot — the Variables editor (setProjectVars), Move on and assignSlot
// (setSlotVar), a run settling its own, a worktree link (server/utils/slotGate.ts),
// a graph's run (takeGraphSlot) — goes through it, so the four move together.
// Dropping the variable is not a move: a run keeps the slot it was given.
//
// takeGraphSlot has two askers: the graph's own tick, giving a build it is
// starting its slot (server/utils/graphRun.ts), and a build's run started
// by hand while the graph's is on — a late fix on one that shipped — at its
// slot check (server/utils/slotGate.ts). Both go through the same two slots.
// nextGraphSlot answers the same question for a briefing, and changes nothing.
//
// Nothing here reads the fleet, connects or saves: the caller read the slots
// first (readSlots) and holds the store it is about to write. It must not
// import the connect path (cutConnect.ts imports this).
import { findSlot, unknownSlotProblem, type SlotCandidate, type SlotChoice } from '../../app/utils/fleetSlots'
import { buildNodesInOrder, downstreamBuilds, logGraphRun, runNodeOf, upstreamBuilds, type GraphRunNode } from '../../app/utils/graphRun'
import { CONTRACT_LABEL } from '../../app/utils/contractMarks'
import { noSharedBase, stackBase, type Graph, type GraphNode } from '../../app/utils/graphs'
import { graphBuildsMax, moveLease, newGraphRunSlots, pickRunSlot, releaseExtra, slotsKept, type GraphRunSlots, type RefusedSlot, type RunSlotPick } from '../../app/utils/graphSlots'
import { mergeProjectVars, slotVarChanged, type ProjectVars } from '../../app/utils/projectVars'
import { connectSessionToTell, withoutRefusedSlot, type SlotSettler } from '../../app/utils/slotGate'
import { isTicketFinished } from '../../app/utils/ticketState'
import { repoSlotVar, slotLeases, type SlotsRead } from './slotReads'
import type { Project, Store } from './store'

type BuildNode = { node: GraphNode; project: Project }

const buildsOf = (store: Store, graph: Graph): BuildNode[] =>
  buildNodesInOrder(graph).flatMap((node) => {
    const project = store.projects.find((p) => p.id === node.projectId)
    return project ? [{ node, project }] : []
  })

/** The graph whose run is on that this project is a build of. */
export function runningGraphOf(store: Store, project: Pick<Project, 'id' | 'mode'>): { graph: Graph; node: GraphNode } | null {
  if (project.mode !== 'standard') return null
  for (const graph of store.graphs ?? []) {
    const node = graph.run?.enabled ? graph.nodes.find((n) => n.projectId === project.id) : undefined
    if (node) return { graph, node }
  }
  return null
}

/** The run gave this build a slot and hasn't started its run yet: the slot is spoken for. */
const promised = (rn: GraphRunNode | undefined, p: Project): string =>
  rn?.slot && rn.slotChecked && !rn.startedAt && !rn.hold && !p.doneAt && !p.auto?.shipped?.ok ? rn.slot.value : ''

/** The slots the graph's builds are in now, by value: a run that is on (its own slot settled), or one about to be. `except` = the nodes left out. */
export function graphSlotsInUse(store: Store, graph: Graph, slotVar: string, except: readonly string[] = []): string[] {
  return buildsOf(store, graph)
    .filter(({ node }) => !except.includes(node.id))
    .map(({ node, project }) => {
      if (!project.auto?.enabled) return promised(graph.run?.nodes[node.id], project)
      const gate = project.auto.slotGate
      return !gate || gate.settled ? (project.vars?.[slotVar] ?? '').trim() : ''
    })
    .filter(Boolean)
}

export interface AssignedSlot {
  /** The variable set, and the value stored in it ('1', not 'slot-1'). */
  slotVar: string
  value: string
}

/**
 * Put `project` in `slot`: the one writer of a build's slot (mutates `store`
 * through `project`, one of its projects; the caller saves). Sets
 *
 *  - the slot variable — among `vars`, when the caller is saving others with it;
 *  - the slot its run is waiting on, when it is at its slot check: settled `by`
 *    (left out = by whom it was);
 *  - on a build that shipped, set by hand: that this is the operator's choice
 *    for its next run (`auto.slotByHand`), not the slot it let go of;
 *  - the run of the graph it is a build of, when that is on: `lease`, the
 *    run's slots as the run itself picked them (takeGraphSlot) — or, when the
 *    build has one already and was moved, the run's slots moved with it. A
 *    build the run hasn't begun on, or that has shipped, moves nothing: it is
 *    given one of the run's when it starts. Nor does a move into a slot another
 *    graph's run keeps: two runs keeping one slot would wait on each other.
 */
export function placeInSlot(store: Store, project: Project, slot: AssignedSlot, opts: { by?: SlotSettler; vars?: ProjectVars; lease?: GraphRunSlots } = {}): void {
  const { slotVar, value } = slot
  const was = (project.vars?.[slotVar] ?? '').trim()
  project.vars = { ...(opts.vars ?? project.vars), [slotVar]: value }
  project.updatedAt = now()
  const auto = project.auto
  if (auto?.enabled && auto.slotGate) auto.slotGate = { ...auto.slotGate, settled: value, ...(opts.by ? { by: opts.by } : {}) }
  if (auto && !auto.enabled && auto.shipped?.ok && opts.by === 'hand') auto.slotByHand = true

  const hit = runningGraphOf(store, project)
  if (!hit) return
  const run = hit.graph.run!
  if (opts.lease) {
    run.slots = opts.lease
    Object.assign(runNodeOf(run, hit.node.id), { slot: { slotVar, value }, slotChecked: true, waiting: null })
    return
  }
  // Held, or ended without a push, it still has its slot: Retry goes on there.
  const has = auto?.enabled || (run.nodes[hit.node.id]?.slot && !project.doneAt && !auto?.shipped?.ok)
  if (!has) return
  runNodeOf(run, hit.node.id).slot = { slotVar, value }
  if (slotLeases(store, project.repo).some((l) => l.graph !== hit.graph.key && l.value === value)) return
  const before = run.slots ?? { ...newGraphRunSlots(), picked: [] }
  run.slots = moveLease(before, was, value, graphSlotsInUse(store, hit.graph, slotVar, [hit.node.id]))
  if (slotsKept(run.slots).join() !== slotsKept(before).join()) logGraphRun(run, now(), hit.node.id, 'slots', `${project.key} moved to slot ${value}${was ? ` from ${was}` : ''} — the run goes on there`)
}

/**
 * Set the slot `value` names — by value, environment id or name, held or
 * not — as `project`'s `choice.slotVar`, stored as the worktree guide reads
 * it ('1', not 'slot-1'), through placeInSlot. Throws nothing: a value that
 * names no slot of `choice`, or a variable the project can't hold, is the
 * `problem`, and nothing is changed. The caller decides what a problem is — a
 * 400 (assignSlot) or a warning flag (Move on).
 */
export function setSlotVar(
  store: Store,
  project: Project,
  choice: SlotChoice,
  value: string,
  opts: { by: SlotSettler; lease?: GraphRunSlots },
): { slot: AssignedSlot; problem: '' } | { slot: null; problem: string } {
  const pick = findSlot(choice, value)
  const problem = unknownSlotProblem(choice, value)
  if (!pick || problem) return { slot: null, problem: problem || 'no slot named' }
  const merged = mergeProjectVars(project.vars, { [choice.slotVar]: pick.value })
  if (merged.problems.length) return { slot: null, problem: merged.problems[0]! }
  const slot = { slotVar: choice.slotVar, value: pick.value }
  placeInSlot(store, project, slot, { ...opts, vars: merged.vars })
  return { slot, problem: '' }
}

/**
 * The run stops waiting for a slot — started anyway, turned off, or its slots
 * can't be read — with none in place of the one it was refused: its variable
 * stops naming that one (mutates `project`; the caller saves, and takes the
 * gate off). jTicket had set it, and someone else may be in that slot by now.
 */
export function dropRefusedSlot(store: Store, project: Project): void {
  if (!project.auto?.enabled) return
  project.vars = withoutRefusedSlot(project.vars, project.auto.slotGate, repoSlotVar(store, project.repo))
}

/**
 * What the operator's edit `sent` is a change of: the project's variables — but
 * for a slot its waiting run was refused, when the edit names the slot. jTicket
 * had set that one, so sending the same value is choosing it.
 */
export function varsBeforeEdit(store: Store, project: Project, sent: unknown): ProjectVars {
  const slotVar = repoSlotVar(store, project.repo)
  return slotVar in mergeProjectVars({}, sent).vars ? withoutRefusedSlot(project.vars, project.auto?.slotGate, slotVar) : { ...project.vars }
}

/** Save a project's variables as the operator edited them: a slot variable set or changed among them, against `before` (varsBeforeEdit), puts it in that slot. */
export function setProjectVars(store: Store, project: Project, vars: ProjectVars, before: ProjectVars): void {
  const slotVar = repoSlotVar(store, project.repo)
  if (slotVarChanged(before, vars, slotVar)) placeInSlot(store, project, { slotVar, value: vars[slotVar]!.trim() }, { by: 'hand', vars })
  else {
    project.vars = vars
    if (slotVar && !vars[slotVar]?.trim()) delete project.auto?.slotByHand
  }
}

/** Builds of the graph whose run is on but still has no slot: a late fix waiting for one. */
export const graphRunsWithoutSlot = (store: Store, graph: Graph): number =>
  buildsOf(store, graph).filter(({ project }) => project.auto?.enabled && project.auto.slotGate && !project.auto.slotGate.settled).length

/** What there is to pick from for a build of the graph, and the run's record and the slots in use to pick over. */
interface RunSlotsRead {
  choice: SlotChoice
  slots: GraphRunSlots
  using: string[]
  /** The builds after this one whose promised slot is not counted in `using`. */
  later: string[]
}

/**
 * Read the graph's slots for one of its builds; changes nothing. `over` = nodes
 * to read as shipped, though they aren't yet. `agents` = herdr's, by name
 * (null = it can't be asked). null = jTicket can't read the slots.
 */
function readRunSlots(
  store: Store,
  graph: Graph,
  nodeId: string,
  read: SlotsRead,
  { over = [], agents = null }: { over?: readonly string[]; agents?: ReadonlyMap<string, string> | null } = {},
): RunSlotsRead | null {
  const run = graph.run
  if (!run) return null
  const builds = buildsOf(store, graph)
  const idle = builds.filter((b) => !b.project.auto?.enabled || over.includes(b.node.id)).map((b) => b.project.key)
  const choice = read.choose(store, { graph: graph.key, exclude: builds.find((b) => b.node.id === nodeId)?.project.key, own: idle })
  if (!choice?.slots.length) return null
  // A build right after this one starts only once this one has shipped: the slot promised to it is free until then.
  // Counted as in use, a late fix here would wait for that build, and that build for the late fix.
  // One whose connect session is at work — started by hand and turned off again — still has it: the slot is about to be switched.
  const connecting = (p: Project) => connectSessionToTell(p.key, agents ?? new Map())?.stopped === false
  const after = new Set(downstreamBuilds(graph, nodeId).map((n) => n.id))
  const later = builds.filter((b) => after.has(b.node.id) && !b.project.auto?.enabled && !connecting(b.project)).map((b) => b.node.id)
  const using = graphSlotsInUse(store, graph, read.slotVar, [nodeId, ...over, ...later])
  // A run stored before runs kept slots carries on in the one its builds are using: nobody picked it, so it covers nothing.
  // It keeps it from now on: a run that kept it already has it first.
  const adopted = upstreamSlot(store, graph, nodeId, read.slotVar) || using[0] || ''
  const slots = run.slots ?? { ...newGraphRunSlots(adopted), picked: [], pickedAt: adopted ? { [adopted]: now() } : {} }
  return { choice, slots, using, later }
}

/** The slot of the build a build stacks on ('' = none). */
function upstreamSlot(store: Store, graph: Graph, nodeId: string, slotVar: string): string {
  const up = stackBase(graph, nodeId)
  return (store.projects.find((p) => p.id === up?.projectId)?.vars?.[slotVar] ?? '').trim()
}

/** The one of the run's slots a build of the graph gets out of what was read; changes nothing. The build may be proposed, with no project yet. */
function pickFor(store: Store, graph: Graph, nodeId: string, slotVar: string, from: RunSlotsRead, refused: readonly RefusedSlot[] = []): RunSlotPick {
  const builds = buildsOf(store, graph)
  return pickRunSlot({
    ...from,
    build: builds.find((b) => b.node.id === nodeId)?.project.key,
    upstream: upstreamSlot(store, graph, nodeId, slotVar),
    own: builds.map((b) => b.project.key),
    refused,
  })
}

/**
 * Give a build of the graph one of the run's slots: picked, and the build put
 * in it (placeInSlot; mutates `store`, the caller saves). null = jTicket can't
 * read the codebase's slots. `agents` = herdr's, by name (null = it can't be
 * asked): a build's connect session at work there is about to switch its slot.
 */
export function takeGraphSlot(
  store: Store,
  graph: Graph,
  nodeId: string,
  read: SlotsRead,
  { refused = [], agents = null }: { refused?: readonly RefusedSlot[]; agents?: ReadonlyMap<string, string> | null } = {},
): RunSlotPick | null {
  const me = buildsOf(store, graph).find((b) => b.node.id === nodeId)?.project
  const from = me ? readRunSlots(store, graph, nodeId, read, { agents }) : null
  if (!me || !from) return null
  const pick = pickFor(store, graph, nodeId, read.slotVar, from, refused)
  if (pick.kind !== 'take') {
    graph.run!.slots = from.slots
    return pick
  }
  const { slot, problem } = setSlotVar(store, me, from.choice, pick.value, { by: 'graph', lease: pick.slots })
  return slot ? pick : { kind: 'stuck', why: problem }
}

// ── The slot a build would be given, for its briefing ───────────────────────

/** As factShipped (app/utils/graphRun.ts) reads it: nothing after the build waits for it any more. */
const hasShipped = (p: Project | undefined): boolean => !!p && (!!p.doneAt || (!p.auto?.enabled && !!p.auto?.shipped?.ok))

/** The builds the run has still to ship before it starts this one: those directly before it, and what they wait for in turn. */
function waitsFor(store: Store, graph: Graph, nodeId: string): string[] {
  const out = new Set<string>()
  const walk = (id: string) => {
    for (const up of upstreamBuilds(graph, id)) {
      if (out.has(up.id) || hasShipped(store.projects.find((p) => p.id === up.projectId))) continue
      out.add(up.id)
      walk(up.id)
    }
  }
  walk(nodeId)
  return [...out]
}

/** The builds the run starts before this one once `over` have shipped: ready by then too, and earlier in the order it goes through them. */
function startedFirst(store: Store, graph: Graph, nodeId: string, over: readonly string[]): string[] {
  const run = graph.run!
  const order = buildNodesInOrder(graph)
  return order
    .slice(0, order.findIndex((n) => n.id === nodeId))
    .filter((n) => {
      const p = store.projects.find((x) => x.id === n.projectId)
      const rn = run.nodes[n.id]
      if (!p || over.includes(n.id) || hasShipped(p) || p.auto?.enabled || promised(rn, p) || rn?.startedAt || rn?.hold) return false
      const contracts = new Set(upstreamBuilds(graph, n.id).map((u) => u.projectId))
      const unapproved = store.tickets.some((t) => contracts.has(t.projectId) && t.labels.includes(CONTRACT_LABEL) && !isTicketFinished(t))
      return !unapproved
        && !noSharedBase(graph, n.id)
        && store.tickets.some((t) => t.projectId === p.id)
        && waitsFor(store, graph, n.id).every((id) => over.includes(id))
    })
    .map((n) => n.id)
}

/**
 * The slot the graph's run would give a build that has none, for its briefing;
 * changes nothing. It goes through what the run does until then, as things
 * stand: the builds this one waits for ship, a second slot nobody needs is
 * given back, and the builds started before this one take theirs. A build
 * whose own run is on already (started by hand) gets what is to be had now.
 * `current` is every slot as it is now, whatever was read as shipped.
 */
export function nextGraphSlot(store: Store, graph: Graph, node: GraphNode, read: SlotsRead): { current: SlotChoice; pick: RunSlotPick } | null {
  if (!graph.run?.enabled) return null
  const project = store.projects.find((p) => p.id === node.projectId)
  const byHand = project?.auto?.enabled ? project.auto : null
  const over = byHand ? [] : waitsFor(store, graph, node.id)
  const max = graphBuildsMax(graph.run.slots, true)
  const running = buildsOf(store, graph)
    .filter(({ node: n, project: p }) => n.id !== node.id && !over.includes(n.id) && (p.auto?.enabled || promised(graph.run!.nodes[n.id], p)))
    .map(({ node: n }) => n.id)
  // One build at a time: it starts when the one running has shipped, wherever that sits in the graph.
  if (!byHand && max === 1) over.push(...running.splice(0))
  const from = readRunSlots(store, graph, node.id, read, { over })
  const current = read.choose(store, { graph: graph.key, exclude: project?.key })
  if (!from || !current) return null
  if (byHand) return { current, pick: pickFor(store, graph, node.id, read.slotVar, from, byHand.slotGate?.refused) }

  from.choice.slots = asLeft(store, graph, read.slotVar, from, node.id, over)
  // Those there is a place for beside this one; with none, one of them ships first and hands its slot on.
  const first = startedFirst(store, graph, node.id, over).slice(0, Math.max(0, max - running.length - 1))
  let { slots, using } = from
  slots = releaseExtra(slots, graphSlotsInUse(store, graph, read.slotVar, [node.id, ...over]), first.length + 1 + graphRunsWithoutSlot(store, graph))
  for (const id of first) {
    const pick = pickFor(store, graph, id, read.slotVar, { ...from, slots, using })
    if (pick.kind === 'take') [slots, using] = [pick.slots, [...using, pick.value]]
  }
  return { current, pick: pickFor(store, graph, node.id, read.slotVar, { ...from, slots, using }) }
}

/**
 * The slots once the builds in `over` have shipped: what one of them, still
 * running, has in its slot — uncommitted changes, a ticket's branch or one
 * nothing owns, its tickets' worktrees — is its work in hand, gone by then.
 */
function asLeft(store: Store, graph: Graph, slotVar: string, from: RunSlotsRead, nodeId: string, over: readonly string[]): SlotCandidate[] {
  const left = graphSlotsInUse(store, graph, slotVar, [nodeId, ...from.later]).filter((v) => !from.using.includes(v))
  const projects = new Set(graph.nodes.filter((n) => over.includes(n.id)).map((n) => n.projectId))
  const theirs = (key: string) => store.tickets.some((t) => t.key === key && projects.has(t.projectId))
  return from.choice.slots.map((s) => {
    if (!left.includes(s.value)) return s
    const inHand = s.block === 'dirty' || s.block === 'branch' || ((s.block === 'claim' || s.block === 'sandboxes') && s.heldBy.every(theirs))
    return inHand ? { ...s, state: 'idle', why: 'idle once the build in it has shipped', heldBy: [], block: '', dirty: 0 } : { ...s, dirty: 0 }
  })
}
