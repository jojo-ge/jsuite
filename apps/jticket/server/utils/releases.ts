// What a build's pull request says of its release (the rules:
// app/utils/contracts.ts): the branch it goes into, whether it is a draft, and
// the section that says why it is not to be merged yet. Written when the
// roll-up PR is opened (rollupPr.ts), and again by the graph's tick whenever
// what holds the release changes — a check ticket closed, a cut checked
// (releaseTick, graphRun.ts) — so it is right long after the build's run ended.
import {
  convergenceOf,
  isContractBuild,
  mayKeepStubs,
  pullRequestBase,
  releaseContents,
  releaseHolds,
  releaseOf,
  releaseSection,
  withReleaseSection,
  type ReleaseHold,
} from '../../app/utils/contracts'
import { RELEASE_LABEL } from '../../app/utils/contractMarks'
import { buildNodesInOrder } from '../../app/utils/graphRun'
import { graphOfProject, type Graph, type GraphNode } from '../../app/utils/graphs'
import { editPrBodyArgs, readyPrArgs, rollupPrListArgs } from '../../app/utils/stacking'
import { isDraftTicket } from '../../app/utils/ticketDraft'
import { isFinishedStatus, type Project, type Store } from './store'

/** The predicate the pure rules ask: does this node's project hold a contract's approval ticket? */
export function contractNodes(store: Pick<Store, 'tickets'>, graph: Pick<Graph, 'nodes'>): (nodeId: string) => boolean {
  const projects = new Set(store.tickets.filter((t) => isContractBuild([t]) && !isDraftTicket(t)).map((t) => t.projectId))
  const ids = new Set(graph.nodes.filter((n) => n.projectId && projects.has(n.projectId)).map((n) => n.id))
  return (nodeId) => ids.has(nodeId)
}

function membersOf(store: Pick<Store, 'projects' | 'tickets'>, graph: Pick<Graph, 'nodes'>) {
  return (nodeId: string) => {
    const p = store.projects.find((x) => x.id === graph.nodes.find((n) => n.id === nodeId)?.projectId)
    if (!p) return undefined
    const checks = store.tickets.filter((t) => t.projectId === p.id && !isDraftTicket(t) && t.labels.includes(RELEASE_LABEL) && !isFinishedStatus(t.status))
    return { key: p.key, title: p.title, checks: checks.map((t) => ({ key: t.key, title: t.title })) }
  }
}

export interface RollupNotice {
  /** The branch the pull request goes into ('' = the default branch). */
  base: string
  /** Not to be merged as it stands: a draft, where the repo has drafts. */
  draft: boolean
  /** The section of its description ('' = none). */
  section: string
}

const plain = (project: Pick<Project, 'integrationBase'>): RollupNotice => ({ base: (project.integrationBase ?? '').trim(), draft: false, section: '' })

/**
 * The notice of a project's roll-up PR. Outside a graph, and in a graph that
 * was never run — where nothing merges a lane or clears a check — it is an
 * ordinary pull request into the branch it was cut from.
 */
export function rollupNotice(store: Pick<Store, 'projects' | 'tickets' | 'graphs'>, project: Project): RollupNotice {
  const hit = project.mode === 'standard' ? graphOfProject(store.graphs ?? [], project.id) : null
  if (!hit?.graph.run) return plain(project)
  const { graph, node } = hit
  const isContract = contractNodes(store, graph)
  const member = membersOf(store, graph)
  const release = releaseOf(graph, node.id, isContract)
  if (release !== node.id) {
    // Taken in already, a later fix goes the same way: into the convergence's branch.
    const convergence = convergenceOf(graph, node.id)
    const into = store.projects.find((p) => p.id === convergence?.projectId)
    const taken = !!convergence && !!graph.run!.nodes[convergence.id]?.converged[node.id]
    const m = member(release)
    return {
      base: (taken && into?.integrationBranch.trim()) || plain(project).base,
      draft: true,
      section: releaseSection({ goesOutIn: m ? `${m.key} ${m.title}` : graph.nodes.find((n) => n.id === release)!.title, holds: [] }),
    }
  }
  const holds = releaseHolds(graph, node.id, isContract, member, { ...graph.run!.passed, ...graph.run!.checked })
  return { base: releaseBaseBranch(store, graph, node, project, isContract), draft: holds.length > 0, section: releaseSection({ goesOutIn: '', holds }) }
}

/**
 * The branch a release's pull request goes into: the one it was cut from, unless
 * that is a contract it carries — then the first below it that is none. A build
 * whose recorded base has moved on (its upstream merged: Sync recorded what
 * that merged into) keeps what is recorded.
 */
