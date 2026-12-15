// Graphs on the server: the API's view of a stored graph, the facts a
// briefing reads (tickets, running work, the roll-up PR, the review, the
// slice's size) and the two writes beyond plain edits — creating a proposed
// node's project, and Move on (enter). The rules and the briefing's words are
// app/utils/graphs.ts; this file only fetches and stores.
//
// GitHub and git facts are best-effort and time-boxed: a briefing or a graph
// view never waits on gh past FACT_WAIT_MS. A fact with no answer by then
// reads 'unknown' (and the fetch carries on into the cache, so asking again
// shortly gets it) — never a guess.
import { realpathSync } from 'node:fs'
import {
  assembleBriefing,
  branchSharers,
  coerceCutReason,
  CUT_REASONS,
  noteMarkdown,
  graphLayers,
  graphName,
  graphUrl,
  nodeRepo,
  sameCodebase,
  graphProblems,
  mergeGraphShape,
  isReviewNodeMode,
  moveOnRefusal,
  newReviewNodeRefusal,
  nodeStates,
  outcomeDocOf,
  outcomeNodes,
  OUTCOME_NODE_MODES,
  projectWorkFinished,
  resolveGraph,
  graphOfProject,
  upstreamNodes,
  downstreamNodes,
  type Briefing,
  type BriefingFlag,
  type BranchFact,
  type Graph,
  type GraphNode,
  type GraphProblem,
  type OutcomeLink,
  type GraphNodeView,
  type GraphView,
  type ProjectFacts,
  type ResearchFact,
  type RollupFact,
  type SliceFact,
} from '../../app/utils/graphs'
import { projectTypeLabel } from '../../app/utils/projectType'
import { ghCached, ghKey } from './ghCache'
import { resolveRepoDir, run } from './github'
import { integrationBranchState, type IntegrationBranchState } from './integrationBase'
import { currentId, findByRef } from './ids'
import { planFactOf } from './planReview'
import { readFinalReview, storedFinalReview } from './finalReview'
import { isDraftTicket } from '../../app/utils/ticketPlan'
import { outcomeFindings, outcomeMissing, researchTicketsOf } from '../../app/utils/researchOutcome'
import { createResearchProject } from './research'
import { findKnownRepo, isFinishedStatus, loadStore, newId, nextKey, now, rememberRepo, saveStore, type Project, type Store } from './store'
import { guideSlotVar, moveOnSlot, type MainCheckout, type MoveOnSlot } from '../../app/utils/fleetSlots'
import { setSlotVar, slotProjects, type AssignedSlot } from './fleetSlots'
import { connectChosenSlot, type CutConnectAnswer } from './cutConnect'
import { expandHome, repoPath } from './github'
import { projectRepoPath } from './codebases'

/** How long a page waits on any one GitHub or git fact before calling it unknown. */
export const FACT_WAIT_MS = 1500

const notFound = (what: string) => createError({ statusCode: 404, statusMessage: what })
const bad = (statusMessage: string) => createError({ statusCode: 400, statusMessage })

/** The promise's answer, or `fallback` once `ms` have passed (the promise runs on, filling its cache). */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      () => (clearTimeout(timer), resolve(fallback)),
    )
  })
}

// ── Lookups ─────────────────────────────────────────────────────────────────

/** A graph by id, key (G-3) or member project key — 404 when none. */
export function findGraph(store: Store, ref: string | undefined): Graph {
  // currentId: a pre-migration project id still finds its graph.
  const graph = resolveGraph(store.graphs, store.projects, String(currentId(String(ref ?? '')) ?? ''))
  if (!graph) throw notFound('graph not found')
  return graph
}

export function findGraphNode(graph: Graph, nodeId: string | undefined): GraphNode {
  const node = graph.nodes.find((n) => n.id === nodeId)
  if (!node) throw notFound(`no node ${nodeId} in ${graph.key}`)
  return node
}

export const projectOfNode = (store: Store, node: GraphNode) => (node.projectId ? store.projects.find((p) => p.id === node.projectId) : undefined)
/** Read defensively: "stacking" owns the field. '' = the default branch. */
export const integrationBaseOf = (p: Project) => String((p as { integrationBase?: string }).integrationBase ?? '')

// ── The view the API and the page read ──────────────────────────────────────

function finishedOf(store: Store) {
  return (n: GraphNode) => {
    const p = projectOfNode(store, n)
    // A plan's ticket-plan drafts aren't work: they neither count nor hold it open.
    return !!p && projectWorkFinished(p, store.tickets.filter((t) => t.projectId === p.id && !isDraftTicket(t)))
  }
}

