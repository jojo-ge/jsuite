// Graphs — how a large piece of work is cut into builds, one capability each,
// and handed along: a stored, hand-built set of plan and build projects
// (nodes) joined by directed edges ("work passes from this project to that
// one"). An edge into a build may say why the build is its own (its `reason`:
// it depends on the one before, it is an improvement on it, production must
// verify the one before first, or the one before is a step in a high-risk
// change) — the last two never hold a build, they hold its RELEASE: its pull
// request stays a draft until the operator has checked (contracts.ts). Research
// projects may sit in front of the plan or build they inform. A project sits
// in at most one node of one graph, and a node may be PROPOSED (no project
// yet — it gets one when the human moves on into it). New review and plan
// review nodes are refused (a build reviews its own work in its run); graphs
// that already hold them keep them, read and saved as they are.
//
// Nothing here gates a run. Before each node is one briefing covering all
// of its upstreams: what jTicket can look up itself (tickets, running work,
// roll-up PRs, reviews, the slice's size) plus `flags` — the things not in the
// expected state, as warnings. "Move on" (enter) works into every node but a
// proposed review one; the briefing shown at that moment is kept on the node
// as a record.
//
// Machine-local: graphs never go on the share-sync wire. Cross-project ticket
// blockers are plain ticket facts and no longer make a graph (the one-time
// seed below turned the old derived graphs into stored ones).
//
// Pure: no Nuxt, no I/O — tests/graphs.test.ts. The facts a briefing reads are
// gathered by server/utils/graphs.ts and handed in already fetched.
import type { BuildRole } from './contractMarks'
import { OUTCOME_LABEL } from './autoLoop'
import { finalReviewSummary, staleLine, type FinalReviewFact } from './finalReview'
import { projectTypeLabel } from './projectType'
import type { OutcomeFinding, OutcomeMissing, OutcomeProduct } from './researchOutcome'
import type { MoveOnSlot } from './fleetSlots'
import { coerceGraphRun, type GraphRun } from './graphRun'

// ── The stored shape (store.graphs) ─────────────────────────────────────────

export interface GraphNode {
  id: string
  /** The project mode this node is or will be: 'plan' | 'planreview' | 'standard' | 'prreview' | … */
  mode: string
  /** null = proposed: no project yet. */
  projectId: string | null
  /** Shown while proposed; the project's own title wins once it exists. */
  title: string
  /** Why this node exists (the proposer's reasoning — for a build, what the slice is and how big). '' when hand-made. */
  note: string
  /** When the human pressed Move on into this node; null = not yet. */
  enteredAt: string | null
  /** Free text the human left at that moment. */
  enteredNote: string
  /** The briefing shown at that moment (a record — never re-read as live state). */
  enteredBriefing: unknown | null
  /** Build nodes: the upstream node this build stacks on; null = the default branch. */
  stackOn: string | null
}

/**
 * Why the build an edge leads into is a build of its own — the reason for the
 * cut between the two (the ticket plan names it; '' = not said):
 *
 *  - depends      the downstream capability depends on the upstream one, so it
 *                 is stacked after it.
 *  - improvement  the upstream is whole without the downstream: the essential
 *                 part first, the improvement after.
 *  - verify       production must verify the upstream before the downstream
 *                 goes on (a migration of existing data, not a new column).
 *  - risk         the upstream is a step in a high-risk change — the operator
 *                 said so — and a human checks it before more goes on top.
 *
 * Line count, feature flags and "this cut is safe to ship" are never reasons.
 * None of them stops a graph's run: it builds on. `verify` and `risk` hold the
 * release (holdsRelease): the pull request the downstream build goes out in is
 * a draft until the operator says it is checked.
 */
export const CUT_REASONS = ['depends', 'improvement', 'verify', 'risk'] as const
export type CutReason = (typeof CUT_REASONS)[number]

export const CUT_REASON_LABEL: Record<CutReason, string> = {
  depends: 'Depends on it',
  improvement: 'Improvement on it',
  verify: 'Production verifies it first',
  risk: 'High-risk step, checked first',
}

/** What each reason means for the build after the cut, in one clause. */
export const CUT_REASON_HINT: Record<CutReason, string> = {
  depends: 'this capability depends on the one before, so it stacks after it — the run goes straight on',
  improvement: 'the one before is whole without this — the run goes straight on',
  verify: 'production must verify the one before first — it is built right away, and its pull request is held until you have checked',
  risk: 'the one before is a step in a high-risk change — it is built right away, and its pull request is held until you have checked',
}

export const coerceCutReason = (v: unknown): CutReason | '' => ((CUT_REASONS as readonly string[]).includes(v as string) ? (v as CutReason) : '')

/** Does this cut hold the release of the build after it until the operator has checked? It never holds the build itself. */
export const holdsRelease = (edge: Pick<GraphEdge, 'reason'>): boolean => edge.reason === 'verify' || edge.reason === 'risk'

export interface GraphEdge {
  from: string
  to: string
  /** Why the downstream build is its own build ('' = not said). */
  reason: CutReason | ''
  /** The cut in the planner's words: what must be verified, what the risk is. */
  why: string
}

export interface Graph {
  id: string
  /** G-1 */
  key: string
  title: string
  description: string
  /** The codebase, like Project.repo. */
  repo: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** The graph's run — its builds started one after another without the operator (graphRun.ts); null = never run. */
  run: GraphRun | null
  createdAt: string
  updatedAt: string
}

export interface GraphProblem {
  /** The node it's about ('' = the graph as a whole). */
  nodeId: string
  message: string
}

/** The modes a stored node may name: every project mode but monitor. A graph takes no new REVIEW_NODE_MODES node; stored ones still read. */
export const GRAPH_NODE_MODES = ['research', 'plan', 'planreview', 'standard', 'prreview', 'predeploy', 'todo'] as const

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null)

/** A node's mode as stored: a known mode, 'wayfinder' read as 'plan', anything else 'standard' (as the store coerces projects). */
export function coerceNodeMode(v: unknown): string {
  if (v === 'wayfinder') return 'plan'
  return (GRAPH_NODE_MODES as readonly string[]).includes(v as string) ? (v as string) : 'standard'
}

/** One stored node with its load-time defaults; null when it has no id. */
export function coerceGraphNode(raw: any): GraphNode | null {
  if (!raw || typeof raw !== 'object' || !str(raw.id)) return null
  return {
    id: raw.id,
    mode: coerceNodeMode(raw.mode),
    projectId: strOrNull(raw.projectId),
    title: str(raw.title),
    note: str(raw.note),
    enteredAt: strOrNull(raw.enteredAt),
    enteredNote: str(raw.enteredNote),
    enteredBriefing: raw.enteredBriefing ?? null,
    stackOn: strOrNull(raw.stackOn),
  }
}

/**
 * Edges deduped, with self-loops and edges to unknown nodes left out. An edge
 * sent with no `reason` / `why` of its own keeps the one `stored` has for the
 * same pair, so a save that only moves nodes about never loses why a cut was
 * made; sent (even as ''), it replaces it.
 */
export function cleanEdges(raw: unknown, nodeIds: ReadonlySet<string>, stored: readonly GraphEdge[] = []): GraphEdge[] {
  if (!Array.isArray(raw)) return []
  const was = new Map(stored.map((e) => [`${e.from}>${e.to}`, e]))
  const seen = new Set<string>()
  const out: GraphEdge[] = []
  for (const e of raw) {
    const from = str(e?.from)
    const to = str(e?.to)
    if (!from || !to || from === to || !nodeIds.has(from) || !nodeIds.has(to)) continue
    const k = `${from}>${to}`
    if (seen.has(k)) continue
    seen.add(k)
    const prev = was.get(k)
    out.push({
      from,
      to,
      reason: e && typeof e === 'object' && 'reason' in e ? coerceCutReason(e.reason) : (prev?.reason ?? ''),
      why: e && typeof e === 'object' && 'why' in e ? str(e.why).trim().slice(0, 500) : (prev?.why ?? ''),
    })
  }
  return out
}

