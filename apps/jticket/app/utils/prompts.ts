// The hand-off prompts, and the four layers that decide which text gets fired.
//
// jTicket's whole agent hand-off is one string: the prompt pasted into a herdr
// pane (or copied to the clipboard). Which string that is resolves through
// five layers, each falling back to the one under it:
//
//   1. the ticket's own text          ticket.prompt + ticket.promptMode
//   2. the project's override         project.prompts[kind]
//   3. the codebase's override        repo.prompts[kind]  (codebase settings)
//   4. the editable global default    GET/PATCH /api/prompts
//   5. the code default               PROMPT_KIND_META[kind].template  ← here
//
// Layers 2–5 are templates rendered with the ticket's/project's values (see
// PROMPT_VARS); layer 1 either appends to or replaces the result. With nothing
// overridden anywhere, every prompt is byte-identical to what jTicket fired
// before overrides existed — the code defaults below ARE the old literals —
// except that a /jimplement hand-off ends with the implement brief, whatever
// layer wrote it (implementBrief).
//
// The client twin of server/utils/prompts.ts (which owns storage and the same
// PROMPT_KINDS list); tests/prompts.test.ts holds the two lists together.

import type { Project, ProjectMode, Ticket } from '../composables/useTracker'
import type { ProjectVars } from './projectVars'
import type { CopySource } from './planningWork'
import type { VerifyCeiling } from './runPlan'
import { gateHealthUrl, gateRetryRule, knownFlakesText, type KnownFlake } from './gateIssues'
import { isReproduction } from './deploys'

export const PROMPT_KINDS = [
  'standard:local',
  'standard:master',
  'standard:integration',
  'standard:decision',
  'review:fix',
  'batch',
  'plan',
  'todo',
  'predeploy',
  'research',
  'research:outcome',
  'merge',
  'worktree:kickoff',
  'worktree:connect',
  'fleet:setup',
  'runplan:build',
  'ticketplan:build',
  'ticketplan:ready',
  'retro',
  'monitor:discover',
  'monitor:setup',
  'monitor:run',
  'deploy:inspect',
  'deploy:notes',
] as const
export type PromptKind = (typeof PROMPT_KINDS)[number]
export type PromptOverrides = Partial<Record<PromptKind, string>>
export type TicketPromptMode = '' | 'append' | 'replace'

/** Everything a template can interpolate. Absent values render as ''. */
export interface PromptVars {
  key: string
  title: string
  branch: string
  /** ` on the existing branch <b>` — empty when no branch is cut. */
  onBranch: string
  projectKey: string
  projectTitle: string
  repo: string
  integrationBranch: string
  /** The merge sweep's queue, e.g. 'PR-3, PR-4'. */
  prs: string
  /** The codebase's worktree guide on jTicket's API — GET it to read, PUT it to write. */
  worktreeGuide: string
  /** The codebase's fleet record on jTicket's API — GET it to read, PUT it to write. */
  fleetRecord: string
  /** A batch's tickets in run order, e.g. 'TICK-3, TICK-4'. */
  keys: string
  /** A batch's per-ticket hand-offs, numbered, each the text that ticket would fire on its own. */
  handoffs: string
  /** A monitor hand-off's monitor: its key (MON-3), its name, and what it should watch — one line. */
  monitorKey: string
  monitorName: string
  monitorPurpose: string
  /** That monitor on jTicket's API — GET it to read its recipe and previous run, PUT it to write the recipe. */
  monitorUrl: string
  /** The codebase's monitors on jTicket's API — GET to list, POST (without the query) to create one. */
  monitorsUrl: string
  /** The connect hand-off's word on the project's variables: each one with its value, and what the session does with them (connectVarsText). */
  connectVars: string
  /** A deploy hand-off's deploy: its key (DEP-4), its record on jTicket's API, and its commit window, e.g. 'a1b2c3d..e4f5a6b'. */
  deployKey: string
  deployUrl: string
  deployWindow: string
}

/** The variables a given kind's editor advertises, in the order they read best. */
const TICKET_VARS = ['key', 'title', 'branch', 'onBranch', 'projectKey', 'projectTitle', 'repo', 'integrationBranch', 'worktreeGuide'] as const
const MERGE_VARS = ['prs', 'projectKey', 'projectTitle', 'repo', 'integrationBranch', 'worktreeGuide'] as const
const KICKOFF_VARS = ['repo', 'worktreeGuide'] as const
const FLEET_SETUP_VARS = ['repo', 'fleetRecord', 'worktreeGuide'] as const
const CONNECT_VARS = ['projectKey', 'projectTitle', 'repo', 'integrationBranch', 'worktreeGuide', 'connectVars'] as const
const BUILD_PLAN_VARS = ['projectKey', 'projectTitle', 'repo', 'integrationBranch', 'worktreeGuide'] as const
const TICKET_PLAN_VARS = ['projectKey', 'projectTitle', 'repo'] as const
const PLAN_READY_VARS = ['projectKey', 'projectTitle', 'repo', 'worktreeGuide'] as const
const RETRO_VARS = ['projectKey', 'projectTitle', 'repo'] as const
const RESEARCH_OUTCOME_VARS = ['projectKey', 'projectTitle', 'repo'] as const
const BATCH_VARS = ['keys','handoffs', 'projectKey', 'projectTitle', 'repo', 'integrationBranch', 'worktreeGuide'] as const
const MONITOR_DISCOVER_VARS = ['repo', 'monitorsUrl'] as const
const MONITOR_SETUP_VARS = ['monitorKey', 'monitorName', 'monitorPurpose', 'monitorUrl', 'monitorsUrl', 'repo'] as const
const MONITOR_RUN_VARS = ['monitorKey', 'monitorName', 'monitorPurpose', 'monitorUrl', 'projectKey', 'repo'] as const
const DEPLOY_VARS = ['deployKey', 'deployUrl', 'deployWindow', 'projectKey', 'repo', 'worktreeGuide'] as const

export const PROMPT_VAR_HINTS: Record<keyof PromptVars, string> = {
  key: "the ticket's key, e.g. TICK-42",
  title: "the ticket's title",
  branch: "the ticket's work branch, empty until one is cut",
  onBranch: "' on the existing branch <name>' — empty when no branch is cut",
  projectKey: "the project's key, e.g. PROJ-3",
  projectTitle: "the project's title",
  repo: "the project's local clone path",
  integrationBranch: "the project's integration branch",
  prs: "the merge queue, e.g. 'PR-3, PR-4'",
  worktreeGuide: "the codebase's worktree guide URL on jTicket's API — GET to read, PUT to write",
  fleetRecord: "the codebase's fleet record URL on jTicket's API — GET to read, PUT to write",
  keys: "the batch's tickets in run order, e.g. 'TICK-3, TICK-4'",
  handoffs: "the batch's hand-offs, numbered — each ticket's own prompt, as it would fire alone",
  monitorKey: "the monitor's key, e.g. MON-3",
  monitorName: "the monitor's name",
  monitorPurpose: 'what the monitor should watch, in one line',
  monitorUrl: "the monitor's URL on jTicket's API — GET for its recipe and previous run, PUT to write the recipe",
  monitorsUrl: "the codebase's monitors on jTicket's API — GET to list them",
  connectVars: "the connect hand-off's sentence on the project's variables — each one and its value, and that the session connects the branch where they say",
  deployKey: "the deploy's key, e.g. DEP-4",
  deployUrl: "the deploy's record on jTicket's API — GET for its window, its due tickets and what its audit said",
  deployWindow: "the deploy's commit window, e.g. 'a1b2c3d..e4f5a6b'",
}

/** Where one deploy lives on jTicket's API. */
export function deployApiUrl(key: string): string {
  return key ? `http://localhost:43000/api/deploys/${key}` : ''
}

/** Where one monitor lives on jTicket's API. */
export function monitorApiUrl(key: string): string {
  return key ? `http://localhost:43000/api/monitors/${key}` : ''
}
/** Where a codebase's monitors are listed on jTicket's API (repo = path, ~/… or slug). */
export function monitorsApiUrl(repo: string): string {
  return repo ? `http://localhost:43000/api/monitors?repo=${encodeURIComponent(repo)}` : ''
}

/** Where a codebase's worktree guide lives on jTicket's API (repo = path, ~/… or slug). */
export function worktreeGuideUrl(repo: string): string {
  return repo ? `http://localhost:43000/api/repos/worktree?repo=${encodeURIComponent(repo)}` : ''
}

/** Where a codebase's fleet record lives on jTicket's API (repo = path, ~/… or slug). */
export function fleetRecordUrl(repo: string): string {
  return repo ? `http://localhost:43000/api/fleet/record?repo=${encodeURIComponent(repo)}` : ''
}

export interface PromptKindMeta {
  /** What the editor calls it. */
  label: string
  /** Why it fires — one line under the label. */
  hint: string
  /** The heading it sits under in the editor. */
  group: string
  /**
   * The narrowest thing that fires it: a ticket (every layer applies), a
   * project (no ticket text), or a codebase (no project either — the project
   * editor doesn't offer it).
   */
  level: 'ticket' | 'project' | 'codebase'
  /** What the copy button says, and what the prompt normally starts with. */
  command: string
  /** The variables this kind renders. */
  vars: ReadonlyArray<keyof PromptVars>
  /** The built-in text — layer 4, and the editor's placeholder. */
  template: string
}

