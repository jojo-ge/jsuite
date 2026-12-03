// A plan's last step on the server: ready its approved builds so each can
// start the moment the plan is done. The rules and the record's shape are
// app/utils/planReady.ts; the slot reading is app/utils/fleetSlots.ts.
//
// startPlanReadying (Approve calls it; POST …/ticket-plan/ready reruns it)
// cuts every approved build's integration branch, upstream first — the first
// on the default branch, later ones stacked on their upstream build — then
// dispatches one `ticketplan:ready` session. That session hands its work
// back through three calls, each recorded on the plan as it lands:
//
// - POST …/ready/adrs   — one ADR per decision doc; jTicket commits them onto
//                         the first build's branch (git plumbing, nothing
//                         checked out) and pushes it, so the stacked builds
//                         take them in when they sync from upstream.
// - POST …/ready/slot   — the slot the human picked for a build that starts
//                         now: set as the project variable the worktree guide
//                         names, then connected through the cut-and-connect
//                         path (connectAfterCut). '' = no slot yet, with why.
// - POST …/ready/amend  — one build ticket still open that the plan was
//                         copied up from (Copy up, app/utils/planningWork.ts),
//                         amended from the decision that covers it: a comment
//                         linking the decision doc, the description rewritten
//                         where the decision changes the work. Never its
//                         status, labels or blockers.
// - POST …/ready/report — the session's summary; the mark comes off.
//
// A plan copied up from a build may approve no builds of its own: with
// sources to amend, it is readied all the same, and the session only amends.
//
// Nothing refuses for a step that failed: it is written on its build, with
// why, and the rest are readied all the same.
import type { Project, Store } from './store'
import { isFinishedStatus } from './store'
import { graphOfProject } from '../../app/utils/graphs'
import { planDecisionRows } from '../../app/utils/decisionDocs'
import { planCopySources, type PlanCopySource } from '../../app/utils/planningWork'
import { projectTypeNoun } from '../../app/utils/projectType'
import { mergeProjectVars, projectVarKeyProblem } from '../../app/utils/projectVars'
import {
  adrBuild,
  adrFilesProblems,
  amendProblem,
  AMEND_COMMENT_MAX,
  AMEND_DESCRIPTION_MAX,
  cuttingNow,
  readyingBuilds,
  readyIssues,
  readyRow,
  stackProblem,
  READY_SUMMARY_MAX,
  type AdrFile,
  type PlanReady,
  type ReadyAmend,
  type ReadyBuild,
  type ReadySource,
  type ReadyIssue,
} from '../../app/utils/planReady'
import { findSlot, slotCandidates, unknownSlotProblem, type SlotChoice } from '../../app/utils/fleetSlots'
import { applyCut, cutIntegrationBranch } from './integrationCut'
import { connectAfterCut } from './cutConnect'
import { commitFilesOnBranch, pushBranch } from './branchCommit'
import { findByRef } from './ids'

const errText = (err: any) => String(err?.statusMessage || err?.message || err).trim().slice(0, 300)

function loadPlan(store: Store, ref: string): Project {
  const plan = findByRef(store.projects, ref)
  if (!plan) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  if (plan.mode !== 'plan') throw createError({ statusCode: 409, statusMessage: `${plan.key} is a ${projectTypeNoun(plan.mode)} project — only a plan readies builds` })
  return plan
}

/** The calls a readying session makes land on the creator's side only — a peer's plan is read-only here. */
function assertOwnPlan(plan: Project) {
  if (plan.share && plan.share.side !== 'creator') throw createError({ statusCode: 409, statusMessage: `${plan.key} is shared with you — its builds are readied on the creator's side` })
}

function recordOf(plan: Project): PlanReady {
  if (!plan.ticketPlanReady) throw createError({ statusCode: 409, statusMessage: `${plan.key} has readied no builds yet — approve its ticket plan first` })
  return plan.ticketPlanReady
}

/** The plan's decisions that ended in a decision doc — the ADRs to write. */
function decisionDocs(store: Store, plan: Project) {
  return planDecisionRows(plan, store.tickets, store.docs, isFinishedStatus)
    .filter((r) => r.doc)
    .map((r) => ({ ticketKey: r.ticketKey, docKey: r.doc!.docKey, title: r.doc!.title, url: r.doc!.url }))
}