/** The graph as the API answers it: each node with its project, progress, state and layer. */
export function graphView(store: Store, graph: Graph, opts: { slices?: Map<string, SliceFact>; records?: boolean } = {}): GraphView {
  const layers = graphLayers(graph)
  const states = nodeStates(graph, finishedOf(store))
  const nodes = graph.nodes.map((n): GraphNodeView => {
    const { enteredBriefing, ...rest } = n
    const p = projectOfNode(store, n)
    const mine = p ? store.tickets.filter((t) => t.projectId === p.id && !isDraftTicket(t)) : []
    const inProgress = mine.filter((t) => t.status === 'in_progress').length
    return {
      ...rest,
      title: p?.title || n.title,
      mode: p ? p.mode : n.mode,
      repo: resolvedNodeRepo(graph, n, p),
      type: projectTypeLabel(p ? p.mode : n.mode),
      layer: layers[n.id] ?? 0,
      state: states[n.id]!,
      project: p ? { id: p.id, key: p.key, title: p.title, mode: p.mode, url: `/projects/${p.key}`, integrationBranch: p.integrationBranch } : null,
      tickets: { total: mine.length, done: mine.filter((t) => isFinishedStatus(t.status)).length, inProgress },
      running: inProgress > 0 || !!p?.auto?.enabled || !!p?.researchOutcomes?.running,
      outcomeDoc: p ? (outcomeDocOf(store.docs, p.id)?.key ?? null) : null,
      ...(opts.slices && n.projectId && opts.slices.has(n.projectId) ? { slice: opts.slices.get(n.projectId) } : {}),
      ...(p?.mode === 'standard' ? { sharedWith: branchSharers(store.projects, p) } : {}),
      ...(opts.records ? { enteredBriefing } : {}),
    }
  })
  return {
    ...graph,
    name: graph.title || graphName(graph, (n) => projectOfNode(store, n)?.title || n.title),
    url: graphUrl(graph.key),
    nodes,
    problems: problemsOf(store, graph),
  }
}

export function problemsOf(store: Store, graph: Graph): GraphProblem[] {
  // A project's repo is stored as typed (`~` and all); the graph's and its nodes' are expanded on save.
  return graphProblems(graph, { projects: store.projects.map((p) => ({ ...p, repo: expandHome(p.repo) })), otherGraphs: store.graphs.filter((g) => g.id !== graph.id) })
}

/** Every build node's slice size, time-boxed — for the drawing. */
export async function graphSlices(store: Store, graph: Graph): Promise<Map<string, SliceFact>> {
  const builds = graph.nodes.map((n) => projectOfNode(store, n)).filter((p): p is Project => !!p && p.mode === 'standard')
  const sizes = await Promise.all(builds.map((p) => within(readSlice(store, p), FACT_WAIT_MS, { state: 'unknown' } as SliceFact)))
  return new Map(builds.map((p, i) => [p.id, sizes[i]!]))
}

// ── Writes: create, shape, delete ───────────────────────────────────────────

/** A new, empty graph for a codebase (POST /api/graphs). Its shape, if sent, goes through saveGraphShape. */
export function createGraph(store: Store, input: { title?: unknown; description?: unknown; repo?: unknown }): Graph {
  const ts = now()
  const repo = typeof input.repo === 'string' ? repoPath(input.repo) : ''
  const graph: Graph = {
    id: newId('graph'),
    key: nextKey(store, 'graph'),
    title: String(input.title ?? '').trim().slice(0, 200),
    description: String(input.description ?? '').trim(),
    repo,
    nodes: [],
    edges: [],
    run: null,
    createdAt: ts,
    updatedAt: ts,
  }
  store.graphs.push(graph)
  if (repo) rememberRepo(store, { path: repo }, { touch: false })
  return graph
}

/**
 * The whole-shape save (PUT /api/graphs/:id {nodes, edges, title?, description?}):
 * stored as sent — a draft may be half-built — with every problem in it
 * answered beside it, like a run plan. A real node's mode follows its project.
 */
export function saveGraphShape(store: Store, graph: Graph, raw: any): GraphProblem[] {
  const { nodes, edges, notes } = mergeGraphShape(graph, raw ?? {}, () => newId('gnode'))
  for (const n of nodes) {
    const p = n.projectId ? findByRef(store.projects, n.projectId) : undefined
    if (p) {
      n.projectId = p.id
      n.mode = p.mode
    }
    // `repo` is a proposed node's field: a node with a project takes its
    // codebase from the project, so a repo sent on it (the view's effective
    // `repo`, echoed back) is dropped.
    setNodeRepo(n, p ? '' : n.repo, graph.repo)
  }
  // A new review or plan-review node is refused whole, before anything is
  // stored; review nodes the graph already holds save as they are.
  const refusal = newReviewNodeRefusal(graph, nodes)
  if (refusal) throw bad(refusal)
  graph.nodes = nodes
  graph.edges = edges
  if (typeof raw?.title === 'string') graph.title = raw.title.trim().slice(0, 200)
  if (typeof raw?.description === 'string') graph.description = raw.description.trim()
  graph.updatedAt = now()
  return [...notes, ...problemsOf(store, graph)]
}

