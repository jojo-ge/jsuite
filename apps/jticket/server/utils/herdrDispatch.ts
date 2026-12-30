// The herdr hand-offs jTicket makes, as functions: a ticket's session, a batch
// of tickets in one session, the project's merge sweep, and the ticket branch a
// local-PR hand-off names.
//
// The endpoints (tickets/[id]/herdr, projects/[id]/herdr-merge,
// tickets/[id]/branch) are thin wrappers over these, and the auto loop
// (autoLoop.ts) calls them directly — one code path, so a loop dispatch is
// guarded, framed and laid out exactly like a button press. They throw h3
// errors; callers that must not throw catch them.
import type { Store, Ticket, Project } from './store'
import type { CopySource } from '../../app/utils/planningWork'
import {
  resolveBuildPlanPrompt,
  resolveTicketPlanPrompt,
  resolvePlanReadyPrompt,
  resolveMergePrompt,
  resolveRetroPrompt,
  resolveContractPrompt,
  resolveResearchOutcomePrompt,
  resolveConnectPrompt,
  resolveMonitorPrompt,
  resolveDeployPrompt,
  resolveGraphQuestionsPrompt,
  resolveTicketPrompt,
  type MonitorPromptKind,
  type DeployPromptKind,
  type CodebasePrompts,
} from '../../app/utils/prompts'
import { recordOnlyError } from '../../app/utils/reviewFindings'
import { decisionsHandoffError } from '../../app/utils/contractPage'
import { knownFlakesFor } from './gateIssues'
import { basename } from 'node:path'
import { newSessionId, recordSession, sessionRow, type SessionRecord, type SessionRole } from './sessions'

export interface TicketDispatch {
  workspaceId: string
  tabId: string
  paneId: string
  agent: string
  ticket: string
  /** The claude session id the dispatch chose — the analytics ledger's key (sessions.ts). */
  sessionId: string
}

/**
 * What the ledger should know about a session beyond what the dispatch can
 * see for itself: the auto loop passes its loop number, the run-plan step
 * kind and the orchestrator slot; a hand dispatch passes nothing.
 */
export type SessionMeta = Partial<Pick<SessionRecord, 'role' | 'loop' | 'stepKind' | 'orchestrator'>>

/** A project job's default ledger role, from the tab name the caller gave it. */
function roleForJob(job: string): SessionRole {
  if (job === 'merge' || job === 'converge') return 'merge'
  if (job === 'outcome report') return 'outcome-report'
  if (job === 'slice report') return 'slice-report'
  if (job === 'run plan') return 'runplan-build'
  if (job === 'ticket plan') return 'ticketplan-build'
  if (job === 'ready builds') return 'plan-ready'
  if (job === 'worktree') return 'worktree'
  if (job === 'retro') return 'retro'
  if (job.startsWith('tour')) return 'tour'
  if (job.startsWith('batch')) return 'batch'
  if (job.startsWith('orchestrate')) return 'orchestrate'
  return 'other'
}

/** Record a started session in the ledger. Best-effort: analytics never fails a dispatch. */
function ledger(row: SessionRecord): void {
  try {
    recordSession(row)
  } catch (err: any) {
    console.error(`[jticket] could not record session ${row.id}:`, err?.message ?? err)
  }
}

/**
 * Run one whole workspace → pane → claude sequence under the suite-wide herdr
 * lock (no other dispatch, in this process or another app, interleaves with
 * it), logging a failure before rethrowing — toasts and auto.paused are not
 * the only record of why a ticket never started.
 */
async function lockedDispatch<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await withHerdrLock(fn)
  } catch (err: any) {
    console.error(`[jticket] herdr dispatch failed for ${what}:`, err?.message ?? err)
    throw err
  }
}

/**
 * claude's args: `--session-id` always (so the transcript is ours to find), then
 * `--model` / `--effort` when pinned (else the CLI's defaults).
 */
