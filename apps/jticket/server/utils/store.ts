import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { appDataFile } from '@jsuite/data'
import { journalStoreSave, type JournalProject } from './runJournal'
import { notifyStoreSave, type NotifyStore } from './notify'
import { currentId, findByRef, uuidv7 } from './ids'
import { isPeerOwned } from './ownership'
import { cleanPromptOverrides, cleanPromptText, coercePromptMode } from './prompts'
import { cleanWorktreeGuide, cleanWorktreeLinks } from './worktrees'
import { cleanFleetRecord, cleanReservedSlots, type FleetRecord, type ReservedSlot } from '../../app/utils/fleet'
import { cleanRequiredCommands, cleanVerificationRules, type VerificationRule } from './verificationRules'
import { coerceRegister, type RegisterEntry } from '../../app/utils/register'
import type { VerifyCeiling } from '../../app/utils/runPlan'
import type { ProjectShare, ShareSide } from './ownership'
import type { PromptOverrides, TicketPromptMode } from './prompts'
import type { Share } from './shares'
import { isLegacyTicket, normalizeTicketKind, defaultTicketType } from './ticketTypes'
import type { TicketType } from './ticketTypes'
import type { WorktreeGuide, WorktreeLink } from './worktrees'
import { coerceAutoLoop, type AutoLoop } from '../../app/utils/autoLoop'
import { coerceRunPlan, coerceRunPlanBuild, type RunPlan, type RunPlanBuild } from '../../app/utils/runPlan'
import { coercePrReview, type PrReview } from '../../app/utils/prReview'
import { coercePlanReview, type PlanReview } from '../../app/utils/planReview'
import { coercePlanReady, type PlanReady } from '../../app/utils/planReady'
import { isRecordOnly, type TicketFinding } from '../../app/utils/reviewFindings'
import { coerceFindingsDoc, coerceFollowUpOf, type TicketFindingsDoc, type TicketFollowUpOf } from '../../app/utils/researchTickets'
import { coerceDecisionDoc, type TicketDecisionDoc } from '../../app/utils/decisionDocs'
import { coerceCopiedFrom, type TicketCopiedFrom, type TicketCopyLink } from '../../app/utils/planningWork'
import type { TicketSentBack } from '../../app/utils/reviewHandoff'
import { coerceGraph, seedGraphsFromBlockers, type Graph } from '../../app/utils/graphs'
import { coerceDoneAt, coerceProjectRetro, type ProjectRetro } from '../../app/utils/projectDone'
import { cleanProjectVars, type ProjectVars } from '../../app/utils/projectVars'
import { coercePromotedTo, type PromotedTo } from '../../app/utils/backlog'
import { coerceMonitor, coerceMonitorRun, withFindingPriority, type Monitor, type MonitorRun, type TicketMonitorFinding } from '../../app/utils/monitors'
import type { TicketPromoted } from '../../app/utils/monitorPromote'
import { adoptStoredRetroLinks, coerceRetroBacklogFinding, coerceRetroLinks, type RetroBacklogFinding } from '../../app/utils/retroBacklog'
import { coerceGateIssue, coerceGatePass, type GateIssue, type GatePass } from '../../app/utils/gateIssues'
import { coerceDeploy, coerceStanding, type Deploy, type Standing } from '../../app/utils/deploys'
import { coerceResearch, type ProjectResearch } from '../../app/utils/research'
import { coerceResearchOutcomes, type ResearchOutcomes } from '../../app/utils/researchOutcome'
import { coerceContractSummary, type ContractSummary } from '../../app/utils/contractPage'

export type { ProjectShare, ShareSide } from './ownership'
// Graphs (app/utils/graphs.ts): stored, hand-built chains of plan, build and
// review projects. Machine-local — never on the share-sync wire.
export type { Graph, GraphNode, GraphEdge } from '../../app/utils/graphs'

// ── Types ─────────────────────────────────────────────────────────────────
// 'done' = the work is built and recorded; 'merged' = its local PR has landed
// on the integration branch. Both count as finished — see isFinishedStatus.
export type TicketStatus = 'todo' | 'in_progress' | 'done' | 'merged'
export type DocStatus = 'draft' | 'ready'
// Where a ticket stands in an ownership transfer (spec DOC-30): '' = not in
// transfer. 'pending' = offered to the peer and frozen — the record is
// identical on both machines (owner already names the transferee) until the
// transferee accepts (their copy becomes a normal owned ticket) or declines.
// 'declined' exists only on the decliner's machine: ownership is already
// bounced back (owner = the original side) and the marker travels to the
// transferor as a snapshot transferDecline until they revert and re-export.
export type TicketTransfer = '' | 'pending' | 'declined'
// A local PR's lifecycle. 'conflicted' is a failed merge attempt — the repo was
// left untouched; rebase the head branch and merge again.
export type LocalPrStatus = 'open' | 'conflicted' | 'merged' | 'closed'
// A project is a plain tracker, a plan, a codebase's TODO list, a pre-deploy
// bug sweep, or a PR review. In 'plan' mode (called 'wayfinder' before the
// rename) the project description is the *map* body and its tickets are
// grouped into frontier / blocked / done. In 'todo' mode the
// project is its codebase's one running todo list — human-written one-liner
// tickets exercised with the Grill action (no branches, no PRs); made only by
// get-or-create (POST /api/projects/todo), one per codebase. 'predeploy' is
// retired: such a project was one pre-deploy audit run's board, every ticket a
// suspected bug whose herdr button dispatches /jreproduce. A codebase's audit
// files into its standing Pre-deploy project now (`standing`, below;
// app/utils/deploys.ts), where a ticket labelled `reproduce` is reproduced
// the same way; one stored before still loads and works as it did until it
// is folded in.
// In 'prreview' mode the project reviews one GitHub pull request
// (`prReview.pr`) and never changes it: its integration branch is a local,
// never-pushed copy of the PR head (jreview/pr-<n>), and its Review tab starts
// an agreement review of the PR's diff whose findings land on its board as
// tickets (app/utils/prReview.ts). Those can be fixed locally — from the
// board, or by the jButton's loop — as local PRs merged into that mirror;
// nothing is pushed. No run plan.
// 'planreview' is retired: such a project reviewed one plan project's spec
// and ticket plan before its builds run. A plan reviews its own now, from its
// Ticket plan tab (app/utils/planReview.ts), so none is made any more; one
// stored before still loads, read-only in what it can start.
// In 'monitor' mode the project is ONE run of a codebase's monitor
// (`monitorRun`): made only by running the monitor (POST
// /api/monitors/:key/runs), it holds what that run reported — its findings as
// record-only tickets, never dispatched (app/utils/monitors.ts).
// In 'research' mode the project's tickets are research questions, always
// inside a codebase; beside its brief (the description) it keeps a free-form
// outcome instruction (`research.outcome`) and lives on the Research page
// (app/utils/research.ts).
// In 'backlog' mode the project is something to do that nobody has placed yet:
// a title and an overview, no tickets. Promoting it makes a new project of the
// right type and marks this one done (app/utils/backlog.ts).
export type ProjectMode = 'standard' | 'plan' | 'todo' | 'predeploy' | 'prreview' | 'planreview' | 'monitor' | 'research' | 'backlog'

