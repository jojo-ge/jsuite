// A graph's run on the server (the rules are app/utils/graphRun.ts): the
// facts it reads off each build's project, the buttons (start, stop, continue,
// retry, merge down), and the tick — one step per build per tick, each step
// what the operator did by hand between builds:
//
//   enter   Move on into the node (enterGraphNode), stacked on the build before
//   cut     its integration branch, from the upstream's, when it has none
//   sync    Sync from upstream (syncIntegrationBranch): a local merge
//   slot    the slot of the build it stacks on, or — a fork — a free or idle one
//   plan    one `/jrunplan` session writes its run plan, told nobody is there
//   start   its run plan (or the jButton's loop) is started
//
// From there the build is its own run's: it ends with its whole-branch final
// review, its push and its stacked roll-up PR, and the next tick reads that it
// shipped. The run pushes nothing itself except a merge-down — a build below a
// fix, re-merged, gated and pushed.
//
// Every step re-reads the store before it writes (git, gh and herdr take
// seconds, and other writers save meanwhile) and is safe to repeat: a tick cut
// short by a restart is the next tick's reading. A step that fails holds the
// build (`hold`, cleared by Retry) and never the builds beside it.
import {
  buildNodesInOrder,
  buildsBelow,
  graphRunBlocker,
  graphRunNodes,
  graphRunSummary,
  graphRunTellings,
  logGraphRun,
  mergeDownsOwed,
  newGraphRun,
  runNodeOf,
  upstreamBuilds,
  type GraphRun,
  type GraphRunHoldReason,
  type GraphRunNode,
  type GraphRunNodeView,
  type GraphRunStep,
  type GraphRunSummary,
  type RunBuildFact,
} from '../../app/utils/graphRun'
import { edgeStops, graphUrl, nodeRepo, type Graph, type GraphNode } from '../../app/utils/graphs'
import { expandHome } from './github'
import type { Notice } from '../../app/utils/notifications'
import { ADVISORY_LABEL } from '../../app/utils/reviewFindings'
import { notifyNow } from './notify'
import { MERGE_STALL_MS, newAutoLoop, shipBlocker, sweepOutGate } from '../../app/utils/autoLoop'
import { guideSlotVar } from '../../app/utils/fleetSlots'
import { mergeProjectVars } from '../../app/utils/projectVars'
import { heldFromAgents } from '../../app/utils/prompts'
import { isDraftTicket } from '../../app/utils/ticketPlan'
import { advanceAutoLoop, autoModeBlocker, herdrAgents, integrationTip, mergeReportInstruction, runPlanProblems, setAutoMode } from './autoLoop'
import { buildSlot, enterGraphNode, findGraph, findGraphNode, guideOf, projectOfNode } from './graphs'
import { projectRepoPath, verifyCeilingFor } from './codebases'
import type { VerifyCeiling } from '../../app/utils/runPlan'
import { dispatchMergeSession } from './herdrDispatch'
import { applyCut, cutIntegrationBranch } from './integrationCut'
import { syncIntegrationBranch } from './integrationBase'
import { MERGE_EFFORT, MERGE_MODEL } from './models'
import { openRollupPr } from './rollupPr'
import { clearRunPlanBuild, startRunPlanBuild } from './runPlanBuild'
import { setSlotVar } from './fleetSlots'
import { isFinishedStatus, loadStore, now, saveStore, type Project, type Store } from './store'

const errText = (err: any): string => String(err?.statusMessage ?? err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 400)

/**
 * What a graph's run adds to a build's run-plan hand-off: nobody is at the
 * keyboard, so the one question the builder may ask — a split — isn't asked.
 * The cut into builds was made when the ticket plan was approved.
 */
export const GRAPH_RUN_PLAN_RIDER =
  "This build is being planned by its graph's run, and nobody is at the keyboard: ask nothing and propose no split — the cut into builds was settled when the ticket plan was approved. " +
  'Plan every open ticket as it stands. Put a HITL ticket in a step of its own (the run waits there for me); place a gate only where the tickets themselves call for a human to look.'

// ── Facts ───────────────────────────────────────────────────────────────────

/** A build node's codebase (nodeRepo), as one path: `~` expanded, no trailing slash — so two spellings of one codebase compare equal. */
export function buildRepo(store: Store, graph: Graph, node: GraphNode): string {
  return expandHome(nodeRepo(graph, node, projectOfNode(store, node))).replace(/\/+$/, '')
}