/** A stored graph with its load-time defaults; null when it has no id. */
export function coerceGraph(raw: any): Graph | null {
  if (!raw || typeof raw !== 'object' || !str(raw.id)) return null
  const nodes = (Array.isArray(raw.nodes) ? raw.nodes : []).map(coerceGraphNode).filter((n: GraphNode | null): n is GraphNode => !!n)
  return {
    id: raw.id,
    key: str(raw.key),
    title: str(raw.title),
    description: str(raw.description),
    repo: str(raw.repo),
    nodes,
    edges: cleanEdges(raw.edges, new Set(nodes.map((n: GraphNode) => n.id))),
    run: coerceGraphRun(raw.run),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
  }
}

/**
 * A whole-shape save (PUT /api/graphs/:id): the nodes and edges as sent,
 * merged onto the stored graph. A node without an id (or with one the graph
 * doesn't have) is new and gets `mint()`. What the shape owns is mode,
 * project, title, note and stackOn; the entered record (enteredAt, its note and
 * briefing) is only ever written by Move on, so it is kept from the stored
 * node — and dropped when the node now names a different project. Edges to
 * nodes not in the shape are left out and reported.
 */
export function mergeGraphShape(
  stored: Graph,
  raw: { nodes?: unknown; edges?: unknown },
  mint: () => string,
): { nodes: GraphNode[]; edges: GraphEdge[]; notes: GraphProblem[] } {
  const was = new Map(stored.nodes.map((n) => [n.id, n]))
  const sent = Array.isArray(raw.nodes) ? raw.nodes : stored.nodes
  const used = new Set<string>()
  const nodes: GraphNode[] = []
  for (const r of sent) {
    if (!r || typeof r !== 'object') continue
    const prev = str((r as any).id) && !used.has((r as any).id) ? was.get((r as any).id) : undefined
    const id = prev?.id ?? (str((r as any).id) && !used.has((r as any).id) && !was.has((r as any).id) ? (r as any).id : mint())
    used.add(id)
    const projectId = 'projectId' in (r as any) ? strOrNull((r as any).projectId) : (prev?.projectId ?? null)
    const keepEntered = prev && prev.projectId === projectId
    nodes.push({
      id,
      mode: coerceNodeMode((r as any).mode ?? prev?.mode),
      projectId,
      title: 'title' in (r as any) ? str((r as any).title).trim() : (prev?.title ?? ''),
      note: 'note' in (r as any) ? str((r as any).note) : (prev?.note ?? ''),
      stackOn: 'stackOn' in (r as any) ? strOrNull((r as any).stackOn) : (prev?.stackOn ?? null),
      enteredAt: keepEntered ? prev.enteredAt : null,
      enteredNote: keepEntered ? prev.enteredNote : '',
      enteredBriefing: keepEntered ? prev.enteredBriefing : null,
    })
  }
  const ids = new Set(nodes.map((n) => n.id))
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : stored.edges
  const notes: GraphProblem[] = []
  for (const e of rawEdges as any[]) {
    const from = str(e?.from)
    const to = str(e?.to)
    if (from && to && (!ids.has(from) || !ids.has(to))) notes.push({ nodeId: '', message: `An edge ${from} → ${to} names a node that isn't in the graph — it was left out.` })
  }
  return { nodes, edges: cleanEdges(rawEdges, ids, stored.edges), notes }
}

// ── Review nodes: read, never added ─────────────────────────────────────────

/**
 * The review modes — a graph takes no new node of either. A build reviews its
 * own work inside its run, so a Review node after it reviewed it twice;
 * reviews are for other people's PRs (the Reviews board) and for extra review
 * on demand (a build's Review tab). Graphs that already hold review nodes keep
 * them: they load, draw and save as they are.
 */
export const REVIEW_NODE_MODES = ['prreview', 'planreview'] as const

export const isReviewNodeMode = (mode: string) => (REVIEW_NODE_MODES as readonly string[]).includes(mode)

/** Why — said by every refusal. */
export const REVIEW_NODE_WHY =
  "a build reviews its own work in its run; for more review use the build's Review tab, or the Reviews board for someone else's PR"

/**
 * The refusal of a shape that adds a review or plan-review node, or '' when it
 * adds none. `nodes` is the shape about to be stored, each node's mode already
 * following its project. A review node the stored graph already holds (same
 * id) is kept as long as it names the project it had, or none — so a graph
 * that has them saves unchanged, but a proposed review node can't be given a
 * project, nor a review node swapped onto another review, by a save.
 */
export function newReviewNodeRefusal(stored: Pick<Graph, 'nodes'>, nodes: ReadonlyArray<Pick<GraphNode, 'id' | 'mode' | 'title' | 'projectId'>>): string {
  const was = new Map(stored.nodes.map((n) => [n.id, n]))
  const kept = (n: Pick<GraphNode, 'id' | 'projectId'>) => {
    const prev = was.get(n.id)
    return !!prev && isReviewNodeMode(prev.mode) && (n.projectId === null || n.projectId === prev.projectId)
  }
  const added = nodes.filter((n) => isReviewNodeMode(n.mode) && !kept(n))
  if (!added.length) return ''
  const names = added.map((n) => `${n.title.trim() || projectTypeLabel(n.mode)} (${projectTypeLabel(n.mode)})`).join(', ')
  return `Graphs take no new review or plan-review nodes — ${names} refused: ${REVIEW_NODE_WHY}.`
}

/**
 * Why Move on isn't offered into a node, or '' when it is: only a proposed
 * review or plan-review node (no project yet) is refused — making its project
 * would start the second review the build's run already did. A review node
 * that has its project is moved on into as before.
 */
export function moveOnRefusal(node: { mode: string; proposed: boolean }): string {
  if (!node.proposed || !isReviewNodeMode(node.mode)) return ''
  return `No Move on into a proposed ${projectTypeLabel(node.mode)} node: ${REVIEW_NODE_WHY}.`
}

// ── Lookups ─────────────────────────────────────────────────────────────────

/** Which nodes a graph has and how they join, all that walking or drawing one needs — a stored graph and the API's view of one alike. */
export interface GraphShape {
  nodes: ReadonlyArray<Pick<GraphNode, 'id'>>
  edges: readonly GraphEdge[]
}

/** The nodes with an edge into `nodeId`, in node order. */
export function upstreamIds(graph: GraphShape, nodeId: string): string[] {
  const from = new Set(graph.edges.filter((e) => e.to === nodeId).map((e) => e.from))
  return graph.nodes.filter((n) => from.has(n.id)).map((n) => n.id)
}

/** The nodes `nodeId` has an edge into, in node order. */
export function downstreamIds(graph: GraphShape, nodeId: string): string[] {
  const to = new Set(graph.edges.filter((e) => e.from === nodeId).map((e) => e.to))
  return graph.nodes.filter((n) => to.has(n.id)).map((n) => n.id)
}

/**
 * The upstream nodes of a node — the direct ones, or every ancestor with
 * `transitive` (nearest first) — optionally only those of one mode: "the
 * build this review follows" is upstreamNodes(g, review, { mode: 'standard' }).
 */
export function upstreamNodes(
  graph: Pick<Graph, 'nodes' | 'edges'>,
  nodeId: string,
  opts: { mode?: string; transitive?: boolean } = {},
): GraphNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>([nodeId])
  const out: GraphNode[] = []
  let wave = upstreamIds(graph, nodeId)
  while (wave.length) {
    const next: string[] = []
    for (const id of wave) {
      if (seen.has(id)) continue
      seen.add(id)
      out.push(byId.get(id)!)
      if (opts.transitive) next.push(...upstreamIds(graph, id))
    }
    wave = next
  }
  return opts.mode ? out.filter((n) => n.mode === opts.mode) : out
}

/** The downstream nodes of a node (direct), optionally only one mode. */
export function downstreamNodes(graph: Pick<Graph, 'nodes' | 'edges'>, nodeId: string, opts: { mode?: string } = {}): GraphNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const out = downstreamIds(graph, nodeId).map((id) => byId.get(id)!)
  return opts.mode ? out.filter((n) => n.mode === opts.mode) : out
}

/** The graph and node a project sits in, or null. */
export function graphOfProject<G extends Pick<Graph, 'nodes'>>(graphs: G[], projectId: string): { graph: G; node: GraphNode } | null {
  for (const graph of graphs) {
    const node = graph.nodes.find((n) => n.projectId === projectId)
    if (node) return { graph, node }
  }
  return null
}

/**
 * A graph by what a person or an agent calls it: its id, its key (G-3, any
 * case), or the id or key of a project in it. The old derived ids
 * (G-<project key>) still resolve, through that project.
 */