/** The build tickets still open that the plan's tickets were copied up from — what the session amends. */
export function planSources(store: Store, plan: Project): PlanCopySource[] {
  return planCopySources(plan, store.tickets, store.projects)
}

const sourceRow = (s: PlanCopySource): ReadySource => ({ ticketId: s.ticketId, ticketKey: s.ticketKey, buildKey: s.buildKey, copyKey: s.copy.ticketKey, docKey: s.doc?.docKey ?? '' })

// ── Read ────────────────────────────────────────────────────────────────────

export interface PlanReadyView {
  plan: { id: string; key: string; title: string; repo: string }
  ready: PlanReady | null
  /** One ADR per entry. */
  decisions: Array<{ ticketKey: string; docKey: string; title: string; url: string }>
  /** The build whose branch the ADRs go on; null = none that starts now has a branch. */
  adrBuild: { key: string; branch: string } | null
  /** The build tickets still open the plan was copied up from, each with its copy and decision doc — to amend. */
  sources: PlanCopySource[]
  /**
   * The slots for each build that starts now, by its key — only when asked
   * with `slotVar`. `why` says why there are none to offer ('' = read).
   */
  slots: { slotVar: string; why: string; builds: Record<string, SlotChoice> } | null
  issues: ReadyIssue[]
}

/** GET …/ticket-plan/ready[?slotVar=&slots=1,2] — the record, the ADRs to write, and (asked) the slots to offer. */
export async function planReadyOf(store: Store, plan: Project, opts: { slotVar?: string; slots?: string[] } = {}): Promise<PlanReadyView> {
  const ready = plan.ticketPlanReady ?? null
  const target = ready ? adrBuild(ready.builds) : null
  let slots: PlanReadyView['slots'] = null
  const slotVar = (opts.slotVar ?? '').trim()
  if (slotVar && ready) {
    const starting = ready.builds.filter((b) => b.startsNow)
    slots = { slotVar, why: '', builds: {} }
    const varProblem = projectVarKeyProblem(slotVar)
    if (varProblem) slots.why = varProblem
    else {
      try {
        const fleet = await getFleet(resolveRepoDir(plan.repo))
        if (fleet.source !== 'contract') slots.why = fleet.error ? `the codebase's fleet record can't be read: ${fleet.error}` : 'the codebase has no fleet record, so jTicket knows none of its slots'
        else {
          const projects = store.projects
            .filter((p) => p.repo === plan.repo)
            .map((p) => ({ key: p.key, done: !!p.doneAt, vars: p.vars ?? null }))
          // One round of questions: what one build is proposed is held for the next, so no two are proposed the same slot.
          const pending: Array<{ key: string; value: string }> = []
          for (const b of starting) {
            const choice = slotCandidates(fleet.environments, projects, slotVar, { allowed: opts.slots, exclude: b.key, pending })
            slots.builds[b.key] = choice
            if (choice.proposed) pending.push({ key: b.key, value: choice.proposed.value })
          }
        }
      } catch (err) {
        slots.why = `the fleet could not be read: ${errText(err)}`
      }
    }
  }
  return {
    plan: { id: plan.id, key: plan.key, title: plan.title, repo: plan.repo },
    ready,
    decisions: decisionDocs(store, plan),
    adrBuild: target ? { key: target.key, branch: target.branch } : null,
    sources: planSources(store, plan),
    slots,
    issues: ready ? readyIssues(ready) : [],
  }
}

// ── Start: cut every branch, then the session ───────────────────────────────

/**
 * Cut the plan's approved builds' branches, upstream first, then dispatch the
 * readying session. A build with a branch already keeps it; a stacked build
 * whose upstream has none is skipped, with why. A slot or connect recorded by
 * an earlier readying is kept, and so are the amendments. A plan with no
 * approved build but build tickets it was copied up from is readied for those
 * alone. 409: not a plan, shared, still drafting, neither an approved build
 * nor a source to amend, or a readying session herdr still lists.
 */