/** The variable a build's own codebase reads a slot from ('' = that codebase has no slots). */
const slotVarOf = (store: Store, repo: string): string => guideSlotVar(guideOf(store, repo))

/** Every build node's project as the run reads it — the store alone, no git, so a tick that acts on nothing costs nothing. */
export function runBuildFacts(store: Store, graph: Graph): Map<string, RunBuildFact> {
  const facts = new Map<string, RunBuildFact>()
  for (const node of buildNodesInOrder(graph)) {
    const p = projectOfNode(store, node)
    // Each build reads its slot variable from its own codebase's worktree guide.
    const repo = buildRepo(store, graph, node)
    const slotVar = slotVarOf(store, repo)
    if (!p) {
      facts.set(node.id, { nodeId: node.id, key: '', title: node.title, entered: false, done: false, tickets: { total: 0, open: [], afkOpen: 0 }, auto: { enabled: false, paused: '', pausedDetail: '', waitingOnYou: false }, shipped: null, ended: '', branch: '', repo, slotVar, slot: '', planReady: false, planBuilding: false })
      continue
    }
    const mine = store.tickets.filter((t) => t.projectId === p.id && !isDraftTicket(t))
    const open = mine.filter((t) => !isFinishedStatus(t.status))
    const plan = p.runPlan
    const planReady = !!plan?.steps.some((s) => s.kind === 'implement') && runPlanProblems(store, p, plan).length === 0
    const auto = p.auto
    facts.set(node.id, {
      nodeId: node.id,
      key: p.key,
      title: p.title,
      entered: !!node.enteredAt,
      done: !!p.doneAt,
      tickets: {
        total: mine.length,
        // A review's advisory note (review:advisory) is for the human to read, never work a run waits on.
        open: open.filter((t) => !t.labels.includes(ADVISORY_LABEL)).map((t) => t.key),
        afkOpen: open.filter((t) => !heldFromAgents(p.mode, t)).length,
      },
      auto: {
        enabled: !!auto?.enabled,
        paused: auto?.enabled ? (auto.paused?.reason ?? '') : '',
        pausedDetail: auto?.enabled ? (auto.paused?.detail ?? '') : '',
        waitingOnYou: !!auto?.enabled && (!!auto.hitlWait || (auto.phase === 'gate' && !auto.gatePassed)),
      },
      shipped: auto?.shipped ? { at: auto.shipped.at, ok: auto.shipped.ok, why: auto.shipped.why, url: auto.shipped.url } : null,
      ended: !auto?.enabled ? (auto?.ended?.reason ?? '') : '',
      branch: p.integrationBranch.trim(),
      repo,
      slotVar,
      slot: slotVar ? (p.vars?.[slotVar] ?? '').trim() : '',
      planReady,
      planBuilding: !!p.runPlanBuild,
    })
  }
  return facts
}

// ── The view (GET /api/graphs/:id/run) ──────────────────────────────────────

export interface GraphRunView {
  graph: { id: string; key: string; title: string }
  on: boolean
  run: GraphRun | null
  nodes: GraphRunNodeView[]
  summary: GraphRunSummary
  /** The cuts the run stops on, for builds still to ship — what the Start confirmation names before anything runs. */
  plannedStops: Array<{ nodeId: string; name: string; reason: 'verify' | 'risk'; why: string }>
  /** Why Start is refused ('' = it would start). */
  blocked: string
  /** A slot variable its builds' codebases read ('' = none of them has slots: every fork starts). Each build reads its own codebase's. */
  slotVar: string
}

export function graphRunView(store: Store, graph: Graph): GraphRunView {
  const facts = runBuildFacts(store, graph)
  const nodes = graphRunNodes(graph, graph.run, facts)
  return {
    graph: { id: graph.id, key: graph.key, title: graph.title },
    on: !!graph.run?.enabled,
    run: graph.run,
    nodes,
    summary: graphRunSummary(nodes),
    plannedStops: graph.edges
      .filter((e) => edgeStops(e))
      .map((e) => ({ e, n: nodes.find((n) => n.nodeId === e.to) }))
      .filter((x): x is { e: (typeof graph.edges)[number]; n: GraphRunNodeView } => !!x.n && x.n.state !== 'shipped' && x.n.state !== 'running')
      .map(({ e, n }) => ({ nodeId: n.nodeId, name: n.projectKey ?? n.title, reason: e.reason as 'verify' | 'risk', why: e.why })),
    blocked: graphRunBlocker(graph, nodes),
    slotVar: [...facts.values()].find((f) => f.slotVar)?.slotVar ?? '',
  }
}

