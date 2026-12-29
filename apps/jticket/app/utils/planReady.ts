// A plan's last step: ready its approved builds so each can start the moment
// the plan is done. Pure — the record, its rules and its view; the git, the
// dispatch and the endpoints are server/utils/planReady.ts.
//
// After Approve, jTicket readies the plan's builds in two halves:
//
// 1. The server cuts every approved build's integration branch, in graph
//    order: a build with no build of the plan upstream of it on the default
//    branch, a later one stacked on its upstream build's branch.
// 2. One session (prompt kind `ticketplan:ready`) writes an ADR per decision
//    doc — the server commits the same ADRs onto every build that starts now
//    (each with no build of the plan upstream of it) and pushes each branch,
//    so the stacked builds take them in when they sync from upstream —
//    then, as its last question, asks the human for a slot for each build
//    that can start now (TICK-1230: proposing a free slot, else an idle one,
//    app/utils/fleetSlots.ts), sets it as the project variable the worktree
//    guide names and connects the worktree through the cut-and-connect path.
//    Before the slots it amends the plan's **sources** — each build ticket
//    still open that one of the plan's tickets was copied up from
//    (planCopySources, app/utils/planningWork.ts): a comment with the decision
//    doc that covers it, the description rewritten where the decision changes
//    the work. A plan copied up from a build may ready no builds of its own:
//    then the session only amends.
//
// Nothing here pauses or blocks: a step that fails is written on the build it
// failed for, with why, and the other builds are readied all the same.
import { graphLayers, upstreamNodes, type Graph } from './graphs'

export type ReadyCut = 'cut' | 'adopted' | 'already' | 'failed' | 'skipped'

export interface ReadyBuild {
  nodeId: string
  projectId: string
  key: string
  title: string
  /** The build of the plan it stacks on, by key; '' = none (the default branch). */
  upstream: string
  /** No build of the plan sits upstream of it: it gets a slot at plan time. */
  startsNow: boolean
  /** Its integration branch ('' = not cut). */
  branch: string
  /** What it was cut from ('' = the default branch). */
  base: string
  cut: ReadyCut
  /** Why the cut failed or was skipped; '' otherwise. */
  cutWhy: string
  /** The slot the human picked (value '' = none), with why — null = not asked yet. */
  slot: { value: string; why: string; at: string } | null
  /** The cut-and-connect path's answer once the slot was set — null = not tried. */
  connect: { dispatched: boolean; why: string } | null
}

/** The ADRs on one build's branch — one per build that starts now. */
export interface ReadyAdrs {
  /** The build whose branch carries them. */
  projectKey: string
  branch: string
  /** The commit that added them ('' = none: every file was there already, or it failed). */
  commit: string
  pushed: boolean
  /** Why nothing was committed or pushed; '' when all went through. */
  why: string
  files: Array<{ path: string; docKey: string }>
  at: string
}

/** A build ticket the plan was copied up from, as the readying listed it when it started. */
export interface ReadySource {
  ticketId: string
  ticketKey: string
  buildKey: string
  /** Its copy on the plan. */
  copyKey: string
  /** The copy's decision doc ('' = none yet). */
  docKey: string
}

/** A source the session amended. */
export interface ReadyAmend {
  ticketId: string
  ticketKey: string
  /** The decision doc the comment linked ('' = the copy had none). */
  docKey: string
  /** Whether the description (or criteria) was rewritten too. */
  described: boolean
  at: string
}

export interface PlanReady {
  startedAt: string
  /** The session reported back; null while it works (or none was started). */
  finishedAt: string | null
  /** The readying session while it is out. */
  session: { agent: string; paneId: string; startedAt: string } | null
  /** Set while jTicket cuts the branches, before the session — a second readying waits for it. */
  cuttingSince: string | null
  /** Why no session was started ('' = one was). */
  sessionWhy: string
  builds: ReadyBuild[]
  /** The ADRs on each build that starts now, one entry per build ([] = none committed yet). */
  adrs: ReadyAdrs[]
  /** The build tickets still open the plan was copied up from, when the readying started. */
  sources: ReadySource[]
  /** The sources the session amended (kept across a Ready again). */
  amended: ReadyAmend[]
  /** The session's own summary, once it reported. */
  summary: string
}

export const READY_SUMMARY_MAX = 1_000