export async function startPlanReadying(planRef: string): Promise<{ ready: PlanReady; issues: ReadyIssue[] }> {
  let store = loadStore()
  let plan = loadPlan(store, planRef)
  if (plan.share) throw createError({ statusCode: 409, statusMessage: `${plan.key} is shared — its builds are readied on the creator's side` })
  if (plan.ticketPlanBuild) throw createError({ statusCode: 409, statusMessage: `a session is still drafting ${plan.key}'s ticket plan — wait for it to report back, or cancel it` })
  const previous = plan.ticketPlanReady ?? null
  if (cuttingNow(previous, Date.now())) throw createError({ statusCode: 409, statusMessage: `${plan.key}'s builds are being readied right now (branches cut since ${previous!.cuttingSince}) — wait for it` })
  if (previous?.session) {
    const agents = await herdrAgents()
    if (agents?.has(previous.session.agent) ?? true) throw createError({ statusCode: 409, statusMessage: `a session is already readying ${plan.key}'s builds (since ${previous.session.startedAt}) — cancel it first to start over` })
  }
  const hit = graphOfProject(store.graphs, plan.id)
  const builds = hit ? readyingBuilds(hit.graph, hit.node.id, store.projects) : []
  const sources = planSources(store, plan).map(sourceRow)
  if (!builds.length && !sources.length) {
    throw createError({ statusCode: 409, statusMessage: hit ? `${plan.key} has no approved builds to ready — approve its ticket plan first` : `${plan.key} is in no graph — it has no builds to ready` })
  }

  const kept = new Map((previous?.builds ?? []).map((b) => [b.projectId, b]))
  const rows: ReadyBuild[] = builds.map((b) => ({ ...readyRow(b), slot: kept.get(b.project.id)?.slot ?? null, connect: kept.get(b.project.id)?.connect ?? null }))
  const record: PlanReady = {
    startedAt: now(),
    finishedAt: null,
    session: null,
    cuttingSince: now(),
    sessionWhy: '',
    builds: rows,
    adrs: previous?.adrs ?? null,
    sources,
    amended: previous?.amended ?? [],
    summary: '',
  }
  const save = () => {
    store = loadStore()
    const p = store.projects.find((x) => x.id === plan.id)
    if (p) {
      p.ticketPlanReady = structuredClone(record)
      p.updatedAt = now()
      saveStore(store)
    }
  }
  save()

  for (const [i, row] of rows.entries()) {
    const b = builds[i]!
    if (row.branch) {
      row.cut = 'already'
      continue
    }
    const upstreamBranch = b.upstream ? (rows.find((r) => r.projectId === b.upstream!.project.id)?.branch ?? '') : null
    const why = stackProblem(row, upstreamBranch)
    if (why) {
      row.cutWhy = why
      save()
      continue
    }
    store = loadStore()
    const project = store.projects.find((p) => p.id === row.projectId)
    if (!project) {
      row.cut = 'failed'
      row.cutWhy = 'the project is gone'
      save()
      continue
    }
    try {
      const answer = await cutIntegrationBranch(project, { base: upstreamBranch || undefined })
      store = loadStore()
      const fresh = store.projects.find((p) => p.id === row.projectId)
      if (fresh) applyCut(fresh, answer.record, now())
      // The graph remembers what the build stacks on, so Move on keeps it.
      const g = store.graphs.find((x) => x.id === hit!.graph.id)
      const node = g?.nodes.find((n) => n.id === row.nodeId)
      if (node && b.upstream && !node.stackOn) node.stackOn = b.upstream.nodeId
      saveStore(store)
      row.branch = answer.branch
      row.base = answer.record.integrationBase ?? fresh?.integrationBase ?? ''
      row.cut = answer.created ? 'cut' : 'adopted'
    } catch (err) {
      row.cut = 'failed'
      row.cutWhy = errText(err)
    }
    save()
  }

  // The rest is the session's: the ADRs, then the slot question, last.
  record.cuttingSince = null
  store = loadStore()
  plan = store.projects.find((p) => p.id === plan.id)!
  if (!plan.repo.trim()) record.sessionWhy = `${plan.key} has no repo — the session reads the codebase to write the ADRs and amend the build tickets`
  else {
    try {
      const { agent, paneId } = await dispatchProjectSession(plan, 'ready builds', planReadyPrompt(store, plan), { model: PLANREADY_MODEL, effort: PLANREADY_EFFORT, session: { role: 'plan-ready' } })
      record.session = { agent, paneId, startedAt: now() }
    } catch (err) {
      record.sessionWhy = `the readying session could not start: ${errText(err)}`
    }
  }
  save()
  return { ready: record, issues: readyIssues(record) }
}

/** Mutate the plan's readying record under a fresh store and save it. */
function updateRecord<T>(planId: string, fn: (record: PlanReady, store: Store) => T): T {
  const store = loadStore()
  const plan = store.projects.find((p) => p.id === planId)
  if (!plan) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const out = fn(recordOf(plan), store)
  plan.updatedAt = now()
  saveStore(store)
  return out
}

