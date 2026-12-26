// Client-side mirror of the server types (see server/utils/store.ts).
import type { AutoLoop } from '~/utils/autoLoop'
import type { RunPlan, RunPlanBuild } from '~/utils/runPlan'
import type { PrReview } from '~/utils/prReview'
import type { PlanReview } from '~/utils/planReview'
import type { PlanReady } from '~/utils/planReady'
import type { ProjectRetro } from '~/utils/projectDone'
import type { PromotedTo } from '~/utils/backlog'
import type { MonitorRun, TicketMonitorFinding } from '~/utils/monitors'
import type { ProjectResearch } from '~/utils/research'
import type { ResearchOutcomes } from '~/utils/researchOutcome'
import type { PromptOverrides, TicketPromptMode } from '~/utils/prompts'
import type { ProjectVars } from '~/utils/projectVars'
// Relative, like diffTarget below: vitest runs this file without Nuxt's `~` alias.
import { isRecordOnly, type TicketFinding } from '../utils/reviewFindings'
import type { TicketFindingsDoc, TicketFollowUpOf } from '../utils/researchTickets'
import type { TicketDecisionDoc } from '../utils/decisionDocs'
import type { TicketCopiedFrom, TicketCopyLink } from '../utils/planningWork'
import type { TicketSentBack } from '../utils/reviewHandoff'
import type { TicketPromoted } from '../utils/monitorPromote'
import { diffTabUrl, ticketDiffTarget } from '../utils/diffTarget'

// Main ticket type + well-known tags — see server/utils/ticketTypes.ts.
export type TicketType = 'story' | 'task' | 'bug' | 'review' | 'verification' | 'research' | 'decision' | 'docs'
export type AgencyTag = 'afk' | 'hitl'
export type TicketTag = AgencyTag | 'prototype' | 'paused' | 'reproduce'
export type TicketStatus = 'todo' | 'in_progress' | 'done' | 'merged'
export type DocStatus = 'draft' | 'ready'
export type LocalPrStatus = 'open' | 'conflicted' | 'merged' | 'closed'
export type ProjectMode = 'standard' | 'plan' | 'todo' | 'predeploy' | 'prreview' | 'planreview' | 'monitor' | 'research' | 'backlog'
export type ShareSide = 'creator' | 'importer'

// Two-party sync (see server/utils/ownership.ts): which side this machine is
// and who the other participant is. null = local-only project.
export interface ProjectShare {
  key: string
  side: ShareSide
  peerName: string
}

export interface Project {
  id: string
  key: string
  title: string
  description: string
  mode: ProjectMode
  // GitHub link — '' when the project isn't wired to a repo. `repo` is a path
  // to a local clone (what the Diff tab reads); `integrationBranch` is the
  // empty branch this project's PRs target. See <ProjectGithub>.
  repo: string
  integrationBranch: string
  // The branch the integration branch was cut from and its roll-up PR
  // targets: '' = the default branch, else the build it stacks on.
  integrationBase: string
  // Legacy: starred once put a project on the (removed) Up next page. Kept
  // because sync, import and export still carry it; nothing reads it.
  starred: boolean
  // The type pages' manual order (null = never placed: sorts first,
  // newest first) and their Hidden section. Machine-local view state.
  position: number | null
  hidden: boolean
  share: ProjectShare | null
  // This project's hand-off prompt overrides, keyed by PromptKind — only the
  // kinds it overrides are present. Machine-local (never on the sync wire);
  // see ~/utils/prompts.ts for the four layers that resolve a prompt.
  prompts: PromptOverrides
  // The project's own variables — free-form name → value (e.g.
  // slot_environment: "1"), rendered as {name} in hand-off templates and named
  // at the end of every hand-off. See ~/utils/projectVars.ts. Machine-local.
  vars?: ProjectVars
  // Auto mode (the jButton) — the server-driven implement → merge → review →
  // fix loop; see ~/utils/autoLoop.ts. Absent/null = never turned on.
  auto?: AutoLoop | null
  // The Run setup tab's plan — see ~/utils/runPlan.ts. Absent/null = none drafted.
  runPlan?: RunPlan | null
  // A /jrunplan session building it (the tab's Build button) — the tab is read-only while set.
  runPlanBuild?: RunPlanBuild | null
  // A plan project's /jplan-to-jtickets session writing its ticket plan — see ~/utils/ticketPlan.ts.
  ticketPlanBuild?: RunPlanBuild | null
  // A plan's last step after Approve: the builds it readied — see ~/utils/planReady.ts.
  ticketPlanReady?: PlanReady | null
  // A PR review project's PR and the reviews it has started — see ~/utils/prReview.ts.
  prReview?: PrReview | null
  // A plan review project's plan and the reviews it has started — see ~/utils/planReview.ts.
  planReview?: PlanReview | null
  // A monitor project's run — which monitor, how it came out, what has gone since the run before. See ~/utils/monitors.ts.
  monitorRun?: MonitorRun | null
  // A research project's outcome instruction — see ~/utils/research.ts.
  research?: ProjectResearch | null
  // Its Produce outcome: the session out, and every outcome reported — see ~/utils/researchOutcome.ts.
  researchOutcomes?: ResearchOutcomes | null
  // The explicit Done mark and the retro it launches — see ~/utils/projectDone.ts.
  // Set through POST / DELETE /api/projects/:id/done, never PATCH.
  doneAt?: string | null
  retro?: ProjectRetro | null
  // A backlog item's project, once promoted — see ~/utils/backlog.ts.
  promotedTo?: PromotedTo | null
  /** One of the codebase's two standing projects (~/utils/deploys.ts) — null/absent on every other project. */
  standing?: 'predeploy' | 'postdeploy' | null
  createdAt: string
  updatedAt: string
  // Derived by GET /api/projects (never persisted): `repo` with '~' resolved,
  // so the client can compare against a codebase path — see useCodebase.
  repoPath?: string
}

