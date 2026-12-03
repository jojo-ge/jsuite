// A plan project's ticket plan on the server — the read every caller shares
// (ticketPlanOf: the Ticket plan tab, the /jplan-to-jtickets session, and the
// plan's own review, which reads the drafts and the proposed shape), the
// plan's graph (get-or-create), the button's dispatch / report-back / cancel,
// and Approve — which says when that review hasn't run, or ran on an older
// draft, and approves all the same.
// The rules and the view's shape are app/utils/ticketPlan.ts.
//
// The dispatch follows the run plan's Build button (runPlanBuild.ts): one
// session (`ticketplan:build`, prompt layers applied), `project.ticketPlanBuild`
// marks it in progress, POST …/ticket-plan/built clears it, DELETE …/build
// cancels it and closes the pane.
import { isFinishedStatus, type Project, type Store, type Ticket } from './store'
import { assembleTicketPlan, approvableBuilds, plannedForProblem, type TicketPlanView } from '../../app/utils/ticketPlan'
import { graphOfProject, type Graph, type GraphView } from '../../app/utils/graphs'
import { projectTypeNoun } from '../../app/utils/projectType'
import { createNodeProject, ensureGraphAround, graphView } from './graphs'
import { findByRef } from './ids'
import { planDecisionRows } from '../../app/utils/decisionDocs'
import { isFindingTicket } from '../../app/utils/reviewFindings'
import type { PlanReviewView } from '../../app/utils/planReview'
import { planReviewStateOf } from './planReview'
import { readyIssues, type PlanReady, type ReadyIssue } from '../../app/utils/planReady'
import { planSources, startPlanReadying } from './planReady'
import type { PlanCopySource } from '../../app/utils/planningWork'

export interface TicketPlan extends TicketPlanView {
  project: { id: string; key: string; title: string; mode: string; repo: string }
  /** The plan project's graph as the graphs API answers it; null = in no graph yet. */
  graph: GraphView | null
  /** The /jplan-to-jtickets session writing it, while one is. */
  building: { agent: string; paneId: string; startedAt: string } | null
  /**
   * The plan's review of its own spec and ticket plan: where it stands against
   * the drafts as they are now (its `warning` is what Approve says first), and
   * the finding tickets it filed on the plan.
   */
  review: PlanReviewView
  /** The plan's last step: the builds it readied after Approve, and what did not get readied, with why. */
  ready: PlanReady | null
  readyIssues: ReadyIssue[]
  /** The build tickets still open the plan was copied up from — what its last step amends. */
  sources: PlanCopySource[]
}

/**
 * The ticket plan of a plan project: its graph, the proposed builds with the
 * drafts planned for each (and each node's note — what the slice is, how
 * large), the reviews after them, drafts that lost their node, the plan's
 * decisions (each Figure-out with its decision doc, or still open), and the
 * warnings worth reading before approve. Read-only, no git or gh.
 */
export function ticketPlanOf(store: Store, project: Project): TicketPlan {
  const graph = graphOfProject(store.graphs, project.id)?.graph ?? null
  const decisions = planDecisionRows(project, store.tickets, store.docs, isFinishedStatus)
  const view = assembleTicketPlan({ project, graph, tickets: store.tickets, projects: store.projects, decisions })
  const findings = store.tickets.filter((t) => t.projectId === project.id && isFindingTicket(t))
  return {
    project: { id: project.id, key: project.key, title: project.title, mode: project.mode, repo: project.repo },
    graph: graph ? graphView(store, graph) : null,
    building: project.ticketPlanBuild ?? null,
    review: { ...planReviewStateOf(store, project), findings: { open: findings.filter((t) => !isFinishedStatus(t.status)).length, total: findings.length } },
    ready: project.ticketPlanReady ?? null,
    readyIssues: project.ticketPlanReady ? readyIssues(project.ticketPlanReady) : [],
    sources: planSources(store, project),
    ...view,
  }
}

// ── The plan's graph ────────────────────────────────────────────────────────