const PROJECT_MODES: ProjectMode[] = ['plan', 'todo', 'predeploy', 'prreview', 'planreview', 'monitor', 'research', 'backlog']

// How a stored project, bundle or peer's mode reads: an unknown or missing one
// loads as 'standard', as it always has. A NEW project gets no such fallback
// (newProjectMode, below).
export function coerceProjectMode(mode: unknown): ProjectMode {
  if (mode === 'planreview' || mode === 'predeploy') return mode
  return newProjectMode(mode).mode ?? 'standard'
}

// The modes a caller is told to choose from when it names none or an unknown
// one. 'todo' and 'monitor' are known (newProjectMode accepts them, and the
// create route answers a monitor with its own 400) but each has its own way
// in — POST /api/projects/todo, running the monitor — so they aren't offered.
// Nor is 'backlog', which a plain POST makes: it is where work waits before
// anyone has chosen a type, not an answer to which type it is.
// 'planreview' is retired and refused (newProjectMode says where a plan's
// review is now), and so is 'predeploy' (a codebase's standing Pre-deploy
// project took its place).
export const NEW_PROJECT_MODES: ProjectMode[] = ['standard', 'plan', 'research', 'prreview']

// The mode a NEW project is made with — POST /api/projects and the import's
// project entries. Unlike coerceProjectMode (which keeps stored projects,
// bundles and peers loading as they always have), nothing falls back to
// 'standard' here: a caller that never chose a type is refused, so "figure it
// out" work doesn't quietly land in a build. 'wayfinder' still reads as plan.
export function newProjectMode(mode: unknown): { mode: ProjectMode; problem?: undefined } | { mode?: undefined; problem: string } {
  const valid = `one of ${NEW_PROJECT_MODES.join(', ')}`
  if (mode === undefined || mode === null || mode === '') return { problem: `a new project must name its mode — ${valid}` }
  // Plan mode's old name: stores, bundles, peers and API callers from before
  // the rename still say 'wayfinder'.
  if (mode === 'wayfinder') return { mode: 'plan' }
  if (mode === 'planreview') return { problem: `plan review projects are retired — a plan reviews its own spec and ticket plan: Start review on the plan's Ticket plan tab (POST /api/projects/PROJ-n/reviews on the plan). Choose ${valid}` }
  if (mode === 'predeploy') return { problem: `predeploy projects are retired — a codebase has ONE standing Pre-deploy project and one Post-deploy: get or create them with POST /api/projects/standing {repo} and file into those (label a suspected bug \`reproduce\` for /jreproduce). Choose ${valid}` }
  if (mode === 'standard' || PROJECT_MODES.includes(mode as ProjectMode)) return { mode: mode as ProjectMode }
  return { problem: `unknown project mode ${JSON.stringify(mode)} — ${valid}` }
}

export interface Project {
  id: string
  key: string // PROJ-1
  title: string
  description: string
  mode: ProjectMode
  // GitHub integration (both '' when the project isn't wired to a repo).
  // `repo` is a path to a LOCAL clone ('~' allowed) — what the Diff tab and
  // the PR rows read with git/gh.
  repo: string
  // The project's integration branch: an empty branch cut from the default
  // branch that the project's PRs target, and which lands as one PR when the
  // project is done. See server/utils/github.ts.
  integrationBranch: string
  // The branch the integration branch was cut from and its roll-up PR
  // targets: '' = the repo's default branch, else another build's integration
  // branch this one stacks on (app/utils/stacking.ts). Machine-local.
  integrationBase: string
  // Legacy: starred once put a project on the (removed) Up next page. Kept
  // because sync, import and export still carry it; nothing reads it.
  starred: boolean
  // The type pages' manual order and their Hidden section — both
  // machine-local view state, like starred: never on the sync wire. position
  // null means "never placed": those sort first, newest first, so a project
  // jReview/the scan just made lands on top. PUT /api/projects/order
  // numbers a whole list; hidden parks a project in its type page's Hidden
  // section (its tickets, loop and links are untouched).
  position: number | null
  hidden: boolean
  // Two-party sync (spec DOC-30): null = local-only, and everything behaves
  // exactly as before. When set, the project's entities are partitioned by
  // owner side and the peer's half is read-only here — see ownership.ts.
  share: ProjectShare | null
  // Per-project hand-off prompts, keyed by PromptKind — only the kinds this
  // project overrides are present; the rest fall through to the editable
  // global defaults and then to the code default (prompts.ts). Machine-local
  // like `repo`: never on the sync wire, editable on both sides of a share.
  prompts: PromptOverrides
  // The project's own variables (app/utils/projectVars.ts): free-form name →
  // value, e.g. { slot_environment: "1" }. Rendered as {name} in hand-off
  // templates and named at the end of every hand-off; what one means is the
  // codebase's worktree guide's to say. Absent = none. Machine-local like
  // `prompts`: never on the sync wire.
  vars?: ProjectVars
  // Auto mode (the jButton): the implement → merge → review → fix loop the
  // server drives (app/utils/autoLoop.ts). Absent/null = never turned on.
  // Machine-local like `prompts`: never on the sync wire.
  auto?: AutoLoop | null
  // The Run setup tab's plan (app/utils/runPlan.ts) — the human's own steps
  // for auto mode to walk. Absent/null = none drafted. A running plan is a
  // copy on auto.plan; saving while it runs updates both. Machine-local.
  runPlan?: RunPlan | null
  // A /jrunplan session building that plan (the Run setup tab's Build
  // button): set on dispatch, cleared when it reports back or is cancelled.
  // While set, the tab is read-only. Machine-local.
  runPlanBuild?: RunPlanBuild | null
  // A plan project's /jplan-to-jtickets session writing its ticket plan (the
  // Ticket plan tab's button; app/utils/ticketPlan.ts): set on dispatch,
  // cleared when it reports back (…/ticket-plan/built) or is cancelled. Same
  // shape as runPlanBuild. Machine-local.
  ticketPlanBuild?: RunPlanBuild | null
  // A plan's last step after Approve: the builds it readied — branches cut,
  // slots set, worktrees connected, ADRs committed — and the session doing
  // the rest while it is out (app/utils/planReady.ts). Absent/null until a
  // plan first approves. Machine-local.
  ticketPlanReady?: PlanReady | null
  // A PR review project's pull request and the reviews it has started
  // (app/utils/prReview.ts). Absent/null on every other mode. Machine-local.
  prReview?: PrReview | null
  // A plan's reviews of its own spec and ticket plan (app/utils/planReview.ts;
  // a retired plan review project's are here too). Absent/null until one is
  // started. Machine-local.
  planReview?: PlanReview | null
  // A monitor project's run: which monitor, how it came out, what has gone
  // since the run before (app/utils/monitors.ts). Absent/null on every other
  // mode. Machine-local.
  monitorRun?: MonitorRun | null
  // A research project's outcome instruction — what the research should end
  // in, in the operator's words (app/utils/research.ts). Absent/null on every
  // other mode. Machine-local.
  research?: ProjectResearch | null
  // A research project's Produce outcome: the session out producing it and
  // every outcome reported so far, oldest first (app/utils/researchOutcome.ts,
  // server/utils/researchOutcome.ts). Absent/null on every other mode, and on
  // a research project that never produced one. Machine-local.
  researchOutcomes?: ResearchOutcomes | null
  // A contract build's decisions, summed up: its session, how many are settled
  // (app/utils/contractPage.ts). The page itself is a file beside the store
  // (server/utils/contractPage.ts). Absent/null until one is asked for. Machine-local.
  contract?: ContractSummary | null
  // The explicit Done mark (app/utils/projectDone.ts): when the human pressed
  // Mark done; null/absent = not marked (its type page still infers
  // "finished" from tickets for those). Set and cleared only through
  // POST / DELETE /api/projects/:id/done, never PATCH. Machine-local.
  doneAt?: string | null
  // The retro Mark done launches — the session out collecting it and the
  // findings the last one reported (server/utils/projectRetro.ts). Machine-local.
  retro?: ProjectRetro | null
  // One of the codebase's two standing projects (app/utils/deploys.ts):
  // 'predeploy' = what must be settled before the next deploy, 'postdeploy' =
  // what waits until after it. A build project (mode 'standard') that is never
  // done; made only by get-or-create (POST /api/projects/standing), one of
  // each per codebase, never set through PATCH. Absent/null on every other
  // project. Machine-local.
  standing?: Standing | null
  // A backlog item's project, once promoted (app/utils/backlog.ts): the item is
  // done and this is what it became. Absent/null on every other mode.
  // Machine-local.
  promotedTo?: PromotedTo | null
  createdAt: string
  updatedAt: string
}