// ── The buttons (POST /api/graphs/:id/run) ──────────────────────────────────

const conflict = (statusMessage: string) => createError({ statusCode: 409, statusMessage })
const bad = (statusMessage: string) => createError({ statusCode: 400, statusMessage })

/**
 * POST /api/graphs/:id/run — one of:
 *   {}  or {planner?: 'runplan' | 'loop'}   start (409 with why when it can't)
 *   {stop: true}                            off now: nothing further is started; builds whose runs are on finish by themselves
 *   {continue: nodeId}                      pass the stop standing before that build
 *   {retry: nodeId}                         clear what that build is held on, or start a fork left unstarted, or run again a build that ended without a push
 *   {mergeDown: nodeId}                     that build moved: every build below it takes it in, is gated and pushed
 * Anything else in the body is a 400.
 */
export function postGraphRun(graphRef: string | undefined, raw: unknown): GraphRunView {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const known = ['planner', 'stop', 'continue', 'retry', 'mergeDown']
  const stray = Object.keys(body).filter((k) => !known.includes(k))
  if (stray.length) throw bad(`unknown field${stray.length === 1 ? '' : 's'} ${stray.join(', ')} — send {} to start, or one of {stop}, {continue: nodeId}, {retry: nodeId}, {mergeDown: nodeId}`)
  const store = loadStore()
  const graph = findGraph(store, graphRef)
  const at = now()
  const nodeOf = (v: unknown): GraphNode => {
    const node = findGraphNode(graph, typeof v === 'string' ? v : undefined)
    if (node.mode !== 'standard') throw bad(`${node.title || node.id} isn't a build — a graph's run starts builds`)
    return node
  }

  if (body.stop === true) {
    if (!graph.run?.enabled) throw conflict(`${graph.key}'s run is off`)
    graph.run.enabled = false
    graph.run.ended = { reason: 'stopped', at }
    logGraphRun(graph.run, at, '', 'stopped', 'stopped by hand — builds whose runs are on finish by themselves')
  } else if (body.continue !== undefined) {
    const node = nodeOf(body.continue)
    if (!graph.run?.enabled) throw conflict(`${graph.key}'s run is off — start it first`)
    const view = graphRunView(store, graph).nodes.find((n) => n.nodeId === node.id)
    if (view?.state !== 'stopped') throw conflict(`no stop stands before ${view?.projectKey ?? node.title} — it is ${view?.state ?? 'not in the run'}`)
    graph.run.passed[node.id] = at
    logGraphRun(graph.run, at, node.id, 'continued', view.why)
  } else if (body.retry !== undefined) {
    const node = nodeOf(body.retry)
    if (!graph.run) throw conflict(`${graph.key} has no run`)
    const rn = runNodeOf(graph.run, node.id)
    const view = graphRunView(store, graph).nodes.find((n) => n.nodeId === node.id)
    if (view?.action !== 'retry') throw conflict(`nothing to retry on ${view?.projectKey ?? node.title} — it is ${view?.state ?? 'not in the run'}`)
    if (view.state === 'unshipped') {
      // Run it again from the top of the start: its branch takes the upstream in once more, its plan is checked, its run started.
      Object.assign(rn, { startedAt: '', syncedAt: '', planning: null })
    }
    // A red or unreported gate runs again; a failed push is pushed again.
    if (rn.mergeDown && rn.hold?.reason === 'checks') rn.mergeDown.step = 'check'
    rn.hold = null
    rn.skipped = null
    rn.slotChecked = false
    if (rn.planning && !projectOfNode(store, node)?.runPlanBuild) rn.planning = null
    logGraphRun(graph.run, at, node.id, 'retried', view.why)
  } else if (body.mergeDown !== undefined) {
    const node = nodeOf(body.mergeDown)
    const from = projectOfNode(store, node)
    if (!from) throw conflict(`${node.title || 'That build'} has no project yet — nothing to merge down`)
    const below = buildsBelow(graph, node.id)
    if (!below.length) throw conflict(`no build comes after ${from.key} — nothing to merge it down into`)
    const run = (graph.run ??= { ...newGraphRun(at, 'runplan'), enabled: false, ended: null })
    const marked: string[] = []
    for (const b of below) {
      const p = projectOfNode(store, b)
      if (!p?.integrationBranch.trim()) continue
      const rn = runNodeOf(run, b.id)
      if (rn.mergeDown) continue
      const up = upstreamBuilds(graph, b.id)[0]
      rn.mergeDown = { from: (up && projectOfNode(store, up)?.key) || from.key, at, step: 'owed', sweep: '' }
      rn.hold = null
      marked.push(p.key)
    }
    if (!marked.length) throw conflict(`every build below ${from.key} is already being merged down, or has no integration branch yet`)
    logGraphRun(run, at, node.id, 'merge-down-asked', `${from.key} → ${marked.join(', ')}`)
  } else {
    const view = graphRunView(store, graph)
    if (view.blocked) throw conflict(view.blocked)
    graph.run = newGraphRun(at, body.planner === 'loop' ? 'loop' : 'runplan', graph.run)
    logGraphRun(graph.run, at, '', 'started', `${view.summary.total - view.summary.shipped} build${view.summary.total - view.summary.shipped === 1 ? '' : 's'} to go, planned by ${graph.run.planner === 'loop' ? 'the plain loop' : 'a run-plan session each'}`)
  }
  graph.updatedAt = at
  saveStore(store)
  void advanceGraphRun(graph.id)
  return graphRunView(store, graph)
}