/**
 * Why a readying session may not amend `ticket` — null when it may: it must
 * be a source the readying listed (400 otherwise), still open (409).
 */
export function amendProblem(
  r: Pick<PlanReady, 'sources'>,
  ticket: { id: string; key: string; status: string },
  finished: boolean,
): { status: 400 | 409; why: string } | null {
  if (!r.sources.some((s) => s.ticketId === ticket.id)) return { status: 400, why: `${ticket.key} is not a build ticket this plan was copied up from — its sources are ${r.sources.map((s) => s.ticketKey).join(', ') || 'none'}` }
  if (finished) return { status: 409, why: `${ticket.key} is ${ticket.status} — only a source still open is amended` }
  return null
}

// ── Which builds, in which order ────────────────────────────────────────────

export interface ReadyProjectLike {
  id: string
  key: string
  title: string
  mode: string
  integrationBranch: string
  integrationBase?: string
  doneAt?: string | null
}

export interface ReadyingBuild {
  nodeId: string
  project: ReadyProjectLike
  /** The upstream build it stacks on — null = none of the plan's builds. */
  upstream: { nodeId: string; project: ReadyProjectLike } | null
}

/**
 * The plan's approved builds, upstream first: every build node with a project
 * that the plan's node leads to, done projects left out. A build stacks on its node's `stackOn` when
 * that is one of them, else on its first direct upstream build among them.
 */
export function readyingBuilds(graph: Pick<Graph, 'nodes' | 'edges'>, planNodeId: string, projects: readonly ReadyProjectLike[]): ReadyingBuild[] {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const reachable = new Set<string>()
  const walk = (id: string) => {
    for (const e of graph.edges) if (e.from === id && !reachable.has(e.to)) (reachable.add(e.to), walk(e.to))
  }
  walk(planNodeId)
  const isBuild = (n: Graph['nodes'][number]) => {
    const p = n.projectId ? byId.get(n.projectId) : undefined
    return n.mode === 'standard' && !!p && p.mode === 'standard' && !p.doneAt
  }
  let nodes = graph.nodes.filter((n) => isBuild(n) && reachable.has(n.id))
  const ids = new Set(nodes.map((n) => n.id))
  const layer = graphLayers(graph)
  const order = new Map(graph.nodes.map((n, i) => [n.id, i]))
  nodes = [...nodes].sort((a, b) => (layer[a.id] ?? 0) - (layer[b.id] ?? 0) || order.get(a.id)! - order.get(b.id)!)
  return nodes.map((n) => {
    const direct = upstreamNodes(graph, n.id, { mode: 'standard' }).filter((u) => ids.has(u.id))
    const up = (n.stackOn && direct.find((u) => u.id === n.stackOn)) || direct[0] || null
    return {
      nodeId: n.id,
      project: byId.get(n.projectId!)!,
      upstream: up ? { nodeId: up.id, project: byId.get(up.projectId!)! } : null,
    }
  })
}

/** A fresh row for a build about to be readied. */
export function readyRow(b: ReadyingBuild): ReadyBuild {
  return {
    nodeId: b.nodeId,
    projectId: b.project.id,
    key: b.project.key,
    title: b.project.title,
    upstream: b.upstream?.project.key ?? '',
    startsNow: !b.upstream,
    branch: b.project.integrationBranch.trim(),
    base: b.project.integrationBase ?? '',
    cut: 'skipped',
    cutWhy: '',
    slot: null,
    connect: null,
  }
}

/**
 * Why a stacked build can't be cut yet — its upstream has no branch to stack
 * on ('' = it can be cut).
 */
export function stackProblem(row: Pick<ReadyBuild, 'upstream'>, upstreamBranch: string | null): string {
  if (!row.upstream) return ''
  if (!upstreamBranch) return `its upstream ${row.upstream} has no integration branch to stack on`
  return ''
}

/**
 * The builds the ADRs go on: every one that starts now and has a branch. A
 * plan whose graph has several independent first builds gives each the same
 * ADRs; a stacked build takes them in from its upstream on Sync.
 */
export function adrBuilds(builds: readonly ReadyBuild[]): ReadyBuild[] {
  return builds.filter((b) => b.startsNow && b.branch && (b.cut === 'cut' || b.cut === 'adopted' || b.cut === 'already'))
}

/**
 * The ADR record of one build the ADRs go on now — null when its branch was
 * never given them, or when it no longer starts now (a Ready again stacked
 * it, or its cut failed): an old record of such a build is not its story.
 */