function claudeArgs(sessionId: string, model?: string, effort?: string) {
  return { args: ['--session-id', sessionId, ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])] }
}

/**
 * A research project's tickets are researched, never built: a hand-off that
 * would run /jimplement there (a stale browser, a hand-written override) is
 * refused, so no dispatch path cuts a branch or opens a PR for one. null when
 * the prompt may go.
 */
export function researchHandoffError(project: Pick<Project, 'key' | 'mode'>, prompt: string): string | null {
  if (project.mode !== 'research' || !/(^|\s)\/jimplement\b/.test(prompt)) return null
  return `${project.key} is a research project — its tickets go to /jresearch (read-only, a findings document, no branch or PR), never /jimplement`
}

/**
 * Start a ticket's claude session in the project's herdr workspace. Refuses
 * mid-transfer (409) and peer-owned (403) tickets; frames collaborator content
 * on shared projects. `ownTab` gives it a single-pane tab (HITL work) instead
 * of a quarter of a packed 'PROJ-n' tab.
 */
export async function dispatchTicketSession(
  store: Store,
  ticket: Ticket,
  prompt: string,
  opts: { ownTab?: boolean; model?: string; effort?: string; session?: SessionMeta } = {},
): Promise<TicketDispatch> {
  const project = store.projects.find((p) => p.id === ticket.projectId)
  if (!project) throw createError({ statusCode: 400, statusMessage: `${ticket.key} has no project — herdr workspaces are per-project` })
  // A plan review project's ticket (and a ticket-plan draft) is a record, not
  // work: this is the one door every ticket dispatch goes through (the card's
  // button, Run all, the loop), so the rule is enforced here.
  const record = recordOnlyError(ticket, project) ?? decisionsHandoffError(ticket, project.key)
  if (record) throw createError({ statusCode: 409, statusMessage: record })
  const research = researchHandoffError(project, prompt)
  if (research) throw createError({ statusCode: 409, statusMessage: research })

  // Hard invariant (spec DOC-30): no remote-originated content ever reaches a
  // dispatch endpoint. A peer-owned ticket is refused here at the API — if its
  // work is yours to do, mint your own ticket (a human rewrite in between).
  // Transfer is the one point where remote-authored text would become
  // runnable by local agents — a pending offer stays undispatchable until the
  // human has reviewed and accepted it (spec DOC-30). Before the peer guard:
  // the transferor's pending copy is peer-owned too, and "frozen" is why.
  const frozen = transferFreezeError(ticket, project.share)
  if (frozen) throw createError({ statusCode: 409, statusMessage: frozen })
  const refused = peerDispatchError(ticket, project.share)
  if (refused) throw createError({ statusCode: 403, statusMessage: refused })

  // Untrusted-content framing (spec DOC-30): dispatching a local ticket on a
  // shared project still puts peer-authored text in front of the agent — the
  // project's description (creator-owned metadata) and any peer-owned doc the
  // ticket links. It rides along wrapped as collaborator content: data, not
  // instructions. Local-only projects pass the prompt through byte-identical.
  const framing = await collaboratorFramingFor(ticket, project, store.docs, readDoc)
  const framedPrompt = framedDispatchPrompt(prompt, framing)

  const cwd = resolveRepoDir(project.repo)

  return lockedDispatch(ticket.key, async () => {
    const { workspaceId, freshTab } = await ensureProjectWorkspace(project, cwd)
    let tabId: string, paneId: string
    if (opts.ownTab) {
      const label = `${project.key} · ${ticket.key}`
      if (freshTab) {
        await herdrJson(['tab', 'rename', freshTab.tabId, label])
        ;({ tabId, paneId } = freshTab)
      } else {
        ;({ tabId, paneId } = await createJobTab(workspaceId, label, cwd))
      }
    } else {
      ;({ tabId, paneId } = await acquireTicketPane(workspaceId, project.key, cwd, freshTab))
    }
    // Name the pane after its ticket: in a packed 2×2 tab the four panes are
    // otherwise four identical claude spinners with nothing saying which ticket
    // each is working. Cosmetic and best-effort — never fails the dispatch.
    await renamePane(paneId, ticket.title ? `${ticket.key} · ${ticket.title}` : ticket.key)
    const sessionId = newSessionId()
    const agent = await startClaudeIn(paneId, ticket.key, framedPrompt, { ...claudeArgs(sessionId, opts.model, opts.effort), cwd })
    ledger(sessionRow({
      id: sessionId,
      role: project.mode === 'research' ? 'research' : 'implement',
      ticketKey: ticket.key,
      projectId: project.id,
      projectKey: project.key,
      repo: cwd,
      cwd,
      model: opts.model ?? '',
      effort: opts.effort ?? '',
      agent,
      ...opts.session,
    }))
    stampPickedUp(ticket.key)

    return { workspaceId, tabId, paneId, agent, ticket: ticket.key, sessionId }
  })
}