export function resolveGraph<G extends Pick<Graph, 'id' | 'key' | 'nodes'>>(
  graphs: G[],
  projects: Array<{ id: string; key: string }>,
  ref: string,
): G | null {
  if (!ref) return null
  const up = ref.toUpperCase()
  const direct = graphs.find((g) => g.id === ref || g.key.toUpperCase() === up)
  if (direct) return direct
  const legacy = up.startsWith('G-') ? up.slice(2) : ''
  const project = projects.find((p) => p.id === ref || p.key.toUpperCase() === up || (legacy && p.key.toUpperCase() === legacy))
  return project ? (graphOfProject(graphs, project.id)?.graph ?? null) : null
}

// ── What a build stacks on, and what it brings together ─────────────────────

type Shape = Pick<Graph, 'nodes' | 'edges'>

/**
 * The build whose integration branch a build's own is cut from, or null (the
 * default branch, or nothing its upstreams share). With one build before it,
 * that one; with several — a CONVERGENCE, which brings them together — the one
 * it names (`stackOn`), else the nearest build they all come from: for lanes
 * cut from one contract, the contract.
 */
export function stackBase(graph: Shape, nodeId: string, walked: ReadonlySet<string> = new Set()): GraphNode | null {
  if (walked.has(nodeId)) return null
  const ups = upstreamNodes(graph, nodeId, { mode: 'standard' })
  const named = ups.find((u) => u.id === graph.nodes.find((n) => n.id === nodeId)?.stackOn)
  if (named || ups.length < 2) return named ?? ups[0] ?? null
  const seen = new Set(walked).add(nodeId)
  const [first, ...rest] = ups.map((u) => [u, ...stackChain(graph, u.id, seen)])
  return first!.find((b) => b.id !== nodeId && rest.every((chain) => chain.some((x) => x.id === b.id))) ?? null
}

/** What a build stacks on, and what that stacks on in turn, nearest first. */
export function stackChain(graph: Shape, nodeId: string, walked: ReadonlySet<string> = new Set()): GraphNode[] {
  const seen = new Set(walked)
  const out: GraphNode[] = []
  for (let id = nodeId; !seen.has(id);) {
    const base = stackBase(graph, id, seen)
    if (!base) break
    seen.add(id)
    out.push(base)
    id = base.id
  }
  return out
}

/**
 * The builds directly before one that its base doesn't hold already. `lanes` =
 * cut from what it stands on: a convergence takes their pull requests in.
 * `others` = cut from somewhere else, the default branch say: only their code is
 * merged in, and each still goes out by itself.
 */
function besidesBase(graph: Shape, nodeId: string): { lanes: GraphNode[]; others: GraphNode[] } {
  const ups = upstreamNodes(graph, nodeId, { mode: 'standard' })
  const base = ups.length > 1 ? stackBase(graph, nodeId) : null
  if (!base) return { lanes: [], others: [] }
  const held = new Set([base, ...stackChain(graph, base.id)].map((n) => n.id))
  const rest = ups.filter((u) => !held.has(u.id))
  const isLane = (u: GraphNode) => stackChain(graph, u.id).some((n) => held.has(n.id))
  return { lanes: rest.filter(isLane), others: rest.filter((u) => !isLane(u)) }
}

/** The builds a convergence merges into its branch by their pull requests. [] = it is none. */
export const lanesInto = (graph: Shape, nodeId: string): GraphNode[] => besidesBase(graph, nodeId).lanes

/** The builds whose code a build takes in though they are released by themselves (besidesBase). */
export const alsoTakes = (graph: Shape, nodeId: string): GraphNode[] => besidesBase(graph, nodeId).others

/** Two or more builds lead into it that share no build to cut its branch from: it can't be started. */
export const noSharedBase = (graph: Shape, nodeId: string): boolean =>
  upstreamNodes(graph, nodeId, { mode: 'standard' }).length > 1 && !stackBase(graph, nodeId)

// ── Validation ──────────────────────────────────────────────────────────────

/** A cycle in the edges as a node-id path that ends where it starts, or null. */
export function findCycle(graph: Pick<Graph, 'nodes' | 'edges'>): string[] | null {
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (id: string): string[] | null => {
    state.set(id, 1)
    stack.push(id)
    for (const next of downstreamIds(graph, id)) {
      if (state.get(next) === 1) return [...stack.slice(stack.indexOf(next)), next]
      if (!state.has(next)) {
        const found = visit(next)
        if (found) return found
      }
    }
    stack.pop()
    state.set(id, 2)
    return null
  }
  for (const n of graph.nodes) {
    if (state.has(n.id)) continue
    const found = visit(n.id)
    if (found) return found
  }
  return null
}

/** A node's name in messages: its project's key and title, or its own title. */
function nameOf(node: GraphNode, projects: Map<string, { key: string; title: string }>): string {
  const p = node.projectId ? projects.get(node.projectId) : undefined
  return p ? `${p.key} ${p.title}` : node.title || `an untitled ${projectTypeLabel(node.mode).toLowerCase()}`
}

/**
 * Everything wrong with a graph's shape — [] when it's sound. A shape with
 * problems is still saved (a draft may be half-built), like a run plan: the
 * problems come back beside it. `otherGraphs` is every other stored graph,
 * so a project already in one is caught.
 */
export function graphProblems(
  graph: Pick<Graph, 'id' | 'nodes' | 'edges'>,
  ctx: { projects: Array<{ id: string; key: string; title: string; mode: string }>; otherGraphs: Array<Pick<Graph, 'id' | 'key' | 'nodes'>> },
): GraphProblem[] {
  const problems: GraphProblem[] = []
  const projects = new Map(ctx.projects.map((p) => [p.id, p]))
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  if (!graph.nodes.length) problems.push({ nodeId: '', message: 'The graph has no projects yet.' })

  const placed = new Map<string, string>()
  for (const n of graph.nodes) {
    const name = nameOf(n, projects)
    if (n.projectId) {
      const p = projects.get(n.projectId)
      if (!p) problems.push({ nodeId: n.id, message: `${n.title || 'A step'} names a project that no longer exists — pick another, or make it proposed.` })
      if (placed.has(n.projectId)) problems.push({ nodeId: n.id, message: `${name} is in this graph twice — a project sits in one node.` })
      placed.set(n.projectId, n.id)
      const elsewhere = ctx.otherGraphs.find((g) => g.id !== graph.id && g.nodes.some((x) => x.projectId === n.projectId))
      if (elsewhere) problems.push({ nodeId: n.id, message: `${name} is already in graph ${elsewhere.key} — a project sits in one graph.` })
    } else if (!n.title.trim()) {
      problems.push({ nodeId: n.id, message: `A proposed ${projectTypeLabel(n.mode).toLowerCase()} has no title.` })
    }
    if (n.stackOn) {
      const on = byId.get(n.stackOn)
      if (n.mode !== 'standard') problems.push({ nodeId: n.id, message: `${name} stacks on another project, but only a build stacks.` })
      else if (!on || !upstreamIds(graph, n.id).includes(on.id)) problems.push({ nodeId: n.id, message: `${name} stacks on a project that isn't directly before it.` })
      else if (on.mode !== 'standard') problems.push({ nodeId: n.id, message: `${name} stacks on ${nameOf(on, projects)}, which isn't a build — a build stacks on an upstream build's integration branch.` })
    }
  }

  // A convergence's branch is cut from what its lanes share: with nothing
  // shared there is no commit to merge them on.
  for (const n of graph.nodes) {
    if (n.mode !== 'standard' || !noSharedBase(graph, n.id)) continue
    const ups = upstreamNodes(graph, n.id, { mode: 'standard' })
    problems.push({ nodeId: n.id, message: `${nameOf(n, projects)} brings together ${ups.length} builds (${ups.map((u) => nameOf(u, projects)).join(', ')}) that come from no build in common — cut them from one contract build, or say which of them it stacks on; a graph's run won't start it.` })
  }

  const cycle = findCycle(graph)
  if (cycle) {
    const names = cycle.map((id) => nameOf(byId.get(id)!, projects))
    problems.push({ nodeId: cycle[0]!, message: `${names.join(' → ')} is a cycle — work in a graph only flows one way.` })
  }
  return problems
}

// ── Drawing ─────────────────────────────────────────────────────────────────

