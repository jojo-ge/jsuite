// A plan's review of its own spec and ticket plan — run from the plan's
// Ticket plan tab (and its Review tab) before Approve, never by a separate
// project. Plan review projects (mode 'planreview') did this once, put in a
// graph before the builds; the mode is retired and none are made any more.
//
// It runs on the PR review's engine: ONE agreement review — 2–4 reviewers,
// then a consensus session that keeps what every reviewer raised, verifies
// each finding and judges whether the builds can run as planned — with the
// review's subject set to the plan (ReviewSubject in reviewTypes.ts): no diff,
// no branch, no worktree. Each reviewer reads the plan through jTicket (its
// decisions, docs — the spec among them — and the ticket plan) and the code
// read-only in the main checkout, following /jplan-review. jTicket files the
// findings on the plan itself, as HITL decision tickets
// (fileAgreementFindings in server/utils/reviewTickets.ts).
//
// What the plan remembers is one record per review it started
// (`project.planReview.runs`). Approve reads them to warn when the ticket plan
// was never reviewed, or was reviewed before its latest draft — it never
// refuses (planReviewApproveState). Pure: no Nuxt, no I/O —
// tests/planReview.test.ts. The store side is server/utils/planReview.ts.
import { REVIEW_REVIEWERS_MAX, REVIEW_REVIEWERS_MIN, REVIEW_RUNS_CAP, reviewerCount, type PrReviewRunStatus } from './prReview'
import type { Review } from './reviewTypes'

/** One review of the plan, oldest first on the project. */
export interface PlanReviewRun {
  /** 1-based: the project's nth review. */
  n: number
  status: PrReviewRunStatus
  /** The review's key (its room is /reviews/<key>). */
  reviewKey: string
  /** The consensus session's verdict, once it is back. */
  verdict?: string
  /** What the plan's ticket plan held when the review started — so a rerun's briefing can tell the plan moved on. */
  drafts: number
  builds: number
  startedAt: string
  endedAt: string
}

/** The whole plan review record (project.planReview): on a plan, `planProjectId` is the plan itself (a retired plan review project named the plan it read). */
export interface PlanReview {
  planProjectId: string
  runs: PlanReviewRun[]
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0)

/** Whatever came off the wire or the disk, made safe — null when it isn't a record at all. */
export function coercePlanReview(raw: any): PlanReview | null {
  if (!raw || typeof raw !== 'object') return null
  const runs: PlanReviewRun[] = (Array.isArray(raw.runs) ? raw.runs : [])
    .filter((r: any) => r && typeof r === 'object' && str(r.reviewKey))
    .map((r: any) => ({
      n: Number.isInteger(r.n) && r.n > 0 ? r.n : 1,
      status: r.status === 'running' || r.status === 'done' ? r.status : 'stopped',
      reviewKey: str(r.reviewKey),
      ...(str(r.verdict) ? { verdict: str(r.verdict) } : {}),
      drafts: count(r.drafts),
      builds: count(r.builds),
      startedAt: str(r.startedAt),
      endedAt: str(r.endedAt),
    }))
  return { planProjectId: str(raw.planProjectId), runs: runs.slice(-REVIEW_RUNS_CAP) }
}

/** What the plan's review is doing right now: one out, or nothing. */
export const planReviewRunState = (r: PlanReview | null | undefined): 'running' | 'idle' => (r?.runs.at(-1)?.status === 'running' ? 'running' : 'idle')

/** The verdict of the last review that came back with one ('' = none yet). */
export function planReviewVerdict(r: PlanReview | null | undefined): string {
  return [...(r?.runs ?? [])].reverse().find((x) => x.status === 'done' && x.verdict)?.verdict ?? ''
}

/** A (retired) plan review project is done once its last review came back — never from ticket counts (finding tickets stay open until they are settled). */
export const planReviewDone = (r: PlanReview | null | undefined): boolean => r?.runs.at(-1)?.status === 'done'

// ── Before Approve ──────────────────────────────────────────────────────────

/**
 * Where the plan's review stands against the ticket plan as it is now:
 *   none     no review has come back (none started, or every one stopped)
 *   running  one is out
 *   stale    the last one that came back started before the latest change to
 *            the spec or a draft (`changedAt`)
 *   current  the last one that came back read the ticket plan as it is
 */
export type PlanReviewApproveStatus = 'none' | 'running' | 'stale' | 'current'

export interface PlanReviewApproveState {
  status: PlanReviewApproveStatus
  /** The review this is about — the one out, else the last one that came back; null when there is none. */
  run: PlanReviewRun | null
  /** How many reviews the plan has started. */
  runs: number
  /** What Approve says first, '' when the review is current. A warning only: Approve never refuses for it. */
  warning: string
}

/** The plan's review as the Ticket plan tab reads it (GET …/ticket-plan's `review`): where it stands, and the finding tickets it filed on the plan. */
export interface PlanReviewView extends PlanReviewApproveState {
  findings: { open: number; total: number }
}

/**
 * The plan's review as Approve reads it. `changedAt` is the newest change to
 * what a review reads — the plan's docs' and every draft's updatedAt ('' =
 * nothing yet; planReviewChangedAt). A draft deleted since is
 * not seen; approving some builds moves their drafts out without making the
 * rest stale.
 */