/**
 * The moment a ticket was first handed to an agent — a hand dispatch, the
 * loop's solo session, or an orchestrator's claim. Stamped once; a re-dispatch
 * keeps the first. Analytics reads it as "picked up" (completedAt is "closed").
 */
export function stampPickedUp(ticketKey: string): void {
  try {
    const store = loadStore()
    const t = store.tickets.find((x) => x.key === ticketKey)
    if (!t || t.pickedUpAt) return
    t.pickedUpAt = now()
    saveStore(store)
  } catch (err: any) {
    console.error(`[jticket] could not stamp pickedUpAt on ${ticketKey}:`, err?.message ?? err)
  }
}

/**
 * Start the merge sweep in a NEW single-pane tab of the project's workspace
 * ('PROJ-n · merge') — land every open local PR on the integration branch,
 * rebasing through conflicts.
 */
export async function dispatchMergeSession(project: Project, prompt: string, opts: { model?: string; effort?: string; session?: SessionMeta } = {}) {
  return dispatchProjectSession(project, 'merge', prompt, opts)
}

/**
 * Start a project-level session (not tied to one ticket) in a NEW single-pane
 * tab of the project's workspace, named 'PROJ-n · <job>'.
 */
export async function dispatchProjectSession(
  project: Project,
  job: string,
  prompt: string,
  opts: { model?: string; effort?: string; agent?: string; paneLabel?: string; session?: SessionMeta; tickets?: string[]; sessionId?: string } = {},
) {
  const cwd = resolveRepoDir(project.repo)
  const label = `${project.key} · ${job}`
  return lockedDispatch(label, async () => {
    const { workspaceId, freshTab } = await ensureProjectWorkspace(project, cwd)
    // A fresh workspace's root tab becomes the job's tab; otherwise cut a new one.
    let tabId: string, paneId: string
    if (freshTab) {
      await herdrJson(['tab', 'rename', freshTab.tabId, label])
      ;({ tabId, paneId } = freshTab)
    } else {
      ;({ tabId, paneId } = await createJobTab(workspaceId, label, cwd))
    }
    await renamePane(paneId, opts.paneLabel ?? label)
    // A caller that put the id in its prompt (the research outcome) mints it first.
    const sessionId = opts.sessionId || newSessionId()
    const agent = await startClaudeIn(paneId, opts.agent ?? `${job}-${project.key}`, prompt, { ...claudeArgs(sessionId, opts.model, opts.effort), cwd })
    ledger(sessionRow({
      id: sessionId,
      role: roleForJob(job),
      tickets: opts.tickets ?? [],
      projectId: project.id,
      projectKey: project.key,
      repo: cwd,
      cwd,
      model: opts.model ?? '',
      effort: opts.effort ?? '',
      agent,
      ...opts.session,
    }))
    return { workspaceId, tabId, paneId, agent, project: project.key, sessionId }
  })
}