function releaseBaseBranch(store: Pick<Store, 'projects'>, graph: Graph, node: GraphNode, project: Project, isContract: (id: string) => boolean): string {
  const recorded = plain(project).base
  const branchOf = (n: GraphNode | null) => (n ? (store.projects.find((p) => p.id === n.projectId)?.integrationBranch.trim() ?? '') : '')
  const onContract = graph.nodes.some((n) => isContract(n.id) && !!recorded && branchOf(n) === recorded)
  if (!onContract) return recorded
  const base = pullRequestBase(graph, node.id, isContract)
  if (base) return branchOf(base)
  // Every build under it is a contract: what the lowest of them was cut from.
  let at = recorded
  for (const seen = new Set<string>(); !seen.has(at);) {
    seen.add(at)
    const under = graph.nodes.find((n) => isContract(n.id) && branchOf(n) === at)
    if (!under) break
    at = (store.projects.find((p) => p.id === under.projectId)?.integrationBase ?? '').trim()
  }
  return at
}

/** The one string that changes when what a pull request must say does. */
export const noticeSignature = (n: RollupNotice): string => (n.draft || n.section ? `${n.draft ? 'draft' : 'ready'}\n${n.section}` : 'ready')

/** Drafts are refused by GitHub on a private repo of a free account: the section alone says it there. */
const DRAFTS_REFUSED = /draft/i
export const draftsRefused = (err: any): boolean => DRAFTS_REFUSED.test(String(err?.statusMessage ?? err?.message ?? err))

export interface OpenRollup {
  number: number
  url: string
  body?: string
  baseRefName?: string
  isDraft?: boolean
}

/** Make an open pull request a draft, or ready. Where the repo has no drafts, it stays as it is. */
export async function setDraft(path: string, pr: OpenRollup, draft: boolean): Promise<void> {
  if (pr.isDraft === undefined || pr.isDraft === draft) return
  try {
    await run('gh', readyPrArgs(pr.number, !draft), path)
  } catch (err) {
    if (!draft || !draftsRefused(err)) throw err
  }
}

/** Must a build's branch hold no stub when its run ends (mayKeepStubs)? */
export function mustReplaceStubs(store: Pick<Store, 'projects' | 'tickets' | 'graphs'>, project: Project): boolean {
  const hit = graphOfProject(store.graphs ?? [], project.id)
  return !hit || !mayKeepStubs(hit.graph, hit.node.id, contractNodes(store, hit.graph))
}

/** Write a build's notice onto its open pull request, if it has one. Throws when GitHub can't be asked. */
export async function writeNotice(store: Store, project: Project): Promise<void> {
  const path = resolveRepoDir(project.repo)
  const pr = (JSON.parse(await run('gh', rollupPrListArgs(project.integrationBranch.trim()), path)) as OpenRollup[])[0]
  if (!pr) return
  const notice = rollupNotice(store, project)
  const body = withReleaseSection(pr.body ?? '', notice.section)
  if (body !== (pr.body ?? '')) await run('gh', editPrBodyArgs(pr.number, body), path)
  await setDraft(path, pr, notice.draft)
  forgetRepoGithub(path)
}

// ── What the graph's page shows ─────────────────────────────────────────────

/** One pull request of the graph that goes out by itself, in the order they are merged. */
export interface GraphRelease {
  nodeId: string
  name: string
  title: string
  /** The other builds that go out in it, by key. */
  carries: string[]
  /** What it is merged into, by key or title ('' = the default branch). */
  after: string
  /** '' until its build has shipped. */
  url: string
  shipped: boolean
  holds: ReleaseHold[]
}

export function graphReleases(store: Pick<Store, 'projects' | 'tickets'>, graph: Graph): GraphRelease[] {
  const isContract = contractNodes(store, graph)
  const member = membersOf(store, graph)
  const nameOf = (n: GraphNode) => member(n.id)?.key ?? n.title
  const checked = { ...graph.run?.passed, ...graph.run?.checked }
  return buildNodesInOrder(graph)
    .filter((n) => releaseOf(graph, n.id, isContract) === n.id)
    .map((n) => {
      const p = store.projects.find((x) => x.id === n.projectId)
      const base = pullRequestBase(graph, n.id, isContract)
      const shipped = !!p && (!!p.doneAt || (!p.auto?.enabled && !!p.auto?.shipped?.ok))
      return {
        nodeId: n.id,
        name: nameOf(n),
        title: p?.title ?? n.title,
        carries: releaseContents(graph, n.id, isContract).filter((x) => x.id !== n.id).map(nameOf),
        after: base ? nameOf(base) : '',
        url: shipped ? (p?.auto?.shipped?.url ?? '') : '',
        shipped,
        holds: releaseHolds(graph, n.id, isContract, member, checked),
      }
    })
}