// ── The ADRs ────────────────────────────────────────────────────────────────

function cleanAdrFiles(raw: unknown): AdrFile[] {
  if (!Array.isArray(raw)) throw createError({ statusCode: 400, statusMessage: 'files is a list of { doc, path, content }' })
  return raw.map((f: any) => ({ doc: String(f?.doc ?? '').trim(), path: String(f?.path ?? '').trim(), content: typeof f?.content === 'string' ? f.content : '' }))
}

/**
 * POST …/ticket-plan/ready/adrs {files: [{doc, path, content}]} — one ADR per
 * decision doc, each linking back to it (400 with `data.problems` otherwise),
 * committed in one commit onto the first build's branch and pushed. A file
 * already there with other content is a 409 (pick another path); one already
 * there as given is left alone, so a retry commits nothing new. A failed
 * commit or push is recorded on the plan with why.
 */
export async function commitPlanAdrs(planRef: string, body: { files?: unknown }) {
  const store = loadStore()
  const plan = loadPlan(store, planRef)
  assertOwnPlan(plan)
  const record = recordOf(plan)
  const files = cleanAdrFiles(body.files)
  const decisions = decisionDocs(store, plan)
  if (!decisions.length) throw createError({ statusCode: 409, statusMessage: `${plan.key} has no decision docs — there are no ADRs to write` })
  const problems = adrFilesProblems(files, decisions)
  if (problems.length) throw createError({ statusCode: 400, statusMessage: problems[0], data: { problems } })
  const target = adrBuild(record.builds)
  if (!target) throw createError({ statusCode: 409, statusMessage: `no build of ${plan.key} that starts now has an integration branch for the ADRs to go on` })
  const build = store.projects.find((p) => p.id === target.projectId)
  if (!build) throw createError({ statusCode: 409, statusMessage: `${target.key} is gone` })

  const repo = resolveRepoDir(build.repo)
  const message = [
    `${build.key} docs(adr): the decisions of the plan ${plan.key}`,
    '',
    ...files.map((f) => `- ${f.path} — ${f.doc}`),
  ].join('\n')
  const outcome = await commitFilesOnBranch(repo, target.branch, files, message)
  if (!outcome.ok && outcome.reason === 'exists') throw createError({ statusCode: 409, statusMessage: `${outcome.detail} — give those ADRs other paths` })

  let pushed = false
  let why = ''
  if (!outcome.ok) why = `not committed onto ${target.branch}: ${outcome.detail}`
  else {
    const push = await pushBranch(repo, target.branch)
    pushed = push.ok
    why = push.why ? `committed onto ${target.branch}, but ${push.why} — the stacked builds get the ADRs once it is pushed` : ''
    if (push.ok) forgetRepoGithub(repo)
  }
  const adrs = {
    projectKey: target.key,
    branch: target.branch,
    commit: outcome.ok ? outcome.commit || record.adrs?.commit || '' : '',
    pushed,
    why,
    files: files.map((f) => ({ path: f.path, docKey: f.doc.toUpperCase() })),
    at: now(),
  }
  updateRecord(plan.id, (r) => {
    r.adrs = adrs
  })
  return { ok: outcome.ok && pushed, adrs, written: outcome.ok ? outcome.written : [], unchanged: outcome.ok ? outcome.unchanged : [] }
}

// ── The slots ───────────────────────────────────────────────────────────────

/**
 * POST …/ticket-plan/ready/slot {project, slotVar?, value, why?} — what the
 * human picked for a build that starts now. `value` '' = no slot yet (`why`
 * says why: none free, no worktree guide…): nothing is set or connected.
 * Otherwise the slot must be one of the codebase's (a held one is allowed —
 * the human picked it); it is set as `slotVar` on the build and the worktree
 * connected through the cut-and-connect path, whose answer is recorded.
 */