// ── The tick ────────────────────────────────────────────────────────────────

/** The graphs the tick has something to do for: a run on, or a merge-down in flight. */
export function graphsToAdvance(store: Store): string[] {
  return store.graphs.filter((g) => g.run && (g.run.enabled || Object.values(g.run.nodes).some((n) => n.mergeDown))).map((g) => g.id)
}

/** Mutate a graph's run under a fresh store and save. False from `fn` = nothing to save. */
function updateRun(graphId: string, fn: (run: GraphRun, graph: Graph, store: Store) => void | false): void {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  if (!graph?.run) return
  if (fn(graph.run, graph, store) === false) return
  graph.updatedAt = now()
  saveStore(store)
}

const holdNode = (graphId: string, nodeId: string, reason: GraphRunHoldReason, detail: string) =>
  updateRun(graphId, (run) => {
    const rn = runNodeOf(run, nodeId)
    const at = now()
    rn.hold = { reason, detail: detail.slice(0, 500), at }
    logGraphRun(run, at, nodeId, 'held', `${reason}: ${detail}`)
  })

const advancing = new Set<string>()

/** One tick of a graph's run: merge-downs first (they hold nothing else), then one step for each build the run is starting, then the end. Never throws. */
export async function advanceGraphRun(graphId: string): Promise<void> {
  if (advancing.has(graphId)) return
  advancing.add(graphId)
  try {
    await mergeDownTick(graphId)
    await startTick(graphId)
    endIfComplete(graphId)
  } catch (err) {
    console.error(`[jticket] graph run tick failed for ${graphId}:`, err)
  } finally {
    advancing.delete(graphId)
  }
}

async function startTick(graphId: string): Promise<void> {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  if (!graph?.run?.enabled) return
  const views = graphRunNodes(graph, graph.run, runBuildFacts(store, graph))
  for (const view of views) {
    // A hold the rules found (no tickets, no branch to cut from, a plan session that left no plan) is written down once.
    if (view.step?.kind === 'hold' && !graph.run.nodes[view.nodeId]?.hold) holdNode(graphId, view.nodeId, view.step.reason, view.step.detail)
    else if (view.state === 'starting' && view.step && view.step.kind !== 'hold') await runStep(graphId, view.nodeId, view.step)
  }
}

/** The build's project, read fresh. */
function load(graphId: string, nodeId: string): { store: Store; graph: Graph; node: GraphNode; project: Project | undefined } | null {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  const node = graph?.nodes.find((n) => n.id === nodeId)
  if (!graph || !node) return null
  return { store, graph, node, project: projectOfNode(store, node) }
}