// The human leaves direction here before handing the ticket to an LLM; LLMs
// post progress notes and questions under their own name.
export interface TicketComment {
  id: string
  author: string
  body: string
  createdAt: string
  origin: ShareSide | ''
  owner: ShareSide | ''
}

export interface Ticket {
  id: string
  key: string
  title: string
  description: string
  acceptanceCriteria: string[]
  type: TicketType
  status: TicketStatus
  projectId: string | null
  assignee: string
  labels: string[]
  resolution: string
  blockedBy: string[]
  comments: TicketComment[]
  // The ticket's local work branch ('' until cut) — a local PR's default head.
  branch: string
  // This ticket's own hand-off text and what to do with it — 'append' adds it
  // after the prompt its project resolves to, 'replace' makes it the whole
  // prompt, '' leaves the resolved prompt alone (keeping the draft).
  prompt: string
  promptMode: TicketPromptMode
  // When the ticket last became done; null while unfinished. Stamped by the
  // server on the status change, not by callers.
  completedAt: string | null
  // When an agent first picked the ticket up (dispatch or orchestrator claim);
  // null until then. Stamped once by the server — the analytics clock starts here.
  pickedUpAt: string | null
  // Which half of a shared project it belongs to ('' on local-only projects).
  // Peer-owned tickets are read-only and undispatchable — see peerNameOf.
  origin: ShareSide | ''
  owner: ShareSide | ''
  // Ownership-transfer state: '' = none, 'pending' = offered to the peer and
  // frozen (no edits, no dispatch, either side), 'declined' = bounced back,
  // marker awaiting the transferor's next pull. transferAt stamps the offer.
  transfer: '' | 'pending' | 'declined'
  transferAt: string
  // Set on a ticket a review finding became — see ~/utils/reviewFindings.ts.
  // In a plan review project every ticket is record-only: no hand-off. A PR
  // review project's is work that is fixed locally, on its mirror of the PR head.
  finding?: TicketFinding
  // Set on a finding ticket Send back turned into a ticket on another
  // project, while Send back was offered — see ~/utils/reviewHandoff.ts.
  sentBack?: TicketSentBack | null
  // Set on a ticket a monitor run's finding became — see ~/utils/monitors.ts. Record-only.
  monitorFinding?: TicketMonitorFinding
  // Set on a monitor finding Move to build turned into work on a build
  // project — see ~/utils/monitorPromote.ts.
  promoted?: TicketPromoted | null
  // A draft of its plan project's ticket plan: the graph node id of the
  // proposed build it moves into on approve — see ~/utils/ticketPlan.ts.
  // Record-only while set: off the frontier, no hand-off.
  plannedFor?: string | null
  // A research ticket's findings document, and the research ticket a
  // follow-up came from — see ~/utils/researchTickets.ts.
  findingsDoc?: TicketFindingsDoc | null
  followUpOf?: TicketFollowUpOf | null
  // A plan's Figure-out ticket's decision doc — see ~/utils/decisionDocs.ts.
  decisionDoc?: TicketDecisionDoc | null
  // A copy Copy up made of a build ticket: the build ticket it came from —
  // see ~/utils/planningWork.ts.
  copiedFrom?: TicketCopiedFrom | null
  createdAt: string
  updatedAt: string
  // Derived flags the GET endpoints attach (never persisted). Optional so a
  // locally-constructed Ticket (e.g. form state) still satisfies the type.
  blocked?: boolean
  claimed?: boolean
  frontier?: boolean
  // A build ticket's copies in plan or research projects (Copy up), derived
  // from the copies' copiedFrom — absent when it has none.
  copies?: TicketCopyLink[]
}