/** The graph the plan project sits in — made around it (titled after the plan, in its codebase) when it's in none. Mutates `store`; the caller saves. */
export function ensurePlanGraph(store: Store, project: Project): { graph: Graph; planNodeId: string; created: boolean } {
  const { graph, nodeId, created } = ensureGraphAround(store, project)
  return { graph, planNodeId: nodeId, created }
}

/**
 * A draft's plannedFor, checked: null/'' clears it; a node id must name a
 * build node in the plan project's graph. 400 otherwise — loud, so the
 * proposer never files a draft that has nowhere to go.
 */
export function resolvePlannedFor(store: Store, projectId: string | null, raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw !== 'string') throw createError({ statusCode: 400, statusMessage: 'plannedFor is a graph node id, or null' })
  const project = projectId ? store.projects.find((p) => p.id === projectId) : undefined
  const graph = project ? (graphOfProject(store.graphs, project.id)?.graph ?? null) : null
  const problem = plannedForProblem(project, graph, raw)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  return raw
}

// ── The button: dispatch, report back, cancel ───────────────────────────────

/** Why the Ticket plan button can't dispatch — null when it can. */
export function ticketPlanBuildBlocker(project: Pick<Project, 'key' | 'mode' | 'repo' | 'share'>): string | null {
  if (project.mode !== 'plan') return `a ticket plan is drafted from a plan — ${project.key} is a ${projectTypeNoun(project.mode)} project`
  if (!project.repo.trim()) return `${project.key} has no repo — set one first; the session reads the code to size the builds`
  if (project.share && project.share.side !== 'creator') return `${project.key} is shared with you — only its creator's side can draft its ticket plan`
  return null
}

/**
 * POST /api/projects/:id/ticket-plan/build — makes the plan's graph if it has
 * none (so the session only adds proposed nodes to it), then dispatches the
 * session. A build whose session herdr still lists is refused (409); one
 * whose session is gone is replaced.
 */
export async function startTicketPlanBuild(projectId: string): Promise<{ agent: string; paneId: string; graph: string }> {
  let store = loadStore()
  let project = store.projects.find((p) => p.id === projectId)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const blocked = ticketPlanBuildBlocker(project)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  if (project.ticketPlanBuild) {
    const agents = await herdrAgents()
    const live = agents?.has(project.ticketPlanBuild.agent) ?? true
    if (live) throw createError({ statusCode: 409, statusMessage: `a session is already drafting ${project.key}'s ticket plan (since ${project.ticketPlanBuild.startedAt}) — cancel it first to start over` })
  }
  const { graph, created } = ensurePlanGraph(store, project)
  if (created) saveStore(store)
  const prompt = ticketPlanPrompt(store, project)
  const { agent, paneId } = await dispatchProjectSession(project, 'ticket plan', prompt, { model: TICKETPLAN_MODEL, effort: TICKETPLAN_EFFORT, session: { role: 'ticketplan-build' } })
  // Re-read: the dispatch took seconds and the store may have moved on.
  store = loadStore()
  project = store.projects.find((p) => p.id === projectId)
  if (project) {
    project.ticketPlanBuild = { agent, paneId, startedAt: now() }
    project.updatedAt = now()
    saveStore(store)
  }
  return { agent, paneId, graph: graph.key }
}

/** The session reported back, or was cancelled — the mark comes off. Returns what was there. */
export function clearTicketPlanBuild(project: Project) {
  const was = project.ticketPlanBuild ?? null
  project.ticketPlanBuild = null
  project.updatedAt = now()
  return was
}

/** DELETE …/ticket-plan/build — close the session's pane (best-effort) and clear the mark. What it drafted stays. */
export async function cancelTicketPlanBuild(projectId: string): Promise<boolean> {
  const store = loadStore()
  const project = store.projects.find((p) => p.id === projectId)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const was = clearTicketPlanBuild(project)
  saveStore(store)
  if (was?.paneId) {
    try {
      await herdrJson(['pane', 'close', was.paneId])
      invalidateHerdrState()
    } catch {
      /* already gone, or herdr down — the mark is off either way */
    }
  }
  return !!was
}

// ── Approve ─────────────────────────────────────────────────────────────────