async function runStep(graphId: string, nodeId: string, step: Exclude<GraphRunStep, { kind: 'hold' }>): Promise<void> {
  const at = () => now()
  try {
    if (step.kind === 'enter') {
      // stackOn null = nothing before it: leave the node's stored choice as it is.
      await enterGraphNode(graphId, nodeId, { note: "Moved on by the graph's run.", ...(step.stackOn ? { stackOn: step.stackOn } : {}) })
      updateRun(graphId, (run) => logGraphRun(run, at(), nodeId, 'entered'))
      return
    }
    const got = load(graphId, nodeId)
    if (!got?.project) return
    const { project } = got

    if (step.kind === 'cut') {
      const answer = await cutIntegrationBranch(project, { base: step.base || undefined })
      updateRun(graphId, (run, graph, store) => {
        const fresh = store.projects.find((p) => p.id === project.id)
        if (fresh) applyCut(fresh, answer.record, at())
        const node = graph.nodes.find((n) => n.id === nodeId)
        const up = upstreamBuilds(graph, nodeId)[0]
        if (node && up && !node.stackOn) node.stackOn = up.id
        // Cut from the upstream's tip: there is nothing more to take in.
        const rn = runNodeOf(run, nodeId)
        rn.syncedAt = at()
        rn.syncedFrom = step.base
        logGraphRun(run, at(), nodeId, 'cut', `${answer.branch}${step.base ? ` from ${step.base}` : ''}`)
      })
      return
    }

    if (step.kind === 'sync') {
      const answer = await syncIntegrationBranch(project.id)
      if (!answer.ok) return holdNode(graphId, nodeId, 'sync', syncProblem(project.key, answer))
      updateRun(graphId, (run) => {
        const rn = runNodeOf(run, nodeId)
        rn.syncedAt = at()
        rn.syncedFrom = answer.from
        logGraphRun(run, at(), nodeId, 'synced', `took ${answer.from} in`)
      })
      return
    }

    if (step.kind === 'slot') return await giveSlot(graphId, nodeId, step)

    if (step.kind === 'plan') {
      const { agent } = await startRunPlanBuild(project.id, { rider: GRAPH_RUN_PLAN_RIDER })
      updateRun(graphId, (run) => {
        runNodeOf(run, nodeId).planning = { agent, since: at() }
        logGraphRun(run, at(), nodeId, 'planning', `a run-plan session (${agent}) is writing ${project.key}'s plan`)
      })
      return
    }

    if (step.kind === 'wait-plan') {
      // The session's own report takes the mark off. One herdr no longer lists never will: take it off, so the next tick reads what it left.
      const mark = project.runPlanBuild
      const agents = mark ? await herdrAgents() : null
      if (mark && agents && !agents.has(mark.agent)) {
        const store = loadStore()
        const fresh = store.projects.find((p) => p.id === project.id)
        if (fresh?.runPlanBuild?.agent === mark.agent) {
          clearRunPlanBuild(store, fresh)
          saveStore(store)
        }
        // A plan the operator had built by hand has no session of the run's: remember one was out, so no plan reads as a hold.
        updateRun(graphId, (run) => {
          const rn = runNodeOf(run, nodeId)
          if (rn.planning) return false
          rn.planning = { agent: mark.agent, since: mark.startedAt }
        })
      }
      return
    }

    if (step.kind === 'start') {
      const store = loadStore()
      const fresh = store.projects.find((p) => p.id === project.id)
      const graph = store.graphs.find((g) => g.id === graphId)
      if (!fresh || !graph?.run?.enabled || fresh.auto?.enabled) return
      // The checks the jButton's own start makes (server/api/projects/[id]/auto.post.ts).
      const blocked = autoModeBlocker(store, fresh)
      if (blocked) return holdNode(graphId, nodeId, 'start', blocked)
      const plan = step.plan ? fresh.runPlan : undefined
      if (plan) {
        const problems = runPlanProblems(store, fresh, plan)
        if (problems.length) return holdNode(graphId, nodeId, 'start', `${fresh.key}'s run plan can't run as built: ${problems.map((p) => p.message).join(' ')}`)
      }
      setAutoMode(store, fresh, { enabled: true, plan: plan ?? undefined })
      const rn = runNodeOf(graph.run, nodeId)
      rn.startedAt = at()
      rn.planning = null
      logGraphRun(graph.run, rn.startedAt, nodeId, 'started', plan ? `${fresh.key}'s run plan` : `${fresh.key}'s loop`)
      graph.updatedAt = rn.startedAt
      saveStore(store)
      void advanceAutoLoop(fresh.id)
    }
  } catch (err) {
    const reason: GraphRunHoldReason = step.kind === 'cut' ? 'branch' : step.kind === 'wait-plan' ? 'plan' : step.kind === 'slot' ? 'no-slot' : step.kind
    holdNode(graphId, nodeId, reason, errText(err))
  }
}