// A local pull request (see server/utils/store.ts) as GET /api/prs returns it:
// the record plus the derived ticketKey/ticketTitle/diffUrl.
export interface LocalPr {
  id: string
  key: string
  title: string
  description: string
  ticketId: string
  projectId: string
  headBranch: string
  baseBranch: string
  status: LocalPrStatus
  conflictFiles: string[]
  mergeCommit: string
  mergeParent: string
  mergedAt: string | null
  createdAt: string
  updatedAt: string
  ticketKey?: string | null
  ticketTitle?: string | null
  /** The project's Diff tab on this PR (a jTicket path). */
  diffUrl?: string | null
}

// A tracker record wrapping a document in the shared @jsuite/documents pool —
// the content (blocks, glossary) lives in the shared document, which jExplain
// lists and renders too.
export interface Doc {
  id: string
  key: string
  title: string
  documentKey: string
  projectId: string | null
  labels: string[]
  status: DocStatus
  origin: ShareSide | ''
  owner: ShareSide | ''
  createdAt: string
  updatedAt: string
}

// How long a ticket stays ringed after it moves under you.
export const CHANGE_HIGHLIGHT_MS = 10_000

export function useTracker() {
  const projects = useState<Project[]>('jticket-projects', () => [])
  const tickets = useState<Ticket[]>('jticket-tickets', () => [])
  const docs = useState<Doc[]>('jticket-docs', () => [])
  const prs = useState<LocalPr[]>('jticket-prs', () => [])
  // Ids of tickets that moved in the last live update (see useLiveTracker).
  // Cards ring themselves while an id is in here, so a change somebody *else*
  // made — an agent, another tab — is visible without re-reading the board.
  // Entries expire on their own; nothing has to clear them.
  const changed = useState<Record<string, number>>('jticket-changed', () => ({}))

  // Replaced wholesale rather than mutated: useState is backed by Nuxt's
  // *shallow*-reactive payload state, so writing a key into the object it holds
  // changes nothing on screen — only setting .value does.
  function markChanged(ids: string[]) {
    if (!ids.length) return
    const at = Date.now()
    const next = { ...changed.value }
    for (const id of ids) next[id] = at
    changed.value = next

    for (const id of ids) {
      // Keyed on `at` so a ticket that moves again mid-fade keeps the newer
      // highlight instead of having it cut short by the older timer.
      setTimeout(() => {
        if (changed.value[id] !== at) return
        const after = { ...changed.value }
        delete after[id]
        changed.value = after
      }, CHANGE_HIGHLIGHT_MS)
    }
  }

  async function refresh() {
    const [p, t, d, pr] = await Promise.all([
      $fetch<Project[]>('/api/projects'),
      $fetch<Ticket[]>('/api/tickets'),
      $fetch<Doc[]>('/api/docs'),
      $fetch<LocalPr[]>('/api/prs'),
    ])
    projects.value = p
    tickets.value = t
    docs.value = d
    prs.value = pr
  }

  // ── Projects ──
  async function createProject(input: Partial<Project>) {
    const created = await $fetch<Project>('/api/projects', { method: 'POST', body: input })
    await refresh()
    return created
  }
  // Answers the PATCH: the project, plus `connect` when a slot variable set or
  // changed dispatched the connect session (TICK-1307).
  async function updateProject(id: string, input: Partial<Project>) {
    const res = await $fetch<Project & { connect?: { dispatched: boolean; why: string } }>(`/api/projects/${id}`, { method: 'PATCH', body: input })
    await refresh()
    return res
  }
  // Drag-to-reorder: renumber a list, top first. Applied locally first so the
  // dropped row doesn't snap back while the write lands.
  async function reorderProjects(ids: string[]) {
    const at = new Map(ids.map((id, i) => [id, i]))
    projects.value = projects.value.map((p) => (at.has(p.id) ? { ...p, position: at.get(p.id)! } : p))
    await $fetch('/api/projects/order', { method: 'PUT', body: { ids } })
    await refresh()
  }
  async function deleteProject(id: string) {
    await $fetch(`/api/projects/${id}`, { method: 'DELETE' })
    await refresh()
  }

  // ── Tickets ──
  async function createTicket(input: Partial<Ticket>) {
    await $fetch('/api/tickets', { method: 'POST', body: input })
    await refresh()
  }
  async function updateTicket(id: string, input: Partial<Ticket>) {
    await $fetch(`/api/tickets/${id}`, { method: 'PATCH', body: input })
    await refresh()
  }
  // Pause / unpause for the auto loop — flips the 'paused' label, nothing else.
  async function togglePaused(t: Ticket) {
    const labels = isPaused(t) ? t.labels.filter((l) => l !== 'paused') : [...t.labels, 'paused']
    await updateTicket(t.id, { labels })
  }
  async function deleteTicket(id: string) {
    await $fetch(`/api/tickets/${id}`, { method: 'DELETE' })
    await refresh()
  }
  async function addComment(ticketId: string, input: { author: string; body: string }) {
    await $fetch(`/api/tickets/${ticketId}/comments`, { method: 'POST', body: input })
    await refresh()
  }
  async function deleteComment(ticketId: string, commentId: string) {
    await $fetch(`/api/tickets/${ticketId}/comments/${commentId}`, { method: 'DELETE' })
    await refresh()
  }

  // ── Docs ──
  async function createDoc(input: Partial<Doc>): Promise<Doc> {
    const doc = await $fetch<Doc>('/api/docs', { method: 'POST', body: input })
    await refresh()
    return doc
  }
  async function updateDoc(id: string, input: Partial<Doc>) {
    await $fetch(`/api/docs/${id}`, { method: 'PATCH', body: input })
    await refresh()
  }
  async function deleteDoc(id: string) {
    await $fetch(`/api/docs/${id}`, { method: 'DELETE' })
    await refresh()
  }

  return {
    projects,
    tickets,
    docs,
    prs,
    changed,
    markChanged,
    refresh,
    createProject,
    updateProject,
    reorderProjects,
    deleteProject,
    createTicket,
    updateTicket,
    togglePaused,
    deleteTicket,
    addComment,
    deleteComment,
    createDoc,
    updateDoc,
    deleteDoc,
  }
}