export interface ApprovedBuild {
  nodeId: string
  project: { id: string; key: string; title: string }
  created: boolean
  moved: string[]
  notes: string[]
}

/**
 * POST /api/projects/:id/ticket-plan/approve {nodes?: [nodeId]} — for each
 * build node with drafts (all of them, or only those named), give the node
 * its project (createNodeProject: a plain build in the graph's codebase,
 * described by the node's note) and move its drafts in: projectId ← the
 * build, plannedFor ← null. Ids don't change, so blockers carry over as they
 * are. One build at a time, saved as each lands, so a failure part-way
 * leaves every build either fully moved or untouched. Review and plan review
 * nodes stay proposed; nothing is entered, nothing started.
 *
 * `warning` is what the plan's review said before approving — never run,
 * still running, or run on an older draft ('' = it read these drafts). It is
 * never a reason to refuse.
 *
 * Then the plan's last step, unless `ready: false`: every approved build's
 * integration branch is cut and the readying session dispatched
 * (startPlanReadying, server/utils/planReady.ts). It never fails the approve:
 * `ready.why` says why it didn't run.
 */
export async function approveTicketPlan(
  projectRef: string,
  body: { nodes?: unknown; ready?: unknown },
): Promise<{ approved: ApprovedBuild[]; plan: TicketPlan; warning: string; ready: { started: boolean; why: string; issues: ReadyIssue[] } }> {
  let store = loadStore()
  let project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  if (project.mode !== 'plan') throw createError({ statusCode: 409, statusMessage: `${project.key} is a ${projectTypeNoun(project.mode)} project — only a plan has a ticket plan` })
  if (project.share) throw createError({ statusCode: 409, statusMessage: `${project.key} is shared — its drafts can't move into local build projects across the share` })
  if (project.ticketPlanBuild) throw createError({ statusCode: 409, statusMessage: `a session is still drafting ${project.key}'s ticket plan — wait for it to report back, or cancel it` })
  const only = Array.isArray(body.nodes) ? body.nodes.filter((n): n is string => typeof n === 'string' && !!n) : null
  const plan = ticketPlanOf(store, project)
  if (!plan.graph) throw createError({ statusCode: 409, statusMessage: `${project.key} is in no graph — there are no builds to approve` })
  const builds = approvableBuilds(plan, only)
  if (only?.length) {
    const unknown = only.filter((id) => !plan.builds.some((b) => b.nodeId === id))
    if (unknown.length) throw createError({ statusCode: 400, statusMessage: `not a build of ${project.key}'s ticket plan: ${unknown.join(', ')}` })
  }
  if (!builds.length) throw createError({ statusCode: 409, statusMessage: `${project.key}'s ticket plan has no drafts to approve${only?.length ? ' in those builds' : ''}` })

  const warning = plan.review.warning
  const graphId = plan.graph.id
  const approved: ApprovedBuild[] = []
  for (const b of builds) {
    const made = await createNodeProject(graphId, b.nodeId)
    store = loadStore()
    const ids = new Set(b.drafts.map((d) => d.id))
    const moved: Ticket[] = store.tickets.filter((t) => ids.has(t.id) && t.plannedFor === b.nodeId && t.projectId === project!.id)
    const ts = now()
    for (const t of moved) {
      t.projectId = made.project.id
      t.plannedFor = null
      t.updatedAt = ts
    }
    saveStore(store)
    approved.push({ nodeId: b.nodeId, project: { id: made.project.id, key: made.project.key, title: made.project.title }, created: made.created, moved: moved.map((t) => t.key), notes: made.notes })
  }
  let ready: { started: boolean; why: string; issues: ReadyIssue[] } = { started: false, why: 'not asked for (ready: false)', issues: [] }
  if (body.ready !== false) {
    try {
      const res = await startPlanReadying(project.id)
      ready = { started: true, why: '', issues: res.issues }
    } catch (err: any) {
      ready = { started: false, why: String(err?.statusMessage || err?.message || err).slice(0, 300), issues: [] }
    }
  }
  store = loadStore()
  project = store.projects.find((p) => p.id === project!.id)!
  return { approved, plan: ticketPlanOf(store, project), warning, ready }
}