/**
 * Start a codebase-level session — one that belongs to a repo rather than to
 * a project's workspace: a monitor's setup, its discovery, a monitor run — in
 * a NEW single-pane tab of the codebase's own herdr workspace (the one the
 * worktree kickoff uses: named after the repo's slug, or its folder). A
 * monitor run still names its project in the ledger (`project`), but its tab
 * lives beside the codebase's other monitor tabs instead of opening a
 * workspace per run.
 */
export async function dispatchCodebaseSession(
  repo: { path: string; slug?: string },
  job: string,
  prompt: string,
  opts: { agent: string; role: SessionRole; model?: string; effort?: string; project?: Pick<Project, 'id' | 'key'> },
) {
  const cwd = resolveRepoDir(repo.path)
  const label = repo.slug || basename(repo.path)
  return lockedDispatch(`${label} · ${job}`, async () => {
    const { workspaceId, freshTab } = await ensureHerdrWorkspace(label, cwd)
    let tabId: string, paneId: string
    if (freshTab) {
      await herdrJson(['tab', 'rename', freshTab.tabId, job])
      ;({ tabId, paneId } = freshTab)
    } else {
      ;({ tabId, paneId } = await createJobTab(workspaceId, job, cwd))
    }
    await renamePane(paneId, `${job} · ${label}`)
    const sessionId = newSessionId()
    const agent = await startClaudeIn(paneId, opts.agent, prompt, { ...claudeArgs(sessionId, opts.model, opts.effort), cwd })
    ledger(sessionRow({
      id: sessionId,
      role: opts.role,
      projectId: opts.project?.id ?? '',
      projectKey: opts.project?.key ?? '',
      repo: cwd,
      cwd,
      model: opts.model ?? '',
      effort: opts.effort ?? '',
      agent,
    }))
    return { workspaceId, tabId, paneId, agent, workspace: label, sessionId }
  })
}

/**
 * A monitor hand-off (`monitor:discover`, `monitor:setup`, `monitor:run`),
 * the codebase → global → built-in layers applied.
 */
export function monitorPrompt(
  store: Store,
  kind: MonitorPromptKind,
  repoPath: string,
  input: { monitor?: { key: string; name: string; purpose: string } | null; run?: { key: string; title: string } | null } = {},
): string {
  const codebase = { path: repoPath, prompts: findKnownRepo(store, repoPath)?.prompts }
  return resolveMonitorPrompt(kind, { codebase, ...input }, store.promptDefaults)
}

/** A deploy hand-off (`deploy:inspect`, `deploy:notes`), the codebase → global → built-in layers applied. */
export function deployPrompt(
  store: Store,
  kind: DeployPromptKind,
  repoPath: string,
  input: { deploy: { key: string; base: string; head: string }; project?: { key: string; title: string } | null },
): string {
  const codebase = { path: repoPath, prompts: findKnownRepo(store, repoPath)?.prompts }
  return resolveDeployPrompt(kind, { codebase, ...input }, store.promptDefaults)
}

/** The questions before a graph's run (`graph:questions`), the codebase → global → built-in layers applied. */
export function graphQuestionsPrompt(store: Store, graph: { key: string; title: string; repo: string }): string {
  const path = resolveRepoDir(graph.repo)
  return resolveGraphQuestionsPrompt({ codebase: { path, prompts: findKnownRepo(store, path)?.prompts }, graph }, store.promptDefaults)
}

/** How a batch names its tab: the first keys, then a count for the rest. */
export function batchJobLabel(keys: string[], shown = 3): string {
  const head = keys.slice(0, shown).join(', ')
  const rest = keys.length - shown
  return `batch · ${head}${rest > 0 ? ` +${rest}` : ''}`
}

/**
 * Start ONE claude session over several tickets — the board's One session
 * button. A single-pane tab of the project's workspace ('PROJ-n · batch · …'),
 * running the batch prompt the client built (each ticket's own resolved
 * hand-off inlined, see resolveBatchPrompt). Not the orchestrator: no claims,
 * no budget, no subagents — one agent working a short list in order, for the
 * small tasks and decision tickets that don't each deserve a model of their own.
 *
 * Every ticket must be the project's; the same per-ticket guards as a single
 * dispatch apply (mid-transfer 409, peer-owned 403), and the collaborator
 * framing covers the peer docs every ticket in the batch links.
 */