export const PROMPT_KIND_META: Record<PromptKind, PromptKindMeta> = {
  'standard:local': {
    label: 'Local PR (merged in jTicket)',
    hint: 'Tickets in a build project, with the hand-off picker set to a local PR.',
    group: 'Build',
    level: 'ticket',
    command: '/jimplement',
    vars: TICKET_VARS,
    template:
      '/jimplement {key} in a worktree{onBranch}. Commit, then open a LOCAL PR in jTicket (POST /api/prs) — no push, no GitHub — and only once the PR exists and the work is complete mark the ticket done; then tear down the worktree.',
  },
  'standard:master': {
    label: 'PR to master',
    hint: 'Tickets in a build project, with the hand-off picker set to master.',
    group: 'Build',
    level: 'ticket',
    command: '/jimplement',
    vars: TICKET_VARS,
    template: '/jimplement {key} in a worktree. When done open a PR to master and tear down the worktree.',
  },
  'standard:integration': {
    label: 'PR to integration branch',
    hint: "Tickets in a build project, with the hand-off picker set to the project's integration branch.",
    group: 'Build',
    level: 'ticket',
    command: '/jimplement',
    vars: TICKET_VARS,
    template:
      '/jimplement {key} in a worktree and open a PR to the integration branch. When done tear down the worktree.',
  },
  // A Figure-out ticket — a HITL decision, or titled "Figure out: …" — on a
  // build or PR review board: there is no code to write, so
  // the hand-off picker doesn't apply — the session interviews the human in
  // its herdr pane and records what was decided. No branch is cut for it.
  'standard:decision': {
    label: 'Decision grilling',
    hint: 'A Figure-out ticket in a build project — a HITL decision, or titled "Figure out: …" — an interview in the herdr terminal, whatever the hand-off picker says.',
    group: 'Build',
    level: 'ticket',
    command: '/grilling',
    vars: TICKET_VARS,
    template:
      'Grill me to settle this decision — {key}: "{title}". Read the ticket first ' +
      '(GET http://localhost:43000/api/tickets/{key}) and look up the facts it turns on yourself, ' +
      'then run /grilling here in the terminal — I answer in this pane. When the grilling finishes, ' +
      "write the decisions into {key}'s resolution and mark it done. No branch, no PR.",
  },
  // A PR review project's ticket — a finding its review filed, or a ticket
  // added beside them — fixed locally. The project's integration branch is
  // its never-pushed mirror of the PR head (jreview/pr-<n>), so the hand-off
  // picker doesn't apply: the fix is always a LOCAL PR onto that mirror, and
  // nothing goes to GitHub. Finding tickets filed while a review board held
  // only records still say "not work" in their footer — the prompt overrides it.
  'review:fix': {
    label: 'Review fix (local)',
    hint: "A ticket in a review project — a finding fixed on the project's local mirror of the PR head, from the board or by the jButton. Never pushed.",
    group: 'Review',
    level: 'ticket',
    command: '/jimplement',
    vars: TICKET_VARS,
    template:
      '/jimplement {key} in a worktree{onBranch} — a finding from the review of a pull request, to be fixed locally on {integrationBranch}, this project\'s local mirror of the PR head (if the ticket still calls itself "a record, not work", that note predates local fixes: fix it). ' +
      'Commit, then open a LOCAL PR in jTicket (POST /api/prs) onto {integrationBranch} — no push, no GitHub, and never touch the pull request itself — and only once the PR exists and the work is complete mark the ticket done; then tear down the worktree.',
  },
  // The board's "One session" button: the ticked tickets, worked one after
  // another by a single claude session in its own tab. Not the orchestrator —
  // no subagents, no claims, no budget — just one agent draining a short list
  // of small tasks or decisions that don't each deserve a model of their own.
  // {handoffs} carries each ticket's OWN resolved prompt (its mode, the
  // hand-off picker's PR target, its project/codebase/ticket overrides), so
  // the batch changes who runs the work, never what each ticket asks for.
  batch: {
    label: 'One session (several tickets)',
    hint: "The board's One session button — the ticked tickets worked in order by a single session, each on its own hand-off.",
    group: 'Build',
    level: 'project',
    command: 'One session',
    vars: BATCH_VARS,
    template: [
      'Work these {projectKey} tickets in this one session, one after another, in this order: {keys}.',
      'No subagents and nothing in parallel: finish each ticket completely — its outcome recorded on it, its status updated, any PR its hand-off asks for opened — before starting the next, then move straight on without stopping to ask.',
      'A HITL ticket is the one exception: put its questions to me here in this pane and wait for my answers.',
      "Each ticket's hand-off, which you follow as written when its turn comes: {handoffs}",
    ].join(' '),
  },
  plan: {
    label: 'Plan ticket',
    hint: 'Every ticket in a plan project — Figure-out bundles, each grilled into a decision doc.',
    group: 'Plan',
    level: 'ticket',
    command: '/jplan',
    vars: TICKET_VARS,
    template: '/jplan {key}',
  },
  todo: {
    label: 'Todo grilling',
    hint: "A todo-list ticket's interview, run in the herdr terminal.",
    group: 'Todo',
    level: 'ticket',
    command: '/grilling',
    vars: TICKET_VARS,
    template:
      'Grill me about this todo — {key}: "{title}". Read the ticket first ' +
      '(GET http://localhost:43000/api/tickets/{key}), then run /grilling here in the terminal — ' +
      'I answer in this pane. When the grilling finishes, write the decisions into ' +
      "{key}'s resolution. No branch, no PR.",
  },
  predeploy: {
    label: 'Reproduction',
    hint: "A ticket labelled `reproduce` — a suspected bug in the codebase's Pre-deploy project (or any build) proved as a failing test, never fixed; and every ticket of an older predeploy project.",
    group: 'Deploys',
    level: 'ticket',
    command: '/jreproduce',
    vars: TICKET_VARS,
    template: '/jreproduce {key}',
  },
  // A research project's ticket: one question, researched by one agent that
  // publishes one findings document. Read-only in the main checkout — no
  // branch is cut, no worktree, no PR — so the hand-off picker doesn't apply.
  research: {
    label: 'Research ticket',
    hint: 'Every ticket in a research project — one question researched, one findings document published. No branch, no PR.',
    group: 'Research',
    level: 'ticket',
    command: '/jresearch',
    vars: TICKET_VARS,
    template:
      '/jresearch {key} — research it read-only in the main checkout at {repo} (no branch, no worktree, no commits, no PR), publish one findings document on {projectKey} and record it on the ticket, then write a short resolution and mark the ticket done.',
  },
  // A research project's Produce outcome (app/utils/researchOutcome.ts): one
  // session, dispatched only on the operator's confirmation, reads the brief,
  // the outcome instruction and every findings document, makes what the
  // instruction asks for, and reports what it made. Whatever it creates is
  // created and nothing more.
  'research:outcome': {
    label: 'Produce outcome',
    hint: "A research project's Produce outcome button — one session reads the brief, the outcome instruction and every findings document with its sources, makes what the instruction asks for (a summary, a PRD, a plan, a build with tickets…) and reports what it made. A codebase or project override is where to say where outcome documents go or how they are written.",
    group: 'Research',
    level: 'project',
    command: 'Produce outcome',
    vars: RESEARCH_OUTCOME_VARS,
    template: [
      'Produce the outcome of the research project {projectKey} ({projectTitle}) in {repo}.',
      'GET http://localhost:43000/api/projects/{projectKey}/outcome is what to read: the outcome instruction (verbatim), every findings document by key, and the tickets still open or never run — the outcome is missing those, so say so where it matters. GET http://localhost:43000/api/projects/{projectKey} is the brief (its description).',
      'Read every findings document in full, its Sources section included (GET http://localhost:43000/api/documents/<DOC-n>), and the code in {repo} where the instruction needs it — read-only.',
      'Then do exactly what the outcome instruction asks: a summary document, a PRD, a plan project, a build project with tickets, or anything else it describes — documents with /to-jdoc (on {projectKey} unless the instruction names another project), projects and tickets with /to-jticket.',
      'Every document you write that states facts carries sources, drawn from the findings documents (their URLs, or file:line at a commit) — never a claim the findings do not support.',
      'A project you create is created and nothing more: start no run, turn on no auto mode, cut no branch, dispatch none of its tickets. Change no files in {repo}, commit nothing and open no PR.',
      'Decide what the findings and the instruction settle for yourself; if something only I can decide comes up, ask with the AskUserQuestion tool (it flags this pane) rather than guess. When you are done, POST http://localhost:43000/api/projects/{projectKey}/outcome/report with JSON {"session": "<your session id — the last sentence of this prompt gives it>", "summary": "<two or three sentences: what you produced and what it is missing>", "documents": ["DOC-n", ...], "projects": ["PROJ-n", ...]} — every document and project you made.',
    ].join(' '),
  },
  merge: {
    label: 'Merge sweep',
    hint: "The project-level sweep that lands every open local PR. Not a ticket — no per-ticket override.",
    group: 'Merge',
    level: 'project',
    command: 'Merge sweep',
    vars: MERGE_VARS,
    template: [
      "Merge these local jTicket PRs of {projectKey} into its integration branch {integrationBranch}, one at a time in the order given: {prs}.",
      'Merge only the PRs listed here: if you see another open PR, leave it and say so when you finish — it may be open on purpose.',
      'For each one: POST http://localhost:43000/api/prs/<key>/merge. If a call is refused or denied (by jTicket or by your own permission checks), do not run it again: leave that PR unmerged and say why.',
      "On the first 409 conflict, stop there and merge no later PR until that one has landed: rebase that PR's head branch onto {integrationBranch} in a scratch worktree of its own (git -C {repo} worktree add <scratch dir> <head branch>) — never in the main checkout at {repo}, which other sessions share — and resolve the conflicts hunk by hunk, preserving both sides' intent; never take a whole file with --ours or --theirs. Before you POST the merge again, run the tests that cover the files that conflicted (and typecheck or lint if the codebase has them) in that worktree, the way the codebase's docs say; then remove the scratch worktree, and only then go on to the next PR.",
      "Once a PR has landed its head branch is done with: if the merge answer names a headWorktree (the branch was still checked out somewhere), tear that worktree down the way the codebase's worktree guide says (GET {worktreeGuide}; with no guide, git worktree remove --force from {repo}) and delete the branch — uncommitted leftovers in a merged worktree are disposable. Never touch the worktree {integrationBranch} itself is checked out in, or any worktree whose branch has not merged.",
      'Everything stays local — do not push or touch GitHub.',
    ].join(' '),
  },
  // One line each, like every template: herdr submits the prompt as typed
  // input, so a newline would send it early.
  'worktree:kickoff': {
    label: 'Worktree kickoff',
    hint: "Asks the codebase how it creates, sets up, runs and tears down worktrees — its answer is the guide every worktree follows.",
    group: 'Worktrees',
    level: 'codebase',
    command: 'Worktree kickoff',
    vars: KICKOFF_VARS,
    template: [
      'Work out how this codebase ({repo}) should do git worktrees, and record the answer in jTicket as its worktree guide.',
      'If a guide exists already (GET {worktreeGuide}), start from it and update what changed.',
      'Read CLAUDE.md/AGENTS.md, the README, package manifests and lockfiles, env examples, docker/compose files, and any worktree scripts or conventions the repo already has — prefer those over inventing new ones.',
      'The guide is markdown for agents and must cover, for a new worktree of a branch: where it goes and the exact create command; setup (dependencies, env files and secrets to copy from the main checkout, codegen, databases); how two worktrees running at once avoid colliding (ports, containers, data); how to run and test it; how to keep it current with its base; and teardown.',
      "Agents mostly only run tests, lint and typecheck, so make the CHEAPEST form that can do that the default (a slim/test-only mode, a shared store, no app or browser stack), say when a full form is needed instead, and how a pooled worktree is reused for ticket after ticket (detached HEAD, switch branches, re-sync deps). Teardown must say the one command that removes a worktree of any kind, that uncommitted leftovers in a worktree whose branch has merged are disposable (--force), and how to find and remove worktrees left behind whose branch has merged into a given branch — jTicket's merge sweep runs that after every merge.",
      "The guide must also say how to verify a change here: the lint and typecheck commands, and how to run only the tests of the files a change touched (the filter syntax of each suite) — the light check — and what the codebase's full pre-PR gate is.",
      'Ask me whether jTicket may ever run a whole test suite here: by default its merge sweeps run the full gate on the merged tip. If I say never, record it with PATCH http://localhost:43000/api/repos?path={repo} and JSON {"verifyCeiling": "light"}, and every sweep, gate and hand-off here is held to the light check; if I say it may and GET http://localhost:43000/api/repos shows this codebase at "light", send {"verifyCeiling": "full"}.',
      "Ask me in this pane for anything the repo can't tell you (secrets, services, port ranges) — don't guess.",
      "A jTicket project can carry variables — its own name=value settings, named at the end of every hand-off as 'Project variables: …' and readable as vars on GET http://localhost:43000/api/projects/<key>. If this codebase has a choice a project should make once (which of several long-lived environments or checkouts its integration branch lives in, say), give the guide a 'Project variables' section: each variable's name, the values it takes, what each value means for where the integration branch is checked out and where ticket worktrees are cut, the exact commands, and what a project that sets none gets.",
      'Then prove it: create a throwaway worktree the guide\'s way, set it up, run the tests (or the smallest meaningful check), and tear it down.',
      'Record it: PUT {worktreeGuide} with JSON {"body": "<the guide>", "root": "<absolute directory worktrees go under, or empty if no convention>", "sources": ["<repo-relative files the guide rests on — lockfiles, CLAUDE.md, compose files…>"], "verified": <true only if the proof passed>, "author": "claude"}.',
      "Don't commit or change tracked files unless I agree.",
    ].join(' '),
  },
  'worktree:connect': {
    label: 'Connect integration worktree',
    hint: "The integration branch's Connect button — checks the branch out in a worktree the codebase's way and records the link.",
    group: 'Worktrees',
    level: 'project',
    command: 'Connect worktree',
    vars: CONNECT_VARS,
    template: [
      "Connect {projectKey} ({projectTitle})'s integration branch {integrationBranch} to this codebase's worktree setup.",
      "Read the guide first — GET {worktreeGuide} — and follow it; if there isn't one, stop and ask me.",
      'In {repo}: see where {integrationBranch} is checked out now (git worktree list).',
      '{connectVars}',
      'Create any worktree exactly as the guide says (not the main checkout, not a detached HEAD).',
      'Whenever you stop for me — a case above, or one the guide says to stop on (an environment another branch holds, say) — ask with the AskUserQuestion tool, if you have it, so that I get a notification: say what blocks you and offer the choices, your recommendation first. Do not end your turn on a plain-text question.',
      'Set it up per the guide and check it runs.',
      'Leave it clean — no untracked files outside .gitignore — because jTicket squash-merges local PRs into this branch and resets this checkout to each merge, refusing when it is dirty.',
      "Don't leave servers running unless I ask.",
      'Then record the link: POST http://localhost:43000/api/projects/{projectKey}/worktree with JSON {"path": "<absolute worktree path>", "notes": "<markdown: what you set up, and how to run and test it there>", "author": "claude"}.',
      'Do not push or touch GitHub.',
    ].join(' '),
  },
  'fleet:setup': {
    label: 'Fleet setup',
    hint: "Asks the codebase how jTicket can show and drive its local dev environments — its answer is the two commands behind the Fleet page.",
    group: 'Worktrees',
    level: 'codebase',
    command: 'Fleet setup',
    vars: FLEET_SETUP_VARS,
    template: [
      "Work out how jTicket can show and drive this codebase's ({repo}) local dev environments, and record the answer as its fleet record — the two commands behind jTicket's Fleet page.",
      'Read the contract first: GET http://localhost:43000/api/fleet/contract. It says what the `state` and `run` commands must do and the JSON `state` prints.',
      "Then read the codebase's worktree guide (GET {worktreeGuide}) — it already says what the environments are, how they nest, and which commands create, run and tear them down. If there is no guide, stop and tell me to run the worktree kickoff first.",
      'If a record exists already (GET {fleetRecord}), start from it and update what changed.',
      'Find what the repo already has — a CLI, scripts, a dashboard of its own, compose files — and wrap that rather than inventing new behaviour: an action jTicket runs must do exactly what the same command does from a terminal.',
      "`state` must list every environment, the places that are free as well as the ones in use, and the worktrees made inside each as its children — each with the branch it is on, its status, its services, its log sources, and only the actions that are valid right now. Mark what destroys something `danger` and give it a `confirm` question. `run` maps {env}, {action} and {params} onto the repo's own commands, never prompts, and validates its parameters again.",
      'Most codebases need a small adapter script for this. Ask me in this pane before you add or change a tracked file, say which branch it should be committed on, and never leave a checkout dirty that a jTicket project merges into — check `git worktree list` and ask me where the file should live if the main checkout holds a project branch.',
      "If the codebase keeps its verification runs apart with locks (flock or lock files in its test scripts — one whole suite at a time on the machine, say), also give it a `locks` command as the contract's Locks section describes: read-only, fast enough to run every few seconds (plain `node`, no TypeScript loader), never taking a lock itself.",
      'Then prove it: run the state command yourself and time it (it is polled every few seconds, so it must be quick and take no git lock), and read one log source back. Never run an action that changes an environment as proof unless I say which one.',
      'Record it: PUT {fleetRecord} with JSON {"state": [<argv>], "run": [<argv template with {env}, {action}, {params}>], "locks": [<argv, only if there are locks>], "notes": "<markdown: what the environments are, in a few lines>", "sources": ["<repo-relative files the commands rest on>"], "verified": <true only if the proof passed>, "author": "claude"}. The PUT runs `state` (and `locks`) itself and answers 400 with the first contract problem — fix it and PUT again.',
      'Finish by checking GET http://localhost:43000/api/fleet?repo={repo} reads `"source": "contract"` with an empty `error`, and tell me to open https://jticket.local/fleet.',
    ].join(' '),
  },
  'runplan:build': {
    label: 'Build the run plan',
    hint: "The Run setup tab's Build button — one Fable 5.2 session reads the project and writes its run plan, proposing a split into stacked builds first when the project holds more than one capability. A codebase or project override is where to say \"never Haiku here\", \"two orchestrators at most\" or \"never propose a split\".",
    group: 'Run setup',
    level: 'project',
    command: 'Build run plan',
    vars: BUILD_PLAN_VARS,
    template: [
      "/jrunplan {projectKey} — build {projectKey} ({projectTitle})'s run plan.",
      'Read the project, its docs and every open ticket (GET http://localhost:43000/api/projects/{projectKey}, /api/docs?projectId={projectKey}, /api/tickets?projectId={projectKey}), then the code in {repo} (integration branch {integrationBranch}; worktree guide {worktreeGuide}) to judge what each ticket touches and how heavy it is.',
      'Group related small tickets under orchestrators and give heavy ones their own agent; pick the model and effort per agent to match the work; put merges where later tickets build on earlier ones; place reviews sparingly — a few implement steps and a good number of landed tickets between them, scaled to the project, between slices only: the engine ends a finished build with its own whole-branch review, so never one as the last step — and a gate only where a human must look.',
      "Record a prediction for every ticket you place (weight, minutes, risk, why — its step's predictions): the run is scored against it.",
      "First ask whether the project is one capability: a build is one capability that could ship and stay shipped if nothing after it were built — never a line count. Read the codebase's decision register (GET http://localhost:43000/api/projects/{projectKey}/register) for what I have already decided about cuts and risk here. Only when its open work holds more than one capability — a second one that depends on the first, an improvement the essential part is whole without, a change to existing data production must verify before more goes on, a step in a change I class as high risk — propose splitting it into stacked builds with the AskUserQuestion tool, saying which of those reasons each cut has, and wait for my answer — apply the split (POST http://localhost:43000/api/projects/{projectKey}/run-plan/split) only if I accept it, then plan what stays in this project. Never propose a split for size, for a feature flag, or because a cut would be safe to ship.",
      'Save with PUT http://localhost:43000/api/projects/{projectKey}/run-plan until it reports no problems, then POST http://localhost:43000/api/projects/{projectKey}/run-plan/built.',
      "Ask nothing else — nobody is watching this pane; the split question is the one thing that flags it for me.",
    ].join(' '),
  },
  // A plan project's Ticket plan button: one session turns the resolved plan
  // into draft build tickets and a proposed graph shape. It proposes only —
  // the human edits the drafts and approves; nothing is created or started.
  'ticketplan:build': {
    label: 'Draft the ticket plan',
    hint: "A plan project's Ticket plan button — one session writes the spec, drafts the build tickets and proposes the builds they go into, one capability each. It asks you one thing: which of the plan's changes you class as high risk. A codebase or project override is where to say \"payments work is always its own build\".",
    group: 'Plan',
    level: 'project',
    command: '/jplan-to-jtickets',
    vars: TICKET_PLAN_VARS,
    template: [
      "/jplan-to-jtickets {projectKey} — turn the plan {projectKey} ({projectTitle}) into a ticket plan.",
      'Read the map, every resolved ticket, the plan\'s decision docs (GET http://localhost:43000/api/projects/{projectKey}/ticket-plan → decisions) and its other docs (GET http://localhost:43000/api/projects/{projectKey}, /api/docs?projectId={projectKey}), then the code in {repo}.',
      'Write the spec as a doc on {projectKey} citing each decision doc it builds on, draft the build tickets on {projectKey}, each naming the decision docs it implements, with plannedFor set to the proposed build it belongs to, and propose the graph\'s shape: one build per capability — a capability that could ship and stay shipped if nothing after it were built — never cut by line count, by feature flag, or because a cut would be safe to ship; each cut between two builds named with its reason (depends, improvement, verify, risk) — no Review or Plan review nodes: a build reviews its own work in its run.',
      'Read the codebase\'s decision register first (GET http://localhost:43000/api/projects/{projectKey}/register): what I have already decided about cuts and risk here.',
      'Propose only — create no build projects and start nothing.',
      'Draft no work resting on a Figure-out still open — leave it out.',
      'Check GET http://localhost:43000/api/projects/{projectKey}/ticket-plan until its warnings are the ones you mean, then POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/built with a summary that names every Figure-out still open as work left out.',
      "Ask me one thing, with the AskUserQuestion tool (it flags this pane): which of the plan's changes I class as high risk — say what the register already settles and what you would propose for the rest, and never assume the answer. Record what I decide in the register (POST http://localhost:43000/api/projects/{projectKey}/register). Ask nothing else.",
    ].join(' '),
  },
  // A plan's last step, after Approve: jTicket has cut the builds' branches;
  // one session writes an ADR per decision doc (jTicket commits them onto
  // every build that starts now), amends the build tickets the plan was copied up
  // from (app/utils/planningWork.ts) and, last, asks the human for each
  // starting build's slot, which jTicket sets and connects (app/utils/planReady.ts).
  'ticketplan:ready': {
    label: "Ready the plan's builds",
    hint: "After Approve — one session writes an ADR per decision doc onto each build that starts now, amends each build ticket still open that the plan was copied up from with the decision that covers it, then asks you for a slot for each build that can start now and connects its worktree. A codebase or project override is where to say where ADRs go or how they are numbered.",
    group: 'Plan',
    level: 'project',
    command: 'Ready builds',
    vars: PLAN_READY_VARS,
    template: [
      "Ready the builds the plan {projectKey} ({projectTitle}) approved, so each can start the moment the plan is done.",
      'jTicket has cut their integration branches already: GET http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready shows each build — its branch, what it stacks on, what failed and why — the plan\'s decision docs and the builds the ADRs go on (adrBuilds).',
      "1. ADRs. Read each decision doc (GET http://localhost:43000/api/documents/DOC-n) and how the codebase in {repo} keeps ADRs (an existing docs/adr or docs/decisions folder, its numbering and template; none → docs/adr/NNNN-<slug>.md). Write one ADR per decision doc — context, decision, the options rejected, consequences — each linking back to its doc's url. Write nothing in the repo yourself: POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready/adrs {files: [{doc, path, content}]} and jTicket commits the same ADRs onto every build that starts now (adrBuilds) and pushes each; fix what a 400 or 409 names and send again — a retry commits nothing new onto a branch that carries them, and a decision whose ADR an earlier round committed keeps that ADR (its path and content, named in the answer's reused) whatever you send for it, so never renumber or re-path an ADR to get past a 409: another path is only for a path that holds something else. The answer's builds say how each went; name any that failed, with why, in the report. With no decision docs, or no build to carry them (adrBuilds is empty), skip this step and say why in the report.",
      "2. The build tickets this plan was copied up from: `sources` in the same answer — each build ticket still open that one of the plan's tickets was copied from, with that copy and the copy's decision doc (doc null: read the copy's resolution instead). For each, read the decision that covers it and POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready/amend {ticket: <its key>, comment, description?, acceptanceCriteria?}: the comment says in a few lines what was decided for this ticket (jTicket adds the link to the decision doc); send description and acceptanceCriteria, each rewritten whole, only where the decision changes the work. Leave its status, labels and blockers alone. With no sources, skip this step.",
      "3. Slots, last. With no build that starts now, skip this step. Read the codebase's worktree guide ({worktreeGuide}) for the project variable that names a build's environment and the values it takes. With no guide, or one that names no such variable, set none: POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready/slot {project: <build key>, value: \"\", why} for each build that starts now, why saying what is missing.",
      "Otherwise GET http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready?slotVar=<name>&slots=<the values it takes, comma-separated>: each build with startsNow carries its slots, the proposed one first — when slots.why says there are none (no fleet record), set none as above with that why and ask nothing. As the very last thing, ask me with the AskUserQuestion tool, one question per such build: the proposed slot (with its why), the other free or idle ones, then \"No slot yet\", then the held ones with who holds them — with nothing free or idle, \"No slot yet\" first.",
      "For each answer POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready/slot {project, slotVar, value} (value \"\" = no slot yet, with why) — jTicket sets the variable and connects the worktree through the cut-and-connect path.",
      "4. POST http://localhost:43000/api/projects/{projectKey}/ticket-plan/ready/report {summary} — what was readied and which build tickets were amended, and every build left without a branch, a slot or a connect, with why.",
      'Ask nothing but the slot questions, and start no build, run or ticket.',
    ].join(' '),
  },
  // The project page's Mark done button: one session on the global /retro
  // skill looks back over the project's sessions and reports what in the
  // agents' environment should change. It reads jTicket's harness capture
  // first (digests are cheap; transcripts are not) and changes nothing.
  retro: {
    label: 'Project retro',
    hint: "The Mark done button — one session on the global /retro skill reads the project's sessions and reports what to change in the agents' environment. A codebase or project override is where to say what to look hardest at.",
    group: 'Retro',
    level: 'project',
    command: '/retro',
    vars: RETRO_VARS,
    template: [
      '/retro the sessions jTicket ran for project {projectKey} ({projectTitle}) in {repo}, which has just been marked done — every session of the project, not this one.',
      "GET http://localhost:43000/api/harness/sessions?project={projectKey}&full=1 lists them, each with its role, ticket, model, metrics, friction (failed tool calls with their error text, refused API calls, human turns, watchdog nudges, reads before the first edit, most-read files, repeated commands, compactions) and its transcript's path; GET http://localhost:43000/api/harness/journal?project={projectKey} is what its auto-mode runs did (nudges, forced closes, pauses), and GET http://localhost:43000/api/projects/{projectKey} is the project with its tickets.",
      'Start from those digests and open a transcript only where one shows friction worth explaining; skip sessions whose role is retro. A session with no digest yet still has its transcript under ~/.claude/projects/.',
      "Then GET http://localhost:43000/api/retros?project={projectKey} — the codebase's open retro findings (RF-n), each with its fingerprint and how many projects' retros reported it. Before you report a finding, check it against the code as it stands in {repo} now: drop any whose fix has already landed (the pointer, check, rule or file it asks for is there), and name what you dropped in the summary. A finding that is one of those open ones again goes in with that finding's key as `matches` and its fingerprint, so jTicket counts this project as another sighting instead of filing a duplicate.",
      "Nobody is watching this pane, so don't present the candidates to me and don't ask questions: report them to jTicket instead — POST http://localhost:43000/api/projects/{projectKey}/retro/findings with JSON {\"summary\": \"<two or three sentences: how the project's sessions went and the one change that would help most>\", \"findings\": [{\"category\": \"navigation|checks|standards|agents-md|tool-economy|no-ops|information-access|other\", \"severity\": \"high|medium|low\", \"title\": \"<one line: what to change>\", \"detail\": \"<what happened and what it cost>\", \"evidence\": \"<session ids, ticket keys, files, quoted errors>\", \"suggestion\": \"<the concrete change, and the file it goes in>\", \"fingerprint\": \"<the file and the rule it names, specific enough that two different changes to one file differ, e.g. apps/web/server/routes.ts:fix-tickets-pile-up>\", \"matches\": \"<RF-n when it is an open finding seen again; else leave it out>\"}]}, most severe first.",
      'Report only what the sessions show; with no sessions on record, or nothing worth changing, post an empty findings list and say so in the summary.',
      'Change no files and open no PR — the findings are for me to act on.',
    ].join(' '),
  },
  // A codebase's monitors (app/utils/monitors.ts). jTicket knows no tool by
  // name: these three hand-offs are how a codebase's own tooling — or its own
  // code — becomes a check that can be run again. The detail (what a recipe
  // holds, the report's shape, fingerprints) is the two skills'; the prompts
  // carry only what the session can't find: which monitor, where it lives on
  // the API, and whether anyone is in the pane.
  'monitor:discover': {
    label: 'Discover monitors',
    hint: "The Monitors page's Discover button — one Fable 5.2 session explores what the codebase runs on and reports to, proposes the monitors worth having, and sets up the ones you pick in its pane.",
    group: 'Monitors',
    level: 'codebase',
    command: '/jmonitor-setup',
    vars: MONITOR_DISCOVER_VARS,
    template: [
      '/jmonitor-setup discover — propose the monitors this codebase ({repo}) should have, then set up the ones I pick.',
      'The monitors it has already: GET {monitorsUrl}.',
      'I answer in this pane: propose first, and set up only what I pick.',
      'Every check a monitor makes only reads — the service, or the code.',
    ].join(' '),
  },
  'monitor:setup': {
    label: 'Set up a monitor',
    hint: "A monitor's Set up button — one Fable 5.2 session works out how this codebase reaches what the monitor should watch, proves the check once and writes its recipe. A codebase override is where to say which account, environment or CLI its monitors use.",
    group: 'Monitors',
    level: 'codebase',
    command: '/jmonitor-setup',
    vars: MONITOR_SETUP_VARS,
    template: [
      '/jmonitor-setup {monitorKey} — write the recipe for the monitor {monitorKey} ({monitorName}) of this codebase ({repo}).',
      'What it should watch: {monitorPurpose}',
      'Its record: GET {monitorUrl} — a draft, or a recipe to bring up to date. PUT the recipe there once the check has run once for real.',
      "I answer in this pane: ask me for what the repo can't tell you.",
      'The check only reads — the service, or the code.',
    ].join(' '),
  },
  'monitor:run': {
    label: 'Run a monitor',
    hint: "A monitor's Run button — one Opus 5.5 session follows the recipe, read-only, and reports what it found into the run's own project. A codebase override is where to say what every run here should also note.",
    group: 'Monitors',
    level: 'codebase',
    command: '/jmonitor-run',
    vars: MONITOR_RUN_VARS,
    template: [
      "/jmonitor-run {monitorKey} {projectKey} — run the monitor {monitorKey} ({monitorName}) of this codebase ({repo}); project {projectKey} is this run's record.",
      'Its recipe, and what the previous run found: GET {monitorUrl}.',
      'Follow the recipe, reading only: the service and the repo stay exactly as you found them.',
      'Report to POST http://localhost:43000/api/projects/{projectKey}/monitor-run/report — the run is finished when that answers 200, whether it found something, nothing, or could not run.',
      'Nobody is watching this pane: decide for yourself and report, rather than ask.',
    ].join(' '),
  },
  // A deploy that went out (app/utils/deploys.ts). jTicket knows no codebase's
  // production by name: these two hand-offs carry which deploy and where its
  // record is; how production is reached is the codebase's own docs' to say —
  // a codebase override is where to name the CLI, the account or the runbook.
  'deploy:inspect': {
    label: 'Inspect a deploy',
    hint: "Marking a deploy as gone out — one Opus 5.5 session checks what production is running and works the post-deploy tickets due for it, reading only. A codebase override is where to say how production is reached here.",
    group: 'Deploys',
    level: 'codebase',
    command: '/jdeploy-inspect',
    vars: DEPLOY_VARS,
    template: [
      '/jdeploy-inspect {deployKey} — the deploy {deployKey} ({deployWindow}) of this codebase ({repo}) was marked as gone out: inspect it.',
      'Its record — the window, what its audit said, the post-deploy tickets due for it: GET {deployUrl}.',
      "Read only: production, its services and the repo stay exactly as you found them. How production is reached is this codebase's docs' to say (CLAUDE.md, its deploy docs, its monitors: GET http://localhost:43000/api/monitors?repo={repo}).",
      'Report to POST {deployUrl}/inspection/report — the inspection is finished when that answers 200, whether everything held, something failed, or it could not look.',
      'Nobody is watching this pane: decide for yourself and report, rather than ask.',
    ].join(' '),
  },
  'deploy:notes': {
    label: "Write a deploy's release notes",
    hint: "Marking a deploy as gone out — one Opus 5.5 session writes what went out: every feature, bug fix and other change in the window, as a doc on the codebase's Post-deploy project. A codebase override is where to say who the notes are for.",
    group: 'Deploys',
    level: 'codebase',
    command: '/jrelease-notes',
    vars: DEPLOY_VARS,
    template: [
      '/jrelease-notes {deployKey} — write the release notes of the deploy {deployKey} ({deployWindow}) of this codebase ({repo}): everything that went out, nothing left out.',
      'What the window changed, joined to the jTicket projects and tickets it came from: GET {deployUrl}/changes. The deploy itself: GET {deployUrl}.',
      'Publish them as ONE doc on project {projectKey}, tagged release-notes, then report it: POST {deployUrl}/release-notes/report.',
      'Change no files and open no PR. Nobody is watching this pane: decide for yourself and report, rather than ask.',
    ].join(' '),
  },
}