// A comment on a ticket. The human leaves direction here before handing the
// ticket to an LLM; LLMs post progress notes and questions under their own
// name. The resolution stays the ticket's single final answer.
export interface TicketComment {
  id: string
  author: string // free-form name, same convention as assignee
  body: string // GFM markdown
  createdAt: string
  // Which side of a shared project wrote this comment ('' on local-only
  // projects). Comment sets merge per ticket during sync — each side may
  // comment on any ticket, but only its own comments are its to delete.
  origin: ShareSide | ''
  owner: ShareSide | ''
}

export interface Ticket {
  id: string
  key: string // TICK-1
  title: string
  description: string // "what to build" / a plan ticket's question
  acceptanceCriteria: string[]
  type: TicketType // the main type — see ticketTypes.ts
  status: TicketStatus
  projectId: string | null // parent project; null = none
  assignee: string // who is working on it — free-form name (e.g. an agent id); '' = unassigned
  // Free-form, plus the well-known tags (ticketTypes.ts): exactly one of
  // 'afk' | 'hitl', and optionally 'prototype'. Mode labels (arch:*)
  // live here too.
  labels: string[]
  resolution: string // the answer, recorded on resolution (jdoc); '' until resolved
  blockedBy: string[] // ticket ids that gate this one
  comments: TicketComment[] // append via POST /api/tickets/:id/comments, never PATCH
  // The ticket's work branch in the project's repo — cut locally off the
  // integration branch (POST /api/tickets/:id/branch) and never pushed; a local
  // PR's default head. '' until cut.
  branch: string
  // This ticket's own hand-off text and what to do with it: 'append' adds it
  // after the prompt its project/kind resolves to, 'replace' makes it the whole
  // prompt, '' leaves the resolved prompt alone (the text is kept either way,
  // so switching back doesn't lose the draft). Machine-local — see prompts.ts.
  prompt: string
  promptMode: TicketPromptMode
  // When the ticket last became done. Stamped on the todo/in_progress → done
  // transition and cleared when it moves back out; null while unfinished. Kept
  // separate from updatedAt, which any edit bumps — this is what
  // ?finished=true orders by. Never set directly by callers; see stampCompletion.
  completedAt: string | null
  // When the ticket was first handed to an agent (a dispatch, or an
  // orchestrator's claim) — stamped once by herdrDispatch.stampPickedUp, never
  // cleared. Machine-local telemetry for the Analytics tab; absent/null on
  // tickets that were never dispatched here (or predate the field).
  pickedUpAt: string | null
  // Ownership on a shared project ('' / '' on local-only ones). `origin` is
  // the side that minted the ticket — immutable, it fixes the key's parity;
  // `owner` is whose half it lives in now (mutable only by ownership
  // transfer). Peer-owned = read-only and undispatchable here. Stamped at
  // creation (entityOwnership), never writable through PATCH.
  origin: ShareSide | ''
  owner: ShareSide | ''
  // Ownership-transfer state (see TicketTransfer). While 'pending' the ticket
  // is frozen — no edits, no dispatch, on either machine — and immune to
  // absence-deletion in sync. transferAt stamps the initiate and identifies
  // the offer: a decline names it, so a stale decline can't kill a re-offer.
  transfer: TicketTransfer
  transferAt: string
  // Set on a ticket a review finding became (app/utils/reviewFindings.ts): the
  // review and finding it records, where it sits in the code, its scope and
  // verification verdict, and when it was posted to the PR. In a PR review
  // project every ticket is record-only — never dispatched.
  finding?: TicketFinding
  // Set on a finding ticket Send back turned into a ticket elsewhere, while
  // Send back was offered (app/utils/reviewHandoff.ts; retired) — the ticket
  // it became: on a plan review's plan, or on the build before a PR review.
  sentBack?: TicketSentBack | null
  // Set on a ticket a monitor run's finding became (app/utils/monitors.ts):
  // its fingerprint, severity, the priority the run triaged it as and whether
  // the run before had it too. Always record-only — a monitor project's
  // tickets are never dispatched.
  monitorFinding?: TicketMonitorFinding
  // Set on a monitor finding ticket that Move to build turned into work on a
  // build project (app/utils/monitorPromote.ts) — the ticket it became.
  promoted?: TicketPromoted | null
  // A draft of its plan project's ticket plan (app/utils/ticketPlan.ts): the
  // graph node id of the proposed build it will move into on approve. A draft
  // is record-only — off every frontier, never dispatched. null/absent = a
  // plain ticket. Machine-local like graphs (never on the sync wire).
  plannedFor?: string | null
  // A research ticket's findings document — the doc its /jresearch session
  // published on the project (app/utils/researchTickets.ts). null until one is recorded.
  findingsDoc?: TicketFindingsDoc | null
  // A follow-up research ticket: the ticket on the same research project whose
  // findings led to it (app/utils/researchTickets.ts). null on any other ticket.
  followUpOf?: TicketFollowUpOf | null
  // A plan's Figure-out ticket's decision doc — the doc its grilling ended in,
  // on the plan and tagged `decision` (app/utils/decisionDocs.ts). null until one is recorded.
  decisionDoc?: TicketDecisionDoc | null
  // A copy Copy up made of a build ticket, in a plan or research project
  // (app/utils/planningWork.ts): the build ticket it came from. The source is
  // never written — its `copies` are derived on read. null on any other ticket.
  copiedFrom?: TicketCopiedFrom | null
  // The retro findings this ticket fixes, by key (RF-n; app/utils/retroBacklog.ts):
  // the only record of the link, and a finding is in the list of one ticket at a
  // time. All of them read fixed once the ticket is finished. Machine-local like
  // the backlog (never on the sync wire).
  retroFindings?: string[]
  createdAt: string
  updatedAt: string
}