export async function setReadySlot(planRef: string, body: { project?: unknown; slotVar?: unknown; value?: unknown; why?: unknown }) {
  let store = loadStore()
  const plan = loadPlan(store, planRef)
  assertOwnPlan(plan)
  const record = recordOf(plan)
  const ref = String(body.project ?? '').trim()
  const build = ref ? findByRef(store.projects, ref) : undefined
  const row = build ? record.builds.find((b) => b.projectId === build.id) : undefined
  if (!row) throw createError({ statusCode: 400, statusMessage: `${ref || '(no project)'} is not a build ${plan.key} readied — its builds are ${record.builds.map((b) => b.key).join(', ') || 'none'}` })
  if (!row.startsNow) throw createError({ statusCode: 409, statusMessage: `${row.key} stacks on ${row.upstream} — it gets its slot when it is moved on into, not at plan time` })
  const value = String(body.value ?? '').trim()
  const why = String(body.why ?? '').trim().slice(0, 300)
  const at = now()

  if (!value) {
    const slot = { value: '', why: why || 'no slot picked', at }
    updateRecord(plan.id, (r) => {
      const b = r.builds.find((x) => x.projectId === row.projectId)
      if (b) (b.slot = slot), (b.connect = null)
    })
    return { build: row.key, slot, connect: null }
  }

  const slotVar = String(body.slotVar ?? '').trim()
  if (!slotVar) throw createError({ statusCode: 400, statusMessage: 'slotVar names the project variable the worktree guide reads the slot from' })
  const varProblem = projectVarKeyProblem(slotVar)
  if (varProblem) throw createError({ statusCode: 400, statusMessage: varProblem })
  const fleet = await getFleet(resolveRepoDir(plan.repo))
  if (fleet.source !== 'contract') throw createError({ statusCode: 409, statusMessage: 'the codebase has no fleet record, so jTicket knows none of its slots — set value "" with why' })
  const choice = slotCandidates(fleet.environments, [], slotVar)
  const unknown = unknownSlotProblem(choice, value)
  if (unknown) throw createError({ statusCode: 400, statusMessage: unknown })
  // Stored as the guide reads it ('1', not 'slot-1'), whichever way it was named.
  const slotValue = findSlot(choice, value)!.value

  store = loadStore()
  const project = store.projects.find((p) => p.id === row.projectId)
  if (!project) throw createError({ statusCode: 409, statusMessage: `${row.key} is gone` })
  const merged = mergeProjectVars(project.vars, { [slotVar]: slotValue })
  if (merged.problems.length) throw createError({ statusCode: 400, statusMessage: merged.problems[0] })
  project.vars = merged.vars
  project.updatedAt = at
  saveStore(store)

  let connect: NonNullable<ReadyBuild['connect']>
  if (!project.integrationBranch.trim()) connect = { dispatched: false, why: `${project.key} has no integration branch to connect` }
  else {
    const answer = await connectAfterCut(store, project, true)
    connect = { dispatched: answer.dispatched, why: answer.why }
  }
  const slot = { value: slotValue, why: why || `${slotVar} = ${slotValue}`, at }
  updateRecord(plan.id, (r) => {
    const b = r.builds.find((x) => x.projectId === row.projectId)
    if (b) (b.slot = slot), (b.connect = connect)
  })
  return { build: row.key, slot, connect }
}

// ── The sources ─────────────────────────────────────────────────────────────

/**
 * POST …/ticket-plan/ready/amend {ticket, comment, description?,
 * acceptanceCriteria?} — one build ticket still open that the plan was copied
 * up from, amended from the decision that covers it. jTicket posts the
 * comment with a line linking the decision doc and the copy; `description`
 * and `acceptanceCriteria`, sent only where the decision changes the work,
 * replace the ticket's whole. Its status, labels, blockers and assignee are
 * never touched. A second amend of the same ticket adds another comment and
 * replaces its record. 400: not one of the sources the readying listed, or a
 * bad body; 409: the ticket is finished, the other side's, or being handed over.
 */