/** The editor's sections, in the order they render. */
export const PROMPT_GROUPS = ['Build', 'Review', 'Plan', 'Research', 'Todo', 'Deploys', 'Merge', 'Worktrees', 'Run setup', 'Retro', 'Monitors'] as const
export function promptKindsInGroup(group: string): PromptKind[] {
  return PROMPT_KINDS.filter((k) => PROMPT_KIND_META[k].group === group)
}

/** The kinds a single ticket can fire. */
export const TICKET_PROMPT_KINDS = PROMPT_KINDS.filter((k) => PROMPT_KIND_META[k].level === 'ticket')

/**
 * A variable as it reads in a template — '{key}'. A helper rather than an
 * inline literal because `{…}` inside a Vue mustache is a parse error, and the
 * editors show these tokens everywhere.
 */
export function promptVarToken(name: string): string {
  return `{${name}}`
}
/** Every variable a kind renders, ready to print: '{key} {title} …'. */
export function promptVarTokens(kind: PromptKind): string {
  return PROMPT_KIND_META[kind].vars.map(promptVarToken).join(' ')
}

export function isPromptKind(v: unknown): v is PromptKind {
  return typeof v === 'string' && (PROMPT_KINDS as readonly string[]).includes(v)
}

// ── Rendering ───────────────────────────────────────────────────────────────
// Plain {name} substitution against the vars a kind advertises. An unknown
// placeholder is left standing rather than blanked: a typo you can see in the
// dispatched prompt is a typo you can fix, and a silent gap is not.
export function renderPrompt(template: string, vars: Partial<PromptVars>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = (vars as Record<string, unknown>)[name]
    return typeof value === 'string' ? value : whole
  })
}

