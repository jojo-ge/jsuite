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
// - POST …/ready/adrs   — one ADR per decision doc; jTicket commits the same
//                         ADRs onto every build that starts now (git
//                         plumbing, nothing checked out) and pushes each, so
//                         the stacked builds take them in when they sync from
//                         upstream. Each build's commit and push is recorded.
// - POST …/ready/slot   — the slot the human picked for a build that starts
//                         now: set as the project variable the worktree guide
//                         names, then connected through the cut-and-connect
//                         path — assignSlot (server/utils/fleetSlots.ts), which
//                         any project's slot goes through. '' = no slot yet,
//                         with why.
// - POST …/ready/amend  — one build ticket still open that the plan was
//                         copied up from (Copy up, app/utils/planningWork.ts),
//                         amended from the decision that covers it: a comment
//                         linking the decision doc, the description rewritten
//                         where the decision changes the work. Never its
//                         status, labels or blockers. The amend itself is
//                         amendCopySource (server/utils/planningCopy.ts).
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
import { projectVarKeyProblem } from '../../app/utils/projectVars'
import {
  adrBuilds,
  adrFilesProblems,
  amendProblem,
  cuttingNow,
  readyingBuilds,
  readyIssues,
  readyRow,
  stackProblem,
  mergeAdrs,
  READY_SUMMARY_MAX,
  type AdrFile,
  type PlanReady,
  adrsOf,
  type ReadyAdrs,
  type ReadyAmend,
  type ReadyBuild,
  type ReadySource,
  type ReadyIssue,
} from '../../app/utils/planReady'
import { slotCandidates, type SlotChoice } from '../../app/utils/fleetSlots'
import { applyCut, cutIntegrationBranch } from './integrationCut'
import { assignSlot, slotProjects } from './fleetSlots'
import { amendCopySource } from './planningCopy'
import { branchFileClashes, commitFilesOnBranch, pushBranch } from './branchCommit'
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
  /** The builds whose branches the ADRs go on — every one that starts now and has a branch; [] = none. */
  adrBuilds: Array<{ key: string; branch: string }>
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
          const projects = slotProjects(store, plan.repo)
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
    adrBuilds: ready ? adrBuilds(ready.builds).map((b) => ({ key: b.key, branch: b.branch })) : [],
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
    adrs: previous?.adrs ?? [],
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
 * committed in one commit onto every build that starts now and each branch
 * pushed. A file already on any of those branches with other content is a 409
 * naming the build (pick another path) and nothing is committed anywhere; one
 * already there as given is left alone, so a retry commits nothing new onto a
 * branch that carries them. Each build's commit and push is recorded on the
 * plan; one that failed is recorded with its build and why, and the others go
 * ahead all the same.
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
  const targets = adrBuilds(record.builds)
  if (!targets.length) throw createError({ statusCode: 409, statusMessage: `no build of ${plan.key} that starts now has an integration branch for the ADRs to go on` })
  const builds = targets.map((t) => ({ target: t, build: findByRef(store.projects, t.projectId) ?? null }))

  // Refuse a clash before writing onto any branch, so a retry with other paths doesn't leave two sets behind.
  const clashes: string[] = []
  for (const { target, build } of builds) {
    if (!build) continue
    const paths = await branchFileClashes(resolveRepoDir(build.repo), target.branch, files)
    if (paths.length) clashes.push(`already on ${target.branch} (${target.key}) with other content: ${paths.join(', ')}`)
  }
  if (clashes.length) throw createError({ statusCode: 409, statusMessage: `${clashes.join('; ')} — give those ADRs other paths`, data: { problems: clashes } })

  const fileRows = files.map((f) => ({ path: f.path, docKey: f.doc.toUpperCase() }))
  const results: AdrBuildResult[] = []
  for (const { target, build } of builds) {
    const previous = adrsOf(record, target.key)
    const entry: ReadyAdrs = { projectKey: target.key, branch: target.branch, commit: '', pushed: false, why: '', files: fileRows, at: now() }
    if (!build) {
      entry.why = `not committed onto ${target.branch}: ${target.key} is gone`
      results.push({ adrs: entry, written: [], unchanged: [] })
      continue
    }
    const repo = resolveRepoDir(build.repo)
    const message = [`${build.key} docs(adr): the decisions of the plan ${plan.key}`, '', ...files.map((f) => `- ${f.path} — ${f.doc}`)].join('\n')
    const outcome = await commitFilesOnBranch(repo, target.branch, files, message)
    if (!outcome.ok) entry.why = `not committed onto ${target.branch}: ${outcome.detail}`
    else {
      // A retry commits nothing new: the branch keeps the commit that first carried them.
      entry.commit = outcome.commit || (previous?.branch === target.branch ? previous.commit : '')
      const push = await pushBranch(repo, target.branch)
      entry.pushed = push.ok
      if (push.ok) forgetRepoGithub(repo)
      else entry.why = `committed onto ${target.branch}, but ${push.why} — the builds stacked on ${target.key} get the ADRs once it is pushed`
    }
    results.push({ adrs: entry, written: outcome.ok ? outcome.written : [], unchanged: outcome.ok ? outcome.unchanged : [] })
  }
  const adrs = updateRecord(plan.id, (r) => {
    r.adrs = mergeAdrs(r.adrs, results.map((x) => x.adrs), adrBuilds(r.builds))
    return structuredClone(r.adrs)
  })
  const ok = (x: AdrBuildResult) => !x.adrs.why && x.adrs.pushed
  return {
    ok: results.every(ok),
    adrs,
    builds: results.map((x) => ({ key: x.adrs.projectKey, branch: x.adrs.branch, ok: ok(x), written: x.written, unchanged: x.unchanged })),
  }
}