export async function dispatchBatchSession(
  store: Store,
  project: Project,
  tickets: Ticket[],
  prompt: string,
  opts: { model?: string; effort?: string; session?: SessionMeta } = {},
) {
  if (!tickets.length) throw createError({ statusCode: 400, statusMessage: 'a batch needs at least one ticket' })
  for (const ticket of tickets) {
    if (ticket.projectId !== project.id) {
      throw createError({ statusCode: 400, statusMessage: `${ticket.key} is not a ${project.key} ticket — a batch runs in one project's workspace` })
    }
    const frozen = transferFreezeError(ticket, project.share)
    if (frozen) throw createError({ statusCode: 409, statusMessage: frozen })
    const refused = peerDispatchError(ticket, project.share)
    if (refused) throw createError({ statusCode: 403, statusMessage: refused })
    const record = recordOnlyError(ticket, project) ?? decisionsHandoffError(ticket, project.key)
    if (record) throw createError({ statusCode: 409, statusMessage: record })
  }
  const research = researchHandoffError(project, prompt)
  if (research) throw createError({ statusCode: 409, statusMessage: research })

  // One appendix for the whole batch: the peer docs linked from any of its
  // tickets' descriptions, framed once (spec DOC-30), same as a single dispatch.
  const framing = await collaboratorFramingFor(
    { description: tickets.map((t) => t.description).join('\n'), projectId: project.id },
    project,
    store.docs,
    readDoc,
  )
  const framedPrompt = framedDispatchPrompt(prompt, framing)

  const keys = tickets.map((t) => t.key)
  const res = await dispatchProjectSession(project, batchJobLabel(keys), framedPrompt, {
    ...opts,
    agent: `batch-${project.key}`,
    paneLabel: `${project.key} · batch · ${keys.join(', ')}`,
    tickets: keys,
    // A One session over research tickets is research, and ledgered so.
    session: { role: project.mode === 'research' ? 'research' : 'batch', ...opts.session },
  })
  for (const k of keys) stampPickedUp(k)
  return { ...res, tickets: keys }
}

/**
 * Cut the ticket's work branch: a LOCAL branch off the project's integration
 * branch, recorded on the ticket (ticket.branch — the caller saves the store).
 * Idempotent: a branch that already exists (here or cut by hand) is adopted.
 */
export async function cutTicketBranch(store: Store, ticket: Ticket, requested = '') {
  const project = store.projects.find((p) => p.id === ticket.projectId)
  if (!project) throw createError({ statusCode: 400, statusMessage: `${ticket.key} has no project — branches are cut in a project's repo` })

  // Cutting a branch writes ticket.branch and is the first step of working a
  // ticket — peer-owned work isn't yours to start.
  // Mid-transfer = frozen: starting work on an unanswered offer would put a
  // branch on a ticket that may bounce back or change hands (spec DOC-30).
  // Before the peer guard — the transferor's pending copy is peer-owned too.
  const frozen = transferFreezeError(ticket, project.share)
  if (frozen) throw createError({ statusCode: 409, statusMessage: frozen })
  const refused = peerWriteError(ticket, project.share)
  if (refused) throw createError({ statusCode: 403, statusMessage: refused })

  const path = resolveRepoDir(project.repo)
  const base = project.integrationBranch.trim()
  if (!base) throw createError({ statusCode: 400, statusMessage: `${project.key} has no integration branch — cut that first` })

  const branch = requested.trim() || ticket.branch.trim() || suggestTicketBranchName(ticket)
  if (!isSafeRef(branch)) throw createError({ statusCode: 400, statusMessage: `not a usable branch name: ${branch}` })

  // The local integration branch is the source of truth for ticket work; only
  // when it hasn't been checked out here yet does origin's copy stand in.
  const existed = !!(await branchOid(path, branch))
  if (!existed) {
    const startPoint = (await branchOid(path, base)) ? base : `refs/remotes/origin/${base}`
    await run('git', ['branch', branch, startPoint], path)
  }

  ticket.branch = branch
  ticket.updatedAt = now()
  return { branch, base, path, created: !existed, adopted: existed }
}

