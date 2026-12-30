// A graph's run on the server (the rules are app/utils/graphRun.ts): the
// facts it reads off each build's project, the buttons (start, stop, continue,
// retry, merge down), and the tick — one step per build per tick, each step
// what the operator did by hand between builds:
//
//   enter   Move on into the node (enterGraphNode), stacked on the build before
//   cut     its integration branch, from the upstream's, when it has none
//   sync    Sync from upstream (syncIntegrationBranch): a local merge
//   converge  a build that brings several together: the next lane's pull request merged into its branch (converge.ts)
//   slot    one of the run's: the one it keeps, or another beside the builds still running
//   plan    one `/jrunplan` session writes its run plan, told nobody is there
//   start   its run plan (or the jButton's loop) is started
//
// From there the build is its own run's: it ends with its whole-branch final
// review, its push and its stacked roll-up PR, and the next tick reads that it
// shipped. The run pushes nothing itself except a merge-down — a build below a
// fix, re-merged, gated and pushed — and a convergence's branch, which GitHub
// merges its lanes into. What each pull request says of its release is kept
// right by releaseTick (releases.ts), after the run has ended too.
//
// Before any of it, for a run with open HITL tickets to ask about: the
// questions (questionsTick) — one session asks the operator, and no build is
// touched until it reports (postGraphQuestions).
//
// Every step re-reads the store before it writes (git, gh and herdr take
// seconds, and other writers save meanwhile) and is safe to repeat: a tick cut
// short by a restart is the next tick's reading. A step that fails holds the
// build (`hold`, cleared by Retry) and never the builds beside it.
import { newGraphRunQuestions, questionsOpen, questionsStep, questionsText, readQuestionsReport, type GraphQuestion, type GraphQuestionsNow } from '../../app/utils/graphQuestions'
import {
  buildNodesInOrder,
  buildsBelow,
  buildsToStart,
  graphForks,
  graphRunBlocker,
  graphRunNodes,
  graphRunSummary,
  graphRunTellings,
  logGraphRun,
  mergeDownsOwed,
  newGraphRun,
  openTicketStops,
  ownSlotBuilds,
  questionTickets,
  runNodeOf,
  takesIn,
  upstreamBuilds,
  type GraphHoldTicket,
  type GraphRun,
  type GraphRunHoldReason,
  type GraphRunNode,
  type GraphRunNodeView,
  type GraphRunStep,
  type GraphRunStop,
  type GraphRunSummary,
  type OwnSlotBuild,
  type RunBuildFact,
} from '../../app/utils/graphRun'
import { CONTRACT_LABEL, DECISIONS_LABEL } from '../../app/utils/contractMarks'
import { decidingNow, decisionsDue } from '../../app/utils/contractPage'
import { advanceContract } from './contractPage'
import { alsoTakes, graphUrl, holdsRelease, lanesInto, noSharedBase, stackBase, type Graph, type GraphNode } from '../../app/utils/graphs'
import type { Notice } from '../../app/utils/notifications'
import { ADVISORY_LABEL } from '../../app/utils/reviewFindings'
import { notifyNow } from './notify'
import { MERGE_STALL_MS, awakeSince, newAutoLoop, pauseNeedsYou, shipBlocker, sweepOutGate } from '../../app/utils/autoLoop'
import { guideSlotVar, unknownSlotProblem, findSlot, uncommittedFiles, type SlotCandidate } from '../../app/utils/fleetSlots'
import { newGraphRunSlots, releaseExtra, repickSlot, type GraphRunSlots } from '../../app/utils/graphSlots'
import { openBlockerKeys } from '../../app/utils/hitlHold'
import { heldFromAgents, waitsOnHuman } from '../../app/utils/prompts'
import { ticketSteps, withTicketsAtEnd, type RunPlan } from '../../app/utils/runPlan'
import { isDraftTicket } from '../../app/utils/ticketDraft'
import { advanceAutoLoop, autoModeBlocker, herdrAgents, integrationTip, mergeReportInstruction, planTickets, runPlanProblems, setAutoMode } from './autoLoop'
import { lastWake } from './keepAwake'
import { closeQuestionsPane, sendGraphQuestions } from './graphQuestions'
import { enterGraphNode, findGraph, findGraphNode, guideOf, projectOfNode } from './graphs'
import { projectRepoPath, verifyCeilingFor } from './codebases'
import type { VerifyCeiling } from '../../app/utils/runPlan'
import { dispatchMergeSession, dispatchProjectSession } from './herdrDispatch'
import { convergeLane, convergePrompt, mergeLane } from './converge'
import { applyCut, cutIntegrationBranch } from './integrationCut'
import { syncIntegrationBranch } from './integrationBase'
import { MERGE_EFFORT, MERGE_MODEL } from './models'
import { openRollupPr } from './rollupPr'
import { graphReleases, noticeSignature, rollupNotice, writeNotice, type GraphRelease } from './releases'
import { clearRunPlanBuild, startRunPlanBuild } from './runPlanBuild'
import { graphRunsWithoutSlot, graphSlotsInUse, placeInSlot, takeGraphSlot } from './graphLease'
import { tellSlotMove } from './slotGate'
import { readSlots } from './slotReads'
import { knownFlakesFor } from './gateIssues'
import { isFinishedStatus, loadStore, now, saveStore, type Project, type Store, type Ticket } from './store'

const errText = (err: any): string => String(err?.statusMessage ?? err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 400)

/**
 * What a graph's run adds to a build's run-plan hand-off: nobody is at the
 * keyboard, so nothing is asked and no split proposed — the cut into builds was
 * made when the ticket plan was approved. A HITL ticket is left out unless it
 * blocks AFK work, and only the operator adds a gate: /jrunplan's own rules.
 */
export const GRAPH_RUN_PLAN_RIDER =
  "Its graph's run is planning this build, nobody is at the keyboard: ask nothing, propose no split, add no gate. HITL tickets stay out, named in your closing line; one that blocks AFK work goes last, then what it blocks."

// ── Facts ───────────────────────────────────────────────────────────────────

/** The variable the graph's codebase reads a slot from ('' = it has no slots). */
export const graphSlotVar = (store: Store, graph: Graph): string => guideSlotVar(guideOf(store, graph))