// ── A project's own variables ───────────────────────────────────────────────
// Free-form key → value facts set on the project (projectVars.ts). They reach
// an agent two ways: as {name} in any template that asks for one, and — since
// the built-in templates can't know a codebase's names — as one sentence at
// the end of every hand-off of that project. What a variable means is the
// codebase's worktree guide's to say; jTicket only carries it.

/** The variables fit to render: named, with a text value. */
function projectVarEntries(vars: ProjectVars | null | undefined): ProjectVars {
  const out: ProjectVars = {}
  for (const [key, value] of Object.entries(vars ?? {})) if (key && typeof value === 'string' && value) out[key] = value
  return out
}

/** `name=value`, quoted when the value would not read as one word. */
function varPair(key: string, value: string): string {
  return `${key}=${/^[\w.\-/:@+]+$/.test(value) ? value : JSON.stringify(value)}`
}

/**
 * The sentence every hand-off of a project with variables ends on; '' when it
 * has none. `repo` (the project's codebase) puts the guide's address in it —
 * a session told only "the worktree guide" guesses the URL, and guesses wrong.
 */
export function projectVarsNote(vars: ProjectVars | null | undefined, repo = ''): string {
  const pairs = Object.entries(projectVarEntries(vars)).map(([k, v]) => varPair(k, v))
  if (!pairs.length) return ''
  const guide = worktreeGuideUrl(repo)
  return `Project variables: ${pairs.join(', ')} — the codebase's worktree guide${guide ? ` (GET ${guide})` : ''} says what each means for where this project's branches and worktrees go; follow it.`
}