// ── Small view helpers ──
export const STATUS_META: Record<TicketStatus, { label: string; color: 'neutral' | 'info' | 'success' | 'secondary' }> = {
  todo: { label: 'To Do', color: 'neutral' },
  in_progress: { label: 'In Progress', color: 'info' },
  done: { label: 'Done', color: 'success' },
  merged: { label: 'Merged', color: 'secondary' },
}

// 'done' and 'merged' both count as finished — the client twin of the server's
// isFinishedStatus, used everywhere that used to ask `status === 'done'`.
export function isFinished(status: TicketStatus): boolean {
  return status === 'done' || status === 'merged'
}

// ── Shared-project ownership ──
// The peer's display name when the entity belongs to the other side of its
// shared project, null otherwise — the client twin of the server's
// isPeerOwned. Non-null means the entity is read-only here (the API refuses
// writes and dispatch) and the UI badges it with this name.
export function peerNameOf(
  entity: { owner: ShareSide | '' },
  project: Pick<Project, 'share'> | null | undefined,
): string | null {
  const share = project?.share
  if (!share || !entity.owner || entity.owner === share.side) return null
  return share.peerName
}

// ── The merge sweep ──
// A project's mergeable queue: open AND conflicted local PRs (merging the
// conflicted ones is exactly what the sweep is for), oldest first — the landing
// order that minimises rebase churn.
export function mergeQueueOf<T extends Pick<LocalPr, 'projectId' | 'status' | 'key'>>(prs: T[], projectId: string): T[] {
  const n = (k: string) => Number(k.split('-').pop()) || 0
  return prs
    .filter((pr) => pr.projectId === projectId && (pr.status === 'open' || pr.status === 'conflicted'))
    .sort((a, b) => n(a.key) - n(b.key))
}

