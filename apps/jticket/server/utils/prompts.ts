// Per-project and per-ticket prompt overrides.
//
// Every hand-off jTicket makes — a ticket into herdr, a merge sweep — is a
// prompt built from a template. Four layers decide which template that is,
// each falling back to the one under it:
//
//   ticket.prompt (promptMode 'replace' | 'append')
//     → project.prompts[kind]
//       → the codebase's repo.prompts[kind]  ← PATCH /api/repos?path=
//         → store.promptDefaults[kind]        ← editable, PATCH /api/prompts
//           → the code default (app/utils/prompts.ts PROMPT_KIND_META)
//
// The rendering itself is the client's job (it owns the prompt-target picker
// and the placeholder vocabulary — app/utils/prompts.ts). The server's job is
// storage: a fixed set of kinds, trimmed text, capped length. Nothing here is
// interpreted, so an override can say anything a prompt can say.
//
// Overrides are MACHINE-LOCAL, like `repo` and `integrationBranch`: they
// describe how this machine dispatches agents, not what the work is. They are
// never put on the sync wire (see sync.ts, which names every field it exports)
// and they stay editable on both sides of a shared project.
//
// Pure logic, testable without Nuxt (prompts.test.ts).

/**
 * Every prompt jTicket fires, keyed by what picks it:
 * - `standard:*` — the three PR targets of the hand-off picker (an implementation ticket)
 * - `standard:decision` — a Figure-out ticket (a HITL decision, or titled
 *   "Figure out: …") on a standard board: a grilling
 *   in the herdr pane, no branch and no PR, whatever the picker says
 * - `batch` — the board's One session button: several ticked tickets worked in
 *   order by one session, each on its own hand-off (project-level; not a ticket)
 * - `plan` — a frontier ticket of a plan project
 * - `todo` — a todo-list ticket's grilling
 * - `predeploy` — a reproduction: a ticket labelled `reproduce` (or any
 *   ticket of an older predeploy project), proved as a failing test, never fixed
 * - `research` — a research project's ticket: /jresearch, read-only in the main
 *   checkout — one findings document, no branch, no PR
 * - `research:outcome` — a research project's Produce outcome: one session,
 *   on the operator's confirmation, makes what its outcome instruction asks
 *   for from the findings and reports what it made (project-level)
 * - `merge` — the project-level merge sweep (not a ticket; project layer only)
 * - `review:fix` — a PR review project's ticket, fixed locally on its mirror of
 *   the PR head (always a local PR; never pushed)
 * - `worktree:kickoff` — asks a codebase how it does worktrees (codebase-level; no project)
 * - `worktree:connect` — connects a project's integration branch to the
 *   codebase's worktree setup (project-level; not a ticket)
 * - `fleet:setup` — asks a codebase how jTicket can show and drive its local
 *   dev environments (codebase-level; no project)
 * - `runplan:build` — the Run setup tab's Build button: one Fable 5.2 session
 *   writes the project's run plan (project-level; not a ticket)
 * - `graph:questions` — Run graph, before its first build: one session asks the
 *   operator what the builds' open HITL tickets wait on (codebase-level)
 * - `contract:write` — a contract build's Contract tab: one session prepares the
 *   decisions the operator settles there, and reads their own words (project-level)
 * - `ticketplan:build` — a plan project's Ticket plan button: one session
 *   drafts the build tickets and proposes the graph's shape (project-level)
 * - `ticketplan:ready` — after a plan's Approve: one session writes the ADRs
 *   onto every build that starts now and amends the build tickets the plan was
 *   copied up from; it asks nothing (project-level)
 * - `retro` — the project page's Mark done button: one session on the global
 *   /retro skill reads the project's sessions and reports findings (project-level)
 * - `monitor:discover` / `monitor:setup` — a codebase's monitors: one Fable 5.2
 *   session proposes them, or writes one's recipe (codebase-level; no project)
 * - `monitor:run` — one run of a monitor, reported into the run's own project
 *   (codebase-level: the project is the run's record, not an override layer)
 * - `deploy:inspect` / `deploy:notes` — a deploy marked as gone out: one session
 *   inspects it against its due post-deploy tickets, another writes its
 *   release notes (codebase-level; no project layer)
 */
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
  'graph:questions',
  'contract:write',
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

/** Only the kinds actually overridden are stored — an absent key means "fall through". */
export type PromptOverrides = Partial<Record<PromptKind, string>>

/**
 * How a ticket's own text is used: '' = not at all (the box is a draft, or was
 * emptied), 'append' = added after the resolved prompt, 'replace' = it IS the
 * prompt. Kept separate from the text so switching back to "use the project
 * prompt" doesn't throw away what you wrote.
 */
export type TicketPromptMode = '' | 'append' | 'replace'

/** A prompt is a terminal paste, not a document. */
export const PROMPT_TEXT_CAP = 8000

export function isPromptKind(v: unknown): v is PromptKind {
  return typeof v === 'string' && (PROMPT_KINDS as readonly string[]).includes(v)
}

export function coercePromptMode(v: unknown): TicketPromptMode {
  return v === 'append' || v === 'replace' ? v : ''
}

export function cleanPromptText(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, PROMPT_TEXT_CAP) : ''
}

/**
 * Apply a partial override patch on top of what is stored. PATCH semantics per
 * kind: absent leaves it alone, a non-empty string sets it, an empty string
 * (or any non-string) clears it back to the layer below. Unknown keys are
 * dropped rather than refused — a newer client naming a kind this build hasn't
 * heard of shouldn't 400 the whole save.
 */
export function mergePromptOverrides(current: PromptOverrides, patch: unknown): PromptOverrides {
  const next: PromptOverrides = { ...current }
  if (!patch || typeof patch !== 'object') return next
  const input = patch as Record<string, unknown>
  for (const kind of PROMPT_KINDS) {
    if (!(kind in input)) continue
    const text = cleanPromptText(input[kind])
    if (text) next[kind] = text
    else delete next[kind]
  }
  return next
}

/** The stored shape, with anything unrecognised (or empty) dropped. */
export function cleanPromptOverrides(input: unknown): PromptOverrides {
  return mergePromptOverrides({}, input)
}