type VarsProject = { vars?: ProjectVars | null; repo?: string; repoPath?: string }

/** `text` with the project's variables note after it — unchanged for a project with none. */
function withVarsNote(text: string, project: VarsProject | null | undefined): string {
  const note = projectVarsNote(project?.vars, project?.repoPath || project?.repo || '')
  return note ? `${text} ${note}` : text
}

/** The monitor and deploy variables of a hand-off that has neither. */
const NO_MONITOR_VARS = { monitorKey: '', monitorName: '', monitorPurpose: '', monitorUrl: '', monitorsUrl: '', deployKey: '', deployUrl: '', deployWindow: '' } as const

/** A project's repo as the API should see it: the resolved path when the tracker derived one. */
function projectRepo(project: (Pick<Project, 'repo'> & { repoPath?: string }) | null | undefined): string {
  return project?.repoPath || project?.repo || ''
}

export function ticketPromptVars(
  ticket: Pick<Ticket, 'key' | 'title'> & { branch?: string },
  project: (Pick<Project, 'key' | 'title' | 'repo' | 'integrationBranch'> & { repoPath?: string; vars?: ProjectVars | null }) | null | undefined,
  branch = ticket.branch ?? '',
): PromptVars {
  return {
    // The project's own variables render as {name} too; the built-ins below
    // win a clash (a variable can't be given one of their names anyway).
    ...projectVarEntries(project?.vars),
    key: ticket.key,
    title: ticket.title,
    branch,
    onBranch: branch ? ` on the existing branch ${branch}` : '',
    projectKey: project?.key ?? '',
    projectTitle: project?.title ?? '',
    repo: project?.repo ?? '',
    integrationBranch: project?.integrationBranch ?? '',
    prs: '',
    worktreeGuide: worktreeGuideUrl(projectRepo(project)),
    fleetRecord: fleetRecordUrl(projectRepo(project)),
    keys: '',
    handoffs: '',
    ...NO_MONITOR_VARS,
    connectVars: '',
  }
}