// A tracker record wrapping a document in the shared @jsuite/documents pool
// (the jExplain block format, stored in .data/jexplain/<documentKey>.json).
// The record carries the tracker-side metadata (project, labels, status);
// the content — title page, blocks, glossary — lives in the shared document,
// which jExplain lists and renders too. Never posted anywhere external.
export interface Doc {
  id: string
  key: string // DOC-1
  title: string
  documentKey: string // key into the shared document pool
  projectId: string | null // optional parent project
  labels: string[]
  status: DocStatus
  // Ownership on a shared project ('' / '' on local-only ones) — same
  // partition as tickets, minus transfer (docs never change sides).
  origin: ShareSide | ''
  owner: ShareSide | ''
  createdAt: string
  updatedAt: string
}

// A local pull request: the ticket-sized unit of review, tracked entirely in
// this store and merged by jTicket itself (a squash onto the integration
// branch, done with git plumbing so the working tree is never touched). Git
// holds the code; this record holds the story — title, ticket, lifecycle.
// Exactly one ticket per PR; the merge is what moves that ticket to 'merged'.
export interface LocalPr {
  id: string
  key: string // PR-1
  title: string
  description: string // GFM markdown — becomes the squash commit body
  ticketId: string
  projectId: string
  headBranch: string // the ticket branch (kept on record after the merge deletes it)
  baseBranch: string // the integration branch the PR targets
  status: LocalPrStatus
  // Files the last failed merge attempt conflicted on; [] unless 'conflicted'.
  conflictFiles: string[]
  mergeCommit: string // oid of the squash (or merge) commit, '' until merged
  // Oid of the squash commit's parent (the base tip it landed on), '' until
  // merged — keeps mergeParent..mergeCommit reviewable on the Diff tab after the
  // head branch is deleted.
  mergeParent: string
  mergedAt: string | null
  createdAt: string
  updatedAt: string
}

// A repo jTicket has been pointed at before. Kept so setting up the next
// project is a click rather than a retyped path — the list is server-side (not
// per-browser) so agents driving the HTTP API see it too. `slug` and
// `defaultBranch` are best-effort: '' until a `gh` call has filled them in.
export interface KnownRepo {
  path: string // absolute, resolved ('~' already expanded)
  slug: string // 'owner/name', '' when gh can't say
  defaultBranch: string
  lastUsedAt: string
  // ── Codebase settings (PATCH /api/repos, /api/repos/worktree) ──
  // The codebase's hand-off prompt overrides: the layer between a project's
  // own and the global defaults (ticket → project → codebase → global →
  // built-in). Only overridden kinds are present.
  prompts: PromptOverrides
  // How this codebase does worktrees, as its kickoff agent wrote it — null
  // until the kickoff has run. See worktrees.ts.
  worktreeGuide: WorktreeGuide | null
  // Which worktree each connected branch lives in (integration branches,
  // today) — one per branch. See worktrees.ts.
  worktreeLinks: WorktreeLink[]
  // How to see and drive this codebase's local dev environments — the two
  // commands its fleet setup session proved; null until it has run, and the
  // Fleet page then shows only what git and docker can say. See
  // app/utils/fleet.ts.
  fleet: FleetRecord | null
  // The codebase's own verification commands (test/lint/typecheck/guards/
  // build runners analytics should recognise), matched before the defaults.
  // See verification.ts. [] = defaults only.
  verificationRules: VerificationRule[]
  // The whole-suite commands the codebase asks every ticket session to run
  // before its PR, an auto run's included (`./tnt test-unit`): Gate health
  // doesn't count those runs as wasted. Optional: absent reads as none.
  requiredInAuto?: string[]
  // The codebase's decision register (app/utils/register.ts): what its
  // operator decided about how work is cut and what is risky here — read by
  // the sessions that plan, which still ask. Optional: absent reads as none.
  register?: RegisterEntry[]
  // The most any check jTicket asks for here may run (Codebase settings →
  // Verification; app/utils/runPlan.ts): 'light' = lint, typecheck and the
  // changed tests, never a whole suite — every merge sweep, gate sweep and
  // hand-off is held to it. Optional: absent reads as 'full'.
  verifyCeiling?: VerifyCeiling
  // The environments the operator marked on the Fleet page as theirs: never
  // offered or taken as a build's slot (app/utils/fleetSlots.ts). Optional:
  // absent reads as none.
  reservedSlots?: ReservedSlot[]
}