/**
 * Add one node (POST /api/graphs/:id/nodes): an existing project ({projectId})
 * or a proposed one ({mode, title, note?}). `after` names the nodes that lead
 * into it, and `cut` ({reason, why?}) says why it is a build of its own — kept
 * on each of those edges (CUT_REASONS, app/utils/graphs.ts); an unknown reason
 * is a 400, so a planner's typo never reads as "not said".
 */
export function addGraphNode(store: Store, graph: Graph, raw: any): { node: GraphNode; problems: GraphProblem[] } {
  const cut = raw?.cut && typeof raw.cut === 'object' ? raw.cut : null
  if (cut && cut.reason !== undefined && cut.reason !== '' && !coerceCutReason(cut.reason)) {
    throw bad(`cut.reason is one of ${CUT_REASONS.join(', ')} — not ${JSON.stringify(cut.reason)}`)
  }
  const edgeCut = cut ? { reason: coerceCutReason(cut.reason), why: String(cut.why ?? '') } : {}
  const p = raw?.projectId ? findByRef(store.projects, raw.projectId) : undefined
  if (raw?.projectId && !p) throw notFound(`project ${raw.projectId} not found`)
  if (!p && !String(raw?.title ?? '').trim()) throw bad('send {projectId} for an existing project, or {mode, title} for a proposed one')
  const id = newId('gnode')
  const problems = saveGraphShape(store, graph, {
    nodes: [...graph.nodes, { id, mode: p?.mode ?? raw.mode, projectId: p?.id ?? null, title: p ? p.title : String(raw.title), note: String(raw.note ?? ''), stackOn: raw.stackOn ?? null, ...(!p && typeof raw.repo === 'string' ? { repo: raw.repo } : {}) }],
    edges: [...graph.edges, ...(Array.isArray(raw?.after) ? raw.after.map((from: string) => ({ from, to: id, ...edgeCut })) : [])],
  })
  return { node: graph.nodes.find((n) => n.id === id)!, problems }
}

/** A node's own codebase, expanded like the graph's with no trailing slash; the graph's own needs no copy on the node. */
function setNodeRepo(n: GraphNode, repo: string | undefined, graphRepo: string): void {
  const r = repo ? repoPath(repo) : ''
  if (r && r !== repoPath(graphRepo)) n.repo = r
  else delete n.repo
}

/** A deleted project leaves its node proposed again, under the project's last title and in its codebase. */
export function detachProjectFromGraphs(store: Store, project: Pick<Project, 'id' | 'title' | 'repo'>): void {
  for (const g of store.graphs) {
    for (const n of g.nodes) {
      if (n.projectId !== project.id) continue
      n.projectId = null
      n.title = project.title
      setNodeRepo(n, project.repo, g.repo)
      n.enteredAt = null
      n.enteredNote = ''
      n.enteredBriefing = null
      g.updatedAt = now()
    }
  }
}

// ── Facts ───────────────────────────────────────────────────────────────────

type Check = { conclusion?: string; status?: string; state?: string }
function ciOf(checks: Check[]): RollupFact['ci'] {
  const outcome = (c: Check) => (c.conclusion || c.state || c.status || '').toUpperCase()
  if (!checks.length) return 'none'
  if (checks.some((c) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(outcome(c)))) return 'failed'
  if (checks.some((c) => ['', 'PENDING', 'QUEUED', 'IN_PROGRESS', 'EXPECTED', 'WAITING'].includes(outcome(c)))) return 'pending'
  return 'passed'
}

/**
 * The project's roll-up PR — the one whose head is its integration branch —
 * open first, else the latest merged, else closed. Through the gh cache under
 * the repo's 'prs' keys, so a push or a new PR (forgetRepoGithub) drops it.
 */
async function readRollup(project: Project): Promise<RollupFact> {
  const branch = project.integrationBranch.trim()
  if (!project.repo.trim() || !branch) return { state: 'no-branch', ci: 'none' }
  const repoDir = resolveRepoDir(project.repo)
  const hit = await ghCached(
    ghKey('prs', repoDir, 'rollup', branch),
    async () =>
      JSON.parse(await run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '5', '--json', 'number,state,url,baseRefName,statusCheckRollup'], repoDir)) as Array<{
        number: number
        state: string
        url: string
        baseRefName: string
        statusCheckRollup?: Check[]
      }>,
  )
  const list = hit.value
  const pr = list.find((p) => p.state === 'OPEN') ?? list.find((p) => p.state === 'MERGED') ?? list[0]
  if (!pr) return { state: 'none', ci: 'none' }
  return {
    state: pr.state === 'OPEN' ? 'open' : pr.state === 'MERGED' ? 'merged' : 'closed',
    number: pr.number,
    url: pr.url,
    base: pr.baseRefName,
    ci: ciOf(pr.statusCheckRollup ?? []),
  }
}