// ── Which kind is this hand-off? ────────────────────────────────────────────
// The same branching the dispatch used to do inline: a project's mode picks
// the family.
// Standard mode is the only one the hand-off picker applies to — and there a
// Figure-out ticket (a HITL decision, or titled "Figure out: …") skips it: a
// decision is settled by an interview, not a PR. So does a PR review project's.
// A PR review project's tickets are fixed locally whatever the picker says
// (`review:fix`): its branch is a mirror of someone's PR head, never pushed.
// A research project's tickets are researched (`research`, /jresearch): read-only,
// no branch and no PR, so no PR target and no decision grilling either.
// A plan review project has no kind of its own: its tickets are records and
// are never handed off (isRecordOnly in reviewFindings.ts), so what this
// answers for one is never fired.

type GrillingTicket = Pick<Ticket, 'labels'> & { type?: Ticket['type']; title?: string }

const FIGURE_OUT = /^\s*figure[\s-]*out\s*:/i

/** Titled "Figure out: …" — decisions still to be made, whatever its type or agency. */
export function isFigureOut(ticket: { title?: string }): boolean {
  return FIGURE_OUT.test(ticket.title ?? '')
}

/**
 * A Figure-out ticket — decisions the human has to make: a HITL `decision`
 * ticket, or one titled "Figure out: …" whatever its type or agency. Its
 * hand-off is a grilling, and it gets no branch, worktree or PR.
 */
export function isDecisionGrilling(ticket: GrillingTicket): boolean {
  return isFigureOut(ticket) || (ticket.type === 'decision' && ticket.labels.includes('hitl'))
}

/**
 * The human's to work, never the auto loop's: a HITL ticket, or a Figure-out
 * ticket even when it is tagged AFK — a build waits on it, with its Launch
 * button, as it does on any HITL ticket, and never hands it to /jimplement.
 */
export function isHumanWork(ticket: { labels?: readonly string[]; title?: string }): boolean {
  return (ticket.labels ?? []).includes('hitl') || isFigureOut(ticket)
}

/**
 * Whether a ticket of a project in `mode` is the human's to work — the one
 * rule the engine, the dispatch routes and the pages share. Only a HITL tag
 * makes a research project's ticket the human's: a "Figure out: …" title is a
 * question to research there, and its run dispatches it. Everywhere else it is
 * `isHumanWork`. Leaves paused tickets out — `heldFromAgents` adds them.
 */
export function waitsOnHuman(mode: ProjectMode | null | undefined, ticket: { labels?: readonly string[]; title?: string }): boolean {
  if (mode === 'research') return (ticket.labels ?? []).includes('hitl')
  // A reproduction (labelled `reproduce`, app/utils/deploys.ts) is never a run's either: it proves a
  // bug and opens no PR, so it is launched by hand — from its card, or the run's own Launch button.
  return isHumanWork(ticket) || isReproduction(ticket)
}

/**
 * What a run never hands an agent and waits on instead: the human's work
 * (`waitsOnHuman`), or a ticket paused by hand until the label comes off.
 */
export function heldFromAgents(mode: ProjectMode | null | undefined, ticket: { labels?: readonly string[]; title?: string }): boolean {
  return waitsOnHuman(mode, ticket) || (ticket.labels ?? []).includes('paused')
}

export function promptKindFor(
  mode: ProjectMode,
  ticket: GrillingTicket,
  target: 'local' | 'master' | 'integration',
): PromptKind {
  if (mode === 'plan') return 'plan'
  if (mode === 'todo') return 'todo'
  if (mode === 'predeploy') return 'predeploy'
  // A research ticket is researched, never built — whatever its type or agency.
  if (mode === 'research') return 'research'
  // A ticket labelled `reproduce` is proved, not fixed — in the standing Pre-deploy project or any build.
  if (isReproduction(ticket)) return 'predeploy'
  if (isDecisionGrilling(ticket)) return 'standard:decision'
  if (mode === 'prreview') return 'review:fix'
  return `standard:${target}` as PromptKind
}

// ── The layers ──────────────────────────────────────────────────────────────
export type PromptLayer = 'project' | 'codebase' | 'default' | 'built-in'
/** The codebase layer's input — a codebase settings row, or anything carrying its overrides. */
/**
 * A codebase's settings a hand-off reads: its prompt overrides, the most any
 * check there may run (`verifyCeiling`), and its known flakes — the unsolved
 * test issues Gate health lists (server/utils/gateIssues.ts knownFlakesFor),
 * which every hand-off that ends in the checks names (gateHealthNote).
 */
export type CodebasePrompts = { prompts?: PromptOverrides; verifyCeiling?: VerifyCeiling; knownFlakes?: readonly KnownFlake[] } | null | undefined

/** Layers 2–5: the template this kind resolves to for this project and codebase. */
export function promptTemplateFor(
  kind: PromptKind,
  project: Pick<Project, 'prompts'> | null | undefined,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): { template: string; layer: PromptLayer } {
  const own = project?.prompts?.[kind]
  if (own) return { template: own, layer: 'project' }
  const shared = codebase?.prompts?.[kind]
  if (shared) return { template: shared, layer: 'codebase' }
  const fallback = defaults[kind]
  if (fallback) return { template: fallback, layer: 'default' }
  return { template: PROMPT_KIND_META[kind].template, layer: 'built-in' }
}

export interface ResolvedPrompt {
  kind: PromptKind
  /** The text that actually gets fired. */
  text: string
  /** Which layer supplied the template (before any ticket text). */
  layer: PromptLayer
  /** What the ticket's own text did to it. */
  ticketMode: TicketPromptMode
  /** True when anything but the built-in template alone produced this. */
  custom: boolean
}