export function amendReadySource(planRef: string, body: { ticket?: unknown; comment?: unknown; description?: unknown; acceptanceCriteria?: unknown }) {
  const store = loadStore()
  const plan = loadPlan(store, planRef)
  assertOwnPlan(plan)
  const record = recordOf(plan)
  const ref = String(body.ticket ?? '').trim()
  const ticket = ref ? findByRef(store.tickets, ref) : undefined
  if (!ticket) throw createError({ statusCode: 400, statusMessage: `${ref || '(no ticket)'} is not a ticket — name the source by its key` })
  const problem = amendProblem(record, ticket, isFinishedStatus(ticket.status))
  if (problem) throw createError({ statusCode: problem.status, statusMessage: problem.why })
  if (isPeerOwned(ticket, shareForTicket(store, ticket))) throw createError({ statusCode: 409, statusMessage: `${ticket.key} is the other side's — it is read-only here` })
  if (ticket.transfer === 'pending') throw createError({ statusCode: 409, statusMessage: `${ticket.key} is being handed over — it is frozen until that settles` })

  const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
  if (!comment) throw createError({ statusCode: 400, statusMessage: 'comment says what the decision decided for this ticket' })
  if (comment.length > AMEND_COMMENT_MAX) throw createError({ statusCode: 400, statusMessage: `comment is over ${AMEND_COMMENT_MAX} characters — link the decision doc rather than repeat it` })
  let description: string | null = null
  if (body.description !== undefined && body.description !== null) {
    if (typeof body.description !== 'string' || !body.description.trim()) throw createError({ statusCode: 400, statusMessage: 'description is the whole rewritten description — leave it out when the decision changes nothing' })
    if (body.description.length > AMEND_DESCRIPTION_MAX) throw createError({ statusCode: 400, statusMessage: `description is over ${AMEND_DESCRIPTION_MAX} characters` })
    description = body.description.trim()
  }
  let criteria: string[] | null = null
  if (body.acceptanceCriteria !== undefined && body.acceptanceCriteria !== null) {
    if (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.some((c) => typeof c !== 'string')) throw createError({ statusCode: 400, statusMessage: 'acceptanceCriteria is the whole rewritten list of criteria' })
    criteria = (body.acceptanceCriteria as string[]).map((c) => c.trim()).filter(Boolean)
  }

  // The decision that covers it: its copy's decision doc, read now (it may have been written since the readying started).
  const source = record.sources.find((s) => s.ticketId === ticket.id)!
  const live = planSources(store, plan).find((s) => s.ticketId === ticket.id)
  const doc = live?.doc ?? (source.docKey ? { docKey: source.docKey, url: '' } : null)
  const copyKey = live?.copy.ticketKey ?? source.copyKey
  const base = JTICKET_PUBLIC
  const docLink = doc ? `[${doc.docKey}](${doc.url || `${base}/docs/${doc.docKey}`})` : ''
  const footer = `Amended by the plan [${plan.key}](${base}/projects/${plan.key})'s last step — ${doc ? `the decision ${docLink}` : 'no decision doc'}, from [${copyKey}](${base}/tickets/${copyKey}), the copy this ticket was copied up as.`
  const at = now()
  ticket.comments.push({ id: newId('cmt'), author: `${plan.key} readying`, body: `${comment}

${footer}`, createdAt: at, ...entityOwnership(shareForTicket(store, ticket)) })
  if (description !== null) ticket.description = description
  if (criteria !== null) ticket.acceptanceCriteria = criteria
  ticket.updatedAt = at

  const amend: ReadyAmend = { ticketId: ticket.id, ticketKey: ticket.key, docKey: doc?.docKey ?? '', described: description !== null || criteria !== null, at }
  plan.ticketPlanReady = { ...record, amended: [...record.amended.filter((a) => a.ticketId !== ticket.id), amend] }
  plan.updatedAt = at
  saveStore(store)
  return { ticket: ticket.key, amend, issues: readyIssues(plan.ticketPlanReady) }
}

// ── Report back, cancel ─────────────────────────────────────────────────────

/** POST …/ticket-plan/ready/report {summary?} — the session is done: the mark comes off, its summary is kept. */
export function reportPlanReady(planRef: string, body: { summary?: unknown }) {
  const plan = loadPlan(loadStore(), planRef)
  const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, READY_SUMMARY_MAX) : ''
  const ready = updateRecord(plan.id, (r) => {
    r.session = null
    r.finishedAt = now()
    if (summary) r.summary = summary
    return structuredClone(r)
  })
  return { ready, issues: readyIssues(ready) }
}

/** DELETE …/ticket-plan/ready — close the readying session's pane (best-effort) and take its mark off. What it did stays. */
export async function cancelPlanReadying(planRef: string): Promise<boolean> {
  const plan = loadPlan(loadStore(), planRef)
  if (!plan.ticketPlanReady?.session) return false
  const was = updateRecord(plan.id, (r) => {
    const s = r.session
    r.session = null
    return s
  })
  if (was?.paneId) {
    try {
      await herdrJson(['pane', 'close', was.paneId])
      invalidateHerdrState()
    } catch {
      /* already gone, or herdr down — the mark is off either way */
    }
  }
  return true
}