/** Every build node's project as the run reads it — the store alone, no git, so a tick that acts on nothing costs nothing. */
export function runBuildFacts(store: Store, graph: Graph): Map<string, RunBuildFact> {
  const slotVar = graphSlotVar(store, graph)
  const facts = new Map<string, RunBuildFact>()
  const members = new Map(graph.nodes.flatMap((n) => projectOfNode(store, n) ?? []).map((p) => [p.id, p]))
  const byId = new Map(store.tickets.map((t) => [t.id, t]))
  // `paused` is left out on purpose (GraphHoldTicket).
  const holdTicket = (p: Project, t: Ticket): GraphHoldTicket => ({ key: t.key, project: p.key, status: t.status, hitl: waitsOnHuman(p.mode, t), blockers: openBlockerKeys(t, byId), title: t.title, labels: t.labels })
  const memberTickets = new Map(store.tickets.filter((t) => members.has(t.projectId ?? '')).map((t) => [t.key, t]))
  for (const node of buildNodesInOrder(graph)) {
    const p = projectOfNode(store, node)
    if (!p) {
      facts.set(node.id, { nodeId: node.id, key: '', title: node.title, entered: false, done: false, tickets: { total: 0, open: [], afkOpen: 0 }, auto: { enabled: false, paused: '', pausedDetail: '', waitingOnYou: false }, shipped: null, ended: '', branch: '', slot: '', planReady: false, planBuilding: false })
      continue
    }
    const mine = store.tickets.filter((t) => t.projectId === p.id && !isDraftTicket(t))
    const open = mine.filter((t) => !isFinishedStatus(t.status))
    const openTickets = open.map((t) => holdTicket(p, t))
    const approvals = mine.filter((t) => t.labels.includes(CONTRACT_LABEL))
    const plan = p.runPlan
    const planReady = !!plan?.steps.some((s) => s.kind === 'implement') && runPlanProblems(store, p, plan).length === 0
    const auto = p.auto
    const deciding = decisionsDue(mine) ? decidingNow(p.contract) : null
    // Decisions opened again after the contract was written hold what comes after it, as its approval does.
    const unsettled = open.filter((t) => t.labels.includes(DECISIONS_LABEL))
    facts.set(node.id, {
      nodeId: node.id,
      key: p.key,
      title: p.title,
      entered: !!node.enteredAt,
      done: !!p.doneAt,
      tickets: {
        total: mine.length,
        // A review's advisory note (review:advisory) is for the human to read: not in what they are told is open.
        // Nor are a contract's decisions and approval, which have notices of their own.
        open: open.filter((t) => !t.labels.includes(ADVISORY_LABEL) && !t.labels.includes(CONTRACT_LABEL) && !t.labels.includes(DECISIONS_LABEL)).map((t) => t.key),
        afkOpen: open.filter((t) => !heldFromAgents(p.mode, t)).length,
      },
      auto: {
        enabled: !!auto?.enabled,
        paused: auto?.enabled ? (auto.paused?.reason ?? '') : '',
        pausedDetail: auto?.enabled ? (auto.paused?.detail ?? '') : '',
        waitingOnYou: !!auto?.enabled && (!!deciding?.needsYou || !!auto.hitlWait || (auto.phase === 'gate' && !auto.gatePassed) || pauseNeedsYou(auto)),
      },
      ...(approvals.length || unsettled.length ? { contract: [...unsettled, ...approvals.filter((t) => !isFinishedStatus(t.status))].map((t) => t.key) } : {}),
      ...(deciding ? { deciding } : {}),
      openTickets,
      // What another project of the graph left open that this one's own work waits on.
      waitsBehind: [...new Set(openTickets.flatMap((t) => t.blockers))].flatMap((key) => {
        const t = memberTickets.get(key)
        const owner = t && members.get(t.projectId ?? '')
        return t && owner && owner.id !== p.id ? [holdTicket(owner, t)] : []
      }),
      shipped: auto?.shipped ? { at: auto.shipped.at, ok: auto.shipped.ok, why: auto.shipped.why, url: auto.shipped.url } : null,
      ended: !auto?.enabled ? (auto?.ended?.reason ?? '') : '',
      branch: p.integrationBranch.trim(),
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
  /**
   * Where the run stops, for builds still to ship, as far as it can be known
   * before anything runs — what the Start confirmation names: the open HITL
   * tickets that hold later work (`hitl`), and what an AFK ticket already stops
   * (`upstream-open`: its build has shipped, or is none). A contract to approve
   * is in `contracts`; what holds a release holds no build (`releases`).
   * `why` names the tickets, which stop it only if still open by then.
   */
  plannedStops: Array<{ nodeId: string; name: string; reason: Exclude<GraphRunStop['kind'], 'upstream-unshipped'>; why: string }>
  /** The contracts the operator has still to approve: the build, and the tickets that say so. */
  contracts: Array<{ nodeId: string; name: string; title: string; tickets: string[] }>
  /** The pull requests the graph goes out in, each after what it is built on, with what holds each. */
  releases: GraphRelease[]
  /** Why Start is refused ('' = it would start). */
  blocked: string
  /** The codebase's slot variable ('' = it has no slots). */
  slotVar: string
  /** Several of its builds can be ready at once: what slots beside the run's own are for. */
  forks: boolean
  /** The questions before the first build. */
  questions: GraphQuestionsNow
}

export function graphRunView(store: Store, graph: Graph): GraphRunView {
  const slotVar = graphSlotVar(store, graph)
  const facts = runBuildFacts(store, graph)
  const nodes = graphRunNodes(graph, graph.run, facts, { slotVar })
  const toStart = nodes.filter((n) => n.state !== 'shipped' && n.state !== 'running')
  return {
    graph: { id: graph.id, key: graph.key, title: graph.title },
    on: !!graph.run?.enabled,
    run: graph.run,
    nodes,
    summary: graphRunSummary(nodes),
    plannedStops: [
      // Not a build whose upstreams share none: the run never starts it.
      ...toStart
        .filter((n) => !noSharedBase(graph, n.nodeId))
        .flatMap((n) => openTicketStops(graph, graph.nodes.find((x) => x.id === n.nodeId)!, facts)
          // AFK work still to be done by a run is no stop yet.
          .filter((s) => s.kind === 'hitl' || n.state === 'stopped')
          .map((s) => ({ nodeId: n.nodeId, name: n.projectKey ?? n.title, reason: s.kind as 'hitl' | 'upstream-open', why: s.detail }))),
    ],
    contracts: nodes.flatMap((n) => { const f = facts.get(n.nodeId); return f?.contract?.length ? [{ nodeId: n.nodeId, name: f.key, title: f.title, tickets: f.contract }] : [] }),
    releases: graphReleases(store, graph),
    blocked: graphRunBlocker(graph, nodes),
    slotVar,
    forks: graphForks(graph, facts),
    questions: questionsView(graph, facts),
  }
}

function questionsView(graph: Graph, facts: Map<string, RunBuildFact>): GraphQuestionsNow {
  const q = graph.run?.enabled ? graph.run.questions : null
  const open = questionsOpen(q)
  return {
    // Once a run's questions are over it asks nothing more.
    tickets: graph.run?.enabled && !open ? [] : questionTickets(graph, facts),
    text: questionsText(q),
    held: open && !!q.hold,
    agent: open && !q.hold ? (q.session?.agent ?? '') : '',
  }
}

// ── Its slots (GET /api/graphs/:id/slots) ───────────────────────────────────

export interface GraphSlotsView {
  slotVar: string
  /** Why there are none to choose from ('' = there are). */
  why: string
  /** Every slot with its state, for this graph: what its own builds left in one doesn't count against it. */
  slots: SlotCandidate[]
  /** The one to preselect: the run's own, else the first that is free. */
  proposed: SlotCandidate | null
  forks: boolean
  /** With no run on: the builds it would start that have a slot set, which the run doesn't go by. */
  ownSlots: OwnSlotBuild[]
  /** What the run keeps now; null = no run on, or it keeps none. */
  chosen: GraphRunSlots | null
  /** The run's own slot was given to something else, or can't be used: Continue asks for one again. */
  lost: string
}

export async function graphSlotsView(graphRef: string | undefined): Promise<GraphSlotsView> {
  const first = findGraph(loadStore(), graphRef)
  const read = await readSlots(first.repo)
  const store = loadStore()
  const graph = findGraph(store, first.id)
  const own = buildNodesInOrder(graph).map((n) => projectOfNode(store, n)).filter((p) => !!p && !p.auto?.enabled).map((p) => p!.key)
  const choice = read.choose(store, { graph: graph.key, own })
  const facts = runBuildFacts(store, graph)
  // With no slots to read the run gives none, so it replaces none.
  const ownSlots = !choice || graph.run?.enabled ? [] : ownSlotBuilds(graph, facts, (v) => findSlot(choice, v))
  const chosen = graph.run?.enabled ? graph.run.slots : null
  const kept = chosen?.primary ? choice?.slots.find((s) => s.value === chosen.primary) : undefined
  const running = kept && graphSlotsInUse(store, graph, read.slotVar).includes(kept.value)
  const lost = kept && !running && (kept.block || kept.dirty) && !chosen!.picked.includes(kept.value) ? `${kept.name}: ${kept.block ? kept.why : `${uncommittedFiles(kept.dirty)} in it`}` : ''
  return { slotVar: read.slotVar, why: read.why, slots: choice?.slots ?? [], proposed: (kept && !lost ? kept : choice?.proposed) ?? null, forks: graphForks(graph, facts), ownSlots, chosen, lost }
}

/**
 * A run's `slot` and `second` as the operator sent them, checked against the
 * fleet and written as the slot variable takes them ('slot-1' → '1'). 400 for
 * one that names no slot, or a reserved one. Read before postGraphRun, which
 * only writes the store.
 */
export async function namedRunSlots(graphRef: string | undefined, raw: unknown): Promise<unknown> {
  const body = (raw && typeof raw === 'object' ? { ...raw } : {}) as Record<string, unknown>
  const asked = (['slot', 'second'] as const).filter((k) => body[k] !== undefined)
  for (const k of asked) if (typeof body[k] !== 'string') throw bad(`${k} names a slot`)
  const named = asked.filter((k) => body[k] !== '' && !(k === 'second' && ['auto', 'none'].includes(body[k] as string)))
  if (!named.length) return body
  const read = await readSlots(findGraph(loadStore(), graphRef).repo)
  const choice = read.choose(loadStore())
  if (!choice) throw conflict(`no slot can be picked: ${read.why}`)
  for (const k of named) {
    const problem = unknownSlotProblem(choice, body[k] as string)
    if (problem) throw bad(problem)
    body[k] = findSlot(choice, body[k] as string)!.value
  }
  if (body.slot && body.slot === body.second) throw bad('the second slot must be another one')
  return body
}

// ── The buttons (POST /api/graphs/:id/run) ──────────────────────────────────

const conflict = (statusMessage: string) => createError({ statusCode: 409, statusMessage })
const bad = (statusMessage: string) => createError({ statusCode: 400, statusMessage })

/**
 * POST /api/graphs/:id/run — one of:
 *   {}  or {planner?: 'runplan' | 'loop', slot?, second?}   start (409 with why when it can't): `slot` the slot the
 *                                           run keeps ('' or left out = the first that is free), `second` what it may use
 *                                           beside it when several builds are ready: 'auto', 'none' or a slot
 *                                           With open HITL tickets to ask about, the questions come first (questionsTick)
 *   {stop: true}                            off now: nothing further is started; builds whose runs are on finish by themselves;
 *                                           questions still being asked end, their pane closed
 *   {continue: nodeId, slot?}               pass the stop standing before that build
 *   {retry: nodeId, slot?}                  clear what that build is held on, or run again a build that ended without a push;
 *                                           on the build the questions are held on, send another session to ask them
 *   {slot?, second?} while it is on         use this slot from the next build on
 *   {checked: nodeId}                       the `verify` or `risk` cut before that build is checked: it holds its release no longer
 *   {mergeDown: nodeId}                     that build moved: every build below it takes it in, is gated and pushed
 * Anything else in the body is a 400.
 */
export function postGraphRun(graphRef: string | undefined, raw: unknown): GraphRunView {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const known = ['planner', 'stop', 'continue', 'retry', 'checked', 'mergeDown', 'slot', 'second']
  const stray = Object.keys(body).filter((k) => !known.includes(k))
  if (stray.length) throw bad(`unknown field${stray.length === 1 ? '' : 's'} ${stray.join(', ')} — send {} to start (with slot and second), or one of {stop}, {continue: nodeId}, {retry: nodeId}, {checked: nodeId}, {mergeDown: nodeId}`)
  const store = loadStore()
  const graph = findGraph(store, graphRef)
  const at = now()
  const nodeOf = (v: unknown): GraphNode => {
    const node = findGraphNode(graph, typeof v === 'string' ? v : undefined)
    if (node.mode !== 'standard') throw bad(`${node.title || node.id} isn't a build — a graph's run starts builds`)
    return node
  }

  const slot = typeof body.slot === 'string' ? body.slot : ''
  const second = typeof body.second === 'string' && body.second ? body.second : ''
  /** The operator's pick, on a run that is on: used from the next build on. */
  const repick = (run: GraphRun) => {
    if (!slot && !second) return
    const using = graphSlotsInUse(store, graph, graphSlotVar(store, graph))
    let slots = run.slots ?? newGraphRunSlots()
    if (second) slots = { ...slots, second, picked: second === 'auto' || second === 'none' ? slots.picked : [...new Set([...slots.picked, second])] }
    if (slot) slots = repickSlot(slots, slot, using, at)
    run.slots = slots
    // Builds of it waiting at their own slot check settle again, with the new pick.
    for (const n of buildNodesInOrder(graph)) {
      const p = projectOfNode(store, n)
      if (p?.auto?.enabled && p.auto.slotGate && slot) p.auto.slotGate = { ...p.auto.slotGate, refused: (p.auto.slotGate.refused ?? []).filter((r) => r.value !== slot) }
    }
    logGraphRun(run, at, '', 'slots', `${[slot && `slot ${slot} picked`, second && `second slot: ${second}`].filter(Boolean).join(', ')}`)
  }

  if (body.stop === true) {
    if (!graph.run?.enabled) throw conflict(`${graph.key}'s run is off`)
    endQuestions(graph.run)
    graph.run.enabled = false
    graph.run.ended = { reason: 'stopped', at }
    logGraphRun(graph.run, at, '', 'stopped', 'stopped by hand — builds whose runs are on finish by themselves')
  } else if (body.continue !== undefined) {
    const node = nodeOf(body.continue)
    if (!graph.run?.enabled) throw conflict(`${graph.key}'s run is off — start it first`)
    const view = graphRunView(store, graph).nodes.find((n) => n.nodeId === node.id)
    if (view?.state !== 'stopped') throw conflict(`no stop stands before ${view?.projectKey ?? node.title} — it is ${view?.state ?? 'not in the run'}`)
    graph.run.passed[node.id] = at
    repick(graph.run)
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
    if (questionsOpen(graph.run.questions) && buildsToStart(graph, runBuildFacts(store, graph)).some((n) => n.id === node.id)) graph.run.questions = newGraphRunQuestions()
    // A red or unreported gate runs again; a failed push is pushed again.
    if (rn.mergeDown && rn.hold?.reason === 'checks') rn.mergeDown.step = 'check'
    rn.hold = null
    rn.waiting = null
    rn.slot = null
    rn.slotChecked = false
    // A conflict still there gets a session of its own again.
    rn.converging = null
    repick(graph.run)
    if (rn.planning && !projectOfNode(store, node)?.runPlanBuild) rn.planning = null
    logGraphRun(graph.run, at, node.id, 'retried', view.why)
  } else if (body.checked !== undefined) {
    const node = nodeOf(body.checked)
    const name = projectOfNode(store, node)?.key ?? node.title
    if (!graph.edges.some((e) => e.to === node.id && holdsRelease(e))) throw conflict(`nothing before ${name} is to be checked first`)
    const run = (graph.run ??= { ...newGraphRun(at, 'runplan'), enabled: false, ended: null })
    run.checked[node.id] = at
    logGraphRun(run, at, node.id, 'checked', `the check before ${name} is done — it holds its release no longer`)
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
      const ups = takesIn(graph, b.id).flatMap((up) => projectOfNode(store, up)?.key ?? [])
      rn.mergeDown = { from: ups.join(' and ') || from.key, at, step: 'owed', sweep: '' }
      rn.hold = null
      marked.push(p.key)
    }
    if (!marked.length) throw conflict(`every build below ${from.key} is already being merged down, or has no integration branch yet`)
    logGraphRun(run, at, node.id, 'merge-down-asked', `${from.key} → ${marked.join(', ')}`)
  } else if (graph.run?.enabled && (slot || second) && body.planner === undefined) {
    if (!graphSlotVar(store, graph)) throw conflict(`${graph.key}'s codebase has no slots`)
    repick(graph.run)
  } else {
    const view = graphRunView(store, graph)
    if (view.blocked) throw conflict(view.blocked)
    graph.run = newGraphRun(at, body.planner === 'loop' ? 'loop' : 'runplan', graph.run, graphSlotVar(store, graph) ? newGraphRunSlots(slot, second || 'auto') : null)
    if (view.questions.tickets.length) graph.run.questions = newGraphRunQuestions()
    logGraphRun(graph.run, at, '', 'started', `${view.summary.total - view.summary.shipped} build${view.summary.total - view.summary.shipped === 1 ? '' : 's'} to go, planned by ${graph.run.planner === 'loop' ? 'the plain loop' : 'a run-plan session each'}`)
  }
  graph.updatedAt = at
  saveStore(store)
  void advanceGraphRun(graph.id)
  return graphRunView(store, graph)
}

// ── The questions before the first build (GET and POST /api/graphs/:id/questions) ──

export interface GraphQuestionsView {
  graph: { key: string; title: string; repo: string }
  /** The run is waiting for this report. */
  open: boolean
  /** The tickets to ask about now: the list that made the session due (questionTickets). */
  tickets: GraphQuestion[]
}

export function graphQuestionsView(graphRef: string | undefined): GraphQuestionsView {
  const store = loadStore()
  const graph = findGraph(store, graphRef)
  const { tickets } = questionsView(graph, runBuildFacts(store, graph))
  return { graph: { key: graph.key, title: graph.title, repo: graph.repo }, open: !!graph.run?.enabled && questionsOpen(graph.run.questions), tickets }
}

const commentedSince = (t: Ticket, since: string) => (t.comments ?? []).some((c) => c.createdAt >= since)

/**
 * The session's report: {answered, skipped, handsOn, summary?}, ticket keys.
 * 400 while it doesn't hold (readQuestionsReport), 409 with no questions out.
 * The first build starts on it.
 */
export function postGraphQuestions(graphRef: string | undefined, raw: unknown): GraphRunView {
  const store = loadStore()
  const graph = findGraph(store, graphRef)
  const run = graph.run
  if (!run?.enabled) throw conflict(`${graph.key}'s run is off — there is nothing to report to`)
  if (!questionsOpen(run.questions)) throw conflict(`${graph.key}'s run is asking nothing${run.questions ? ' — its questions were reported already' : ''}`)
  const at = now()
  const since = run.questions.session?.since ?? ''
  const facts = runBuildFacts(store, graph)
  // A ticket that came to be asked about while the session was out is on no list of ours, but it read it there.
  const toStart = new Set(buildsToStart(graph, facts).map((n) => n.projectId))
  const late = store.tickets.filter((t) => t.projectId && toStart.has(t.projectId) && commentedSince(t, since)).map((t) => t.key)
  const { report, problem } = readQuestionsReport(raw, at, [...Object.keys(run.asked), ...late], questionTickets(graph, facts).map((t) => t.key), (key) => {
    const t = store.tickets.find((x) => x.key === key)
    const mode = store.projects.find((p) => p.id === t?.projectId)?.mode
    return t ? { key, hitl: !isFinishedStatus(t.status) && waitsOnHuman(mode, t), commented: commentedSince(t, since) } : null
  })
  if (!report) throw bad(problem)
  for (const key of report.answered) run.asked[key] ??= since
  run.questions = { ...run.questions, hold: null, report }
  const names = (label: string, keys: string[]) => (keys.length ? `${label}: ${keys.join(', ')}` : '')
  logGraphRun(run, at, '', 'questions-reported', [names('answered', report.answered), names('skipped', report.skipped), names('hands-on', report.handsOn)].filter(Boolean).join(' · ') || 'nothing left to ask')
  graph.updatedAt = at
  saveStore(store)
  void advanceGraphRun(graph.id)
  return graphRunView(store, graph)
}

/** The run is off with its questions still open: they are over, and their pane goes. */
function endQuestions(run: GraphRun): void {
  if (!questionsOpen(run.questions)) return
  const pane = run.questions.session?.paneId
  run.questions = null
  if (pane) void closeQuestionsPane(pane)
}

/** The questions' part of the tick. True while they stand before the builds. */
async function questionsTick(graphId: string): Promise<boolean> {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  const run = graph?.run
  if (!graph || !run?.enabled || !questionsOpen(run.questions)) return false
  const facts = runBuildFacts(store, graph)
  const due = questionTickets(graph, facts)
  // Held with every build it would have started on its way by hand: nothing waits for the answers any more.
  const over = !!run.questions.hold && !buildsToStart(graph, facts).length
  const step = over ? 'settle' : questionsStep(run.questions, due.length, run.questions.session ? await herdrAgents() : null, Date.now())
  const startedAt = run.startedAt
  /** Still the same run, still asking? A Stop or a report may land while herdr is asked. */
  const update = (fn: (run: GraphRun) => void) => {
    let done = false
    updateRun(graphId, (r) => {
      if (!r.enabled || r.startedAt !== startedAt || !questionsOpen(r.questions)) return false
      fn(r)
      done = true
    })
    return done
  }
  const hold = (detail: string) =>
    update((r) => {
      r.questions!.hold = { detail: detail.slice(0, 500), at: now() }
      logGraphRun(r, now(), '', 'held', `questions: ${detail}`)
    })

  if (step === 'settle') return !update((r) => { r.questions = null })
  if (step === 'gone') hold(`the session asking the questions before the start is gone and never reported — Retry sends another, for the tickets that are still HITL`)
  if (step === 'send') {
    const since = now()
    try {
      const session = await sendGraphQuestions(store, graph)
      const kept = update((r) => {
        r.questions!.session = { ...session, since }
        for (const t of due) r.asked[t.key] ??= since
        logGraphRun(r, now(), '', 'asking', `a session (${session.agent}) asks about ${due.map((t) => t.key).join(', ')}`)
      })
      if (!kept) await closeQuestionsPane(session.paneId)
    } catch (err) {
      hold(`the session that asks the questions before the start could not be sent: ${errText(err)}`)
    }
  }
  return true
}

/**
 * A build's plan with what the questions got answered at its end (every ticket
 * this graph's runs asked about that got a comment since and is an agent's now,
 * with the work behind it) — null when there is nothing to add. Nobody else
 * would run them: the plan left them out as the human's.
 */
function withAnswered(store: Store, graph: Graph, project: Project, plan: RunPlan): RunPlan | null {
  const asked = graph.run?.asked ?? {}
  const free = store.tickets.filter((t) => t.projectId === project.id && !isFinishedStatus(t.status) && !heldFromAgents(project.mode, t))
  const answered = free.filter((t) => asked[t.key] && commentedSince(t, asked[t.key]!)).map((t) => t.key)
  return withTicketsAtEnd(plan, answered, planTickets(store, project), new Set(free.map((t) => t.key)), `answered before ${graph.key}'s run started, and added when it started this build`)
}

// ── The tick ────────────────────────────────────────────────────────────────

const inFlight = (run: GraphRun): boolean => run.enabled || Object.values(run.nodes).some((n) => n.mergeDown)

/** The graphs whose run is on, or has a merge-down in flight: what the Running page lists. */
export const graphsRunning = (store: Store): string[] => store.graphs.filter((g) => g.run && inFlight(g.run)).map((g) => g.id)

/** The graphs the tick has something to do for: those, and one whose pull requests no longer say what holds them. */
export function graphsToAdvance(store: Store): string[] {
  return store.graphs.filter((g) => g.run && (inFlight(g.run) || noticesOwed(store, g).length > 0)).map((g) => g.id)
}

// ── What its pull requests say of their release ─────────────────────────────

/** A try that failed (GitHub can't be reached) is not made again at once. */
const NOTICE_RETRY_MS = 60_000
const noticeFailed = new Map<string, number>()
/** Stands on a build whose notice could not be written, so the tick comes back to it after the run has ended. */
const NOTICE_OWED = 'owed'

/**
 * The shipped builds whose pull request says something else than what holds its
 * release now. Once the run is off, only those the tick wrote before: a graph
 * that ended before releases were kept has its pull requests left alone.
 */
function noticesOwed(store: Store, graph: Graph): Array<{ nodeId: string; project: Project; signature: string }> {
  const run = graph.run
  if (!run) return []
  return buildNodesInOrder(graph).flatMap((node) => {
    const project = projectOfNode(store, node)
    const last = run.nodes[node.id]?.release ?? ''
    if (!project || project.auto?.enabled || !project.auto?.shipped?.ok || (!run.enabled && !last)) return []
    if (Date.now() - (noticeFailed.get(project.id) ?? 0) < NOTICE_RETRY_MS) return []
    const signature = noticeSignature(rollupNotice(store, project))
    return signature === last ? [] : [{ nodeId: node.id, project, signature }]
  })
}

async function releaseTick(graphId: string): Promise<void> {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  if (!graph) return
  for (const { nodeId, project, signature } of noticesOwed(store, graph)) {
    let wrote = signature
    try {
      await writeNotice(store, project)
      noticeFailed.delete(project.id)
    } catch (err) {
      noticeFailed.set(project.id, Date.now())
      wrote = NOTICE_OWED
      console.error(`[jticket] ${project.key}'s pull request could not be told what holds its release:`, errText(err))
    }
    updateRun(graphId, (run) => {
      const rn = runNodeOf(run, nodeId)
      if (rn.release === wrote) return false
      rn.release = wrote
    })
  }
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

/** One tick of a graph's run: merge-downs first (they hold nothing else), then the questions before the start, then one step for each build the run is starting, then the end. Never throws. */
export async function advanceGraphRun(graphId: string): Promise<void> {
  if (advancing.has(graphId)) return
  advancing.add(graphId)
  try {
    await mergeDownTick(graphId)
    if (!(await questionsTick(graphId))) await startTick(graphId)
    await releaseTick(graphId)
    giveBackExtra(graphId)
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
  const views = graphRunNodes(graph, graph.run, runBuildFacts(store, graph), { slotVar: graphSlotVar(store, graph) })
  for (const view of views) {
    // A hold the rules found (no tickets, no branch to cut from, a plan session that left no plan) is written down once.
    if (view.step?.kind === 'hold' && !graph.run.nodes[view.nodeId]?.hold) holdNode(graphId, view.nodeId, view.step.reason, view.step.detail)
    // A queued build with a step is one waiting for a slot: asked for again.
    else if ((view.state === 'starting' || view.state === 'queued') && view.step && view.step.kind !== 'hold') await runStep(graphId, view.nodeId, view.step)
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
        const ups = upstreamBuilds(graph, nodeId)
        if (node && ups.length === 1 && !node.stackOn) node.stackOn = ups[0]!.id
        // Cut from the upstream's tip: there is nothing more to take in.
        const rn = runNodeOf(run, nodeId)
        rn.syncedAt = at()
        rn.syncedFrom = step.base
        logGraphRun(run, at(), nodeId, 'cut', `${answer.branch}${step.base ? ` from ${step.base}` : ''}`)
      })
      return
    }

    if (step.kind === 'sync') {
      stackAsDrawn(graphId, nodeId)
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

    if (step.kind === 'converge') return await convergeStep(graphId, nodeId, step.lane, got)

    if (step.kind === 'decide') return await advanceContract(project.id, true)

    if (step.kind === 'slot') return await giveSlot(graphId, nodeId)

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
      // Kept only once it runs: a plan with a problem is left as its builder made it, for Retry to add to again.
      const added = step.plan && fresh.runPlan ? withAnswered(store, graph, fresh, fresh.runPlan) : null
      const plan = step.plan ? (added ?? fresh.runPlan) : undefined
      if (plan) {
        const problems = runPlanProblems(store, fresh, plan)
        if (problems.length) return holdNode(graphId, nodeId, 'start', `${fresh.key}'s run plan can't run ${added ? 'with the tickets you answered at its end' : 'as built'}: ${problems.map((p) => p.message).join(' ')}`)
      }
      if (added) {
        logGraphRun(graph.run, at(), nodeId, 'plan-added', `${[...ticketSteps(added, fresh.runPlan!.steps.length).keys()].join(', ')}, answered before the start, at the end of its run plan`)
        fresh.runPlan = added
      }
      setAutoMode(store, fresh, { enabled: true, plan: plan ?? undefined })
      const rn = runNodeOf(graph.run, nodeId)
      // Its slot is settled: the run's check only sees the branch into it.
      if (rn.slot) placeInSlot(store, fresh, rn.slot, { by: 'graph' })
      rn.startedAt = at()
      rn.planning = null
      logGraphRun(graph.run, rn.startedAt, nodeId, 'started', plan ? `${fresh.key}'s run plan` : `${fresh.key}'s loop`)
      graph.updatedAt = rn.startedAt
      saveStore(store)
      void advanceAutoLoop(fresh.id)
    }
  } catch (err) {
    const reason: GraphRunHoldReason = step.kind === 'cut' ? 'branch' : step.kind === 'wait-plan' ? 'plan' : step.kind === 'slot' ? 'no-slot' : step.kind === 'decide' ? 'start' : step.kind
    holdNode(graphId, nodeId, reason, errText(err))
  }
}

/**
 * A branch cut before its graph was drawn anew is recorded on the build it
 * used to follow: put it on the one the graph says, so Sync takes that in. Only
 * from another build of the graph — a base Sync itself moved on, past an
 * upstream that was merged, stays.
 */
function stackAsDrawn(graphId: string, nodeId: string): void {
  const store = loadStore()
  const graph = store.graphs.find((g) => g.id === graphId)
  const project = graph && projectOfNode(store, graph.nodes.find((n) => n.id === nodeId)!)
  const base = graph && stackBase(graph, nodeId)
  const branch = (base && projectOfNode(store, base)?.integrationBranch.trim()) || ''
  const recorded = project?.integrationBase?.trim() ?? ''
  if (!graph || !project || !branch || !recorded || recorded === branch) return
  if (!buildNodesInOrder(graph).some((n) => n.id !== nodeId && projectOfNode(store, n)?.integrationBranch.trim() === recorded)) return
  project.integrationBase = branch
  project.updatedAt = now()
  if (graph.run) logGraphRun(graph.run, now(), nodeId, 'restacked', `${project.key} is on ${branch} now, not ${recorded}`)
  saveStore(store)
}

// ── Converging ──────────────────────────────────────────────────────────────

/** Tries at a lane GitHub won't merge yet, a tick apart, before the build is held. */
const CONVERGE_TRIES = 12
/** How long a session that stopped with the conflict still there is given. */
const CONVERGE_STOPPED_MS = 2 * 60_000

/** Merge one lane into a convergence's branch (converge.ts), or see to its conflict: one session, then held. */
async function convergeStep(graphId: string, nodeId: string, laneId: string, got: NonNullable<ReturnType<typeof load>>): Promise<void> {
  const project = got.project!
  const laneNode = got.graph.nodes.find((n) => n.id === laneId)
  const lane = laneNode && projectOfNode(got.store, laneNode)
  if (!lane) return holdNode(graphId, nodeId, 'converge', 'a build it brings together has no project')
  // One that is released by itself keeps its pull request and its branch as they are: only its code comes in.
  if (alsoTakes(got.graph, nodeId).some((n) => n.id === laneId)) {
    const outcome = await mergeLane(projectRepoPath(project), project.integrationBranch.trim(), lane)
    if (!outcome.ok) return holdNode(graphId, nodeId, 'converge', syncProblem(project.key, { ok: false, from: lane.integrationBranch, outcome }))
    return updateRun(graphId, (run) => {
      runNodeOf(run, nodeId).converged[laneId] = now()
      logGraphRun(run, now(), nodeId, 'converged', `took ${lane.key}'s code in; ${lane.key} still goes out by itself`)
    })
  }
  const stored = got.graph.run?.nodes[nodeId]?.converging
  const was = stored?.lane === laneId ? stored : null
  const status = was?.agent ? ((await herdrAgents())?.get(was.agent) ?? 'gone') : ''
  // Its session is at work: nothing to merge before it has pushed.
  if (status === 'working') {
    if (was!.stoppedSince) updateRun(graphId, (run) => { runNodeOf(run, nodeId).converging = { ...was!, stoppedSince: '' } })
    return
  }
  const answer = await convergeLane(project, lane)
  if (answer.ok) {
    updateRun(graphId, (run) => {
      const rn = runNodeOf(run, nodeId)
      rn.converged[laneId] = now()
      rn.converging = null
      logGraphRun(run, now(), nodeId, 'converged', answer.pr ? `merged ${lane.key} in: ${answer.pr}` : `${lane.key} is in ${project.integrationBranch}`)
    })
    if (was?.paneId) await closeQuestionsPane(was.paneId)
    return
  }
  const since = was?.since || now()
  if (answer.reason === 'dirty') return holdNode(graphId, nodeId, 'converge', `${lane.key} can't be merged in: ${answer.detail}, then Retry`)
  if (answer.reason === 'failed') {
    const tries = (was?.tries ?? 0) + 1
    if (tries >= CONVERGE_TRIES) return holdNode(graphId, nodeId, 'converge', `${lane.key}'s pull request couldn't be merged into ${project.integrationBranch}: ${answer.detail}`)
    return updateRun(graphId, (run) => { runNodeOf(run, nodeId).converging = { ...(was ?? { agent: '', paneId: '', stoppedSince: '' }), lane: laneId, since, tries } })
  }
  const files = `${answer.files.slice(0, 8).join(', ')}${answer.files.length > 8 ? ` and ${answer.files.length - 8} more` : ''}`
  if (!was?.agent) {
    const contract = stackBase(got.graph, nodeId)
    const contractProject = contract ? (projectOfNode(got.store, contract) ?? null) : null
    const prompt = convergePrompt({ into: project, lane, contract: contractProject, repo: projectRepoPath(project), files: answer.files })
    const { agent, paneId } = await dispatchProjectSession(project, 'converge', prompt, { model: MERGE_MODEL, effort: MERGE_EFFORT })
    return updateRun(graphId, (run) => {
      runNodeOf(run, nodeId).converging = { lane: laneId, agent, paneId, since: now(), stoppedSince: '', tries: 0 }
      logGraphRun(run, now(), nodeId, 'converge-conflict', `${lane.key} conflicts in ${files} — a session (${agent}) settles it on ${lane.integrationBranch}`)
    })
  }
  const stoppedSince = was.stoppedSince || now()
  if (status !== 'gone' && Date.now() - Date.parse(stoppedSince) < CONVERGE_STOPPED_MS) {
    if (!was.stoppedSince) updateRun(graphId, (run) => { runNodeOf(run, nodeId).converging = { ...was, stoppedSince } })
    return
  }
  holdNode(graphId, nodeId, 'converge', `${lane.key} still conflicts with ${project.key}'s branch in ${files}, and the session sent to settle it has ${status === 'gone' ? 'gone' : 'stopped'}. Merge ${project.integrationBranch} into ${lane.integrationBranch} and push it, or Retry sends another`)
}

function syncProblem(key: string, answer: Pick<Awaited<ReturnType<typeof syncIntegrationBranch>>, 'ok' | 'from' | 'outcome'>): string {
  const o = answer.outcome
  if (o.ok) return ''
  if (o.reason === 'conflict') return `taking ${answer.from} into ${key}'s branch conflicts in ${o.conflictFiles.slice(0, 8).join(', ')}${o.conflictFiles.length > 8 ? ` and ${o.conflictFiles.length - 8} more` : ''} — nothing was moved; merge it by hand, then Retry`
  if (o.reason === 'dirty-worktree') return `${key}'s branch is checked out in ${o.worktree} with uncommitted changes — nothing was moved; commit or clear them, then Retry`
  return `${key}'s branch couldn't take ${answer.from} in: ${(o as { detail?: string }).detail ?? o.reason}`
}

/**
 * A build's slot, out of the run's (takeGraphSlot). None to be had: it waits
 * and is asked for again; the run's own slot unusable with no other to go to:
 * held for the operator, who picks one on the graph's page. A codebase whose
 * slots jTicket can't read starts the build with none, as Move on does.
 */
async function giveSlot(graphId: string, nodeId: string): Promise<void> {
  const got = load(graphId, nodeId)
  if (!got?.project) return
  const waiting = !!got.graph.run?.nodes[nodeId]?.waiting
  const read = await readSlots(got.graph.repo, waiting ? SLOT_POLL_MS : undefined)
  const agents = await herdrAgents()
  let told: (() => void) | null = null
  updateRun(graphId, (run, graph, store) => {
    const project = projectOfNode(store, graph.nodes.find((n) => n.id === nodeId)!)
    if (!project || !run.enabled) return false
    const rn = runNodeOf(run, nodeId)
    const at = now()
    const pick = read.why ? null : takeGraphSlot(store, graph, nodeId, read, { agents })
    if (!pick) {
      rn.slotChecked = true
      rn.waiting = null
      logGraphRun(run, at, nodeId, 'slot', `${read.why || 'the codebase lists no slot'} — ${project.key} starts without one`)
      return
    }
    if (pick.kind === 'take') {
      logGraphRun(run, at, nodeId, 'slot', `${project.key} takes ${pick.name}${pick.moved ? ` instead of ${pick.moved}` : ` (${pick.why})`}`)
      if (pick.moved) told = () => tellSlotMove(graph, project.key, pick.name, pick.moved)
      return
    }
    if (pick.kind === 'stuck') {
      rn.waiting = null
      rn.hold = { reason: 'no-slot', detail: `${project.key} has no slot: ${pick.why}. Pick one here, or clear that one, then Retry`.slice(0, 500), at }
      logGraphRun(run, at, nodeId, 'held', `no-slot: ${pick.why}`)
      return
    }
    if (rn.waiting?.why === pick.why) return false
    if (!rn.waiting) logGraphRun(run, at, nodeId, 'waiting-slot', pick.why)
    rn.waiting = { why: pick.why, at: rn.waiting?.at || at }
  })
  ;(told as (() => void) | null)?.()
}

/** How old a fleet read a waiting build may reuse: the codebase's state command isn't run every tick for it. */
const SLOT_POLL_MS = 15_000

/** A slot beside the run's own goes back once nothing runs in it and nothing is waiting for one; one the run moved out of, once nothing runs in it. */
function giveBackExtra(graphId: string): void {
  updateRun(graphId, (run, graph, store) => {
    if (!run.enabled || !run.slots?.extras.length) return false
    const slotVar = graphSlotVar(store, graph)
    const starting = graphRunNodes(graph, run, runBuildFacts(store, graph), { slotVar }).filter((n) => (n.state === 'starting' || (n.state === 'queued' && n.step)) && !run.nodes[n.nodeId]?.slotChecked).length
    const next = releaseExtra(run.slots, graphSlotsInUse(store, graph, slotVar), starting + graphRunsWithoutSlot(store, graph))
    if (next === run.slots) return false
    logGraphRun(run, now(), '', 'slots', `slot ${run.slots.extras.filter((v) => !next.extras.includes(v)).join(' and ')} given back: no build is in it, and the run has no more use for it`)
    run.slots = next
  })
}

const shippedWords = (releases: GraphRelease[]): string => {
  const held = releases.filter((r) => r.holds.length).length
  return `${releases.length} pull request${releases.length === 1 ? '' : 's'} to merge${held ? `, ${held} of them after a check` : ''}`
}

/** The tick's last word: tell the operator what the run newly stands still on, and end a run whose builds have all shipped. */
function endIfComplete(graphId: string): void {
  const notices: Notice[] = []
  updateRun(graphId, (run, graph, store) => {
    if (!run.enabled) return false
    const nodes = graphRunNodes(graph, run, runBuildFacts(store, graph), { slotVar: graphSlotVar(store, graph) })
    const path = graphUrl(graph.key)
    const notice = (title: string, body: string, attention: boolean, nodeId = '', to = ''): Notice => ({
      category: attention ? 'waiting' : 'run',
      title,
      subtitle: graph.title || graph.key,
      body,
      group: `graph-${graph.key}`,
      attention,
      click: { path: to || (nodeId ? graphUrl(graph.key, nodeId) : path) },
    })
    const facts = runBuildFacts(store, graph)
    const { tell, told } = graphRunTellings(graph.key, nodes, run.told, new Map([...facts].map(([id, f]) => [id, f.tickets.open])))
    const toldChanged = JSON.stringify(told) !== JSON.stringify(run.told)
    run.told = told
    for (const t of tell) notices.push(notice(t.title, t.body, !t.fyi, t.nodeId, t.path))
    if (!graphRunSummary(nodes).complete) return toldChanged ? undefined : false
    const at = now()
    run.enabled = false
    endQuestions(run)
    run.ended = { reason: 'complete', at }
    logGraphRun(run, at, '', 'complete', `every build of ${graph.key} has shipped`)
    notices.push(notice(`${graph.key} finished`, `Every build has shipped — ${shippedWords(graphReleases(store, graph))}.`, false))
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
    const ups = takesIn(graph, node.id)
    if (ups.some((up) => graph.run!.nodes[up.id]?.mergeDown)) continue
    const project = projectOfNode(store, node)
    // Never under a live run: its own, or one still moving a branch it would take in.
    if (!project || project.auto?.enabled || ups.some((up) => projectOfNode(store, up)?.auto?.enabled)) continue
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
      let moved = answer.outcome.ok && answer.outcome.before !== answer.outcome.after
      // A convergence takes its lanes in too: every one it holds already. One its run has still to merge is that step's.
      const fresh = loadStore()
      const graph = fresh.graphs.find((g) => g.id === graphId)!
      const lanes = [...lanesInto(graph, nodeId), ...alsoTakes(graph, nodeId)]
        .filter((l) => project.auto?.shipped || rn.converged[l.id])
        .flatMap((l) => projectOfNode(fresh, l) ?? [])
        .filter((l) => l.integrationBranch.trim())
      for (const lane of lanes) {
        const outcome = await mergeLane(projectRepoPath(project), project.integrationBranch.trim(), lane)
        if (!outcome.ok) return holdNode(graphId, nodeId, 'sync', syncProblem(project.key, { ...answer, ok: false, from: lane.integrationBranch, outcome }))
        if (outcome.before !== outcome.after) moved = true
      }
      if (!moved) return finish(`${project.key} already had ${md.from}`, false)
      updateRun(graphId, (run) => logGraphRun(run, now(), nodeId, 'merge-down-merged', `took ${md.from} into ${project.integrationBranch}`))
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
      const prompt = `${mergeDownSweepPrompt(fresh.key, fresh.integrationBranch, projectRepoPath(fresh), md.from, ceiling)} ${mergeReportInstruction(fresh.key, { level: ceiling, gateSweep: true, sweep: id, repo: projectRepoPath(fresh), knownFlakes: knownFlakesFor(store, projectRepoPath(fresh)) })}`
      await dispatchMergeSession(fresh, prompt, { model: MERGE_MODEL, effort: MERGE_EFFORT })
      updateRun(graphId, (run) => logGraphRun(run, now(), nodeId, 'merge-down-gate', `${ceiling === 'light' ? 'a light check' : 'the full gate'} is running on ${fresh.integrationBranch}`))
      return
    }
    if (md.step === 'checking') {
      const gate = project.auto?.tipGate ?? null
      if (gate?.sweepOut === md.sweep) {
        // Still out. One silent past a merge sweep's own limit is held, not waited on for ever — time the Mac slept not counted.
        if (awakeSince(Date.parse(md.sweep), { now: Date.now(), wokeAt: lastWake() }) > MERGE_STALL_MS) holdNode(graphId, nodeId, 'checks', `the gate sweep on ${project.key}'s merged tip went out at ${md.sweep} and never reported — Retry runs it again`)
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
        return finish(`${project.key} took ${md.from} in, passed the gate and was pushed${pr.url ? ` — ${pr.url}` : ''}${pr.sectionError ? ` (its PR's Still to walk section was not written: ${pr.sectionError})` : ''}`, true)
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
