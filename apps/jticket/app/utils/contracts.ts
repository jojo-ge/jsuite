// Contracts, lanes and convergences — how builds of one graph run side by side
// though they depend on each other.
//
//   CONTRACT     a build that writes down the seams first: the migrations, types,
//                function signatures and API shapes the builds after it share,
//                with a stub behind each one nobody has built yet. It holds a
//                ticket labelled `contract:approval`, the operator's to close:
//                no build after it starts before that.
//   LANE         a build cut from a contract. It builds against the contract,
//                never against another lane.
//   CONVERGENCE  a build several builds lead into. Its branch is cut from what
//                they share; the graph's run merges each lane's pull request
//                into it on GitHub, and its own tickets fit the pieces together:
//                the stubs replaced, the whole walked through.
//
// The roles are read off the graph and that label; no build is told its role.
//
// A RELEASE is the pull request work goes out in. A contract never goes out by
// itself, nor does a lane a convergence takes in: both go out in the
// convergence's. What the operator must check first — a cut made for `verify` or
// `risk`, an open HITL ticket labelled `release:check` — never holds a build. It
// holds the release: its pull request is a draft that says why.
//
// Pure: no Nuxt, no I/O — tests/contracts.test.ts.
import { downstreamIds, holdsRelease, lanesInto, stackBase, stackChain, upstreamNodes, type Graph, type GraphNode } from './graphs'
import { prSection, sectionLine } from './prSections'

/** The ticket on a contract build that the operator closes to approve it. */
export const CONTRACT_LABEL = 'contract:approval'
/** A HITL ticket that holds the release of the build it is on, and no build. */
export const RELEASE_LABEL = 'release:check'
/** What stands behind a seam nobody has built yet, in the code: `CONTRACT-STUB(TICK-n)`, naming the ticket that replaces it. */
export const STUB_MARK = 'CONTRACT-STUB'
/** The mark with its ticket, as `git grep -E` and a person reading find it: prose about stubs is none. */
export const STUB_PATTERN = `${STUB_MARK}\\(TICK-[0-9]+\\)`

type Shape = Pick<Graph, 'nodes' | 'edges'>
type IsContract = (nodeId: string) => boolean

export type BuildRole = 'contract' | 'lane' | 'convergence' | 'build'

export const ROLE_LABEL: Record<Exclude<BuildRole, 'build'>, string> = { contract: 'Contract', lane: 'Lane', convergence: 'Convergence' }
export const ROLE_HINT: Record<Exclude<BuildRole, 'build'>, string> = {
  contract: 'Writes the shared interfaces first, with stubs. You approve it, and every lane after it starts at once.',
  lane: 'Built against the contract, side by side with the other lanes.',
  convergence: "Merges the lanes' pull requests, replaces the stubs and proves the pieces fit.",
}

/** Is a project a contract: does it hold an approval ticket, open or closed? */
export const isContractBuild = (tickets: ReadonlyArray<{ labels: readonly string[] }>): boolean => tickets.some((t) => t.labels.includes(CONTRACT_LABEL))

export function buildRole(graph: Shape, nodeId: string, isContract: IsContract): BuildRole {
  if (isContract(nodeId)) return 'contract'
  if (lanesInto(graph, nodeId).length) return 'convergence'
  const base = stackBase(graph, nodeId)
  return base && isContract(base.id) ? 'lane' : 'build'
}

const builds = (graph: Shape) => graph.nodes.filter((n) => n.mode === 'standard')

/** The convergence that merges this build in, or null: its work goes out by itself. */
export const convergenceOf = (graph: Shape, nodeId: string): GraphNode | null =>
  builds(graph).find((n) => lanesInto(graph, n.id).some((l) => l.id === nodeId)) ?? null

/** The contracts between a build and the first build below it that is none, nearest first. */
function contractsUnder(graph: Shape, nodeId: string, isContract: IsContract): GraphNode[] {
  const chain = stackChain(graph, nodeId)
  const end = chain.findIndex((n) => !isContract(n.id))
  return end < 0 ? chain : chain.slice(0, end)
}

/** The build whose pull request a build's work goes out in: its own, unless a convergence or — for a contract — the first build on top of it takes it along. */
export function releaseOf(graph: Shape, nodeId: string, isContract: IsContract): string {
  const into = convergenceOf(graph, nodeId)
  if (into) return releaseOf(graph, into.id, isContract)
  if (!isContract(nodeId)) return nodeId
  const carrier = builds(graph).find((n) => !isContract(n.id) && !convergenceOf(graph, n.id) && contractsUnder(graph, n.id, isContract).some((c) => c.id === nodeId))
  return carrier?.id ?? nodeId
}