// The hand-off that lands the queue — one prompt an agent can follow to merge
// every PR, rebasing through conflicts — is the 'merge' prompt kind, and like
// every other kind it is overridable per project. Both the copy buttons and
// the herdr dispatch build it with usePrompts().mergePrompt().

// ── Where "see this ticket's changes" points: the project's Diff tab ──
// On the ticket's newest non-closed local PR (head vs base while open, the
// exact squash diff once merged), else its work branch against the project's
// integration branch. Null when there is nothing to diff.
export function ticketDiffUrl(
  ticket: Pick<Ticket, 'id' | 'branch' | 'projectId'>,
  projects: Project[],
  prs: LocalPr[],
): string | null {
  const project = projects.find((p) => p.id === ticket.projectId)
  if (!project) return null
  const target = ticketDiffTarget(ticket, project, prs)
  return target ? diffTabUrl(project.key, target) : null
}

export const DOC_STATUS_META: Record<DocStatus, { label: string; color: 'neutral' | 'success' }> = {
  draft: { label: 'Draft', color: 'neutral' },
  ready: { label: 'Ready', color: 'success' },
}

/** The ticket's blockers that are still open, resolved from `all`. */
export function openBlockersOf(ticket: Ticket, all: Ticket[]): Ticket[] {
  return ticket.blockedBy.map((id) => all.find((t) => t.id === id)).filter((b): b is Ticket => !!b && !isFinished(b.status))
}

export function isBlocked(ticket: Ticket, all: Ticket[]): boolean {
  return ticket.blockedBy.some((id) => {
    const dep = all.find((t) => t.id === id)
    return dep ? !isFinished(dep.status) : false
  })
}

// Open work: takeable by flow state alone — todo, unblocked, unclaimed. What
// the frontier meant before ownership entered it. A ticket that passes this but
// fails isFrontier is real, ready work that only the other side can start.
export function isOpenWork(ticket: Ticket, all: Ticket[]): boolean {
  return ticket.status === 'todo' && !ticket.assignee && !isBlocked(ticket, all)
}

// The frontier: takeable edge of a map — open work that is takeable *here*.
// The client twin of the server's ticketIsFrontier, and it has to stay one:
// the board rings and dispatches whatever this calls frontier, while agents
// take whatever `?frontier=true` serves, and TICK-312 is what the drift cost.
// The project is required and nullable, like every other ownership guard, so a
// new call site cannot quietly drop it and reopen the gap.
//
// A plan review project's ticket is never frontier either (isRecordOnly,
// ~/utils/reviewFindings.ts): it records what a review found in a plan, and
// nothing takes or dispatches it. The server's GET routes say the same
// (ticketIsRecordOnly). A PR review project's finding is frontier like any
// other ticket: it is fixed locally, on the project's mirror of the PR head.
export type FlowProject = Pick<Project, 'share'> & { mode?: ProjectMode }
export function isFrontier(
  ticket: Ticket,
  all: Ticket[],
  project: FlowProject | null | undefined,
): boolean {
  if (peerNameOf(ticket, project)) return false
  if (ticket.transfer) return false
  if (isRecordOnly(ticket, project?.mode)) return false
  return isOpenWork(ticket, all)
}

// ── Flow-state buckets ──
// The one precedence every view groups by: the board's buckets, the dependency
// graph's node states, the digest's row order. Kept here rather than in each
// component because they must agree — a ticket the board calls takeable and
// the graph calls something else is the bug TICK-312 was.
//
// `notTakeable` is real, ready work that only the other side can start: the
// peer's half of a shared project, or a ticket frozen mid-ownership-transfer —
// and a PR review project's open finding tickets, which are records nobody
// starts (the board pulls those into a group of their own).
// It sits between frontier and claimed because it is neither — calling it
// takeable offers a hand-off the API refuses, and calling it in progress says
// someone is working it when nobody is. On a local-only project it is always
// empty, so every view that drops empty buckets looks exactly as it did.
export type TicketBucket = 'frontier' | 'claimed' | 'notTakeable' | 'blocked' | 'done'