export function adrsOf(r: Pick<PlanReady, 'adrs' | 'builds'>, key: string): ReadyAdrs | null {
  if (!adrBuilds(r.builds).some((b) => b.key === key)) return null
  return r.adrs.find((a) => a.projectKey === key) ?? null
}

/**
 * The plan's ADR records after a commit round: `round`'s entries replace the
 * same builds' earlier ones, the rest are kept — only for `targets`, the
 * builds the ADRs go on now — in their order.
 */
export function mergeAdrs(previous: readonly ReadyAdrs[], round: readonly ReadyAdrs[], targets: readonly Pick<ReadyBuild, 'key'>[]): ReadyAdrs[] {
  const byKey = new Map(previous.map((a) => [a.projectKey, a]))
  for (const a of round) byKey.set(a.projectKey, a)
  return targets.map((b) => byKey.get(b.key)).filter((a): a is ReadyAdrs => !!a)
}

/** Where an earlier round recorded one decision's ADR: the build, its branch, the path. */
export interface RecordedAdr {
  projectKey: string
  branch: string
  path: string
}

/**
 * Where each decision's ADR was recorded, by doc key, in the record's order.
 * A rerun reuses the first of these still on its branch — that path and that
 * content — rather than commit a second ADR for the same decision under
 * another path (TICK-1292). The record is only where to look: the branch says
 * whether the file is really there.
 */
export function recordedAdrs(adrs: readonly ReadyAdrs[]): Map<string, RecordedAdr[]> {
  const out = new Map<string, RecordedAdr[]>()
  for (const a of adrs) {
    if (!a.branch) continue
    for (const f of a.files) {
      if (!f.path || !f.docKey) continue
      const doc = f.docKey.toUpperCase()
      out.set(doc, [...(out.get(doc) ?? []), { projectKey: a.projectKey, branch: a.branch, path: f.path }])
    }
  }
  return out
}

// ── The ADRs ────────────────────────────────────────────────────────────────

export interface AdrFile {
  /** The decision doc it was written from (DOC-n). */
  doc: string
  /** Where it goes in the repo, relative to its root (docs/adr/0007-….md). */
  path: string
  content: string
}

export const ADR_CONTENT_MAX = 64_000

/** The codebase's ADR index, sent whole beside the ADRs with a row added for each. */
export interface RegisterFile {
  path: string
  content: string
}

/** An index holds a row for every ADR the codebase ever took, so it outgrows one ADR's limit. */
export const REGISTER_CONTENT_MAX = 512_000

/** A repo-relative path that stays inside the repo: no leading /, no `..`, no `.git`, a .md file. */
export function adrPathProblem(path: string, what = 'an ADR'): string {
  const p = path.trim()
  if (!p) return `${what} needs a path`
  if (p.startsWith('/') || p.includes('\\')) return `${p}: give the path relative to the repo root`
  const parts = p.split('/')
  if (parts.some((s) => !s || s === '.' || s === '..')) return `${p}: no empty, . or .. segments`
  if (parts.some((s) => s === '.git')) return `${p}: not inside .git`
  if (!/\.md$/i.test(p)) return `${p}: ${what} is a .md file`
  return ''
}

/**
 * Everything wrong with a set of ADRs for these decision docs — [] when it is
 * one ADR per decision doc, each linking back to its doc (its URL or its
 * DOC key in the text), at distinct, safe paths — and, when the codebase
 * keeps one, its register at a safe path of its own.
 */