export interface Store {
  projects: Project[]
  tickets: Ticket[]
  docs: Doc[]
  prs: LocalPr[]
  repos: KnownRepo[] // repos used before — see rememberRepo
  shares: Share[] // at most one per shared project — see shares.ts
  // Suite-wide hand-off prompts (GET/PATCH /api/prompts): the layer projects
  // override and the code defaults back. Only overridden kinds are present.
  promptDefaults: PromptOverrides
  // Graphs of projects (app/utils/graphs.ts) — machine-local, never synced.
  graphs: Graph[]
  // Each codebase's monitors (app/utils/monitors.ts) — the recipes; their runs
  // are projects of mode 'monitor'. Machine-local, never synced.
  monitors: Monitor[]
  // The retro backlog (app/utils/retroBacklog.ts) — every finding a retro
  // reported, kept once however often it recurs, under the codebase that owns
  // its fix.
  // Machine-local, never synced. Optional: absent reads as none.
  retroFindings?: RetroBacklogFinding[]
  // Each codebase's gate issues (app/utils/gateIssues.ts) — flaky tests,
  // timeouts, infrastructure failures and the derived figures over their
  // line, each once with a sighting per time it was hit — and the monitor
  // passes that ran its suite. Machine-local, never synced, not carried by an
  // import. Optional: absent reads as none.
  gateIssues?: GateIssue[]
  gatePasses?: GatePass[]
  // Each codebase's deploy records (app/utils/deploys.ts) — one per audited
  // deploy: its window, the audit's verdict, whether it went out, the
  // post-deploy tickets due for it, its inspection and its release notes.
  // Machine-local, never synced, not carried by an import. Optional: absent
  // reads as none.
  deploys?: Deploy[]
  counters: { project: number; ticket: number; doc: number; pr: number; graph: number; monitor: number; retroFinding?: number; gateIssue?: number; deploy?: number }
}

// ── Persistence ─────────────────────────────────────────────────────────────
// A single human-editable JSON file at <monorepo root>/.data/jticket/jticket.json.
// Exported because the change watcher (changes.ts) tails this exact file — every
// write, from the API or from a text editor, is a change worth broadcasting.
export const DATA_FILE = appDataFile('jticket', 'jticket.json')

function emptyStore(): Store {
  return {
    projects: [],
    tickets: [],
    docs: [],
    prs: [],
    repos: [],
    shares: [],
    promptDefaults: {},
    graphs: [],
    monitors: [],
    retroFindings: [],
    gateIssues: [],
    gatePasses: [],
    deploys: [],
    counters: { project: 0, ticket: 0, doc: 0, pr: 0, graph: 0, monitor: 0, retroFinding: 0, gateIssue: 0, deploy: 0 },
  }
}

// The shape older files (and bundles) may still carry: an epic layer between
// projects and tickets, folded away by loadStore — see migrateEpics.
interface LegacyEpic {
  id: string
  description?: string
  projectId?: string | null
}
type LegacyStore = Partial<Store> & {
  epics?: LegacyEpic[]
  tickets?: Array<Ticket & { epicId?: string | null }>
  counters?: Partial<Store['counters']> & { epic?: number }
}

// Stores written before the epic layer was removed: tickets adopt their epic's
// project, and each epic's body (a plan's map, or a plain description)
// is appended to the project description so nothing written there is lost.
// Runs only while `epics` is present — the first save drops the array, so the
// fold-in never applies twice.
function migrateEpics(parsed: LegacyStore): void {
  if (!parsed.epics?.length) return
  const byId = new Map(parsed.epics.map((e) => [e.id, e]))
  for (const t of parsed.tickets ?? []) {
    if (t.projectId === undefined) t.projectId = (t.epicId && byId.get(t.epicId)?.projectId) || null
    delete t.epicId
  }
  for (const p of parsed.projects ?? []) {
    for (const e of parsed.epics) {
      const body = e.description?.trim()
      if (e.projectId !== p.id || !body) continue
      p.description = p.description?.trim() ? `${p.description.trim()}\n\n${body}` : body
    }
  }
  delete parsed.epics
}

