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
//
// Nothing here reads the fleet, connects or saves: the caller read the slots
// first (readSlots) and holds the store it is about to write. It must not
// import the connect path (cutConnect.ts imports this).
import { findSlot, unknownSlotProblem, type SlotChoice } from '../../app/utils/fleetSlots'
import { buildNodesInOrder, downstreamBuilds, logGraphRun, runNodeOf, upstreamBuilds, type GraphRunNode } from '../../app/utils/graphRun'
import type { Graph, GraphNode } from '../../app/utils/graphs'
import { moveLease, newGraphRunSlots, pickRunSlot, slotsKept, type GraphRunSlots, type RunSlotPick } from '../../app/utils/graphSlots'
import { mergeProjectVars, slotVarChanged, type ProjectVars } from '../../app/utils/projectVars'
import { connectSessionToTell, refusedSlots, type SlotSettler } from '../../app/utils/slotGate'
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

/** The slots the graph's builds are in now, by value: a run that is on (its own slot settled), or one about to be. `except` = nodes left out. */
export function graphSlotsInUse(store: Store, graph: Graph, slotVar: string, ...except: string[]): string[] {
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
  run.slots = moveLease(before, was, value, graphSlotsInUse(store, hit.graph, slotVar, hit.node.id))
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
  const slotVar = repoSlotVar(store, project.repo)
  if (!project.auto?.enabled || !refusedSlots(project.auto.slotGate).includes((project.vars?.[slotVar] ?? '').trim())) return
  const { [slotVar]: _refused, ...vars } = project.vars!
  project.vars = vars
}

/** Save a project's variables as the operator edited them: a slot variable set or changed among them puts it in that slot. */
export function setProjectVars(store: Store, project: Project, vars: ProjectVars): void {
  const slotVar = repoSlotVar(store, project.repo)
  if (slotVarChanged(project.vars, vars, slotVar)) placeInSlot(store, project, { slotVar, value: vars[slotVar]!.trim() }, { by: 'hand', vars })
  else project.vars = vars
}

/** Builds of the graph whose run is on but still has no slot: a late fix waiting for one. */
export const graphRunsWithoutSlot = (store: Store, graph: Graph): number =>
  buildsOf(store, graph).filter(({ project }) => project.auto?.enabled && project.auto.slotGate && !project.auto.slotGate.settled).length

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
  { refused = [], agents = null }: { refused?: ReadonlyArray<{ value: string; why: string }>; agents?: ReadonlyMap<string, string> | null } = {},
): RunSlotPick | null {
  const run = graph.run
  const builds = buildsOf(store, graph)
  const me = builds.find((b) => b.node.id === nodeId)?.project
  if (!run || !me) return null
  const own = builds.map((b) => b.project)
  const choice = read.choose(store, { graph: graph.key, exclude: me.key, own: own.filter((p) => !p.auto?.enabled).map((p) => p.key) })
  if (!choice?.slots.length) return null

  const node = graph.nodes.find((n) => n.id === nodeId)!
  const ups = upstreamBuilds(graph, nodeId)
  const up = ups.find((u) => u.id === node.stackOn) ?? ups[0]
  const upstream = (own.find((p) => p.id === up?.projectId)?.vars?.[read.slotVar] ?? '').trim()
  // A build right after this one starts only once this one has shipped: the slot promised to it is free until then.
  // Counted as in use, a late fix here would wait for that build, and that build for the late fix.
  // One whose connect session is at work — started by hand and turned off again — still has it: the slot is about to be switched.
  const connecting = (p: Project) => connectSessionToTell(p.key, agents ?? new Map())?.stopped === false
  const after = new Set(downstreamBuilds(graph, nodeId).map((n) => n.id))
  const later = builds.filter((b) => after.has(b.node.id) && !b.project.auto?.enabled && !connecting(b.project)).map((b) => b.node.id)
  const using = graphSlotsInUse(store, graph, read.slotVar, nodeId, ...later)
  // A run stored before runs kept slots carries on in the one its builds are using: nobody picked it, so it covers nothing.
  // It keeps it from now on: a run that kept it already has it first.
  const adopted = upstream || using[0] || ''
  const slots = run.slots ?? { ...newGraphRunSlots(adopted), picked: [], pickedAt: adopted ? { [adopted]: now() } : {} }
  const pick = pickRunSlot({ slots, build: me.key, choice, using, upstream, own: own.map((p) => p.key), refused })
  if (pick.kind !== 'take') {
    run.slots = slots
    return pick
  }
  const { slot, problem } = setSlotVar(store, me, choice, pick.value, { by: 'graph', lease: pick.slots })
  return slot ? pick : { kind: 'stuck', why: problem }
}