/** One build's round of POST …/ready/adrs: what it records, and which files it wrote or found there. */
interface AdrBuildResult {
  adrs: ReadyAdrs
  written: string[]
  unchanged: string[]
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
  const store = loadStore()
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

  // The build keeps the plan's codebase: its fleet is the plan's.
  const assigned = await assignSlot(
    { id: row.projectId, key: row.key, repo: plan.repo },
    { slotVar: String(body.slotVar ?? ''), value, connect: true, noFleetHint: 'set value "" with why' },
  )
  const connect = assigned.connect!
  const slot = { value: assigned.slot.value, why: why || `${assigned.slot.slotVar} = ${assigned.slot.value}`, at }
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
  // Only the sources this readying listed; the rest of the rules are amendCopySource's.
  const problem = amendProblem(record, ticket, isFinishedStatus(ticket.status))
  if (problem) throw createError({ statusCode: problem.status, statusMessage: problem.why })

  // The decision that covers it: its copy's decision doc, read now (it may have been written since the readying started).
  const source = record.sources.find((s) => s.ticketId === ticket.id)!
  const live = planSources(store, plan).find((s) => s.ticketId === ticket.id)
  const doc = live?.doc ?? (source.docKey ? { docKey: source.docKey, url: '' } : null)
  const copyKey = live?.copy.ticketKey ?? source.copyKey
  const base = JTICKET_PUBLIC
  const docLink = doc ? `[${doc.docKey}](${doc.url || `${base}/docs/${doc.docKey}`})` : ''
  const footer = `Amended by the plan [${plan.key}](${base}/projects/${plan.key})'s last step — ${doc ? `the decision ${docLink}` : 'no decision doc'}, from [${copyKey}](${base}/tickets/${copyKey}), the copy this ticket was copied up as.`
  const at = now()
  const done = amendCopySource(store, ticket, body, { footer, author: `${plan.key} readying` }, at)
  if (!done.ok) throw createError({ statusCode: done.status, statusMessage: done.error })

  const amend: ReadyAmend = { ticketId: ticket.id, ticketKey: ticket.key, docKey: doc?.docKey ?? '', described: done.described, at }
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