function syncProblem(key: string, answer: Awaited<ReturnType<typeof syncIntegrationBranch>>): string {
  const o = answer.outcome
  if (o.ok) return ''
  if (o.reason === 'conflict') return `taking ${answer.from} into ${key}'s branch conflicts in ${o.conflictFiles.slice(0, 8).join(', ')}${o.conflictFiles.length > 8 ? ` and ${o.conflictFiles.length - 8} more` : ''} — nothing was moved; merge it by hand, then Retry`
  if (o.reason === 'dirty-worktree') return `${key}'s branch is checked out in ${o.worktree} with uncommitted changes — nothing was moved; commit or clear them, then Retry`
  return `${key}'s branch couldn't take ${answer.from} in: ${(o as { detail?: string }).detail ?? o.reason}`
}

/**
 * A build's slot: the one its upstream holds (the main line keeps one slot
 * down the whole graph, within one codebase), else the first free or idle one
 * of its own codebase. With none free, the
 * main line is held for the operator; a fork is left unstarted and nobody
 * waits on it. A codebase whose slots jTicket can't read starts the build
 * with none, as Move on does.
 */
async function giveSlot(graphId: string, nodeId: string, step: Extract<GraphRunStep, { kind: 'slot' }>): Promise<void> {
  const got = load(graphId, nodeId)
  if (!got?.project) return
  const slotVar = slotVarOf(got.store, buildRepo(got.store, got.graph, got.node))
  const offer = step.inherit ? null : await buildSlot(got.store, got.graph, got.node)
  updateRun(graphId, (run, graph, store) => {
    const project = projectOfNode(store, graph.nodes.find((n) => n.id === nodeId)!)
    if (!project) return false
    const rn = runNodeOf(run, nodeId)
    const at = now()
    if (step.inherit) {
      const merged = mergeProjectVars(project.vars, { [slotVar]: step.inherit })
      if (merged.problems.length) {
        rn.hold = { reason: 'no-slot', detail: merged.problems[0]!, at }
        return
      }
      project.vars = merged.vars
      project.updatedAt = at
      rn.slot = { slotVar, value: step.inherit, from: 'upstream' }
      rn.slotChecked = true
      logGraphRun(run, at, nodeId, 'slot', `${project.key} takes over ${slotVar} = ${step.inherit} from the build before it`)
      return
    }
    if (!offer || !offer.slots.length) {
      rn.slotChecked = true
      logGraphRun(run, at, nodeId, 'slot', offer?.summary || `jTicket can't read this codebase's slots — ${project.key} starts without one`)
      return
    }
    const pick = offer.proposed
    if (!pick) {
      const why = `no slot is free or idle (${offer.slots.map((s) => `${s.name}: ${s.why}`).join('; ')})`
      if (step.mainLine) rn.hold = { reason: 'no-slot', detail: `${project.key} has no slot: ${why} — free one, or set ${offer.slotVar} on it, then Retry`, at }
      else rn.skipped = { why: `not started: ${why} — the main line carries on; Retry starts it once a slot is free, or set ${offer.slotVar} on ${project.key}`, at }
      logGraphRun(run, at, nodeId, step.mainLine ? 'held' : 'skipped', why)
      return
    }
    const { slot, problem } = setSlotVar(project, offer, pick.value)
    if (!slot) {
      rn.hold = { reason: 'no-slot', detail: problem, at }
      return
    }
    rn.slot = { ...slot, from: 'fleet' }
    rn.slotChecked = true
    logGraphRun(run, at, nodeId, 'slot', `${project.key} takes ${pick.name} (${pick.why})`)
  })
}