/** nodeId → layer: 0 for a node nothing leads into, else one past its furthest upstream. Cycle-safe. */
export function graphLayers(graph: GraphShape): Record<string, number> {
  const layer: Record<string, number> = {}
  const visiting = new Set<string>()
  const layerOf = (id: string): number => {
    if (id in layer) return layer[id]!
    if (visiting.has(id)) return 0
    visiting.add(id)
    const ups = upstreamIds(graph, id)
    const d = ups.length ? 1 + Math.max(...ups.map(layerOf)) : 0
    visiting.delete(id)
    return (layer[id] = d)
  }
  graph.nodes.forEach((n) => layerOf(n.id))
  return layer
}

/** The node ids layer by layer (a row per layer — the drawing's columns), in node order within a layer. */
export function graphRows(graph: GraphShape): string[][] {
  const layer = graphLayers(graph)
  const rows: string[][] = []
  for (const n of graph.nodes) (rows[layer[n.id] ?? 0] ??= []).push(n.id)
  return rows.filter(Boolean)
}

/** "Start → End": the titles of the nodes nothing leads into, then of those that lead nowhere. */
export function graphName(graph: Pick<Graph, 'nodes' | 'edges'>, titleOf: (n: GraphNode) => string): string {
  if (!graph.nodes.length) return ''
  const starts = graph.nodes.filter((n) => !upstreamIds(graph, n.id).length)
  const ends = graph.nodes.filter((n) => !downstreamIds(graph, n.id).length)
  const s = (starts.length ? starts : [graph.nodes[0]!]).map(titleOf).join(', ')
  const e = (ends.length ? ends : [graph.nodes.at(-1)!]).map(titleOf).join(', ')
  return s === e ? s : `${s} → ${e}`
}

// ── Node state (informational only — nothing reads it as a gate) ────────────

/**
 * proposed: no project yet. finished: its project's work is done. entered:
 * the human moved on into it. waiting: not entered, and an upstream isn't
 * finished. ready: not entered, and every upstream is finished.
 */
export type GraphNodeState = 'proposed' | 'waiting' | 'ready' | 'entered' | 'finished'

export const NODE_STATE_LABEL: Record<GraphNodeState, string> = {
  proposed: 'Proposed',
  waiting: 'Waiting',
  ready: 'Ready',
  entered: 'Moved on',
  finished: 'Finished',
}

export function nodeStates(graph: Pick<Graph, 'nodes' | 'edges'>, finished: (node: GraphNode) => boolean): Record<string, GraphNodeState> {
  const done = new Map(graph.nodes.map((n) => [n.id, !!n.projectId && finished(n)]))
  const out: Record<string, GraphNodeState> = {}
  for (const n of graph.nodes) {
    if (!n.projectId) out[n.id] = 'proposed'
    else if (done.get(n.id)) out[n.id] = 'finished'
    else if (n.enteredAt) out[n.id] = 'entered'
    else out[n.id] = upstreamIds(graph, n.id).every((u) => done.get(u)) ? 'ready' : 'waiting'
  }
  return out
}

// ── The API's view (GET /api/graphs, /api/graphs/:id) ──────────────────────

export interface GraphNodeView extends Omit<GraphNode, 'enteredBriefing'> {
  /** The project's title once it exists, else the node's. */
  title: string
  type: string
  layer: number
  state: GraphNodeState
  project: { id: string; key: string; title: string; mode: string; url: string; integrationBranch: string } | null
  tickets: { total: number; done: number; inProgress: number }
  /** Build nodes: the keys of its open HITL tickets, advisory notes left out (openHitlTickets). */
  hitlOpen?: string[]
  /** Build nodes: a contract, a lane built against one, or the convergence that brings lanes together (contracts.ts); 'build' = none of them. */
  role?: BuildRole
  running: boolean
  outcomeDoc: string | null
  /** Build nodes, on the single-graph view: the slice's size (undefined on the list). */
  slice?: SliceFact
  /** Build nodes: other projects on the same integration branch (branchSharers) — then `slice` is the branch's, not this build's. */
  sharedWith?: string[]
  /** On the single-graph view: the briefing kept from Move on. */
  enteredBriefing?: unknown | null
}

export interface GraphView extends Omit<Graph, 'nodes'> {
  name: string
  url: string
  nodes: GraphNodeView[]
  problems: GraphProblem[]
}

/**
 * Whether a project's work is done, as a graph sees it: a review once its
 * latest review is back; anything else once it has tickets, all finished,
 * and its auto mode is off.
 */
export function projectWorkFinished(
  project: {
    mode: string
    auto?: { enabled?: boolean } | null
    prReview?: { runs?: Array<{ status: string }> } | null
    planReview?: { runs?: Array<{ status: string }> } | null
    researchOutcomes?: { running?: unknown } | null
  },
  tickets: Array<{ status: string }>,
): boolean {
  if (project.mode === 'prreview') return project.prReview?.runs?.at(-1)?.status === 'done'
  if (project.mode === 'planreview') return project.planReview?.runs?.at(-1)?.status === 'done'
  // Research: an outcome session still out is work still running.
  if (project.mode === 'research' && project.researchOutcomes?.running) return false
  return !project.auto?.enabled && tickets.length > 0 && tickets.every((t) => t.status === 'done' || t.status === 'merged')
}

/** A project's outcome report — its latest 'outcome'-labelled doc, or null. */
export function outcomeDocOf<D extends { projectId: string | null; labels: string[]; updatedAt: string }>(docs: D[], projectId: string): D | null {
  return (
    docs
      .filter((d) => d.projectId === projectId && d.labels.includes(OUTCOME_LABEL))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
  )
}

/** A node's note as markdown: it is written line by line (**Slice:** / **Size:** / …), so a single newline is a line break. */
export const noteMarkdown = (md: string) => md.replace(/([^\n])\n(?!\n)/g, '$1  \n')

// ── Slice size ──────────────────────────────────────────────────────────────

// A build's size is shown as a fact and never judged: a build is one
// capability, and how many lines that takes decides nothing — not whether it
// is cut, not whether it is flagged (PROJ-126). There is no "large".

/** A build's integration branch against its base: unknown (git hasn't answered), none (no diff yet, and why), or its size. */
export type SliceFact =
  | { state: 'unknown' }
  | { state: 'none'; reason: string }
  | { state: 'ok'; files: number; additions: number; deletions: number; base: string }

/** "12 files · +340 −80", or what stands in for it. */
export function sliceLabel(s: SliceFact): string {
  if (s.state === 'unknown') return 'size unknown'
  if (s.state === 'none') return 'no diff yet'
  return `${s.files} file${s.files === 1 ? '' : 's'} · +${s.additions} −${s.deletions}`
}

/**
 * The keys of the other projects that use the same integration branch in the
 * same codebase. A build sharing its branch has no slice of its own: the
 * branch's diff is everyone's work together, so it must not be shown as this
 * build's size (three builds on one branch would each show the same number).
 */
export function branchSharers(
  projects: ReadonlyArray<{ id: string; key: string; repo: string; integrationBranch: string; mode: string }>,
  project: { id: string; repo: string; integrationBranch: string },
): string[] {
  const branch = project.integrationBranch.trim()
  if (!branch) return []
  const repo = project.repo.trim().replace(/\/+$/, '')
  return projects
    .filter((p) => p.id !== project.id && p.mode === 'standard' && p.integrationBranch.trim() === branch && p.repo.trim().replace(/\/+$/, '') === repo)
    .map((p) => p.key)
}

/** How a build's size reads where it is shown: its own slice, or — on a shared branch — the branch's, said to be shared. */
export function sliceDisplay(s: SliceFact, sharedWith: readonly string[] = []): { text: string; title: string; shared: boolean } {
  const shared = sharedWith.length > 0
  if (!shared) return { text: sliceLabel(s), title: s.state === 'none' ? s.reason : s.state === 'ok' ? `against ${s.base}` : '', shared }
  const with_ = sharedWith.join(', ')
  return {
    text: `branch shared with ${with_}`,
    title: `Its integration branch is shared with ${with_}, so this build has no slice of its own${s.state === 'ok' ? ` — the branch as a whole: ${sliceLabel(s)} against ${s.base}` : ''}.`,
    shared,
  }
}

// ── The briefing ────────────────────────────────────────────────────────────