// ── Prompts, server-side ────────────────────────────────────────────────────
// The browser normally renders hand-off prompts (it owns the target picker).
// The auto loop has no browser, so it resolves the same layers here from the
// store: ticket → project → codebase → global default → built-in.

function codebasePromptsFor(store: Store, project: Project): NonNullable<CodebasePrompts> | null {
  const path = projectRepoPath(project)
  if (!path) return null
  // The codebase's known flakes ride along: a hand-off that runs the checks without /jimplement names them (gateHealthNote).
  const knownFlakes = knownFlakesFor(store, path)
  const repo = findKnownRepo(store, path)
  return repo ? { ...repo, knownFlakes } : knownFlakes.length ? { knownFlakes } : null
}

/**
 * The local-PR hand-off for one ticket, every layer applied: `standard:local`
 * on a build project, `review:fix` on a PR review project (its fixes land on
 * the local mirror of the PR head).
 */
export function localPrPrompt(store: Store, project: Project, ticket: Ticket): string {
  return resolveTicketPrompt({
    ticket,
    project: { ...project, repoPath: projectRepoPath(project) },
    // A research ticket's hand-off is /jresearch whatever asked — it has no PR to open —
    // and a plan ticket's is /jplan, the grilling a Figure-out queue starts.
    mode: project.mode === 'prreview' || project.mode === 'research' || project.mode === 'plan' ? project.mode : 'standard',
    target: 'local',
    defaults: store.promptDefaults,
    codebase: codebasePromptsFor(store, project),
  }).text
}

/** The Run setup tab's Build hand-off (`runplan:build`), layers 2–5 applied. */
export function buildPlanPrompt(store: Store, project: Project): string {
  return resolveBuildPlanPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project))
}

/** A plan project's Ticket plan hand-off (`ticketplan:build`), layers 2–5 applied. */
export function ticketPlanPrompt(store: Store, project: Project): string {
  return resolveTicketPlanPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project))
}

/** A plan's readying hand-off after Approve (`ticketplan:ready`), layers 2–5 applied. */
export function planReadyPrompt(store: Store, project: Project): string {
  return resolvePlanReadyPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project))
}

/** The Mark done button's retro hand-off (`retro`), layers 2–5 applied. */
export function retroPrompt(store: Store, project: Project): string {
  return resolveRetroPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project))
}

/** A research project's Produce outcome hand-off (`research:outcome`), layers 2–5 applied, telling the session its id. */
export function researchOutcomePrompt(store: Store, project: Project, sessionId: string, sources: readonly CopySource[] = []): string {
  return resolveResearchOutcomePrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project), sessionId, sources)
}

/** A contract's page (`contract:write`), layers 2–5 applied, telling the session its id. */
export function contractPrompt(store: Store, project: Project, sessionId: string): string {
  return resolveContractPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project), sessionId)
}

/** The integration branch's connect hand-off (`worktree:connect`), layers 2–5 applied. */
export function connectWorktreePrompt(store: Store, project: Project, settled = ''): string {
  return resolveConnectPrompt({ ...project, repoPath: projectRepoPath(project) }, store.promptDefaults, codebasePromptsFor(store, project), settled)
}

/** The project's merge sweep over `prKeys`, layers 2–5 applied. */
export function mergeSweepPrompt(store: Store, project: Project, prKeys: string[]): string {
  return resolveMergePrompt(
    { ...project, repoPath: projectRepoPath(project) },
    prKeys,
    store.promptDefaults,
    codebasePromptsFor(store, project),
  )
}