export function planReviewApproveState(r: PlanReview | null | undefined, changedAt: string): PlanReviewApproveState {
  const runs = r?.runs ?? []
  const last = runs.at(-1) ?? null
  const done = [...runs].reverse().find((x) => x.status === 'done') ?? null
  if (last?.status === 'running') {
    return { status: 'running', run: last, runs: runs.length, warning: `The plan's review ${last.reviewKey} is still running — approving now goes ahead without its findings.` }
  }
  if (!done) {
    return { status: 'none', run: null, runs: runs.length, warning: "The ticket plan hasn't been reviewed — approving goes ahead without a review of its spec and drafts." }
  }
  if (changedAt && changedAt > done.startedAt) {
    return { status: 'stale', run: done, runs: runs.length, warning: `The last review (${done.reviewKey}) read an older draft — the spec or the drafts changed after it started.` }
  }
  return { status: 'current', run: done, runs: runs.length, warning: '' }
}

// ── Starting a review ───────────────────────────────────────────────────────

/** The plan, as the start decision reads it. */
export interface PlanUnderReview {
  key: string
  title: string
  mode: string
  repo: string
  share?: { side: string } | null
  /** Draft tickets of its ticket plan, and the builds (proposed or real) in its graph. */
  drafts: number
  builds: number
  /** Docs on the plan (the spec is one labelled `spec`). */
  docs: number
  /** A /jplan-to-jtickets session is still writing its ticket plan. */
  drafting: boolean
}

export interface StartRefusal {
  status: 400 | 404 | 409
  message: string
}

/**
 * Why Start review can't dispatch on this plan, or null when it can. A
 * review still out is the caller's to check (it asks the review itself).
 *
 * A plan with nothing to read — no ticket plan and no doc — is refused: three
 * Opus reviewers over an empty plan is money spent on nothing. A plan still
 * being drafted is refused too: the reviewers would read it half-written.
 */
export function planReviewStartProblem(input: { plan: PlanUnderReview; reviewers?: unknown }): StartRefusal | null {
  const { plan } = input
  if (plan.mode !== 'plan') return { status: 409, message: `${plan.key} is not a plan project — a plan reviews its own spec and ticket plan` }
  if (plan.share && plan.share.side !== 'creator') return { status: 409, message: `${plan.key} is shared with you — only its creator's side runs its review` }
  if (reviewerCount(input.reviewers) === null) {
    return { status: 400, message: `reviewers must be ${REVIEW_REVIEWERS_MIN}…${REVIEW_REVIEWERS_MAX} — an agreement review needs at least two to agree` }
  }
  if (!plan.repo.trim()) return { status: 409, message: `${plan.key} has no repo — the reviewers read the code the plan changes; set the plan's repo first` }
  if (plan.drafting) return { status: 409, message: `a session is still drafting ${plan.key}'s ticket plan — review it once that session reports back` }
  if (!plan.drafts && !plan.builds && !plan.docs) {
    return { status: 409, message: `${plan.key} has no ticket plan and no docs yet — draft its ticket plan (its Ticket plan tab) before reviewing it` }
  }
  return null
}

// ── The reviewer's hand-off ─────────────────────────────────────────────────

/** The acceptance criterion a plan's review finding carries: it is a decision, made on the plan. */
export const PLAN_FINDING_ACCEPTANCE = "The decision is made and written in this ticket's resolution, and the spec and the ticket plan are revised to match"

/**
 * A plan review reviewer's prompt — the plan branch of reviewerPrompt
 * (server/utils/reviewHerdr.ts), which passes the report skill's path. One
 * line: herdr submits it as typed input. The slash command is the first
 * token, or claude never runs the skill.
 */
export function planReviewerPrompt(review: Pick<Review, 'key' | 'subject' | 'reviewers' | 'workdir' | 'project' | 'context'>, n: number, reportSkill: string): string {
  const r = review.reviewers.find((x) => x.n === n)!
  const plan = review.subject!.projectKey
  const title = (review.subject!.title || plan).replace(/[\r\n]+/g, ' ')
  const api = 'http://localhost:43000/api'
  return [
    `/jplan-review ${plan} — you are reviewer ${n} of the plan review ${review.key}: the jTicket plan project ${plan} ("${title}") and its ticket plan, before any of its builds run. Use the GLOBAL skill (~/.claude/skills/jplan-review).`,
    `There is no diff and no branch: read the plan through jTicket with jt — the project (GET ${api}/projects/${plan}), its tickets with their resolutions, its docs (the spec is the one labelled spec; GET ${api}/docs?projectId=${plan}) and its ticket plan (GET ${api}/projects/${plan}/ticket-plan: the proposed builds and their notes, the draft tickets and blockers).`,
    `Read the code the plan changes in this checkout (${review.workdir}) — read-only: it is the codebase's main checkout, so read files and run read-only git commands, nothing that writes.`,
    ...(review.context?.brief
      ? [`Read the review brief first: jTicket doc ${review.context.brief} (GET ${api}/docs/${review.context.brief}) — its focus areas are where to look hardest, not the only places to look.`]
      : []),
    `Report only — never edit the plan, its tickets or its docs, never file tickets, never change the code; jTicket files the agreed findings on ${plan} as decision tickets once the consensus session hands them back.`,
    'Every finding names the build, ticket or decision it concerns. End with an approvability verdict — approve, approve-with-nits, request-changes or needs-discussion: whether the builds can run as planned — in the dump\'s APPROVAL line (the report skill says how).',
    'Work unattended: do not stop to ask questions — where the plan is silent, say so as a finding.',
    `When the review is complete, publish it: read ${reportSkill} and follow it with review=${review.key} reviewer=${n} doc=${r.docKey}.`,
  ].join(' ')
}
