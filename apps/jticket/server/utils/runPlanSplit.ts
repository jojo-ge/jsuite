// Splitting a build project into stacked builds, on the server — what an
// accepted proposal from the run plan builder does (app/utils/runPlanSplit.ts
// holds the rules and why). It follows the ticket plan's Approve
// (ticketPlan.ts): a graph around the project, a build node per later slice,
// each given its project, its tickets moved in with their ids — so blockers
// carry over as they are.
import type { Project, Store } from './store'
import { coerceSplitBuilds, splitNote, splitProblems, type SplitTicket } from '../../app/utils/runPlanSplit'
import { projectTypeNoun } from '../../app/utils/projectType'
import { addGraphNode, createNodeProject, findGraph } from './graphs'
import { ensurePlanGraph } from './ticketPlan'
import { findByRef } from './ids'

export interface SplitAnswer {
  graph: { id: string; key: string; created: boolean }
  /** The project that was split: it keeps its first slice. */
  source: { key: string; nodeId: string; open: string[] }
  builds: { nodeId: string; project: { id: string; key: string; title: string }; moved: string[] }[]
}

/** Why this project can't be split at all — null when it can. */
export function splitBlocker(project: Project): string | null {
  if (project.mode !== 'standard') return `only a build project is split into builds — ${project.key} is a ${projectTypeNoun(project.mode)} project`
  if (project.share) return `${project.key} is shared — its tickets can't move into local build projects across the share`
  if (project.auto?.enabled) return `${project.key} is in auto mode — a run's tickets can't move out from under it; turn it off first`
  return null
}

const splitTickets = (store: Store, project: Project): SplitTicket[] =>
  store.tickets
    .filter((t) => t.projectId === project.id)
    .map((t) => ({
      id: t.id,
      key: t.key,
      status: t.status,
      blockedBy: t.blockedBy,
      openPr: store.prs.some((pr) => pr.ticketId === t.id && pr.status !== 'merged' && pr.status !== 'closed'),
    }))

/**
 * POST /api/projects/:id/run-plan/split {builds: [{title, note, reason, why?, tickets}]} —
 * the later builds, in order; every ticket left out stays. Makes the
 * project's graph when it is in none, chains a build node per entry after it
 * (the first after the project, each next after the one before), gives each
 * its project and moves its tickets in. One build at a time, saved as each
 * lands, so a failure part-way leaves every build fully moved or untouched.
 *
 * Nothing is started, entered, cut or stacked: the base each build starts
 * from is the human's choice at Move on. 409 when the project can't be split
 * (splitBlocker); 400 with `data.problems` when the cut doesn't hold.
 */
export async function splitRunPlan(projectRef: string | undefined, body: { builds?: unknown }): Promise<SplitAnswer> {
  let store = loadStore()
  let project = findByRef(store.projects, projectRef)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const blocked = splitBlocker(project)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const builds = coerceSplitBuilds(body?.builds)
  const problems = splitProblems({ projectKey: project.key, tickets: splitTickets(store, project), builds })
  if (problems.length) throw createError({ statusCode: 400, statusMessage: problems.join('; ').slice(0, 900), data: { problems } })

  const sourceId = project.id
  const { graph, planNodeId: sourceNodeId, created } = ensurePlanGraph(store, project)
  saveStore(store)
  const graphId = graph.id
  const out: SplitAnswer['builds'] = []
  let after = sourceNodeId
  for (const b of builds) {
    store = loadStore()
    project = store.projects.find((p) => p.id === sourceId)!
    const { node } = addGraphNode(store, findGraph(store, graphId), { mode: 'standard', title: b.title, note: splitNote(b.note, project), after: [after], cut: { reason: b.reason, why: b.why } })
    saveStore(store)
    const made = await createNodeProject(graphId, node.id)

    store = loadStore()
    project = store.projects.find((p) => p.id === sourceId)!
    const target = store.projects.find((p) => p.id === made.project.id)!
    // The same work under the same rules: the source's own prompt overrides apply to its slices.
    target.prompts = structuredClone(project.prompts ?? {})
    const keys = new Set(b.tickets)
    const moved = store.tickets.filter((t) => t.projectId === sourceId && keys.has(t.key))
    const ts = now()
    for (const t of moved) {
      t.projectId = target.id
      t.updatedAt = ts
    }
    target.updatedAt = ts
    project.updatedAt = ts
    saveStore(store)
    out.push({ nodeId: node.id, project: { id: target.id, key: target.key, title: target.title }, moved: moved.map((t) => t.key) })
    after = node.id
  }

  store = loadStore()
  project = store.projects.find((p) => p.id === sourceId)!
  const g = findGraph(store, graphId)
  const open = store.tickets.filter((t) => t.projectId === sourceId && t.status !== 'done' && t.status !== 'merged').map((t) => t.key)
  return { graph: { id: g.id, key: g.key, created }, source: { key: project.key, nodeId: sourceNodeId, open }, builds: out }
}