// ── The implement brief ─────────────────────────────────────────────────────
// What every /jimplement hand-off carries after its template, whichever layer
// supplied it: the ticket's acceptance criteria verbatim (a session that never
// read them closed a fix with two unmet — PROJ-75), the step that maps the
// codebase's skills before the first edit (PROJ-63: eight of nine sessions
// loaded none), the proof each criterion needs in the resolution (PROJ-64:
// specs passed with the code they test removed), and the short recipe sessions
// used to dig out of memory files — the sandbox, the local PR call, and what
// to do when the hand-off arrives as pasted text (PROJ-78). One line: herdr
// submits the prompt as typed input.

/** The hand-off kinds whose /jimplement sessions open a local PR in jTicket. */
const LOCAL_PR_KINDS: ReadonlySet<PromptKind> = new Set<PromptKind>(['standard:local', 'review:fix'])

/** Text on one line: herdr types the prompt, so a newline would submit it early. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The ticket's acceptance criteria, numbered and verbatim — or the word that it has none. */
export function criteriaSentence(key: string, criteria: readonly string[] | null | undefined): string {
  const listed = (criteria ?? []).map(oneLine).filter(Boolean)
  if (!listed.length) return `${key} lists no acceptance criteria: hold it to its description, and say in the resolution what you held it to.`
  return `${key}'s acceptance criteria, verbatim: ${listed.map((c, i) => `(${i + 1}) ${c}`).join(' ')}`
}

/**
 * The brief a /jimplement hand-off ends with (before the project's variables
 * note). `kind` decides the PR recipe: only a local-PR hand-off gets the
 * POST /api/prs shape — the master and integration hand-offs open GitHub PRs.
 */
export function implementBrief(
  ticket: { key: string; acceptanceCriteria?: readonly string[] | null },
  kind: PromptKind,
  vars: Pick<PromptVars, 'repo' | 'worktreeGuide'>,
  ceiling: VerifyCeiling = 'full',
): string {
  const { key } = ticket
  const where = vars.repo ? `${vars.repo}'s` : "the codebase's"
  const parts = [
    criteriaSentence(key, ticket.acceptanceCriteria),
    `Skills: before your first edit, read ${where} CLAUDE.md (or AGENTS.md) and the one nearest each path you will touch, and load every skill they name for those layers.`,
    `Proof: the resolution lists each criterion with the spec or check that proves it — for a test, you removed the line it serves and saw the case fail; a criterion with no proof goes under "Left" and becomes a follow-up ticket.`,
  ]
  if (ceiling === 'light') {
    parts.push(
      `Checks: this codebase never runs a whole test suite (backend, frontend, package or e2e). Wherever /jimplement, the codebase's docs or ${key}'s criteria say the full gate or a full run, run lint, typecheck and the tests of the files you touched, filtered to them${vars.worktreeGuide ? ` — the worktree guide (GET ${vars.worktreeGuide}) says how` : ''}.`,
    )
  }
  if (LOCAL_PR_KINDS.has(kind)) {
    parts.push(
      `The local PR: jt post /api/prs '{"ticket": "${key}", "description": "<the squash commit body>"}' (POST http://localhost:43000/api/prs); its answer carries the PR key, and ${key} is marked done only after that.`,
    )
  }
  parts.push(
    `To see the change running, never start, stop or restart the live app: run it from the worktree as the worktree guide${vars.worktreeGuide ? ` (GET ${vars.worktreeGuide})` : ''} says, or its CLAUDE.md where the guide is silent.`,
    `If this hand-off reached you as pasted text rather than a running /jimplement command, do it directly: read ~/.claude/skills/jimplement/SKILL.md and follow it — do not call the Skill tool for jimplement.`,
  )
  return parts.join(' ')
}

// ── Gate health ─────────────────────────────────────────────────────────────
// Every session that runs a codebase's checks for a ticket is told the same
// retry rule, in one sentence written once (gateRetryRule), and the codebase's
// known flakes — after the template and the brief, before the variables note,
// so a project's or codebase's own override still gets it, and a hand-off
// whose slash command must be typed first still starts with it.

/** The hand-off kinds that end in the codebase's checks: the /jimplement ones. */
const CHECKED_KINDS: ReadonlySet<PromptKind> = new Set<PromptKind>(['standard:local', 'standard:master', 'standard:integration', 'review:fix'])

/** Where sessions report to Gate health. */
export const GATE_HEALTH_API = 'http://localhost:43000/api/gate-health'

/** The retry rule and the codebase's known flakes, for a hand-off of `kind` — '' for a kind that runs no checks. */
export function gateHealthNote(kind: PromptKind, codebase: CodebasePrompts, repo: string): string {
  if (!CHECKED_KINDS.has(kind)) return ''
  const flakes = knownFlakesText(codebase?.knownFlakes ?? [], gateHealthUrl(repo))
  return flakes ? `${gateRetryRule(GATE_HEALTH_API)} ${flakes}` : gateRetryRule(GATE_HEALTH_API)
}

/** Every layer, for one ticket's hand-off. */
export function resolveTicketPrompt(input: {
  ticket: Pick<Ticket, 'key' | 'title' | 'labels'> & {
    type?: Ticket['type']
    branch?: string
    prompt?: string
    promptMode?: TicketPromptMode
    acceptanceCriteria?: readonly string[] | null
  }
  project: ProjectForPrompt | null | undefined
  mode: ProjectMode
  target: 'local' | 'master' | 'integration'
  defaults: PromptOverrides
  /** The project's codebase settings — the layer between project and global. */
  codebase?: CodebasePrompts
  /** The branch as of this hand-off — the dispatch cuts it just before asking. */
  branch?: string
}): ResolvedPrompt {
  const { ticket, project, mode, target, defaults } = input
  const kind = promptKindFor(mode, ticket, target)
  const { template, layer } = promptTemplateFor(kind, project, defaults, input.codebase)
  const vars = ticketPromptVars(ticket, project, input.branch ?? ticket.branch ?? '')

  const own = (ticket.prompt ?? '').trim()
  const ticketMode: TicketPromptMode = own ? (ticket.promptMode ?? '') : ''

  const base = renderPrompt(template, vars)
  const extra = ticketMode ? renderPrompt(own, vars) : ''
  const body = ticketMode === 'replace' ? extra : ticketMode === 'append' ? `${base}\n\n${extra}` : base
  // Whichever layer wrote it, a hand-off that runs /jimplement carries the brief.
  const briefed = body.trimStart().startsWith('/jimplement') ? `${body} ${implementBrief(ticket, kind, vars, input.codebase?.verifyCeiling)}` : body
  // Every hand-off that ends in the codebase's checks carries the retry rule —
  // whichever layer wrote it, but for a ticket's own replacing text that runs
  // no /jimplement: that is exactly what the human chose to fire.
  const replaced = ticketMode === 'replace' && !body.trimStart().startsWith('/jimplement')
  const gate = replaced ? '' : gateHealthNote(kind, input.codebase, projectRepo(project))
  const text = withVarsNote(gate ? `${briefed} ${gate}` : briefed, project)

  return { kind, text, layer, ticketMode, custom: layer !== 'built-in' || ticketMode !== '' }
}

type ProjectForPrompt = Pick<Project, 'key' | 'title' | 'repo' | 'integrationBranch' | 'prompts'> & { repoPath?: string; vars?: ProjectVars | null }

/** The vars of a hand-off with no ticket — a project's, or (project null) a bare codebase's. */
function projectLevelVars(project: ProjectForPrompt | null, repo: string, prs = ''): PromptVars {
  return {
    ...projectVarEntries(project?.vars),
    key: '',
    title: '',
    branch: '',
    onBranch: '',
    projectKey: project?.key ?? '',
    projectTitle: project?.title ?? '',
    repo,
    integrationBranch: project?.integrationBranch ?? '',
    prs,
    worktreeGuide: worktreeGuideUrl(project ? projectRepo(project) : repo),
    fleetRecord: fleetRecordUrl(project ? projectRepo(project) : repo),
    keys: '',
    handoffs: '',
    ...NO_MONITOR_VARS,
    connectVars: '',
  }
}

/** The project-level sweep, resolved through layers 2–5 (it has no ticket). */
export function resolveMergePrompt(
  project: ProjectForPrompt,
  prKeys: string[],
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('merge', project, defaults, codebase)
  return withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo, prKeys.join(', '))), project)
}

/** The Run setup tab's Build button — layers 2–5, like the sweep (a project-level hand-off with no ticket). */
export function resolveBuildPlanPrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('runplan:build', project, defaults, codebase)
  return withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo)), project)
}

/** A plan project's Ticket plan button — layers 2–5, like the run plan's Build (a project-level hand-off with no ticket). */
export function resolveTicketPlanPrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('ticketplan:build', project, defaults, codebase)
  return withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo)), project)
}

/** A plan's readying session after Approve (`ticketplan:ready`) — layers 2–5, a project-level hand-off with no ticket. */
export function resolvePlanReadyPrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('ticketplan:ready', project, defaults, codebase)
  return withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo)), project)
}

/** The Mark done button's retro — layers 2–5, like the run plan's Build (a project-level hand-off with no ticket). */
export function resolveRetroPrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('retro', project, defaults, codebase)
  return withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo)), project)
}