export function adrFilesProblems(files: readonly AdrFile[], decisions: ReadonlyArray<{ docKey: string; url: string }>, register: RegisterFile | null = null): string[] {
  const problems: string[] = []
  const wanted = new Map(decisions.map((d) => [d.docKey.toUpperCase(), d]))
  const seenDoc = new Set<string>()
  const seenPath = new Set<string>()
  for (const f of files) {
    const doc = f.doc.trim().toUpperCase()
    const d = wanted.get(doc)
    if (!d) {
      problems.push(f.doc.trim() ? `${f.doc} is not one of the plan's decision docs` : `${f.path || '(no path)'} names no decision doc — the one file beside the ADRs is the ADR register, sent as register`)
      continue
    }
    if (seenDoc.has(doc)) problems.push(`${d.docKey} has more than one ADR`)
    seenDoc.add(doc)
    const pathWhy = adrPathProblem(f.path)
    if (pathWhy) problems.push(pathWhy)
    else if (seenPath.has(f.path.trim())) problems.push(`${f.path.trim()} is used by two ADRs`)
    seenPath.add(f.path.trim())
    if (!f.content.trim()) problems.push(`${d.docKey}'s ADR is empty`)
    else if (f.content.length > ADR_CONTENT_MAX) problems.push(`${d.docKey}'s ADR is over ${ADR_CONTENT_MAX} characters`)
    else if (!(d.url && f.content.includes(d.url)) && !f.content.toUpperCase().includes(d.docKey.toUpperCase())) problems.push(`${d.docKey}'s ADR doesn't link back to its doc (${d.url || d.docKey})`)
  }
  for (const d of decisions) if (!seenDoc.has(d.docKey.toUpperCase())) problems.push(`${d.docKey} has no ADR`)
  if (register) {
    const pathWhy = adrPathProblem(register.path, 'the ADR register')
    if (pathWhy) problems.push(pathWhy)
    else if (seenPath.has(register.path)) problems.push(`${register.path} is used by an ADR and the register`)
    if (!register.content.trim()) problems.push('the ADR register is empty')
    else if (register.content.length > REGISTER_CONTENT_MAX) problems.push(`the ADR register is over ${REGISTER_CONTENT_MAX} characters`)
  }
  return problems
}

/**
 * The first line of the register a branch holds that the sent one lost or
 * moved ('' = it only adds lines). The sent file replaces the branch's, so
 * one written from an older copy would drop rows without a word. Blank lines
 * and spacing don't count: a table padded to its widest row re-pads them all.
 */
export function registerLostLine(current: string, sent: string): string {
  const bare = (line: string) => line.replace(/\s+/g, '').replace(/-{3,}/g, '---')
  const lines = (s: string) => s.split('\n').filter((l) => l.trim())
  const next = lines(sent).map(bare)
  let at = 0
  for (const line of lines(current)) {
    const found = next.indexOf(bare(line), at)
    if (found < 0) return line.trim()
    at = found + 1
  }
  return ''
}

// ── What the plan shows ─────────────────────────────────────────────────────

export interface ReadyIssue {
  /** The build it is about ('' = the plan's readying as a whole). */
  key: string
  message: string
}

/**
 * What did not get readied, build by build, with why: a cut that failed or
 * was skipped, a build that starts now left with no slot or no worktree
 * connect, the ADRs not committed or not pushed, and no session started.
 */
export function readyIssues(r: PlanReady): ReadyIssue[] {
  const out: ReadyIssue[] = []
  if (r.sessionWhy) out.push({ key: '', message: `No readying session: ${r.sessionWhy}` })
  for (const b of r.builds) {
    if (b.cut === 'failed') out.push({ key: b.key, message: `branch not cut: ${b.cutWhy}` })
    else if (b.cut === 'skipped') out.push({ key: b.key, message: `branch not cut: ${b.cutWhy || 'skipped'}` })
    if (!b.startsNow) continue
    if (b.slot && !b.slot.value) out.push({ key: b.key, message: `no slot: ${b.slot.why || 'none picked'}` })
    if (b.connect && !b.connect.dispatched) out.push({ key: b.key, message: `worktree not connected: ${b.connect.why}` })
    if (r.finishedAt && !b.slot && b.branch) out.push({ key: b.key, message: 'no slot was asked for' })
  }
  const targets = adrBuilds(r.builds)
  const records = targets.map((b) => adrsOf(r, b.key))
  for (const a of records) if (a?.why) out.push({ key: a.projectKey, message: `ADRs: ${a.why}` })
  if (r.finishedAt && !r.sessionWhy && r.builds.length) {
    if (!records.some(Boolean)) out.push({ key: '', message: 'no ADRs were committed' })
    // Some builds got them, but not every build that starts now.
    else for (const [i, b] of targets.entries()) if (!records[i]) out.push({ key: b.key, message: 'ADRs: none committed onto its branch' })
  }
  if (r.finishedAt && !r.sessionWhy) {
    const amended = new Set(r.amended.map((a) => a.ticketId))
    for (const s of r.sources) if (!amended.has(s.ticketId)) out.push({ key: '', message: `${s.ticketKey} on ${s.buildKey} was not amended with ${s.docKey ? `the decision ${s.docKey}` : `what ${s.copyKey} decided`}` })
  }
  return out
}

