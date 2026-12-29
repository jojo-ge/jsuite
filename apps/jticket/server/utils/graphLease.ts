// The slots a graph's run keeps, read and written on the store (the rules are
// app/utils/graphSlots.ts). Two askers: the graph's own tick, giving a build
// it is starting its slot (server/utils/graphRun.ts), and a build's run started
// by hand while the graph's is on — a late fix on one that shipped — at its
// slot check (server/utils/slotGate.ts). Both go through the same two slots.
//
// Nothing here reads the fleet or saves: the caller read the slots first
// (readSlots) and holds the store it is about to write.
import { buildNodesInOrder, runNodeOf, upstreamBuilds, type GraphRunNode } from '../../app/utils/graphRun'
import type { Graph, GraphNode } from '../../app/utils/graphs'
import { newGraphRunSlots, pickRunSlot, type RunSlotPick } from '../../app/utils/graphSlots'
import { setSlotVar } from './fleetSlots'
import type { SlotsRead } from './slotReads'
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

/** The slots the graph's builds are in now, by value: a run that is on (its own slot settled), or one about to be. */
export function graphSlotsInUse(store: Store, graph: Graph, slotVar: string, except = ''): string[] {
  return buildsOf(store, graph)
    .filter(({ node }) => node.id !== except)
    .map(({ node, project }) => {
      if (!project.auto?.enabled) return promised(graph.run?.nodes[node.id], project)
      const gate = project.auto.slotGate
      return !gate || gate.settled ? (project.vars?.[slotVar] ?? '').trim() : ''
    })
    .filter(Boolean)
}

/** Builds of the graph whose run is on but still has no slot: a late fix waiting for one. */
export const graphRunsWithoutSlot = (store: Store, graph: Graph): number =>
  buildsOf(store, graph).filter(({ project }) => project.auto?.enabled && project.auto.slotGate && !project.auto.slotGate.settled).length

/**
 * Give a build of the graph one of the run's slots: picked, set as the
 * project's slot variable and written into the run (mutates `store`; the
 * caller saves). null = jTicket can't read the codebase's slots.
 */
export function takeGraphSlot(store: Store, graph: Graph, nodeId: string, read: SlotsRead, refused: ReadonlyArray<{ value: string; why: string }> = []): RunSlotPick | null {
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
  const using = graphSlotsInUse(store, graph, read.slotVar, nodeId)
  // A run stored before runs kept slots carries on in the one its builds are using: nobody picked it, so it covers nothing.
  const slots = run.slots ?? { ...newGraphRunSlots(upstream || using[0] || ''), picked: [] }
  const pick = pickRunSlot({ slots, build: me.key, choice, using, upstream, own: own.map((p) => p.key), refused })
  if (pick.kind !== 'take') {
    run.slots = slots
    return pick
  }
  const { slot, problem } = setSlotVar(me, choice, pick.value)
  if (!slot) return { kind: 'stuck', why: problem }
  run.slots = pick.slots
  Object.assign(runNodeOf(run, nodeId), { slot, slotChecked: true, waiting: null })
  return pick
}