export function bucketOf(
  ticket: Ticket,
  all: Ticket[],
  project: FlowProject | null | undefined,
): TicketBucket {
  if (isFinished(ticket.status)) return 'done'
  if (isBlocked(ticket, all)) return 'blocked'
  if (isFrontier(ticket, all, project)) return 'frontier'
  // Open work that isFrontier just refused: the refusal was about ownership,
  // not flow state. Anything else really is claimed and moving — including the
  // peer's in-progress tickets, which are honestly in progress.
  if (isOpenWork(ticket, all)) return 'notTakeable'
  return 'claimed'
}

// The next frontier: blocked work whose every remaining blocker is running
// right now, so the tasks in flight are exactly what will free it. It is not a
// sixth bucket — a next-frontier ticket is genuinely blocked and every view
// still counts it that way — it is a split of the blocked bucket, for the one
// question a board can't answer otherwise: what does finishing the current
// batch actually unlock? A ticket waiting on anything not yet started stays
// plain blocked; nothing running would free it.
export function isNextFrontier(
  ticket: Ticket,
  all: Ticket[],
  project: FlowProject | null | undefined,
): boolean {
  if (bucketOf(ticket, all, project) !== 'blocked') return false
  const open = ticket.blockedBy
    .map((id) => all.find((t) => t.id === id))
    .filter((t): t is Ticket => !!t && !isFinished(t.status))
  return open.length > 0 && open.every((b) => bucketOf(b, all, project) === 'claimed')
}

// How a blocker badge reads wherever one is drawn: green once it has landed,
// blue while it is running (that badge is the reason the ticket is on the next
// frontier), red for a blocker nobody has started.
export function blockerTone(
  blocker: Ticket,
  all: Ticket[],
  project: FlowProject | null | undefined,
): 'success' | 'info' | 'error' {
  if (isFinished(blocker.status)) return 'success'
  return bucketOf(blocker, all, project) === 'claimed' ? 'info' : 'error'
}

// The same precedence as a tally: every bucket present, zeros included, so a
// summary view — the stacked bar on project cards, the dependency graph's
// legend — can lay its own segments out over it without re-deriving which
// bucket a ticket falls in. Lifted out of the components because there is no
// component test harness, and this rule is one the views must not restate.
export function bucketCountsOf(
  tickets: Ticket[],
  all: Ticket[],
  project: FlowProject | null | undefined,
): Record<TicketBucket, number> {
  const counts: Record<TicketBucket, number> = { frontier: 0, claimed: 0, notTakeable: 0, blocked: 0, done: 0 }
  for (const t of tickets) counts[bucketOf(t, all, project)]++
  return counts
}

// ── Ticket types and tags ──
// One colour per type, spread round the hue wheel so a type reads by colour
// alone, with the icon as the second cue. Nuxt UI's seven semantic colours
// can't cover eight types, so these are literal Tailwind hues (`text` for the
// glyph, `bg` for its tile) — kept as whole class strings so Tailwind sees them.
export const TICKET_TYPES: TicketType[] = ['story', 'task', 'bug', 'review', 'verification', 'research', 'decision', 'docs']

export interface TicketTypeMeta {
  label: string
  hint: string
  icon: string
  text: string
  bg: string
}