/** The tick's last word: tell the operator what the run newly stands still on, and end a run whose builds have all shipped. */
function endIfComplete(graphId: string): void {
  const notices: Notice[] = []
  updateRun(graphId, (run, graph, store) => {
    if (!run.enabled) return false
    const nodes = graphRunNodes(graph, run, runBuildFacts(store, graph))
    const path = graphUrl(graph.key)
    const notice = (title: string, body: string, attention: boolean, nodeId = ''): Notice => ({
      category: attention ? 'waiting' : 'run',
      title,
      subtitle: graph.title || graph.key,
      body,
      group: `graph-${graph.key}`,
      attention,
      click: { path: nodeId ? graphUrl(graph.key, nodeId) : path },
    })
    const { tell, told } = graphRunTellings(graph.key, nodes, run.told)
    const toldChanged = JSON.stringify(told) !== JSON.stringify(run.told)
    run.told = told
    for (const t of tell) notices.push(notice(t.title, t.body, true, t.nodeId))
    if (!graphRunSummary(nodes).complete) return toldChanged ? undefined : false
    const at = now()
    run.enabled = false
    run.ended = { reason: 'complete', at }
    logGraphRun(run, at, '', 'complete', `every build of ${graph.key} has shipped`)
    notices.push(notice(`${graph.key} finished`, `Every build has shipped — ${nodes.length} stacked PR${nodes.length === 1 ? '' : 's'} open.`, false))
  })
  notifyNow(notices)
}

// ── Merge-down ──────────────────────────────────────────────────────────────

/**
 * The gate sweep a merge-down sends: nothing to merge — the upstream's work
 * was just merged into this build's branch by jTicket — so the check is the
 * whole job. Stands in for the merge template, like a run's own gate sweep.
 * A codebase capped at light checks gets a light check of what that merge
 * brought in, never its whole gate.
 */
export function mergeDownSweepPrompt(projectKey: string, branch: string, repo: string, from: string, ceiling: VerifyCeiling = 'full'): string {
  if (ceiling === 'light') {
    return (
      `Run a light check on ${projectKey}'s integration branch ${branch} (repo ${repo}) — nothing to merge: ${from}, the build it is stacked on, changed after ${projectKey} was built, and jTicket has just merged ${from}'s branch into ${branch} locally, so this tip is not pushed until it has passed. ` +
      `This codebase never runs a whole test suite: the files that merge brought in (git -C <worktree> diff --name-only HEAD^1 HEAD for a merge commit, or the commits ${from} added for a fast-forward) stand for "the PRs you just merged" below. ` +
      `Do not merge, rebase or push anything, and leave any open PR alone. Everything stays local.`
    )
  }
  return (
    `Run the full gate on ${projectKey}'s integration branch ${branch} (repo ${repo}) — nothing to merge: ${from}, the build it is stacked on, changed after ${projectKey} was built, and jTicket has just merged ${from}'s branch into ${branch} locally, so this tip has not passed the codebase's whole gate yet and it is not pushed until it has. ` +
    `Do not merge, rebase or push anything, and leave any open PR alone. Everything stays local.`
  )
}

async function mergeDownTick(graphId: string): Promise<void> {
  // A build that shipped again while the run is on owes the builds below it.
  updateRun(graphId, (run, graph, store) => {
    if (!run.enabled) return false
    const owed = mergeDownsOwed(graph, run, runBuildFacts(store, graph))
    if (!owed.length) return false
    const at = now()
    for (const o of owed) {
      runNodeOf(run, o.nodeId).mergeDown = { from: o.from, at, step: 'owed', sweep: '' }
      logGraphRun(run, at, o.nodeId, 'merge-down-owed', `${o.from} moved after this build took it in`)
    }
  })

  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  if (!graph?.run) return
  for (const node of buildNodesInOrder(graph)) {
    const rn = graph.run.nodes[node.id]
    if (!rn?.mergeDown || rn.hold) continue
    // Top down: a build takes its upstream in only once the upstream has taken its own.
    const up = upstreamBuilds(graph, node.id)[0]
    if (up && graph.run.nodes[up.id]?.mergeDown) continue
    const project = projectOfNode(store, node)
    const upProject = up ? projectOfNode(store, up) : undefined
    // Never under a live run: its own, or the one still moving the branch it would take in.
    if (!project || project.auto?.enabled || upProject?.auto?.enabled) continue
    await mergeDownStep(graphId, node.id, project, rn)
  }
}