/** Every build that goes out in this one's pull request, itself included, in node order. */
export const releaseContents = (graph: Shape, nodeId: string, isContract: IsContract): GraphNode[] =>
  builds(graph).filter((n) => releaseOf(graph, n.id, isContract) === nodeId)

/**
 * The build whose branch a build's pull request goes into, or null for the
 * default branch. A release skips the contracts under it, which it carries; a
 * contract, and a lane a convergence takes in, go into what they were cut from.
 */
export function pullRequestBase(graph: Shape, nodeId: string, isContract: IsContract): GraphNode | null {
  if (releaseOf(graph, nodeId, isContract) !== nodeId) return stackBase(graph, nodeId)
  return stackChain(graph, nodeId).find((n) => !isContract(n.id)) ?? null
}

/**
 * May a build's run end with stubs still in its branch? A contract's are its
 * product. A lane leaves those of the lanes beside it to the build that brings
 * them together, also when it goes out by itself. Any other build must have
 * replaced them all.
 */
export function mayKeepStubs(graph: Shape, nodeId: string, isContract: IsContract): boolean {
  if (isContract(nodeId)) return true
  return buildRole(graph, nodeId, isContract) === 'lane' && downstreamIds(graph, nodeId).some((id) => upstreamNodes(graph, id, { mode: 'standard' }).length > 1)
}

// ── What holds a release ────────────────────────────────────────────────────

/** One build, as a release reads it. */
export interface ReleaseMember {
  key: string
  title: string
  /** Its open HITL tickets labelled `release:check`. */
  checks: ReadonlyArray<{ key: string; title: string }>
}

export interface ReleaseHold {
  kind: 'verify' | 'risk' | 'ticket'
  /** The build the check is on: what "Checked" names for a cut. */
  nodeId: string
  /** The ticket to close; '' for a cut. */
  ticket: string
  text: string
}

/** What must be checked before a build's pull request may be merged. `checked` = the builds whose cut the operator has cleared. */
export function releaseHolds(
  graph: Shape,
  nodeId: string,
  isContract: IsContract,
  member: (nodeId: string) => ReleaseMember | undefined,
  checked: Readonly<Record<string, string>> = {},
): ReleaseHold[] {
  const inside = releaseContents(graph, nodeId, isContract)
  const ids = new Set(inside.map((n) => n.id))
  const name = (id: string) => member(id)?.key || graph.nodes.find((n) => n.id === id)?.title || 'the build before it'
  return inside.flatMap((n): ReleaseHold[] => [
    ...graph.edges
      .filter((e) => e.to === n.id && holdsRelease(e) && !ids.has(e.from) && !checked[n.id])
      .map((e): ReleaseHold => ({
        kind: e.reason as 'verify' | 'risk',
        nodeId: n.id,
        ticket: '',
        text: `${e.reason === 'verify' ? `${name(e.from)} is verified on production` : `${name(e.from)}, a step in a high-risk change, is checked`}${e.why ? ` — ${e.why}` : ''}`,
      })),
    ...(member(n.id)?.checks ?? []).map((t): ReleaseHold => ({ kind: 'ticket', nodeId: n.id, ticket: t.key, text: `${t.key} ${t.title}` })),
  ])
}

// ── The notice on the pull request ──────────────────────────────────────────

const SECTION = prSection('release')

/** The section that says why a pull request is not to be merged ('' = nothing holds it). `goesOutIn` = the build whose pull request carries it. */
export function releaseSection(notice: { goesOutIn: string; holds: ReadonlyArray<Pick<ReleaseHold, 'text'>> }): string {
  if (notice.goesOutIn) return SECTION.wrap([`## Goes out with ${notice.goesOutIn}`, '', `Not merged by itself: its commits go out in ${sectionLine(notice.goesOutIn)}'s pull request.`, ''])
  if (!notice.holds.length) return ''
  return SECTION.wrap(['## Do not merge yet', '', 'First:', '', ...notice.holds.map((h) => `- [ ] ${sectionLine(h.text)}`), ''])
}

/** A PR description with its release section set (prSections.ts). */
export const withReleaseSection = SECTION.write