/** How long a cut mark holds off a second readying before it counts as left over (a crash mid-cut). */
export const READY_CUT_STALE_MS = 15 * 60_000

/** Branches are being cut right now (a fresh mark) — a second readying must wait. */
export function cuttingNow(r: Pick<PlanReady, 'cuttingSince'> | null | undefined, nowMs: number): boolean {
  const at = r?.cuttingSince ? Date.parse(r.cuttingSince) : NaN
  return Number.isFinite(at) && nowMs - at < READY_CUT_STALE_MS
}

// ── Store coercion ──────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const CUTS: readonly ReadyCut[] = ['cut', 'adopted', 'already', 'failed', 'skipped']

function coerceReadyBuild(raw: any): ReadyBuild | null {
  if (!raw || typeof raw !== 'object' || !str(raw.projectId)) return null
  return {
    nodeId: str(raw.nodeId),
    projectId: str(raw.projectId),
    key: str(raw.key),
    title: str(raw.title),
    upstream: str(raw.upstream),
    startsNow: raw.startsNow !== false,
    branch: str(raw.branch),
    base: str(raw.base),
    cut: CUTS.includes(raw.cut) ? raw.cut : 'skipped',
    cutWhy: str(raw.cutWhy),
    slot: raw.slot && typeof raw.slot === 'object' ? { value: str(raw.slot.value), why: str(raw.slot.why), at: str(raw.slot.at) } : null,
    connect: raw.connect && typeof raw.connect === 'object' ? { dispatched: raw.connect.dispatched === true, why: str(raw.connect.why) } : null,
  }
}

function coerceReadySource(raw: any): ReadySource | null {
  if (!raw || typeof raw !== 'object' || !str(raw.ticketId)) return null
  return { ticketId: str(raw.ticketId), ticketKey: str(raw.ticketKey), buildKey: str(raw.buildKey), copyKey: str(raw.copyKey), docKey: str(raw.docKey) }
}

function coerceReadyAmend(raw: any): ReadyAmend | null {
  if (!raw || typeof raw !== 'object' || !str(raw.ticketId)) return null
  return { ticketId: str(raw.ticketId), ticketKey: str(raw.ticketKey), docKey: str(raw.docKey), described: raw.described === true, at: str(raw.at) }
}

const listOf = <T>(raw: unknown, fn: (x: any) => T | null): T[] => (Array.isArray(raw) ? raw.map(fn).filter((x): x is T => !!x) : [])

function coerceReadyAdrs(a: any): ReadyAdrs | null {
  if (!a || typeof a !== 'object' || !str(a.projectKey)) return null
  return {
    projectKey: str(a.projectKey),
    branch: str(a.branch),
    commit: str(a.commit),
    pushed: a.pushed === true,
    why: str(a.why),
    files: Array.isArray(a.files) ? a.files.map((f: any) => ({ path: str(f?.path), docKey: str(f?.docKey) })).filter((f: { path: string }) => f.path) : [],
    at: str(a.at),
  }
}

export function coercePlanReady(raw: any): PlanReady | null {
  if (!raw || typeof raw !== 'object' || !str(raw.startedAt)) return null
  return {
    startedAt: str(raw.startedAt),
    finishedAt: str(raw.finishedAt) || null,
    session: raw.session && typeof raw.session === 'object' && str(raw.session.agent) ? { agent: str(raw.session.agent), paneId: str(raw.session.paneId), startedAt: str(raw.session.startedAt) } : null,
    cuttingSince: str(raw.cuttingSince) || null,
    sessionWhy: str(raw.sessionWhy),
    builds: Array.isArray(raw.builds) ? raw.builds.map(coerceReadyBuild).filter((b: ReadyBuild | null): b is ReadyBuild => !!b) : [],
    // Records from before every first build carried the ADRs held one object.
    adrs: listOf(Array.isArray(raw.adrs) ? raw.adrs : raw.adrs ? [raw.adrs] : [], coerceReadyAdrs),
    // Records predating Copy up's amendments listed no sources.
    sources: listOf(raw.sources, coerceReadySource),
    amended: listOf(raw.amended, coerceReadyAmend),
    summary: str(raw.summary).slice(0, READY_SUMMARY_MAX),
  }
}