/** gh failed outright (not slow): say so, so the briefing stops waiting for an answer that won't come. */
const rollupError = (err: any): RollupFact => ({ state: 'unknown', ci: 'unknown', error: String(err?.statusMessage ?? err?.message ?? err).replace(/\s+/g, ' ').trim().slice(0, 200) })

// The slice and the branch state both come from "stacking"'s
// integrationBranchState — the integration branch against its slice base (the
// commit its own work starts from, so a stacked build counts only its own
// work), the same base the Diff tab measures from. Local git plus two cached
// network reads; held for a few seconds so one briefing or drawing asks once
// per project.
const STATE_TTL_MS = 3000
const states = new Map<string, { at: number; state: Promise<IntegrationBranchState> }>()
function branchStateOf(store: Store, project: Project): Promise<IntegrationBranchState> {
  const key = `${project.id}\n${project.integrationBranch}\n${integrationBaseOf(project)}`
  const hit = states.get(key)
  if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit.state
  const state = integrationBranchState(store, project)
  states.set(key, { at: Date.now(), state })
  if (states.size > 64) states.delete(states.keys().next().value!)
  return state
}

/** The build's slice size against its base. No branch, or nothing on it yet, is 'none' with the reason — never zeros. */
export async function readSlice(store: Store, project: Project): Promise<SliceFact> {
  if (!project.repo.trim()) return { state: 'none', reason: 'the project has no repo' }
  if (!project.integrationBranch.trim()) return { state: 'none', reason: 'no integration branch yet' }
  const s = await branchStateOf(store, project)
  if (!s.configured) return { state: 'none', reason: s.error ?? `${project.integrationBranch} isn't in this clone` }
  if (!s.slice || !s.slice.files) return { state: 'none', reason: `no commits on ${project.integrationBranch} beyond ${s.baseBranch || 'its base'} yet` }
  return { state: 'ok', files: s.slice.files, additions: s.slice.additions, deletions: s.slice.deletions, base: s.baseBranch }
}

/** The integration branch against its base: behind/ahead, unpushed, whether the base exists and the upstream looks merged. */
async function readBranch(store: Store, project: Project): Promise<BranchFact> {
  if (!project.repo.trim() || !project.integrationBranch.trim()) return { known: false }
  const s = await branchStateOf(store, project)
  if (!s.configured) return { known: false }
  return { known: true, base: s.baseBranch, behind: s.behind, ahead: s.ahead, unpushed: s.unpushed, baseExists: s.baseExists, upstreamMerged: s.upstreamMerged }
}

/** Every fact the briefing reads about one project. GitHub/git facts only when `deep`. */
export async function projectFacts(store: Store, graph: Graph, project: Project, deep: { github: boolean; git: boolean; finalReview?: boolean }): Promise<ProjectFacts> {
  // A plan's ticket-plan drafts aren't its tickets (they are counted in `plan`).
  const mine = store.tickets.filter((t) => t.projectId === project.id && !isDraftTicket(t))
  const open = mine.filter((t) => !isFinishedStatus(t.status))
  const inGraph = new Set(graph.nodes.map((n) => n.projectId).filter(Boolean))
  const byId = new Map(store.tickets.map((t) => [t.id, t]))
  const blockedOutside = open.flatMap((t) =>
    t.blockedBy
      .map((id) => byId.get(id))
      .filter((b) => !!b && !isFinishedStatus(b.status) && (!b.projectId || !inGraph.has(b.projectId)))
      .map((b) => ({ ticket: t.key, blocker: b!.key })),
  )
  const reviewRuns = project.mode === 'prreview' ? project.prReview?.runs : project.mode === 'planreview' ? project.planReview?.runs : undefined
  const lastRun = reviewRuns?.at(-1)
  const [rollup, branch, slice, finalReview] = await Promise.all([
    deep.github ? within(readRollup(project).catch(rollupError), FACT_WAIT_MS, { state: 'unknown', ci: 'unknown' } as RollupFact) : Promise.resolve({ state: 'unknown', ci: 'unknown' } as RollupFact),
    deep.git ? within(readBranch(store, project), FACT_WAIT_MS, { known: false } as BranchFact) : Promise.resolve({ known: false } as BranchFact),
    deep.git ? within(readSlice(store, project), FACT_WAIT_MS, { state: 'unknown' } as SliceFact) : Promise.resolve({ state: 'unknown' } as SliceFact),
    // An upstream build's final review: the stored record, with the branch tip
    // read for "reviewed at an older head" — slow, it is the record alone.
    deep.finalReview ? within(readFinalReview(store, project).catch(() => storedFinalReview(store, project)), FACT_WAIT_MS, storedFinalReview(store, project)) : Promise.resolve(null),
  ])
  return {
    id: project.id,
    key: project.key,
    title: project.title,
    mode: project.mode,
    tickets: {
      total: mine.length,
      done: mine.length - open.length,
      open: open.length,
      inProgress: open.filter((t) => t.status === 'in_progress').map((t) => t.key),
      hitlOpen: open.filter((t) => t.labels.includes('hitl')).map((t) => t.key),
    },
    auto: !!project.auto?.enabled,
    integrationBranch: project.integrationBranch,
    integrationBase: integrationBaseOf(project),
    outcomeDoc: outcomeDocOf(store.docs, project.id)?.key ?? null,
    review:
      project.mode === 'prreview' || project.mode === 'planreview'
        ? { runs: reviewRuns?.length ?? 0, running: lastRun?.status === 'running', verdict: lastRun?.verdict ?? '', openFindings: open.length }
        : null,
    finalReview,
    plan: project.mode === 'plan' ? planFactOf(store, project) : null,
    research: project.mode === 'research' ? researchFactOf(store, project) : null,
    sharedWith: project.mode === 'standard' ? branchSharers(store.projects, project) : [],
    blockedOutside,
    rollup,
    branch,
    slice,
  }
}