export function loadStore(): Store {
  if (!existsSync(DATA_FILE)) return emptyStore()
  try {
    const parsed = JSON.parse(readFileSync(DATA_FILE, 'utf8')) as LegacyStore
    migrateEpics(parsed)
    const modeOf = new Map((parsed.projects ?? []).map((p) => [p.id, p.mode]))
    const store: Store = {
      // Projects predating plan mode default to 'standard' (and 'wayfinder',
      // its old name, reads as 'plan'); those
      // predating the GitHub link have no repo and no integration branch.
      projects: (parsed.projects ?? []).map((p) => ({
        ...p,
        mode: coerceProjectMode(p.mode),
        repo: p.repo ?? '',
        integrationBranch: p.integrationBranch ?? '',
        integrationBase: p.integrationBase ?? '',
        starred: p.starred ?? false,
        position: typeof p.position === 'number' ? p.position : null,
        hidden: p.hidden === true,
        // Projects predating (or never entering) sync are local-only.
        share: p.share ?? null,
        // Projects predating prompt overrides use the defaults for everything.
        prompts: cleanPromptOverrides(p.prompts),
        vars: cleanProjectVars(p.vars),
        auto: coerceAutoLoop(p.auto),
        runPlan: coerceRunPlan(p.runPlan),
        runPlanBuild: coerceRunPlanBuild(p.runPlanBuild),
        ticketPlanBuild: coerceRunPlanBuild(p.ticketPlanBuild),
        ticketPlanReady: coercePlanReady(p.ticketPlanReady),
        prReview: coercePrReview(p.prReview),
        planReview: coercePlanReview(p.planReview),
        monitorRun: coerceMonitorRun(p.monitorRun),
        research: p.mode === 'research' ? (coerceResearch(p.research) ?? { outcome: '' }) : null,
        researchOutcomes: p.mode === 'research' ? coerceResearchOutcomes(p.researchOutcomes) : null,
        contract: coerceContractSummary(p.contract),
        doneAt: coerceDoneAt(p.doneAt),
        retro: coerceProjectRetro(p.retro),
        promotedTo: coercePromotedTo(p.promotedTo),
        // Only a build project is ever one of the codebase's standing two.
        standing: coerceProjectMode(p.mode) === 'standard' ? coerceStanding(p.standing) : null,
      })),
      // Tickets predating the assignee / label / resolution / comment fields get defaults.
      // Tickets already done before completedAt existed fall back to updatedAt —
      // the closest thing on record to when they finished.
      tickets: (parsed.tickets ?? []).map((t) => ({
        ...t,
        projectId: t.projectId ?? null,
        assignee: t.assignee ?? '',
        // Tickets predating ticket types carry 'AFK' | 'HITL' as their type and
        // wayfinder:<sub-type> labels — folded here so an unmigrated file still
        // reads right (`./jsuite setup` persists the same fold).
        ...(isLegacyTicket(t)
          ? normalizeTicketKind(t, defaultTicketType(t.labels ?? [], modeOf.get(t.projectId ?? '')))
          : { labels: t.labels }),
        resolution: t.resolution ?? '',
        // Entities predating sync are unowned ('') — local, editable here.
        comments: (t.comments ?? []).map((c) => ({ ...c, origin: c.origin ?? '', owner: c.owner ?? '' })),
        branch: t.branch ?? '',
        // Tickets predating prompt overrides use their project's prompt.
        prompt: cleanPromptText(t.prompt),
        promptMode: coercePromptMode(t.promptMode),
        completedAt: t.completedAt ?? (isFinishedStatus(t.status) ? t.updatedAt : null),
        pickedUpAt: t.pickedUpAt ?? null,
        origin: t.origin ?? '',
        owner: t.owner ?? '',
        // Tickets predating ownership transfer aren't in one.
        transfer: t.transfer ?? '',
        transferAt: t.transferAt ?? '',
        // Tickets predating ticket plans are plain tickets.
        plannedFor: typeof t.plannedFor === 'string' && t.plannedFor ? t.plannedFor : null,
        // Tickets predating research findings have none, and follow nothing up.
        findingsDoc: coerceFindingsDoc(t.findingsDoc),
        followUpOf: coerceFollowUpOf(t.followUpOf),
        // Tickets predating decision docs have none.
        decisionDoc: coerceDecisionDoc(t.decisionDoc),
        // Tickets predating Copy up were copied from nothing.
        copiedFrom: coerceCopiedFrom(t.copiedFrom),
        retroFindings: coerceRetroLinks(t.retroFindings),
      }))
        // A monitor finding filed before runs triaged reads at the priority its severity implies.
        .map(withFindingPriority),
      // Docs predating the shared-document system carried an inline jdoc body;
      // those were migrated into the shared pool (documentKey references).
      docs: (parsed.docs ?? []).map((d) => ({
        ...d,
        documentKey: d.documentKey ?? '',
        origin: d.origin ?? '',
        owner: d.owner ?? '',
      })),
      // Local PRs postdate everything else; absent = none yet.
      prs: (parsed.prs ?? []).map((pr) => ({
        ...pr,
        conflictFiles: pr.conflictFiles ?? [],
        mergeCommit: pr.mergeCommit ?? '',
        // PRs merged before this field existed keep '' — their Diff tab
        // falls back to commit^ (app/utils/diffTarget.ts localPrRefs).
        mergeParent: pr.mergeParent ?? '',
        mergedAt: pr.mergedAt ?? null,
      })),
      // The remembered-repo list postdates everything else; absent = none yet.
      repos: (parsed.repos ?? []).map((r) => ({
        path: String(r.path ?? ''),
        slug: r.slug ?? '',
        defaultBranch: r.defaultBranch ?? '',
        lastUsedAt: r.lastUsedAt ?? '',
        // Codebase settings postdate the list; absent = nothing configured.
        prompts: cleanPromptOverrides(r.prompts),
        worktreeGuide: cleanWorktreeGuide(r.worktreeGuide),
        worktreeLinks: cleanWorktreeLinks(r.worktreeLinks),
        fleet: cleanFleetRecord(r.fleet),
        verificationRules: cleanVerificationRules(r.verificationRules),
        ...(r.requiredInAuto?.length ? { requiredInAuto: cleanRequiredCommands(r.requiredInAuto) } : {}),
        register: coerceRegister(r.register),
        reservedSlots: cleanReservedSlots(r.reservedSlots),
        ...(r.verifyCeiling === 'light' ? { verifyCeiling: 'light' as const } : {}),
      })).filter((r) => r.path),
      // Shares postdate everything else; absent = nothing shared yet. Records
      // from before two-way sync have no reverse room — that direction
      // refuses until the share is re-armed (shares.ts serveRoom/pullRoom).
      shares: (parsed.shares ?? []).map((s) => ({
        ...s,
        reverseRoomId: s.reverseRoomId ?? '',
        reverseRoomSecret: s.reverseRoomSecret ?? '',
      })),
      // Editable global defaults postdate everything else; absent = every kind
      // still falls through to its code default.
      promptDefaults: cleanPromptOverrides(parsed.promptDefaults),
      // Graphs postdate everything else (absent = seeded once, below).
      graphs: (Array.isArray(parsed.graphs) ? parsed.graphs : []).map(coerceGraph).filter((g): g is Graph => !!g),
      // Monitors postdate everything else; absent = none set up yet.
      monitors: (Array.isArray(parsed.monitors) ? parsed.monitors : []).map(coerceMonitor).filter((m): m is Monitor => !!m),
      // The retro backlog postdates everything else; absent = none kept yet.
      retroFindings: (Array.isArray(parsed.retroFindings) ? parsed.retroFindings : []).map(coerceRetroBacklogFinding).filter((f): f is RetroBacklogFinding => !!f),
      // Gate health postdates everything else; absent = nothing reported yet.
      gateIssues: (Array.isArray(parsed.gateIssues) ? parsed.gateIssues : []).map(coerceGateIssue).filter((f): f is GateIssue => !!f),
      gatePasses: (Array.isArray(parsed.gatePasses) ? parsed.gatePasses : []).map(coerceGatePass).filter((f): f is GatePass => !!f),
      // Deploy records postdate everything else; absent = no deploy recorded yet.
      deploys: (Array.isArray(parsed.deploys) ? parsed.deploys : []).map(coerceDeploy).filter((d): d is Deploy => !!d),
      counters: {
        project: parsed.counters?.project ?? 0,
        ticket: parsed.counters?.ticket ?? 0,
        doc: parsed.counters?.doc ?? 0,
        pr: parsed.counters?.pr ?? 0,
        graph: parsed.counters?.graph ?? 0,
        monitor: parsed.counters?.monitor ?? 0,
        retroFinding: parsed.counters?.retroFinding ?? 0,
        gateIssue: parsed.counters?.gateIssue ?? 0,
        deploy: parsed.counters?.deploy ?? 0,
      },
    }
    // Links saved on the findings, from before tickets held them.
    adoptStoredRetroLinks(store.tickets, parsed.retroFindings)
    if (!Array.isArray(parsed.graphs)) seedGraphs(store)
    else if (store.graphs.some((g) => !/^G-\d+$/.test(g.key))) rekeyGraphs(store)
    return store
  } catch {
    return emptyStore()
  }
}