/** The roll-up PR as GitHub (through the cache) last said — 'unknown' when it hasn't answered yet. */
export interface RollupFact {
  state: 'no-branch' | 'unknown' | 'none' | 'open' | 'merged' | 'closed'
  number?: number
  url?: string
  base?: string
  ci: 'unknown' | 'none' | 'passed' | 'failed' | 'pending'
  /** state 'unknown' because GitHub couldn't be asked at all (gh failed — e.g. the repo isn't on GitHub), not because it is slow: asking again won't help. */
  error?: string
}

/** The integration branch against its base — "stacking"'s integrationBranchState; known: false without a branch here. null = couldn't count. */
export type BranchFact =
  | { known: false }
  | { known: true; base: string; behind: number | null; ahead: number | null; unpushed: number | null; baseExists: boolean; upstreamMerged: boolean }

/** Everything the briefing reads about one project, already fetched. */
export interface ProjectFacts {
  id: string
  key: string
  title: string
  mode: string
  tickets: { total: number; done: number; open: number; inProgress: string[]; hitlOpen: string[] }
  auto: boolean
  integrationBranch: string
  /** '' = the default branch. */
  integrationBase: string
  outcomeDoc: string | null
  /** Review projects (PR and plan reviews): the latest review's verdict and the findings still open. */
  review: { runs: number; running: boolean; verdict: string; openFindings: number } | null
  /** Builds: the final review — the one review of its work whole — with its verdict, open findings and whether the branch moved since (finalReview.ts). Null for other types. */
  finalReview?: FinalReviewFact | null
  /** Plan projects: what its ticket plan holds — drafts, builds (and how many are still proposed), its spec doc — and whether a session is still drafting it. Its drafts are not in `tickets`. */
  plan?: PlanFact | null
  /** Research projects: what the research delivered — its outcome instruction, findings documents, outcomes, the tickets an outcome misses, and what is still out. */
  research?: ResearchFact | null
  /** Other projects on the same integration branch (branchSharers); [] = the branch is this build's own. */
  sharedWith?: string[]
  /** Open tickets of this project blocked by open tickets outside the graph. */
  blockedOutside: Array<{ ticket: string; blocker: string }>
  rollup: RollupFact
  branch: BranchFact
  slice: SliceFact
}

/** A plan project's ticket plan and spec, as a briefing reads them. */
export interface PlanFact {
  drafts: number
  builds: number
  proposedBuilds: number
  /** The plan's `spec`-labelled doc (DOC-n), or null. */
  specDoc: string | null
  drafting: boolean
}

/**
 * A research project, as the briefing downstream of it reads it: what the
 * next project can build on (the findings documents and every outcome made,
 * with what each made, linked) and what it would be missing.
 */
export interface ResearchFact {
  /** The outcome instruction, verbatim ('' = none written). */
  instruction: string
  /** Every findings document its tickets recorded, once each, in ticket-key order. */
  findings: OutcomeFinding[]
  /** Every outcome reported, oldest first. */
  outcomes: Array<{ reportedAt: string; summary: string; products: OutcomeProduct[] }>
  /** Tickets whose findings an outcome misses: still open, never run, or finished with no findings recorded. */
  missing: OutcomeMissing[]
  /** A research run (Run research) is on. */
  runOn: boolean
  /** A Produce outcome session is out. */
  outcomeRunning: boolean
}

/** The review modes — the upstreams a briefing reads a verdict and open findings off. */
const REVIEW_MODES = new Set(['prreview', 'planreview'])

export interface BriefingFlag {
  level: 'warning' | 'info'
  /** The node it's about (an upstream, or the node itself); null = the gate as a whole. */
  nodeId: string | null
  message: string
}

export interface BriefingUpstream {
  nodeId: string
  title: string
  mode: string
  type: string
  proposed: boolean
  enteredAt: string | null
  /** Null while proposed. */
  project: ProjectFacts | null
  /** Why the node is cut from this upstream (the edge's reason and why; '' = not said). */
  cut: { reason: CutReason | ''; why: string; holds: boolean }
}