export const TICKET_TYPE_META: Record<TicketType, TicketTypeMeta> = {
  story: { label: 'Story', hint: 'A user-facing slice of value', icon: 'i-lucide-bookmark', text: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/15' },
  task: { label: 'Task', hint: 'A unit of technical work', icon: 'i-lucide-square-check', text: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-500/15' },
  bug: { label: 'Bug', hint: 'Something is broken', icon: 'i-lucide-bug', text: 'text-red-600 dark:text-red-400', bg: 'bg-red-500/15' },
  review: { label: 'Review', hint: 'Review code, a PR or a doc', icon: 'i-lucide-scan-eye', text: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/15' },
  verification: { label: 'Verification', hint: 'Confirm something works — QA, acceptance, post-deploy', icon: 'i-lucide-shield-check', text: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-500/15' },
  research: { label: 'Research', hint: 'Investigate a question — the output is knowledge', icon: 'i-lucide-book-open', text: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/15' },
  decision: { label: 'Decision', hint: 'A choice to make or grill out', icon: 'i-lucide-signpost', text: 'text-fuchsia-600 dark:text-fuchsia-400', bg: 'bg-fuchsia-500/15' },
  docs: { label: 'Docs', hint: 'Write or refresh documentation', icon: 'i-lucide-file-text', text: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-500/15' },
}

// Tickets predating types (or from an old peer) fall back to Task rather than
// rendering nothing — the server folds them properly on its next load.
export function ticketTypeMeta(ticket: Pick<Ticket, 'type'>): TicketTypeMeta {
  return TICKET_TYPE_META[ticket.type] ?? TICKET_TYPE_META.task
}

export const TICKET_TAG_META: Record<TicketTag, { label: string; hint: string; icon: string; color: 'neutral' | 'warning' | 'secondary'; variant: 'subtle' | 'outline' }> = {
  afk: { label: 'AFK', hint: 'An agent can take it end to end', icon: 'i-lucide-bot', color: 'neutral', variant: 'subtle' },
  hitl: { label: 'HITL', hint: 'Needs a human — gets its own herdr tab', icon: 'i-lucide-user', color: 'warning', variant: 'subtle' },
  prototype: { label: 'Prototype', hint: 'Throwaway work — never ships', icon: 'i-lucide-flask-conical', color: 'secondary', variant: 'outline' },
  paused: { label: 'Paused', hint: 'The auto loop skips it until you unpause it', icon: 'i-lucide-pause', color: 'warning', variant: 'outline' },
  reproduce: { label: 'Reproduce', hint: 'A suspected bug — proved with /jreproduce before anyone fixes it; a run never takes it', icon: 'i-lucide-bug', color: 'warning', variant: 'outline' },
}

export function isHitl(ticket: Pick<Ticket, 'labels'>): boolean {
  return (ticket.labels ?? []).includes('hitl')
}

// Paused by hand — the auto loop skips it like HITL until the label comes off.
export function isPaused(ticket: Pick<Ticket, 'labels'>): boolean {
  return (ticket.labels ?? []).includes('paused')
}

export function isPrototype(ticket: Pick<Ticket, 'labels'>): boolean {
  return (ticket.labels ?? []).includes('prototype')
}

// The well-known tags a ticket carries, agency first.
export function ticketTags(ticket: Pick<Ticket, 'labels'>): TicketTag[] {
  return [
    isHitl(ticket) ? 'hitl' : 'afk',
    ...(isPrototype(ticket) ? ['prototype' as const] : []),
    ...(isPaused(ticket) ? ['paused' as const] : []),
    // A reproduction (~/utils/deploys.ts): its hand-off is /jreproduce, in the standing Pre-deploy project or any build.
    ...((ticket.labels ?? []).includes('reproduce') ? ['reproduce' as const] : []),
  ]
}


// ── Completion times ──
// Newest completion first; unstamped tickets sort last.
export function byCompletedAtDesc(a: Ticket, b: Ticket): number {
  return (b.completedAt ?? '').localeCompare(a.completedAt ?? '')
}

const DAY_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const TIME_FMT = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

// 'Today' / 'Yesterday' / 'Monday 4 August 2026' — the heading a day's finished
// tickets sit under. `today` is passed in so callers control the clock (and so
// nothing renders a server-time heading that the client then disagrees with).
export function dayLabel(iso: string, today: Date): string {
  const d = new Date(iso)
  const days = Math.round((startOfDay(today).getTime() - startOfDay(d).getTime()) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return DAY_FMT.format(d)
}

export function timeLabel(iso: string): string {
  return TIME_FMT.format(new Date(iso))
}

// "just now" / "20 minutes ago" / "3 days ago" — the at-a-glance recency on a row.
/**
 * "2026-09-28 11:08" in local time. Not toLocaleString(): Node and the browser
 * format a locale differently ("11:08:56 am" vs "11:08:56"), and a
 * server-rendered timestamp that differs from the client's is a hydration
 * mismatch.
 */
export function localStamp(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function agoLabel(iso: string, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'} ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  const weeks = Math.round(days / 7)
  if (weeks < 5) return `${weeks} week${weeks === 1 ? '' : 's'} ago`
  const months = Math.round(days / 30)
  return `${months} month${months === 1 ? '' : 's'} ago`
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}