// The one-time conversion: a store from before stored graphs gets the graphs
// the Graphs page used to derive from cross-project blockers, written at once
// so their ids hold from the first read on. A failed write is retried on the
// next load (the file still has no `graphs`) and never fails this one.
function seedGraphs(store: Store): void {
  const seeded = seedGraphsFromBlockers(store.projects, store.tickets, () => newId('gnode'), now())
  store.graphs = seeded.map((g) => ({ ...g, id: newId('graph'), key: nextKey(store, 'graph') }))
  try {
    saveStore(store)
  } catch { /* retried on the next load */ }
}

// A graph without a usable G-n key (hand-made, or written before the counter
// existed) gets the next one, written at once like the seed.
function rekeyGraphs(store: Store): void {
  for (const g of store.graphs) if (!/^G-\d+$/.test(g.key)) g.key = nextKey(store, 'graph')
  try {
    saveStore(store)
  } catch { /* retried on the next load */ }
}

export function saveStore(store: Store): void {
  mkdirSync(dirname(DATA_FILE), { recursive: true })
  // The run journal: what changed in each project's loop state since the last
  // save, appended before the file is replaced (runJournal.ts — never throws).
  journalStoreSave(store.projects, previousLoopStates)
  // System notifications: tickets started and finished, runs waiting on the
  // human — worked out the same way, from this save against the last
  // (notify.ts — never throws, and only the live jTicket sends any).
  notifyStoreSave(store, previousNotifyStore)
  writeFileSync(DATA_FILE, JSON.stringify(store, null, 2) + '\n', 'utf8')
}

/** The projects and tickets as the file on disk has them — what the first notification diff after a restart compares against. */
function previousNotifyStore(): NotifyStore {
  if (!existsSync(DATA_FILE)) return { projects: [], tickets: [] }
  const parsed = JSON.parse(readFileSync(DATA_FILE, 'utf8')) as LegacyStore
  return {
    projects: (parsed.projects ?? []).map((p) => ({ id: p.id, key: p.key, title: p.title ?? '', mode: coerceProjectMode(p.mode), share: p.share ?? null, auto: coerceAutoLoop(p.auto), contract: coerceContractSummary(p.contract) })),
    tickets: (parsed.tickets ?? []).map((t) => ({
      id: t.id,
      key: t.key,
      title: t.title ?? '',
      projectId: t.projectId ?? null,
      status: t.status ?? 'todo',
      labels: t.labels ?? [],
      // What a wait is read from (holdTickets): without them, one that already stood before the restart is told again.
      blockedBy: t.blockedBy ?? [],
      assignee: t.assignee ?? '',
      owner: t.owner ?? '',
      transfer: t.transfer ?? '',
      pickedUpAt: t.pickedUpAt ?? null,
    })),
  }
}

/** Each project's loop state as the file on disk has it — what the journal's first diff after a restart compares against. */
function previousLoopStates(): JournalProject[] {
  if (!existsSync(DATA_FILE)) return []
  const parsed = JSON.parse(readFileSync(DATA_FILE, 'utf8')) as LegacyStore
  return (parsed.projects ?? []).map((p) => ({ id: p.id, key: p.key, repo: p.repo ?? '', auto: coerceAutoLoop(p.auto) }))
}

// ── Helpers ──────────────────────────────────────────────────────────────────
export function now(): string {
  return new Date().toISOString()
}

// A bare UUIDv7 (ids.ts). `prefix` named the kind in the ids minted before
// UUIDs (tick_…); it is kept only so callers read as they always have.
export function newId(_prefix: string): string {
  return uuidv7()
}

type KeyKind = 'project' | 'ticket' | 'doc' | 'pr' | 'graph' | 'monitor' | 'retroFinding' | 'gateIssue' | 'deploy'

const KEY_PREFIX: Record<KeyKind, string> = {
  project: 'PROJ',
  ticket: 'TICK',
  doc: 'DOC',
  pr: 'PR',
  graph: 'G',
  monitor: 'MON',
  retroFinding: 'RF',
  gateIssue: 'GI',
  deploy: 'DEP',
}

export function nextKey(store: Store, kind: KeyKind): string {
  const n = (store.counters[kind] ?? 0) + 1
  store.counters[kind] = n
  return `${KEY_PREFIX[kind]}-${n}`
}

export function isStatus(v: unknown): v is TicketStatus {
  return v === 'todo' || v === 'in_progress' || v === 'done' || v === 'merged'
}

// Both terminal states count as finished: 'done' answers "is the work built?"
// and 'merged' additionally says its PR landed. Everything that used to ask
// `status === 'done'` — blocking, the frontier's complement, ?finished=true — asks
// this instead.
export function isFinishedStatus(v: unknown): v is 'done' | 'merged' {
  return v === 'done' || v === 'merged'
}

export function isDocStatus(v: unknown): v is DocStatus {
  return v === 'draft' || v === 'ready'
}

// The single place a completion timestamp is decided. Moving into a finished
// status stamps the moment; moving out clears it; a ticket staying finished
// (done → merged, or editing a resolution) keeps the original stamp, so nothing
// shuffles to the top of "Recently finished".
export function stampCompletion(ticket: Ticket, nextStatus: TicketStatus, ts: string): string | null {
  if (!isFinishedStatus(nextStatus)) return null
  return ticket.completedAt ?? ts
}

/** When a ticket finished, null while it is open — what a retro finding's or a gate issue's fix is dated by. */
export function finishedAtOf(ticket: Pick<Ticket, 'status' | 'completedAt' | 'updatedAt'>): string | null {
  return isFinishedStatus(ticket.status) ? (ticket.completedAt ?? ticket.updatedAt) : null
}

// Accepts a project id, key, or exact title and returns the project (docs and
// import both let callers reference projects loosely).
export function findProjectRef(store: Store, ref: unknown): Project | undefined {
  if (typeof ref !== 'string' || !ref) return undefined
  const id = currentId(ref) // a pre-UUID id still resolves (ids.ts)
  return store.projects.find((p) => p.id === id || p.key === ref || p.title === ref)
}

// ── Known repos ─────────────────────────────────────────────────────────────
/**
 * Upsert a repo into the remembered list. Only ever *adds* information: a
 * caller that knows nothing but the path (a bare project PATCH) won't blank a
 * slug some earlier `gh` call resolved.
 *
 * Returns true when the store actually changed, so read-mostly callers can
 * skip the write — GET endpoints that enrich a record must not rewrite the
 * store on every page view.
 */