export interface Briefing {
  graph: { id: string; key: string; title: string }
  node: { id: string; title: string; mode: string; type: string; proposed: boolean; enteredAt: string | null; stackOn: string | null }
  /** The node's own project, when it has one. */
  project: ProjectFacts | null
  upstreams: BriefingUpstream[]
  /** Build nodes: the base it would start from, and the upstream builds it could stack on. */
  base: { stackOn: string | null; branch: string; label: string; options: Array<{ nodeId: string; title: string; projectKey: string | null; branch: string }> } | null
  /**
   * Build nodes with no slot variable, in a codebase that has slots: the slot
   * its run would take now (free, else idle; while the graph's own run is on,
   * the one that run would give it, graphLease.ts), and every slot with who
   * holds it, to pick one that is kept for this build (moveOnSlot). null = nothing to say about slots.
   */
  slot: MoveOnSlot | null
  /** Why Move on takes no pick among those slots (runPicksSlot); '' = nothing against it. */
  slotByRun: string
  flags: BriefingFlag[]
  /** Some GitHub or git fact had no answer yet ('unknown' above) — ask again shortly. */
  incomplete: boolean
  at: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * What a research upstream delivered and what it didn't, as flags. Unfinished
 * research only warns (a run or outcome session still out, no outcome yet,
 * tickets open or never run); what it did deliver — its findings and its
 * latest outcome — is info.
 */
function researchFlags(
  nodeId: string,
  name: string,
  r: ResearchFact,
  /** Already flagged as work running — not said again as "still open". */
  inProgress: readonly string[],
  warn: (nodeId: string, message: string) => void,
  info: (nodeId: string, message: string) => void,
) {
  if (r.runOn) warn(nodeId, `${name}'s research run is still on — its findings aren't all in.`)
  if (r.outcomeRunning) warn(nodeId, `${name}'s outcome session is still out — its outcome isn't in yet.`)
  const last = r.outcomes.at(-1)
  if (!last && !r.outcomeRunning) {
    warn(nodeId, r.instruction
      ? `${name} has produced no outcome yet — what comes next won't have its result (Produce outcome on its page).`
      : `${name} has produced no outcome yet, and has no outcome instruction.`)
  }
  const by = (why: OutcomeMissing['why']) => r.missing.filter((m) => m.why === why).map((m) => m.key)
  const open = by('open').filter((k) => !inProgress.includes(k))
  const neverRun = by('never-run')
  const noFindings = by('no-findings')
  if (open.length) warn(nodeId, `${name} has ${plural(open.length, 'research ticket')} still open${inProgress.length ? ' and not started' : ''}: ${open.join(', ')}.`)
  if (neverRun.length) warn(nodeId, `${name} closed ${plural(neverRun.length, 'ticket')} without running ${neverRun.length === 1 ? 'it' : 'them'}: ${neverRun.join(', ')}.`)
  if (noFindings.length) warn(nodeId, `${name} has ${plural(noFindings.length, 'finished ticket')} with no findings recorded: ${noFindings.join(', ')}.`)
  if (r.findings.length) info(nodeId, `${name}'s findings: ${r.findings.map((f) => f.docKey).join(', ')}.`)
  else warn(nodeId, `${name} has no findings documents yet.`)
  if (last) {
    const made = last.products.map((p) => p.key)
    info(nodeId, `${name}'s outcome${r.outcomes.length > 1 ? ` (the latest of ${r.outcomes.length})` : ''}, ${last.reportedAt.slice(0, 10)}: ${made.length ? `made ${made.join(', ')}` : 'made nothing it named'}.`)
  }
}
/**
 * An upstream build's final review — the recorded fact that its work was
 * reviewed whole, where a review node's verdict used to be read. None yet, or
 * one still running, warns; the finished one is info, its open findings and a
 * branch that moved on after it warnings.
 */
function finalReviewFlags(
  nodeId: string,
  name: string,
  f: FinalReviewFact,
  warn: (nodeId: string, message: string) => void,
  info: (nodeId: string, message: string) => void,
) {
  if (f.running) warn(nodeId, `${name}'s final review is still running.`)
  if (!f.last) {
    if (!f.running) warn(nodeId, `${name} has no final review yet — its work hasn't been reviewed whole.`)
    return
  }
  info(nodeId, `${name}'s final review${f.running ? ' before this one' : ''}, ${finalReviewSummary(f.last)}.`)
  if (f.last.openFindings.length) warn(nodeId, `${name}'s final review left ${plural(f.last.openFindings.length, 'finding')} open: ${f.last.openFindings.join(', ')}.`)
  const stale = staleLine(f)
  if (stale) warn(nodeId, `${name}: ${stale}.`)
}
const BAD_VERDICTS: Record<string, string> = { 'request-changes': 'changes needed', 'needs-discussion': 'needs discussion' }

/**
 * Why no slot can be picked for a build in Move on: while its graph's run is
 * on, that run gives every build of the graph one of its own slots, whatever
 * the build's variable says (takeGraphSlot, server/utils/graphLease.ts), so a
 * pick wouldn't last (TICK-2125). '' = the run doesn't stand in the way: it is
 * off, or `offer` has no slots to pick from.
 */
export const runPicksSlot = (graph: Pick<Graph, 'key' | 'run'>, offer: Pick<MoveOnSlot, 'slots'> | null): string =>
  graph.run?.enabled && offer?.slots.length ? `${graph.key}'s run is on and gives this build one of its own slots — change those on ${graph.key}'s page (Change).` : ''

/**
 * Assemble the briefing in front of a node from facts already fetched.
 * `facts` holds the facts of every node project it may need (keyed by
 * project id); `stackOn` overrides the node's stored choice (the Move on
 * dialog's pick). Never refuses anything — everything odd is a flag.
 */
export function assembleBriefing(input: {
  graph: Graph
  nodeId: string
  facts: Map<string, ProjectFacts>
  titleOf?: (node: GraphNode) => string
  stackOn?: string | null
  /** What the briefing says about the build's slot, read on the server (moveOnSlot); kept for build nodes only. */
  slot?: MoveOnSlot | null
  at: string
}): Briefing {
  const { graph, facts } = input
  const node = graph.nodes.find((n) => n.id === input.nodeId)
  if (!node) throw new Error(`no node ${input.nodeId} in ${graph.key}`)
  const factsOf = (n: GraphNode) => (n.projectId ? (facts.get(n.projectId) ?? null) : null)
  const titleOf = (n: GraphNode) => factsOf(n)?.title || input.titleOf?.(n) || n.title
  const flags: BriefingFlag[] = []
  const warn = (nodeId: string | null, message: string) => flags.push({ level: 'warning', nodeId, message })
  const info = (nodeId: string | null, message: string) => flags.push({ level: 'info', nodeId, message })
  let incomplete = false

  const ups = upstreamNodes(graph, node.id)
  const cutOf = (fromId: string): BriefingUpstream['cut'] => {
    const e = graph.edges.find((x) => x.from === fromId && x.to === node.id)
    return { reason: e?.reason ?? '', why: e?.why ?? '', holds: !!e && holdsRelease(e) }
  }
  const upstreams: BriefingUpstream[] = ups.map((u) => ({
    nodeId: u.id,
    title: titleOf(u),
    mode: u.mode,
    type: projectTypeLabel(u.mode),
    proposed: !u.projectId,
    enteredAt: u.enteredAt,
    project: factsOf(u),
    cut: cutOf(u.id),
  }))
  const self = factsOf(node)

  // ── Every upstream, whatever comes next ──
  for (const u of upstreams) {
    const name = u.project?.key ? `${u.project.key} ${u.title}` : u.title
    if (u.proposed) {
      warn(u.nodeId, `${name} is still proposed — it has no project yet.`)
      continue
    }
    if (u.cut.reason) {
      const said = `Cut from ${name}: ${CUT_REASON_LABEL[u.cut.reason].toLowerCase()}${u.cut.why ? ` — ${u.cut.why}` : ''}.`
      if (u.cut.holds) warn(u.nodeId, `${said} It can be built now, and must not be merged before that check.`)
      else info(u.nodeId, said)
    }
    if (!u.project) continue
    const p = u.project
    if (!u.enteredAt) info(u.nodeId, `${name} was never moved on into.`)
    if (p.tickets.inProgress.length) warn(u.nodeId, `${name} still has work running: ${p.tickets.inProgress.join(', ')} in progress.`)
    if (p.auto && u.mode !== 'research') warn(u.nodeId, `${name}'s auto mode is still on.`)
    if (u.mode === 'research') {
      if (p.research) researchFlags(u.nodeId, name, p.research, p.tickets.inProgress, warn, info)
      else if (p.auto) warn(u.nodeId, `${name}'s research run is still on.`)
      if (!p.tickets.total) warn(u.nodeId, `${name} has no research tickets.`)
    } else if (REVIEW_MODES.has(u.mode)) {
      if (!p.review?.runs) warn(u.nodeId, `${name} hasn't run a review yet.`)
      else if (p.review.running) warn(u.nodeId, `${name}'s review is still running.`)
      else if (BAD_VERDICTS[p.review.verdict]) warn(u.nodeId, `${name}'s verdict: ${BAD_VERDICTS[p.review.verdict]}.`)
      if (p.review?.openFindings) warn(u.nodeId, `${name} has ${plural(p.review.openFindings, 'finding')} still open.`)
    } else if (p.tickets.open) {
      warn(u.nodeId, `${name} has ${plural(p.tickets.open, 'open ticket')} of ${p.tickets.total}.`)
    } else if (!p.tickets.total) {
      warn(u.nodeId, `${name} has no tickets.`)
    }
    if (u.mode === 'standard' && p.finalReview) finalReviewFlags(u.nodeId, name, p.finalReview, warn, info)
  }

  const builds = upstreams.filter((u) => u.mode === 'standard' && u.project)
  const rollupFlags = (u: BriefingUpstream, forReview: boolean) => {
    const p = u.project!
    const name = `${p.key} ${u.title}`
    const r = p.rollup
    if (r.state === 'unknown' && r.error) {
      warn(u.nodeId, `Couldn't ask GitHub about ${name}'s roll-up PR: ${r.error}`)
    } else if (r.state === 'unknown') {
      incomplete = true
      info(u.nodeId, `GitHub hasn't answered yet about ${name}'s roll-up PR.`)
    } else if (r.state === 'no-branch') warn(u.nodeId, `${name} has no integration branch, so no roll-up PR.`)
    else if (r.state === 'none') warn(u.nodeId, forReview ? `${name} has no roll-up PR open on GitHub — the review starts with no PR attached; pick one on its page.` : `${name} has no roll-up PR on GitHub yet.`)
    else if (r.state === 'closed') warn(u.nodeId, `${name}'s roll-up PR #${r.number} was closed without merging.`)
    if (r.state === 'open') {
      if (r.ci === 'failed') warn(u.nodeId, `${name}'s roll-up PR #${r.number} has failing checks.`)
      else if (r.ci === 'pending') info(u.nodeId, `${name}'s roll-up PR #${r.number} still has checks running.`)
      else if (r.ci === 'unknown') incomplete = true
    }
  }

  // ── Before a build ──
  let base: Briefing['base'] = null
  if (node.mode === 'standard') {
    for (const u of builds) rollupFlags(u, false)
    const stackOn = input.stackOn !== undefined ? input.stackOn : node.stackOn
    const on = stackOn ? builds.find((u) => u.nodeId === stackOn) : undefined
    const lanes = lanesInto(graph, node.id)
    // A convergence's base is what its lanes were cut from, which needn't be directly before it.
    const shared = lanes.length && !stackOn ? stackBase(graph, node.id) : null
    if (stackOn && !on) warn(node.id, 'This build stacks on something that isn\'t a build with a project directly before it — it would start from the default branch.')
    const options = builds.map((u) => ({ nodeId: u.nodeId, title: u.title, projectKey: u.project!.key, branch: u.project!.integrationBranch }))
    base = {
      stackOn: on ? on.nodeId : null,
      branch: on ? on.project!.integrationBranch : '',
      label: on ? on.project!.integrationBranch || `${on.project!.key}'s integration branch (not cut yet)` : shared ? `${titleOf(shared)}'s integration branch` : 'the default branch',
      options,
    }
    if (on && !on.project!.integrationBranch) {
      warn(on.nodeId, `${on.project!.key} has no integration branch to stack on yet — moving on leaves ${self ? `${self.key}'s` : 'this build\'s'} base at the default branch. Cut ${on.project!.key}'s branch first, or pick the base when you cut this build's.`)
    }
    if (on?.project!.rollup.state === 'merged') info(on.nodeId, `${on.project!.key}'s roll-up PR is already merged — its work is on the default branch, so stacking on it isn't needed.`)
    const merged = builds.filter((u) => lanes.some((l) => l.id === u.nodeId))
    if (merged.length) info(node.id, `This build brings ${merged.map((u) => u.project!.key).join(', ')} together: the graph's run merges their pull requests into its branch when it starts it. Started by hand, nothing merges them.`)
    for (const u of builds) {
      if (u.nodeId === on?.nodeId || merged.includes(u)) continue
      const s = u.project!.rollup.state
      if (s === 'merged' || s === 'unknown') continue
      warn(u.nodeId, on
        ? `This build stacks on ${on.project!.key} while ${u.project!.key} isn't merged — ${u.project!.key}'s work won't be in its base.`
        : `This build starts from the default branch, but ${u.project!.key} isn't merged — its work won't be there.`)
    }
    if (self && !self.integrationBranch && on?.project!.integrationBranch) info(node.id, `Moving on sets ${self.key}'s base to ${on.project!.integrationBranch || on.project!.key}; its integration branch is cut from there.`)
    if (self && self.integrationBranch && on && self.integrationBase !== on.project!.integrationBranch) {
      warn(node.id, `${self.key} already has its integration branch (from ${self.integrationBase || 'the default branch'}) — moving on won't change its base.`)
    }
    if (self) {
      if (!self.tickets.total) warn(node.id, `${self.key} has no tickets yet.`)
      if (self.sharedWith?.length) info(node.id, `${self.key} shares its integration branch ${self.integrationBranch} with ${self.sharedWith.join(', ')} — their work lands in one roll-up PR, not a slice of its own.`)
      if (self.tickets.hitlOpen.length) info(node.id, `${plural(self.tickets.hitlOpen.length, 'HITL ticket')} waiting on you: ${self.tickets.hitlOpen.join(', ')}.`)
      for (const b of self.blockedOutside) warn(node.id, `${b.ticket} is blocked by ${b.blocker}, outside this graph.`)
    }
  }

  // ── Before a review that follows a build ──
  if (node.mode === 'prreview') {
    for (const u of builds) {
      const p = u.project!
      const name = `${p.key} ${u.title}`
      rollupFlags(u, true)
      if (p.branch.known) {
        if (!p.branch.baseExists) warn(u.nodeId, `${name}'s base ${p.branch.base || 'branch'} no longer exists${p.branch.upstreamMerged ? ' — its upstream looks merged; sync it from upstream' : ''}.`)
        if (p.branch.behind) warn(u.nodeId, `${name}'s integration branch is ${plural(p.branch.behind, 'commit')} behind its base.`)
        if (p.branch.unpushed) warn(u.nodeId, `${name} has ${plural(p.branch.unpushed, 'unpushed commit')} — the roll-up PR doesn't show them.`)
      } else if (p.integrationBranch) incomplete = true
      if (!p.outcomeDoc) info(u.nodeId, `${name} has no outcome report yet.`)
      const sharers = p.sharedWith ?? []
      if (sharers.length) {
        warn(u.nodeId, `${name} shares its integration branch ${p.integrationBranch} with ${sharers.join(', ')} — it has no slice of its own: the branch's diff${p.slice.state === 'ok' ? ` (${sliceLabel(p.slice)})` : ''} is their work together, and a review of it reviews all of them.`)
      } else if (p.slice.state === 'unknown') {
        incomplete = true
        info(u.nodeId, `${name}'s slice size isn't known yet.`)
      } else if (p.slice.state === 'none') info(u.nodeId, `${name} has no diff yet (${p.slice.reason}).`)
    }
    if (!builds.length) info(node.id, 'No build leads into this review.')
  }

  // ── Before a plan review: what there is to review ──
  if (node.mode === 'planreview') {
    const plans = upstreams.filter((u) => u.mode === 'plan' && u.project)
    for (const u of plans) {
      const p = u.project!
      const name = `${p.key} ${u.title}`
      const plan = p.plan
      if (!plan) continue
      if (plan.drafting) warn(u.nodeId, `A session is still drafting ${name}'s ticket plan — the review would read it half-written.`)
      if (!plan.drafts && !plan.builds) warn(u.nodeId, `${name} has no ticket plan yet — draft it (its Ticket plan tab) before reviewing it.`)
      else {
        if (plan.drafts) info(u.nodeId, `${name}'s ticket plan: ${plural(plan.drafts, 'draft')} across ${plural(plan.builds, 'build')}${plan.proposedBuilds ? ` (${plan.proposedBuilds} still proposed)` : ''}.`)
        if (plan.builds && !plan.drafts) warn(u.nodeId, `${name}'s builds have no draft tickets left on the plan — approved already, so the review reads tickets that are now in the build projects.`)
      }
      if (plan.specDoc) info(u.nodeId, `${name}'s spec is ${plan.specDoc}.`)
      else warn(u.nodeId, `${name} has no spec doc (a doc labelled spec) — the reviewers read only its map and tickets.`)
    }
    if (!plans.length) info(node.id, 'No plan leads into this plan review — pick the plan on its Review tab after moving on.')
  }

  if (!node.projectId) info(node.id, `Moving on creates the ${projectTypeLabel(node.mode).toLowerCase()} project.`)
  if (node.enteredAt) info(node.id, `You moved on into this on ${node.enteredAt.slice(0, 10)}.`)
  if (!upstreams.length) info(node.id, 'Nothing comes before this in the graph.')
  const offer = node.mode === 'standard' ? (input.slot ?? null) : null
  const slotByRun = runPicksSlot(graph, offer)
  const slot = offer?.proposed && !slotByRun ? { ...offer, summary: `${offer.summary} Pick one here only to keep it for this build.` } : offer
  if (slot) info(node.id, slot.summary)

  return {
    graph: { id: graph.id, key: graph.key, title: graph.title },
    node: { id: node.id, title: titleOf(node), mode: node.mode, type: projectTypeLabel(node.mode), proposed: !node.projectId, enteredAt: node.enteredAt, stackOn: node.stackOn },
    project: self,
    upstreams,
    base,
    slot,
    slotByRun,
    flags,
    incomplete,
    at: input.at,
  }
}

// ── A research outcome's projects ───────────────────────────────────────────

/** A project a research outcome made, added to the research's graph right after it. */
export interface OutcomeLink {
  /** The graph's key (G-n). */
  graph: string
  nodeId: string
  /** The project's key (PROJ-n). */
  project: string
}

/** The project types a research outcome's project joins the graph as. */
export const OUTCOME_NODE_MODES: readonly string[] = ['plan', 'standard']

/**
 * The nodes and edges to add when a research project's outcome made
 * `made`: each plan or build project as a node directly after the research
 * node (one edge, research → it), not moved on into. Nothing when the
 * research isn't in `graph`; a project of another type, or already in a
 * graph (`inAGraph`), is left out — a project sits in one node of one graph.
 */
export function outcomeNodes(
  graph: Pick<Graph, 'nodes'>,
  research: { id: string; key: string },
  made: ReadonlyArray<{ id: string; mode: string; title: string }>,
  inAGraph: ReadonlySet<string>,
  mint: () => string,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const from = graph.nodes.find((n) => n.projectId === research.id)
  if (!from) return { nodes: [], edges: [] }
  const nodes: GraphNode[] = []
  const placed = new Set(inAGraph)
  for (const p of made) {
    if (!OUTCOME_NODE_MODES.includes(p.mode) || placed.has(p.id)) continue
    placed.add(p.id)
    nodes.push({ id: mint(), mode: p.mode, projectId: p.id, title: p.title, note: `Made by ${research.key}'s outcome.`, enteredAt: null, enteredNote: '', enteredBriefing: null, stackOn: null })
  }
  return { nodes, edges: nodes.map((n) => ({ from: from.id, to: n.id, reason: '' as const, why: '' })) }
}

// ── The one-time seed ───────────────────────────────────────────────────────

/**
 * What the Graphs page used to derive and the store now holds: each
 * connected group of non-review projects linked by cross-project ticket
 * blockers, as nodes (entered at their project's creation) and edges (one per
 * linked project pair, blocker's project → blocked's). Run once, when the
 * store has no `graphs` yet; nothing derives graphs after that.
 */
export function seedGraphsFromBlockers(
  projects: Array<{ id: string; title: string; mode: string; repo: string; createdAt: string }>,
  tickets: Array<{ id: string; projectId: string | null; blockedBy: string[] }>,
  mint: () => string,
  at: string,
): Array<Omit<Graph, 'key'>> {
  const byId = new Map(projects.filter((p) => p.mode !== 'prreview').map((p) => [p.id, p]))
  const projectOf = new Map(tickets.map((t) => [t.id, t.projectId]))
  const links = new Map<string, Pick<GraphEdge, 'from' | 'to'>>()
  for (const t of tickets) {
    if (!t.projectId || !byId.has(t.projectId)) continue
    for (const b of t.blockedBy) {
      const from = projectOf.get(b)
      if (from && from !== t.projectId && byId.has(from)) links.set(`${from}>${t.projectId}`, { from, to: t.projectId })
    }
  }
  const adj = new Map<string, Set<string>>()
  const touch = (a: string, b: string) => (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b)
  for (const l of links.values()) touch(l.from, l.to), touch(l.to, l.from)
  const byCreated = (a: string, b: string) => byId.get(a)!.createdAt.localeCompare(byId.get(b)!.createdAt) || a.localeCompare(b)
  const seen = new Set<string>()
  const out: Array<Omit<Graph, 'key'>> = []
  for (const start of [...adj.keys()].sort(byCreated)) {
    if (seen.has(start)) continue
    const members: string[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const id = queue.shift()!
      members.push(id)
      for (const n of adj.get(id) ?? []) if (!seen.has(n)) seen.add(n), queue.push(n)
    }
    members.sort(byCreated)
    const nodeOf = new Map(members.map((pid) => [pid, mint()]))
    const nodes: GraphNode[] = members.map((pid) => {
      const p = byId.get(pid)!
      return { id: nodeOf.get(pid)!, mode: coerceNodeMode(p.mode), projectId: pid, title: p.title, note: '', enteredAt: p.createdAt, enteredNote: '', enteredBriefing: null, stackOn: null }
    })
    const edges: GraphEdge[] = [...links.values()].filter((l) => nodeOf.has(l.from)).map((l) => ({ from: nodeOf.get(l.from)!, to: nodeOf.get(l.to)!, reason: '', why: '' }))
    const shape = { nodes, edges }
    out.push({
      id: mint(),
      title: graphName(shape, (n) => n.title),
      description: 'Made from the cross-project ticket blockers that linked these projects before graphs were stored.',
      repo: byId.get(members[0]!)!.repo,
      ...shape,
      run: null,
      createdAt: at,
      updatedAt: at,
    })
  }
  return out
}

// ── The menu (/graphs) and links to a graph ─────────────────────────────────

/** Where a graph lives: /graphs/G-2, with ?node= to open one node's briefing. */
export function graphUrl(key: string, nodeId?: string | null): string {
  return `/graphs/${encodeURIComponent(key)}${nodeId ? `?node=${encodeURIComponent(nodeId)}` : ''}`
}

/** One step of a graph's type chain: the types of one layer (or a run of layers of one type), with counts. */
export type GraphChainStep = Array<{ mode: string; type: string; count: number }>

type SummaryNode = Pick<GraphNodeView, 'id' | 'mode' | 'title' | 'state' | 'running' | 'enteredAt'> & { project: { key: string } | null }

/** What a card on the menu says about a graph, so the human can pick the right one at a glance. */
export interface GraphSummary {
  total: number
  states: Record<GraphNodeState, number>
  /** Nodes moved on into (finished ones included). */
  entered: number
  finished: number
  proposed: number
  /** Nodes whose project has work in progress or auto mode on. */
  running: number
  /** Every node finished. */
  done: boolean
  /** The project types in the order work flows, layer by layer. */
  chain: GraphChainStep[]
  /** "Plan → Plan review → Build ×3 → Review ×3" */
  chainLabel: string
  /**
   * Where the graph is now: the nodes moved on into and not finished, and the
   * ones ready to move on into. When there are none (and it isn't done), the
   * proposed nodes whose upstreams are all finished — what comes next.
   */
  now: Array<{ nodeId: string; title: string; state: GraphNodeState; projectKey: string | null }>
  /** The latest of the graph's own edits, every Move on, and `activity` (e.g. its projects' and tickets' updatedAt). */
  lastChanged: string
}

const stepLabel = (step: GraphChainStep) => step.map((p) => `${p.type}${p.count > 1 ? ` ×${p.count}` : ''}`).join(' + ')

/**
 * The types a graph chains, layer by layer: each layer's types (with counts,
 * in node order), and a run of layers that are all one type folded into one
 * step — three stacked builds read "Build ×3", not "Build → Build → Build".
 */
export function graphChain(graph: { nodes: Array<Pick<GraphNode, 'id' | 'mode'>>; edges: GraphEdge[] }): GraphChainStep[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const steps: GraphChainStep[] = []
  for (const row of graphRows(graph)) {
    const step: GraphChainStep = []
    for (const id of row) {
      const mode = byId.get(id)!.mode
      const part = step.find((p) => p.mode === mode)
      if (part) part.count++
      else step.push({ mode, type: projectTypeLabel(mode), count: 1 })
    }
    const prev = steps.at(-1)
    if (prev?.length === 1 && step.length === 1 && prev[0]!.mode === step[0]!.mode) prev[0]!.count += step[0]!.count
    else steps.push(step)
  }
  return steps
}

export function graphSummary(
  graph: { nodes: SummaryNode[]; edges: GraphEdge[]; createdAt: string; updatedAt: string },
  activity: string[] = [],
): GraphSummary {
  const states = { proposed: 0, waiting: 0, ready: 0, entered: 0, finished: 0 } as Record<GraphNodeState, number>
  for (const n of graph.nodes) states[n.state]++
  const layer = graphLayers(graph)
  const byFlow = graph.nodes.map((n, i) => ({ n, i })).sort((a, b) => (layer[a.n.id] ?? 0) - (layer[b.n.id] ?? 0) || a.i - b.i).map((x) => x.n)
  const brief = (n: SummaryNode) => ({ nodeId: n.id, title: n.title, state: n.state, projectKey: n.project?.key ?? null })
  const done = graph.nodes.length > 0 && states.finished === graph.nodes.length
  const finished = new Set(graph.nodes.filter((n) => n.state === 'finished').map((n) => n.id))
  let now = byFlow.filter((n) => n.state === 'entered' || n.state === 'ready').map(brief)
  if (!now.length && !done) {
    now = byFlow.filter((n) => n.state === 'proposed' && upstreamIds(graph, n.id).every((u) => finished.has(u))).map(brief)
  }
  const chain = graphChain(graph)
  const times = [graph.createdAt, graph.updatedAt, ...graph.nodes.map((n) => n.enteredAt ?? ''), ...activity].filter(Boolean)
  return {
    total: graph.nodes.length,
    states,
    entered: graph.nodes.filter((n) => n.enteredAt).length,
    finished: states.finished,
    proposed: states.proposed,
    running: graph.nodes.filter((n) => n.running).length,
    done,
    chain,
    chainLabel: chain.map(stepLabel).join(' → '),
    now,
    lastChanged: times.reduce((a, b) => (b > a ? b : a), ''),
  }
}

/**
 * A compact drawing of a graph's shape for its card: the same layering as
 * the full drawing (a column per layer, left → right, each column centred),
 * in grid units — `cols` wide (the layers), `rows` tall (the tallest layer);
 * a node's x/y is the centre of its cell.
 */
export function graphThumbnail(graph: GraphShape): {
  cols: number
  rows: number
  nodes: Array<{ id: string; x: number; y: number }>
  edges: Array<{ from: string; to: string; x1: number; y1: number; x2: number; y2: number }>
} {
  const layers = graphRows(graph)
  const rows = Math.max(1, ...layers.map((l) => l.length))
  const pos = new Map<string, { x: number; y: number }>()
  layers.forEach((layer, c) => layer.forEach((id, i) => pos.set(id, { x: c + 0.5, y: (rows - layer.length) / 2 + i + 0.5 })))
  return {
    cols: Math.max(1, layers.length),
    rows,
    nodes: graph.nodes.map((n) => ({ id: n.id, ...pos.get(n.id)! })),
    edges: graph.edges
      .filter((e) => pos.has(e.from) && pos.has(e.to))
      .map((e) => ({ from: e.from, to: e.to, x1: pos.get(e.from)!.x, y1: pos.get(e.from)!.y, x2: pos.get(e.to)!.x, y2: pos.get(e.to)!.y })),
  }
}