/** What a research project delivered, for the briefing downstream of it (researchOutcome.ts reads the same tickets and docs). */
export function researchFactOf(store: Store, project: Project): ResearchFact {
  const tickets = researchTicketsOf(store.tickets, project)
  return {
    instruction: project.research?.outcome ?? '',
    findings: outcomeFindings(tickets, store.docs),
    outcomes: (project.researchOutcomes?.records ?? []).map((r) => ({ reportedAt: r.reportedAt, summary: r.summary, products: r.products })),
    missing: outcomeMissing(tickets),
    runOn: !!project.auto?.enabled,
    outcomeRunning: !!project.researchOutcomes?.running,
  }
}

/**
 * The briefing in front of a node (GET …/nodes/:nodeId/briefing): the facts
 * about every upstream and the node's own project, then the flags. GitHub is
 * asked about upstream builds only (their roll-up PRs); git about upstream
 * builds before a review (the slice and branch state), and for every upstream
 * build's tip (its final review: reviewed at an older head?).
 */
export async function graphBriefing(store: Store, graph: Graph, nodeId: string, opts: { stackOn?: string | null } = {}): Promise<Briefing> {
  const node = findGraphNode(graph, nodeId)
  const ups = upstreamNodes(graph, node.id)
  const wanted = [...ups.map((u) => ({ n: u, upstream: true })), { n: node, upstream: false }]
  const facts = new Map<string, ProjectFacts>()
  await Promise.all(
    wanted.map(async ({ n, upstream }) => {
      const p = projectOfNode(store, n)
      if (!p) return
      const build = p.mode === 'standard'
      const deep = { github: upstream && build, git: upstream && build && node.mode === 'prreview', finalReview: upstream && build }
      facts.set(p.id, await projectFacts(store, graph, p, deep))
    }),
  )
  const slot = node.mode === 'standard' ? await buildSlot(store, graph, node) : null
  return assembleBriefing({ graph, nodeId: node.id, facts, stackOn: opts.stackOn, slot, repoOf: (n) => nodeRepoPath(store, graph, n), at: now() })
}

/** nodeRepo with the project's repo resolved (projectRepoPath): a project stored as `~/…` is in the graph's expanded codebase, not another. */
function resolvedNodeRepo(graph: Graph, node: Pick<GraphNode, 'repo'>, project?: Project | null): string {
  return nodeRepo(graph, node, project ? { repo: projectRepoPath(project) } : null)
}

/** A node's codebase (resolvedNodeRepo) as one path: `~` expanded, no trailing slash — the one rule the Graphs list and the graph run both read. */
export function nodeRepoPath(store: Store, graph: Graph, node: GraphNode): string {
  return repoPath(resolvedNodeRepo(graph, node, projectOfNode(store, node)))
}

/** Whether a graph spans the codebase at `repo`: its own codebase or any node's (nodeRepoPath). */
export function graphSpansRepo(store: Store, graph: Graph, repo: string): boolean {
  const want = repoPath(repo)
  return repoPath(graph.repo) === want || graph.nodes.some((n) => nodeRepoPath(store, graph, n) === want)
}

/** The worktree guide's body of a codebase — a graph's or a node's ('' = no guide). */
export function guideOf(store: Store, repo: string): string {
  const path = repo ? expandHome(repo) : ''
  return (path && findKnownRepo(store, path)?.worktreeGuide?.body) || ''
}

/**
 * The slot Move on proposes for a build node (moveOnSlot): read only when the
 * codebase's worktree guide names a slot variable the build hasn't set, so a
 * codebase with no slots never runs its fleet command here. A fleet that
 * can't be read, or hasn't answered in SLOT_WAIT_MS, proposes nothing.
 */