async function mergeDownStep(graphId: string, nodeId: string, project: Project, rn: GraphRunNode): Promise<void> {
  const md = rn.mergeDown!
  const finish = (detail: string, pushed: boolean) =>
    updateRun(graphId, (run) => {
      const n = runNodeOf(run, nodeId)
      const at = now()
      n.mergeDown = null
      n.syncedAt = at
      if (pushed) n.mergedDownAt = at
      logGraphRun(run, at, nodeId, pushed ? 'merged-down' : 'merge-down-nothing', detail)
    })
  const step = (to: 'check' | 'checking' | 'push', sweep = md.sweep) =>
    updateRun(graphId, (run) => {
      const n = runNodeOf(run, nodeId)
      if (!n.mergeDown) return false
      n.mergeDown = { ...n.mergeDown, step: to, sweep }
    })
  try {
    if (md.step === 'owed') {
      const answer = await syncIntegrationBranch(project.id)
      if (!answer.ok) return holdNode(graphId, nodeId, 'sync', syncProblem(project.key, answer))
      if (answer.outcome.ok && answer.outcome.before === answer.outcome.after) return finish(`${project.key} already had ${answer.from}`, false)
      updateRun(graphId, (run) => logGraphRun(run, now(), nodeId, 'merge-down-merged', `took ${answer.from} into ${project.integrationBranch}`))
      return step('check')
    }
    if (md.step === 'check') {
      // The sweep's id is its dispatch time; its report echoes it, and is kept as the tip's gate with the build's run off (recordMergeReport).
      const id = now()
      const tip = (await integrationTip(project)) ?? ''
      const store = loadStore()
      const fresh = store.projects.find((p) => p.id === project.id)
      if (!fresh || fresh.auto?.enabled) return
      fresh.auto = fresh.auto ?? { ...newAutoLoop(id), enabled: false }
      const ceiling = verifyCeilingFor(store, fresh)
      fresh.auto.tipGate = sweepOutGate(fresh.auto.tipGate, id, tip, ceiling)
      fresh.updatedAt = id
      saveStore(store)
      step('checking', id)
      const prompt = `${mergeDownSweepPrompt(fresh.key, fresh.integrationBranch, projectRepoPath(fresh), md.from, ceiling)} ${mergeReportInstruction(fresh.key, { level: ceiling, gateSweep: true, sweep: id })}`
      await dispatchMergeSession(fresh, prompt, { model: MERGE_MODEL, effort: MERGE_EFFORT })
      updateRun(graphId, (run) => logGraphRun(run, now(), nodeId, 'merge-down-gate', `${ceiling === 'light' ? 'a light check' : 'the full gate'} is running on ${fresh.integrationBranch}`))
      return
    }
    if (md.step === 'checking') {
      const gate = project.auto?.tipGate ?? null
      if (gate?.sweepOut === md.sweep) {
        // Still out. One silent past a merge sweep's own limit is held, not waited on for ever.
        if (Date.now() - Date.parse(md.sweep) > MERGE_STALL_MS) holdNode(graphId, nodeId, 'checks', `the gate sweep on ${project.key}'s merged tip went out at ${md.sweep} and never reported — Retry runs it again`)
        return
      }
      const blocker = shipBlocker(gate, await integrationTip(project), verifyCeilingFor(loadStore(), project))
      if (blocker || gate?.status !== 'green') {
        return holdNode(graphId, nodeId, 'checks', `${project.key} took ${md.from} in, and ${blocker ?? `the merged tip's check is ${gate?.status ?? 'missing'}`} — not pushed. Fix the tip (its fix tickets are on ${project.key}; its jButton works them), then Retry runs the gate again`)
      }
      return step('push')
    }
    if (md.step === 'push') {
      try {
        const pr = await openRollupPr(loadStore(), project)
        return finish(`${project.key} took ${md.from} in, passed the gate and was pushed${pr.url ? ` — ${pr.url}` : ''}`, true)
      } catch (err: any) {
        // Pushed, with nothing ahead of its base to open a PR for: not a failure.
        if (err?.data?.nothing === true) return finish(`${project.key} took ${md.from} in and was pushed`, true)
        return holdNode(graphId, nodeId, 'push', `${project.key} took ${md.from} in and passed the gate, but the push failed: ${errText(err)}`)
      }
    }
  } catch (err) {
    holdNode(graphId, nodeId, md.step === 'owed' ? 'sync' : 'checks', errText(err))
  }
}