export function rememberRepo(
  store: Store,
  rec: { path: string; slug?: string; defaultBranch?: string },
  opts: { touch?: boolean } = {},
): boolean {
  const path = rec.path.trim()
  if (!path) return false
  const touch = opts.touch ?? true
  const existing = store.repos.find((r) => r.path === path)
  if (!existing) {
    store.repos.push({
      path,
      slug: rec.slug ?? '',
      defaultBranch: rec.defaultBranch ?? '',
      lastUsedAt: now(),
      prompts: {},
      worktreeGuide: null,
      worktreeLinks: [],
      fleet: null,
      verificationRules: [],
    })
    return true
  }
  let changed = false
  if (rec.slug && rec.slug !== existing.slug) { existing.slug = rec.slug; changed = true }
  if (rec.defaultBranch && rec.defaultBranch !== existing.defaultBranch) {
    existing.defaultBranch = rec.defaultBranch
    changed = true
  }
  if (touch) { existing.lastUsedAt = now(); changed = true }
  return changed
}

/** The remembered repo at a resolved path, if any. */
export function findKnownRepo(store: Store, path: string): KnownRepo | undefined {
  return store.repos.find((r) => r.path === path.trim())
}

/**
 * Drop a repo from the remembered list — and with it the codebase's settings
 * (prompt overrides, worktree guide and links). Returns true if one was there.
 * Its monitors stay: they are keyed by path, and come back with the codebase.
 */
export function forgetRepo(store: Store, path: string): boolean {
  const before = store.repos.length
  store.repos = store.repos.filter((r) => r.path !== path.trim())
  return store.repos.length !== before
}

export function cleanLabels(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.map((s) => String(s).trim()).filter(Boolean))]
}

// Accepts an array of ticket ids or keys and returns the matching ticket ids,
// de-duplicated and with unknown refs dropped.
export function resolveTicketRefs(store: Store, refs: unknown[]): string[] {
  const out = new Set<string>()
  for (const ref of refs ?? []) {
    const t = findByRef(store.tickets, ref)
    if (t) out.add(t.id)
  }
  return [...out]
}

// ── Derived ticket state (the frontier) ───────────────────────────────────────
// A ticket is blocked while any ticket it depends on is not yet finished.
export function ticketIsBlocked(ticket: Ticket, all: Ticket[]): boolean {
  return ticket.blockedBy.some((id) => {
    const dep = all.find((t) => t.id === id)
    return dep ? !isFinishedStatus(dep.status) : false
  })
}

// The frontier: the takeable edge of a map — open, unblocked, unclaimed, not
// mid-ownership-transfer (a pending offer is frozen and undispatchable), and
// ours. The peer's half of a shared project is read-only and undispatchable
// here, so a settled peer-owned ticket is not takeable either — without its
// project's share to judge ownership against, an agent would pick one up and
// bounce straight off the API's 403. The share is required, like everywhere
// else ownership is judged — null (a ticket with no project, a local-only project)
// means there is no peer and the answer is exactly what it was before.
/** Whether auto mode (the jButton) is driving this project right now. */
export function projectAutoEnabled(store: Store, projectId: string | null | undefined): boolean {
  return !!projectId && !!store.projects.find((p) => p.id === projectId)?.auto?.enabled
}

export function ticketIsFrontier(
  ticket: Ticket,
  all: Ticket[],
  share: ProjectShare | null | undefined,
): boolean {
  if (isPeerOwned(ticket, share)) return false
  // A ticket-plan draft (plannedFor) isn't work yet — the auto loop's world reads this too.
  return ticket.status === 'todo' && !ticket.assignee && !ticket.transfer && !ticket.plannedFor && !ticketIsBlocked(ticket, all)
}

// The share a ticket's ownership is judged against — its project's, or null
// for no project and for local-only projects. Takes only what it reads, like
// the ownership helpers it feeds, so callers and tests can pass a slice.
export function shareForTicket(
  store: { projects: Array<Pick<Project, 'id' | 'share'>> },
  ticket: Pick<Ticket, 'projectId'>,
): ProjectShare | null {
  if (!ticket.projectId) return null
  return store.projects.find((p) => p.id === ticket.projectId)?.share ?? null
}

// A plan review project's ticket, a monitor run's (or a ticket-plan draft): a
// record — a finding its review or run filed, or a note added beside them — never takeable work
// (isRecordOnly). A PR review project's ticket is takeable: it is fixed locally. The API's frontier leaves these out — an agent asking for ?frontier=true must not be
// handed one — though as a flow state (ticketIsFrontier) they are plain todo.
export function ticketIsRecordOnly(
  store: { projects: Array<Pick<Project, 'id' | 'mode'>> },
  ticket: Pick<Ticket, 'projectId' | 'labels' | 'finding' | 'plannedFor'>,
): boolean {
  if (!ticket.projectId) return false
  return isRecordOnly(ticket, store.projects.find((p) => p.id === ticket.projectId)?.mode)
}

export interface TicketDerived {
  blocked: boolean
  claimed: boolean
  frontier: boolean
  // Its copies in plan or research projects (Copy up) — present only when it has some.
  copies?: TicketCopyLink[]
}

// GET responses augment each ticket with derived flags so callers (agents)
// never have to recompute the frontier. Never persisted — computed per request.
// `recordOnly` (ticketIsRecordOnly) keeps a finding record off the frontier;
// `copies` is the ticket's entry in ticketCopyIndex (app/utils/planningWork.ts).
export function withDerived(
  ticket: Ticket,
  all: Ticket[],
  share: ProjectShare | null | undefined,
  recordOnly = false,
  copies?: TicketCopyLink[],
): Ticket & TicketDerived {
  return {
    ...ticket,
    blocked: ticketIsBlocked(ticket, all),
    claimed: !!ticket.assignee,
    frontier: !recordOnly && ticketIsFrontier(ticket, all, share),
    ...(copies?.length ? { copies } : {}),
  }
}

// Newest completion first — the order "Recently finished" reads in. Tickets
// with no stamp (never finished) sort last.
export function byCompletedAtDesc(a: Ticket, b: Ticket): number {
  return (b.completedAt ?? '').localeCompare(a.completedAt ?? '')
}

// Order by the numeric suffix of the key (TICK-9 before TICK-10) — the order
// /jplan walks the frontier in.
export function byKeyNumber(a: { key: string }, b: { key: string }): number {
  const n = (k: string) => Number.parseInt(k.split('-')[1] ?? '0', 10)
  return n(a.key) - n(b.key)
}