export async function buildSlot(store: Store, graph: Graph, node: GraphNode): Promise<MoveOnSlot | null> {
  const project = projectOfNode(store, node) ?? null
  const repo = resolvedNodeRepo(graph, node, project)
  const guide = guideOf(store, repo)
  const slotVar = guideSlotVar(guide)
  if (!slotVar || !repo || (project?.vars?.[slotVar] ?? '').trim()) return null
  // resolveRepoDir throws for a codebase that's gone: inside the async, so it reads as no fleet.
  const fleet = await within((async () => getFleet(resolveRepoDir(repo)))().catch(() => null), SLOT_WAIT_MS, null)
  if (!fleet) return null
  // Each environment by its real path too, so a symlinked dir still reads as the main checkout.
  const environments = fleet.environments.map((e) => ({ ...e, dir: realOr(e.dir) }))
  return moveOnSlot({ guide, fleet: { ...fleet, environments }, projects: slotProjects(store, repo), build: project, main: mainCheckoutOf(store, repo) })
}

/** A path's real path; the path as given when it can't be resolved (or is ''). */
function realOr(path: string): string {
  if (!path) return path
  try { return realpathSync(path) } catch { return path }
}

/** The codebase's main checkout — its root (as given and real) and default branch — which Move on never proposes as a slot. */
function mainCheckoutOf(store: Store, repo: string): MainCheckout {
  let dir = ''
  try { dir = resolveRepoDir(repo) } catch { return {} }
  return { dirs: [...new Set([dir, realOr(dir)])], branch: findKnownRepo(store, expandHome(repo))?.defaultBranch ?? '' }
}

/** How long a briefing waits on the fleet's state command for a slot proposal. */
const SLOT_WAIT_MS = 5000

// ── Creating a proposed node's project ──────────────────────────────────────

export function newPlainProject(store: Store, input: { title: string; description: string; mode: Project['mode']; repo: string }): Project {
  const ts = now()
  const project = {
    id: newId('proj'),
    key: nextKey(store, 'project'),
    title: input.title.slice(0, 200),
    description: input.description,
    mode: input.mode,
    repo: input.repo,
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: null,
    hidden: false,
    share: null,
    prompts: {},
    createdAt: ts,
    updatedAt: ts,
  } as Project
  store.projects.push(project)
  if (project.repo) rememberRepo(store, { path: expandHome(project.repo) })
  return project
}

/**
 * Give a proposed node its project, and link it — what Move on does for a
 * proposed node, and what an approve step that creates the projects of
 * proposed nodes (without entering them) should call. Starts nothing.
 *
 *  - build / plan / predeploy: a plain project in the node's codebase (its
 *    own `repo`, else the graph's — nodeRepo), titled and described from the node.
 *  - research: an empty research project in the node's codebase, the node's
 *    note as its brief, no outcome instruction yet.
 *  - review / plan review: refused (409, moveOnRefusal) — a proposed review
 *    node never gets a project; the build's run reviews its own work.
 *
 * Returns the project, plus notes on what was chosen. Already-real nodes are
 * answered as they are.
 */
export async function createNodeProject(graphRef: string, nodeId: string): Promise<{ project: Project; created: boolean; notes: string[] }> {
  const store = loadStore()
  let graph = findGraph(store, graphRef)
  let node = findGraphNode(graph, nodeId)
  const existing = projectOfNode(store, node)
  if (existing) return { project: existing, created: false, notes: [] }
  const title = node.title.trim() || `${graph.title || graph.key} · ${projectTypeLabel(node.mode)}`
  const notes: string[] = []
  // repoPath: a graph stored before its repo was normalised may still carry a trailing slash.
  const repo = repoPath(nodeRepo(graph, node))
  let projectId: string

  if (isReviewNodeMode(node.mode)) {
    throw createError({ statusCode: 409, statusMessage: moveOnRefusal({ mode: node.mode, proposed: true }) })
  } else if (node.mode === 'research') {
    if (!repo) throw bad(`neither this node nor ${graph.key} has a codebase — a research project belongs to one`)
    projectId = createResearchProject(store, { repo, title, description: noteMarkdown(node.note) }).id
  } else if (node.mode === 'standard' || node.mode === 'plan' || node.mode === 'predeploy') {
    projectId = newPlainProject(store, { title, description: noteMarkdown(node.note), mode: node.mode, repo }).id
  } else {
    throw bad(`a ${projectTypeLabel(node.mode)} node can't make its project here yet`)
  }

  // The helpers above save on their own: link against a fresh copy.
  graph = findGraph(store, graph.id)
  node = findGraphNode(graph, node.id)
  const project = store.projects.find((p) => p.id === projectId)!
  node.projectId = project.id
  node.mode = project.mode
  node.title = project.title
  graph.updatedAt = now()
  saveStore(store)
  return { project, created: true, notes }
}

// ── Move on ─────────────────────────────────────────────────────────────────