/**
 * A research project's Produce outcome — layers 2–5, like the retro (a
 * project-level hand-off with no ticket). One sentence at the end tells the session its id and to send it in its report — appended
 * after every layer, so an override can't drop it: the server takes a report
 * as the session's out only by that id (researchOutcome.ts).
 */
export function resolveResearchOutcomePrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase: CodebasePrompts | undefined,
  sessionId: string,
  sources: readonly CopySource[] = [],
): string {
  const { template } = promptTemplateFor('research:outcome', project, defaults, codebase)
  const amend = outcomeSourcesNote(project.key, sources)
  return `${withVarsNote(renderPrompt(template, projectLevelVars(project, project.repo)), project)}${amend ? ` ${amend}` : ''} ${outcomeSessionNote(sessionId)}`
}

/**
 * The outcome prompt's amend step, after every layer so no override drops it:
 * the build tickets the research's questions were copied up from, still open
 * (researchCopySources), each with its copy's findings document, and the one
 * endpoint that amends them. '' when there are none.
 */
export function outcomeSourcesNote(projectKey: string, sources: readonly CopySource[]): string {
  if (!sources.length) return ''
  const list = sources
    .map((s) => `${s.ticketKey} on ${s.buildKey}, copied up as ${s.copy.ticketKey} — ${s.doc ? `findings ${s.doc.docKey}` : `no findings document: read ${s.copy.ticketKey}'s resolution`}`)
    .join('; ')
  return [
    `Before you report, amend the build tickets this research was copied up from, still open: ${list}.`,
    `For each, read the findings that cover it and POST http://localhost:43000/api/projects/${projectKey}/outcome/amend {ticket: <its key>, comment, description?, acceptanceCriteria?}: the comment says in a few lines what the research found for this ticket (jTicket adds the link to the findings document); send description and acceptanceCriteria, each rewritten whole, only where the findings change the work.`,
    'Leave its status, labels and blockers alone.',
  ].join(' ')
}

/** The outcome prompt's last sentence: the session's id, to send back in its report. */
export function outcomeSessionNote(sessionId: string): string {
  return `Your session id is ${sessionId}: put "session": "${sessionId}" in the outcome report's JSON — without it jTicket keeps the report but cannot tell it is this session's.`
}

/** One ticket's share of a batch: its key and the prompt it would fire on its own. */
export interface BatchHandoff {
  key: string
  text: string
}

/**
 * The hand-offs as the batch template reads them: numbered, keyed, on one line
 * (herdr submits a newline early). Each text is already resolved through every
 * layer by the caller — the batch never re-renders a ticket's prompt.
 */
export function batchHandoffsText(handoffs: BatchHandoff[]): string {
  const n = handoffs.length
  return handoffs
    .map((h, i) => `[${i + 1}/${n}] ${h.key}: ${h.text.replace(/\s*\n\s*/g, ' ').trim()}`)
    .join(' ')
}

/**
 * The board's One session hand-off — layers 2–5 for the wrapper (a project-
 * level kind), with each ticket's own fully-resolved prompt inlined.
 */
export function resolveBatchPrompt(
  project: ProjectForPrompt,
  handoffs: BatchHandoff[],
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('batch', project, defaults, codebase)
  const vars = projectLevelVars(project, project.repo)
  // Each hand-off arrives carrying the project's variables note and — one that
  // runs the checks — Gate health's retry rule; said once, at the end of the
  // batch, they read better than once per ticket.
  const note = projectVarsNote(project.vars, projectRepo(project))
  const gate = gateHealthNote('standard:local', codebase, projectRepo(project))
  const strip = (text: string, tail: string) => (tail && text.endsWith(tail) ? text.slice(0, -tail.length).trimEnd() : text)
  let gated = false
  const bare = handoffs.map((h) => {
    const text = strip(strip(h.text, note), gate)
    if (text !== strip(h.text, note)) gated = true
    return text === h.text ? h : { ...h, text }
  })
  const body = renderPrompt(template, { ...vars, keys: bare.map((h) => h.key).join(', '), handoffs: batchHandoffsText(bare) })
  return withVarsNote(gated ? `${body} ${gate}` : body, project)
}

/** The integration branch's connect prompt — layers 2–5, like the sweep. */
export function resolveConnectPrompt(
  project: ProjectForPrompt,
  defaults: PromptOverrides,
  codebase?: CodebasePrompts,
): string {
  const { template } = promptTemplateFor('worktree:connect', project, defaults, codebase)
  const connectVars = connectVarsText(project.vars)
  const text = renderPrompt(template, { ...projectLevelVars(project, project.repo), connectVars })
  // An override written before {connectVars} existed still names a project's
  // variables in its body, not only in the closing note.
  const body = template.includes('{connectVars}') || !Object.keys(projectVarEntries(project.vars)).length ? text : `${text} ${connectVars}`
  return withVarsNote(body, project)
}

/**
 * The connect hand-off's body on the project's variables (TICK-1307): each
 * one named with its value, so the session reads them where it decides, not
 * only in the note every hand-off ends on. With variables, a worktree already
 * holding the branch is adopted only when it is the one they name — the
 * session checks, jTicket doesn't short-circuit (cutConnectPlan).
 */
export function connectVarsText(vars: ProjectVars | null | undefined): string {
  const entries = Object.entries(projectVarEntries(vars))
  if (!entries.length) {
    return "The project sets no variables: if the branch is already checked out in a worktree, adopt that one; otherwise create one as the guide says for a project that sets none."
  }
  const each = entries
    .map(([key, value]) => `${key} = ${value}: connect the branch in the environment or checkout that value names, as the guide's section on ${key} says`)
    .join('; ')
  return [
    `The project's variables decide where the branch goes — ${each}.`,
    'If the branch is already checked out somewhere, adopt that worktree only when it is the one these variables name; if it is elsewhere, do what the guide says for moving it there.',
    "Stop and ask me (with AskUserQuestion) if the guide doesn't cover a variable or a case you find, or says to stop. If the guide says a project with these variables gets no worktree of its own, make none, record nothing, and say so.",
  ].join(' ')
}

/** A codebase's worktree kickoff — layers 3–5: there is no project, let alone a ticket. */
export function resolveKickoffPrompt(
  codebase: { path: string; prompts?: PromptOverrides },
  defaults: PromptOverrides,
): string {
  const { template } = promptTemplateFor('worktree:kickoff', null, defaults, codebase)
  return renderPrompt(template, projectLevelVars(null, codebase.path))
}

/** A codebase's fleet setup — layers 3–5, like the kickoff. */
export function resolveFleetSetupPrompt(
  codebase: { path: string; prompts?: PromptOverrides },
  defaults: PromptOverrides,
): string {
  const { template } = promptTemplateFor('fleet:setup', null, defaults, codebase)
  return renderPrompt(template, projectLevelVars(null, codebase.path))
}

/** The two hand-offs a deploy that went out starts. */
export type DeployPromptKind = 'deploy:inspect' | 'deploy:notes'

/**
 * A deploy hand-off — layers 3–5, like a monitor's: a deploy belongs to a
 * codebase. `project` is the codebase's Post-deploy project, where the
 * release notes are published and the due tickets live.
 */
export function resolveDeployPrompt(
  kind: DeployPromptKind,
  input: {
    codebase: { path: string; prompts?: PromptOverrides }
    deploy: { key: string; base: string; head: string }
    project?: { key: string; title: string } | null
  },
  defaults: PromptOverrides,
): string {
  const { template } = promptTemplateFor(kind, null, defaults, input.codebase)
  return renderPrompt(template, {
    ...projectLevelVars(null, input.codebase.path),
    projectKey: input.project?.key ?? '',
    projectTitle: input.project?.title ?? '',
    deployKey: input.deploy.key,
    deployUrl: deployApiUrl(input.deploy.key),
    deployWindow: `${input.deploy.base.slice(0, 7)}..${input.deploy.head.slice(0, 7)}`,
  })
}

/** The three monitor hand-offs. */
export type MonitorPromptKind = 'monitor:discover' | 'monitor:setup' | 'monitor:run'

/**
 * A monitor hand-off — layers 3–5, like the kickoff: a monitor belongs to a
 * codebase, and its run's project is the run's record, not a place to
 * override anything. `monitor` is absent for a discovery (there is none yet),
 * `run` is the run's project for `monitor:run`. One line, whatever the
 * monitor's purpose was typed as.
 */
export function resolveMonitorPrompt(
  kind: MonitorPromptKind,
  input: {
    codebase: { path: string; prompts?: PromptOverrides }
    monitor?: { key: string; name: string; purpose: string } | null
    run?: { key: string; title: string } | null
  },
  defaults: PromptOverrides,
): string {
  const { template } = promptTemplateFor(kind, null, defaults, input.codebase)
  const line = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
  return renderPrompt(template, {
    ...projectLevelVars(null, input.codebase.path),
    projectKey: input.run?.key ?? '',
    projectTitle: input.run?.title ?? '',
    monitorKey: input.monitor?.key ?? '',
    monitorName: line(input.monitor?.name ?? ''),
    monitorPurpose: line(input.monitor?.purpose ?? ''),
    monitorUrl: monitorApiUrl(input.monitor?.key ?? ''),
    monitorsUrl: monitorsApiUrl(input.codebase.path),
  })
}
