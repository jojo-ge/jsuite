// A plan's review of its own spec and ticket plan, server side — starting it,
// and what Approve reads of it. The shapes and rules are app/utils/planReview.ts.
//
// The review is the PR review's agreement review with the subject set to the
// plan (createReview's `subject`) and the plan as its project: no fetch, no
// branch, no worktree — the sessions run in the codebase's main checkout and
// read the plan through jTicket, and the consensus session's findings are
// filed on the plan as decision tickets (fileAgreementFindings).
import { basename } from 'node:path'
import {
  coercePlanReview,
  planReviewApproveState,
  planReviewStartProblem,
  type PlanReview,
  type PlanReviewApproveState,
  type PlanReviewRun,
  type PlanUnderReview,
} from '../../app/utils/planReview'
import { REVIEW_RUNNER, REVIEW_RUNS_CAP, reviewerCount } from '../../app/utils/prReview'
import { graphOfProject, type PlanFact } from '../../app/utils/graphs'
import { isDraftTicket } from '../../app/utils/ticketDraft'
import { findByRef } from './ids'
import { modelIdFor } from './models'
import { readReview, sanitizeReviewKey } from './reviewStore'
import { createReview } from './reviewActions'
import { settlePrReviewRun } from './prReview'
import { resolveRepoDir } from './github'
import { loadStore, now, saveStore, type Project, type Store } from './store'

/** The label the plan's spec doc carries (jplan-to-jtickets writes it). */
export const SPEC_LABEL = 'spec'

/** The plan's spec doc — its newest `spec`-labelled doc — or undefined. */
export function specDocOf(store: Store, planId: string) {
  return store.docs.filter((d) => d.projectId === planId && d.labels.includes(SPEC_LABEL)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
}

/** What a plan's ticket plan and spec hold — for graph briefings, and the start decision. */
export function planFactOf(store: Store, plan: Project): PlanFact {
  const graph = graphOfProject(store.graphs, plan.id)?.graph ?? null
  // Every build in the plan's graph, approved ones included: an approved build
  // has left the ticket plan's draft list, not the plan.
  const builds = (graph?.nodes ?? []).filter((n) => n.mode === 'standard')
  return {
    drafts: store.tickets.filter((t) => t.projectId === plan.id && isDraftTicket(t)).length,
    builds: builds.length,
    proposedBuilds: builds.filter((n) => !n.projectId).length,
    specDoc: specDocOf(store, plan.id)?.key ?? null,
    drafting: !!plan.ticketPlanBuild,
  }
}

/** The plan as the start decision reads it. */
export function planUnderReview(store: Store, plan: Project): PlanUnderReview {
  const fact = planFactOf(store, plan)
  return {
    key: plan.key,
    title: plan.title,
    mode: plan.mode,
    repo: plan.repo,
    share: plan.share,
    drafts: fact.drafts,
    builds: fact.builds,
    docs: store.docs.filter((d) => d.projectId === plan.id).length,
    drafting: fact.drafting,
  }
}

/**
 * The newest change to what the plan's review reads and Approve moves: its
 * docs (the spec and the decision docs) and its drafts ('' = none yet). Not
 * seen: a draft deleted since, and edits to the proposed builds' nodes (the
 * graph keeps no per-node stamp, and approving one build re-saves it).
 */
export function planReviewChangedAt(store: Store, plan: Project): string {
  const stamps = [
    ...store.docs.filter((d) => d.projectId === plan.id).map((d) => d.updatedAt),
    ...store.tickets.filter((t) => t.projectId === plan.id && isDraftTicket(t)).map((t) => t.updatedAt),
  ]
  return stamps.reduce((a, b) => (b > a ? b : a), '')
}

/** Where the plan's review stands against its ticket plan as it is now — what Approve warns about. */
export function planReviewStateOf(store: Store, plan: Project): PlanReviewApproveState {
  return planReviewApproveState(plan.planReview, planReviewChangedAt(store, plan))
}

/** The plan project `ref`, or a 404/409. Gives it an empty review record when it has none. */
function planProject(store: Store, ref: string | undefined): Project & { planReview: PlanReview } {
  const project = findByRef(store.projects, ref)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  if (project.mode !== 'plan') throw createError({ statusCode: 409, statusMessage: `${project.key} is not a plan project — a plan reviews its own spec and ticket plan` })
  project.planReview ??= coercePlanReview({ planProjectId: project.id })!
  return project as Project & { planReview: PlanReview }
}

// ── The review ──────────────────────────────────────────────────────────────

const startsInFlight = new Set<string>()

/**
 * Start / Rerun review on a plan (POST /api/projects/:id/reviews — the Ticket
 * plan tab's button and the Review tab's): ONE agreement review of the plan's
 * spec and ticket plan — `reviewers` (2…4, default 3) on Opus 5.6 high, every
 * agreed finding adversarially verified, no diff. The consensus session hands
 * the findings and the verdict back; the server files them on the plan as
 * HITL decision tickets (a rerun matches the open ones). 409 while the last
 * review is still out.
 */
export async function startPlanReview(projectId: string, reviewers?: unknown): Promise<{ key: string; path: string; run: PlanReviewRun }> {
  let store = loadStore()
  let plan = planProject(store, projectId)
  const refused = planReviewStartProblem({ plan: planUnderReview(store, plan), reviewers })
  if (refused) throw createError({ statusCode: refused.status, statusMessage: refused.message })
  const count = reviewerCount(reviewers)!
  const id = plan.id
  if (startsInFlight.has(id)) throw createError({ statusCode: 409, statusMessage: `${plan.key}'s review is already starting` })
  startsInFlight.add(id)
  try {
    const last = plan.planReview.runs.at(-1)
    if (last?.status === 'running') {
      // The record says a review is out — ask the review itself.
      const review = last.reviewKey ? await readReview(sanitizeReviewKey(last.reviewKey)) : null
      if (review && (review.status === 'reviewing' || review.status === 'triaging')) {
        throw createError({ statusCode: 409, statusMessage: `${plan.key}'s review ${review.key} is still ${review.status} — wait for it, or retry a stuck reviewer from the Review tab` })
      }
      if (review) settlePrReviewRun(review.key, 'done', review.assessment?.verdict)
      else if (last.reviewKey) settlePrReviewRun(last.reviewKey, 'stopped')
      store = loadStore()
      plan = planProject(store, id)
    }
    const fact = planFactOf(store, plan)
    const n = (plan.planReview.runs.at(-1)?.n ?? 0) + 1
    const res = await createReview({
      repoPath: resolveRepoDir(plan.repo),
      subject: { kind: 'plan', projectKey: plan.key },
      title: `${plan.key} · plan review ${n} · ${basename(plan.repo.trim()) || plan.title}`,
      reviewers: count,
      project: plan.key,
      agreement: { loop: n },
      verify: true,
      model: modelIdFor(REVIEW_RUNNER.model),
      effort: REVIEW_RUNNER.effort,
    })

    const at = now()
    const started: PlanReviewRun = { n, status: 'running', reviewKey: res.key, drafts: fact.drafts, builds: fact.builds, startedAt: at, endedAt: '' }
    store = loadStore()
    plan = planProject(store, id)
    plan.planReview.runs = [...plan.planReview.runs, started].slice(-REVIEW_RUNS_CAP)
    plan.updatedAt = at
    saveStore(store)
    return { ...res, run: started }
  } finally {
    startsInFlight.delete(id)
  }
}