/**
 * POST /api/graphs/:id/nodes/:nodeId/enter {note?, stackOn?, slot?} — works for
 * every node but a proposed review or plan-review one (409, moveOnRefusal):
 * creates the node's project if it is still proposed, records the stacking
 * choice (a build whose project has no integration branch yet gets its base
 * set to the upstream build's integration branch; one that already has a
 * branch is left alone and flagged), and stamps enteredAt with the briefing
 * shown. Starts nothing. `stackOn` omitted keeps the node's stored choice;
 * null or '' means the default branch.
 *
 * `slot` (a build): the slot the human confirmed from the briefing's
 * proposal (TICK-1252), set as the codebase's slot variable — the one its
 * worktree guide names — on the build; '' or null = none. It connects
 * nothing (the cut does, once the build has its variable) and never refuses:
 * a slot that can't be set is a warning flag, and Move on goes ahead without
 * it. Omitted, no slot is set.
 */
export async function enterGraphNode(graphRef: string, nodeId: string, body: { note?: unknown; stackOn?: unknown; slot?: unknown }) {
  let store = loadStore()
  let graph = findGraph(store, graphRef)
  let node = findGraphNode(graph, nodeId)
  const refusal = moveOnRefusal({ mode: node.mode, proposed: !projectOfNode(store, node) })
  if (refusal) throw createError({ statusCode: 409, statusMessage: refusal })
  let stackOn = body.stackOn === undefined ? node.stackOn : typeof body.stackOn === 'string' && body.stackOn ? body.stackOn : null
  if (stackOn) {
    const on = graph.nodes.find((n) => n.id === stackOn)
    if (node.mode !== 'standard') throw bad('only a build stacks on an upstream')
    if (!on || on.mode !== 'standard' || !upstreamNodes(graph, node.id).some((u) => u.id === on.id)) throw bad('stackOn must name a build directly upstream of this node')
    // A build stacks only on one in its own codebase: a sent one across is refused, a stored one (a graph problem) is dropped.
    if (!sameCodebase(nodeRepoPath(store, graph, on), nodeRepoPath(store, graph, node))) {
      if (body.stackOn !== undefined) throw bad('stackOn names a build in another codebase — a build stacks only on one in its own codebase')
      stackOn = null
    }
  }
  const briefing = await graphBriefing(store, graph, node.id, { stackOn })

  const made = node.projectId ? null : await createNodeProject(graph.id, node.id)
  store = loadStore()
  graph = findGraph(store, graph.id)
  node = findGraphNode(graph, node.id)
  const project = projectOfNode(store, node)!
  const flags: BriefingFlag[] = (made?.notes ?? []).map((message) => ({ level: 'info', nodeId: node.id, message }))

  if (node.mode === 'standard' && stackOn) {
    const up = projectOfNode(store, graph.nodes.find((n) => n.id === stackOn)!)
    const upBranch = up?.integrationBranch.trim() ?? ''
    if (!upBranch) flags.push({ level: 'warning', nodeId: stackOn, message: `${up?.key ?? 'The upstream build'} has no integration branch yet — ${project.key}'s base was left at the default branch.` })
    else if (!project.integrationBranch.trim()) {
      ;(project as { integrationBase?: string }).integrationBase = upBranch
      project.updatedAt = now()
      flags.push({ level: 'info', nodeId: node.id, message: `${project.key}'s base is now ${upBranch}: its integration branch is cut from there.` })
    } else if (integrationBaseOf(project) !== upBranch) {
      flags.push({ level: 'warning', nodeId: node.id, message: `${project.key} already has its integration branch ${project.integrationBranch} (from ${integrationBaseOf(project) || 'the default branch'}) — its base was left alone.` })
    }
  }
  node.stackOn = node.mode === 'standard' ? stackOn : null
  node.enteredAt = now()
  node.enteredNote = String(body.note ?? '').trim()
  node.enteredBriefing = briefing
  const slot = node.mode === 'standard' ? enterSlot(store, graph, node, project, briefing, body.slot, (level, message) => flags.push({ level, nodeId: node.id, message })) : null
  graph.updatedAt = node.enteredAt
  saveStore(store)
  // A slot picked on a build whose branch is cut connects it there now
  // (TICK-1307), through the same session as the cut — after the save, so
  // the session reads the new variable. A branch not cut yet is connected
  // when it is cut.
  let connect: CutConnectAnswer | null = null
  const branch = project.integrationBranch.trim()
  if (slot && branch) {
    connect = await connectChosenSlot(store, project)
    flags.push(connect.dispatched
      ? { level: 'info', nodeId: node.id, message: `${project.key}'s ${slot.slotVar} is now ${slot.value} — a connect session is checking ${branch} out there.` }
      : { level: 'warning', nodeId: node.id, message: `${project.key}'s ${slot.slotVar} is now ${slot.value}, but ${branch} wasn't connected: ${connect.why || 'the connect session did not start'} — press Connect worktree on its Overview tab.` })
  }
  const view = graphView(store, graph)
  return { graph: view, node: view.nodes.find((n) => n.id === node.id)!, project, created: !!made?.created, briefing, slot, connect, flags }
}

/**
 * Move on's slot: set `asked` (the human's confirmed pick) as the codebase's
 * slot variable on `project`, in `store` — the caller saves. Checked against
 * the slots the briefing just offered (`briefing.slot`), so the fleet isn't
 * read twice; a held slot may be picked deliberately. Only a build with no
 * slot variable is offered one, so a set slot is never overwritten. Connects
 * nothing itself — enterGraphNode does, after the save, for a build whose
 * branch is cut. Never throws: what went wrong is a warning flag.
 */
function enterSlot(store: Store, graph: Graph, node: GraphNode, project: Project, briefing: Briefing, asked: unknown, flag: (level: BriefingFlag['level'], message: string) => void): AssignedSlot | null {
  if (asked === undefined) return null
  const value = asked === null ? '' : String(asked).trim()
  const offer = briefing.slot
  if (!offer) {
    if (!value) return null
    const slotVar = guideSlotVar(guideOf(store, resolvedNodeRepo(graph, node, project)))
    const has = slotVar ? (project.vars?.[slotVar] ?? '').trim() : ''
    flag('warning', has
      ? `No slot set: ${project.key} already has ${slotVar} = ${has} — left as it is.`
      : `No slot set: the briefing offered none (no slot variable in the worktree guide, no fleet record, or the fleet didn't answer) — ${project.key} moved on without one.`)
    return null
  }
  if (!value) {
    flag('info', `${project.key} has no slot yet — set ${offer.slotVar} on it when it needs one.`)
    return null
  }
  const { slot, problem } = setSlotVar(project, offer, value)
  if (!slot) {
    flag('warning', `No slot set: ${problem} — ${project.key} moved on without one.`)
    return null
  }
  if (!project.integrationBranch.trim()) flag('info', `${project.key}'s ${slot.slotVar} is now ${slot.value} — its integration branch is connected there when it is cut.`)
  return slot
}

// ── A research outcome's projects ───────────────────────────────────────────

/**
 * The graph `project` sits in — made around it (titled after it, in its
 * codebase) when it's in none. A project a graph is made around is the
 * graph's start and already being worked, so its node counts as moved on
 * into: its page doesn't ask the human to move on into it. Mutates `store`;
 * the caller saves.
 */
export function ensureGraphAround(store: Store, project: Project): { graph: Graph; nodeId: string; created: boolean } {
  const hit = graphOfProject(store.graphs, project.id)
  if (hit) return { graph: hit.graph, nodeId: hit.node.id, created: false }
  const graph = createGraph(store, { title: project.title, repo: project.repo })
  saveGraphShape(store, graph, { nodes: [{ projectId: project.id, mode: project.mode, title: project.title }], edges: [] })
  graph.nodes[0]!.enteredAt = graph.createdAt
  return { graph, nodeId: graph.nodes[0]!.id, created: true }
}

/**
 * A research project's outcome made `made`: each plan or build project among
 * them (in no graph yet) becomes a node directly after the research node —
 * not moved on into. Research in no graph has one made around it first, but
 * only when such a project is there to join it. Mutates `store` (the caller
 * saves); returns what it added.
 */
export function linkOutcomeProjects(store: Store, research: Project, made: Project[]): OutcomeLink[] {
  const inAGraph = new Set(store.graphs.flatMap((g) => g.nodes.map((n) => n.projectId)).filter((id): id is string => !!id))
  if (!made.some((p) => OUTCOME_NODE_MODES.includes(p.mode) && !inAGraph.has(p.id))) return []
  const { graph } = ensureGraphAround(store, research)
  const { nodes, edges } = outcomeNodes(graph, research, made, inAGraph, () => newId('gnode'))
  if (!nodes.length) return []
  graph.nodes.push(...nodes)
  graph.edges.push(...edges)
  graph.updatedAt = now()
  const keyOf = new Map(made.map((p) => [p.id, p.key]))
  return nodes.map((n) => ({ graph: graph.key, nodeId: n.id, project: keyOf.get(n.projectId!)! }))
}

// ── A project's place in its graph (the project page's strip) ───────────────

export function projectGraphPlace(store: Store, project: Project) {
  const hit = graphOfProject(store.graphs, project.id)
  if (!hit) return { graph: null }
  const { graph, node } = hit
  const view = graphView(store, graph)
  const nodeView = view.nodes.find((n) => n.id === node.id)!
  const link = (n: GraphNode) => view.nodes.find((x) => x.id === n.id)!
  const brief = (n: GraphNodeView) => ({ nodeId: n.id, title: n.title, type: n.type, state: n.state, project: n.project && { key: n.project.key, url: n.project.url } })
  return {
    graph: { id: graph.id, key: graph.key, name: view.name, url: view.url },
    node: nodeView,
    upstream: upstreamNodes(graph, node.id).map(link).map(brief),
    downstream: downstreamNodes(graph, node.id).map(link).map(brief),
  }
}
