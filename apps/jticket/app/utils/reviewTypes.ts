// The j-review format — shared by the review engine in server/ (store,
// watcher, herdr dispatch; server files import this relatively) and the UI.
// The engine was jReview's server; it runs inside jTicket now, over the same
// .data/jreview/ records.
//
// A review is one run over one repo: up to MAX_REVIEWERS herdr claude sessions
// each run the global /code-review skill and publish their report as a
// jExplain document at a pre-assigned key in the shared pool. jReview watches
// those keys; when every reviewer's document has landed it dispatches one
// triage session, which dedupes the findings, publishes a triage document and
// POSTs the merged findings back here.
//
// EVERY review belongs to one jTicket project, and its findings are tickets on
// that project's board — there are no standalone reviews, and nothing is ever
// split into a new project (app/utils/reviewFindings.ts has the rules). The
// three kinds differ in who files them:
//
// A TRIAGE review (jTicket's Review tab) — the human adds findings to the
// project as tickets, a few at a time if they like. No agent does it.
//
// A CONSENSUS review (jTicket's auto loop) skips all of that: once every
// reviewer is in, a consensus session keeps only the findings every reviewer
// raised and hands them back; the server files each into the caller's jTicket
// project as a ticket — or updates the open finding ticket it matches — and
// jReview records just the ticket keys — no triage document, no findings.
//
// An AGREEMENT review (a PR review project's Review tab) filters the same way —
// only what every reviewer raised survives — but hands the agreed findings
// back here as findings, with an approvability assessment. The server files
// each one on the project as a ticket as it lands (a rerun matches the
// project's open finding tickets rather than duplicating them). The pull
// request is someone else's and is never changed; the human reads the
// findings in jTicket's Review tab and picks which finding tickets to post to
// the PR (always as a COMMENT review — jReview never approves), and may have
// them fixed locally on the project's mirror of the PR head (the board, the
// jButton). A plan review's finding tickets are record-only.
//
// Any consensus or agreement review may ask for ADVERSARIAL VERIFICATION
// (`verify`): before anything is filed or handed back, the consensus session
// sends one skeptic per agreed finding to try to refute it against the code;
// refuted findings are dropped, the rest carry the verdict.
//
// A finding that LOSES THE VOTE (not every reviewer raised it) is not always
// dropped. Silence is not disagreement: the other reviewers may only have
// missed it. A `high` or `critical` one goes to a PROVER, a subagent of the
// consensus session that proves or refutes it against the code. A proved one
// is filed like an agreed finding, with its proof and its fix. One the prover
// could not settle is kept for later: a `reproduce` ticket in the codebase's
// Pre-deploy project (a consensus review), or a finding the human reads (an
// agreement review). A `medium` one stays on the review as a record. The
// review keeps what became of each in `undecided` (UndecidedFinding).

export const MAX_REVIEWERS = 4
/** The reviewer count when the caller doesn't ask for one. */
export const DEFAULT_REVIEWERS = 4

/** claude's `--effort` levels, as a caller may pin a review's sessions to. */
export const REVIEW_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number]

/**
 * Which pass a consensus review is. 'consensus' (the default): only findings
 * every reviewer raised become tickets. 'architecture': ONE architectural &
 * technical reviewer (the global /jarch-review skill) whose `architecture`
 * findings are all filed as fix tickets — mandatory — and whose `technical`
 * ones are filed as advisory (HITL) tickets the loop leaves alone, but for a
 * proven bug, which is mandatory too.
 */
export type ReviewPass = 'consensus' | 'architecture'

/**
 * What a review reads, when it isn't a diff. Unset (every review but a plan
 * review's): `branch` against `base` in `workdir`. 'plan': a plan project's
 * map, decisions, spec and ticket plan (a plan review project's review) — no
 * diff, no branch, no worktree: the reviewers read the plan through jTicket
 * and the code read-only in the codebase's main checkout, so `branch` and
 * `base` are '' and `pr` is null. Always an agreement review.
 */
export interface ReviewSubject {
  kind: 'plan'
  /** The plan project under review (PROJ-n), and its title when the review started. */
  projectKey: string
  title: string
}

/** A review of a plan, not of a diff. */
export const isPlanReview = (r: { subject?: ReviewSubject | null } | null | undefined): boolean => r?.subject?.kind === 'plan'

/** What a review reads, in one line: "plan PROJ-3", or "<base>...<branch>" (a full sha base shortened). */
export function reviewTargetLabel(r: { subject?: ReviewSubject | null; base: string; branch: string }): string {
  if (r.subject?.kind === 'plan') return `plan ${r.subject.projectKey}`
  return `${r.base.length === 40 ? r.base.slice(0, 10) : r.base}...${r.branch}`
}

/** What the reviewers read before the diff. */
export interface ReviewContext {
  /** jTicket docs (DOC-n) — e.g. the run plan's slice report. */
  docs?: string[]
  /** An earlier review of the same diff (the architectural pass): its reports are handed over, its findings already fixed. */
  review?: string
  /** The review brief (a jTicket DOC-n) every reviewer reads first — the same brief for all of them. Nothing in jTicket sends one today. */
  brief?: string
  /** jTicket check tickets (TICK-n) run against this code before the review — their resolutions say what was run and what failed. */
  checks?: string[]
}

/**
 * Set on an agreement review (see the header): findings every reviewer raised
 * are handed back as findings and filed on the project as tickets
 * (record-only on a plan review project). `considered`/`kept` are the consensus session's counts.
 */
export interface ReviewAgreement {
  /** Which of the project's reviews this is (1-based), for titles. */
  loop?: number
  considered?: number
  kept?: number
}

/** What the consensus session says about merging the code under review. A recommendation only — nothing acts on it. */
export type ApprovalVerdict = 'approve' | 'approve-with-nits' | 'request-changes' | 'needs-discussion'
export const APPROVAL_VERDICTS: ApprovalVerdict[] = ['approve', 'approve-with-nits', 'request-changes', 'needs-discussion']

export interface ReviewAssessment {
  verdict: ApprovalVerdict
  /** Markdown, a short paragraph: why. */
  summary: string
  /** What stands between the PR and approval (empty when it's approvable). */
  blockers: string[]
  /** Each reviewer's own verdict, by slot. */
  reviewerVerdicts?: Array<{ n: number; verdict: ApprovalVerdict }>
}

/** One "Post to PR" press — a COMMENT review on GitHub, posted with the human's gh auth. */
export interface ReviewPrPost {
  at: string
  /** The GitHub review's html_url. */
  url: string
  findingIds: string[]
  /** The finding tickets that were picked (posts from before findings were posted by ticket have none). */
  ticketKeys?: string[]
  /** How many went as inline comments (the rest are in the review body). */
  inline: number
}

export type ReviewStatus =
  /** Reviewers dispatched or running; waiting on their documents. */
  | 'reviewing'
  /** Every reviewer is finished; the triage (or consensus) session is running. */
  | 'triaging'
  /** Merged findings are in: a triage review waits on the human's Add button; an agreement review's are already tickets. */
  | 'triaged'
  /** A triage review's findings were added to its project (or, for a consensus review, filed into the caller's). */
  | 'ticketed'

export type ReviewerStatus =
  /** Not yet handed to herdr (dispatch is sequential, a few seconds each). */
  | 'queued'
  /** claude is running in its herdr pane. */
  | 'running'
  /** Its jExplain document is in the pool. */
  | 'done'
  /** Dispatch failed — `error` says why, the page offers a retry. */
  | 'failed'
  /** The human gave up on it; triage goes ahead without it. */
  | 'skipped'

export interface Reviewer {
  /** 1-based slot. */
  n: number
  /** Pre-assigned key in the shared document pool — its appearance means done. */
  docKey: string
  status: ReviewerStatus
  agent?: string
  tabId?: string
  paneId?: string
  error?: string
  dispatchedAt?: string
  doneAt?: string
}

export type TriageStatus = 'waiting' | 'running' | 'done' | 'failed'

export interface Triage {
  docKey: string
  status: TriageStatus
  agent?: string
  tabId?: string
  error?: string
  dispatchedAt?: string
  doneAt?: string
}

export type Severity = 'critical' | 'high' | 'medium' | 'low'
export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low']

/** One deduplicated finding, as the triage session POSTs it. */
export interface Finding {
  /** Stable within the review: f1, f2, … */
  id: string
  title: string
  severity: Severity
  /** Short kebab-case slug: correctness, standards, spec, security, … */
  category: string
  file?: string
  line?: number
  /** One-sentence statement of the defect. */
  summary: string
  /** Markdown: what's wrong, the failure scenario, the suggested fix. */
  detail: string
  /** Reviewer slots that raised it — more than one means it was a duplicate. */
  reviewers: number[]
  /** The jTicket ticket this finding is — added by the human (triage), or filed as it landed (agreement). */
  ticketKey?: string
  /** Agreement review: whether the PR introduced it ('in') or it was there before ('out'). */
  scope?: 'in' | 'out'
  /** Adversarial verification's verdict (refuted findings never reach here). */
  verdict?: 'confirmed' | 'plausible'
  /** One line: the evidence the verifier found. */
  verification?: string
  /** When it was posted to the PR — a mirror of its ticket's stamp (`ticket.finding.postedAt`). */
  postedAt?: string
}

/**
 * What became of a finding that lost the vote:
 *   proved    a prover proved it: it is a ticket, with the proof and the fix
 *   deferred  a prover could neither prove nor refute it: kept for later, as
 *             a ticket that asks for the proof
 *   refuted   a prover refuted it: dropped, with the evidence
 *   recorded  nobody tried to prove it (a `medium`): a record, no ticket
 */
export type UndecidedFate = 'proved' | 'deferred' | 'refuted' | 'recorded'
export const UNDECIDED_FATES: UndecidedFate[] = ['proved', 'deferred', 'refuted', 'recorded']

/** A finding that not every reviewer raised, and what became of it. A `low` one is dropped with no record. */
export interface UndecidedFinding {
  title: string
  severity: Severity
  category: string
  file?: string
  line?: number
  /** The reviewer slots that raised it: never all of them. */
  reviewers: number[]
  fate: UndecidedFate
  /** One line: the prover's evidence, or why it stays a record. */
  note: string
  /** The ticket it became (proved), or the ticket that keeps it for later (deferred). */
  ticketKey?: string
}

export interface ReviewTickets {
  projectKey: string
  ticketKeys: string[]
  createdAt: string
}

/**
 * Set when another app (jTicket's auto loop) asked for a consensus review: only
 * findings every reviewer raised become tickets, filed straight into
 * `projectKey` by the consensus session.
 */
export interface ReviewConsensus {
  projectKey: string
  /** The auto-loop iteration that asked, for ticket labels and titles. */
  loop?: number
  /** Distinct findings the consensus session weighed — `kept` of them agreed. */
  considered?: number
  kept?: number
  /**
   * The open finding tickets this review's findings matched, when the server
   * filed them (the hand-back's `findings`) — updated in place, not filed
   * again. They are in `tickets.ticketKeys` too.
   */
  matched?: string[]
}

/** An open pull request, as `gh pr list` reports it. */
export interface PullRequest {
  number: number
  title: string
  url: string
  /** The PR's target branch — for a stacked PR, its parent branch. */
  baseRefName: string
  headRefName: string
  isDraft: boolean
}

export interface Review {
  format: 'j-review'
  version: 1
  key: string
  title: string
  /** Absolute path of the reviewed repo (the codebase jTicket files tickets under). */
  repoPath: string
  /** The branch under review — `HEAD` in `workdir`. */
  branch: string
  /** The open PR for `branch` when the review started, if any. */
  pr: PullRequest | null
  /** Set when the review reads something other than a diff — see ReviewSubject. */
  subject?: ReviewSubject
  /** The code-review skill's fixed point (the target): the diff is `<base>...HEAD`. */
  base: string
  /**
   * Every herdr session's cwd: the repo itself when `branch` is what's checked
   * out there, else a detached worktree — under the codebase's worktree root
   * (its jTicket worktree guide) or .data/jreview/worktrees/<key>.
   */
  workdir: string
  /** True when `workdir` is a worktree jReview made (and removes on delete). */
  worktree: boolean
  /**
   * The codebase's worktree guide URL on jTicket, when it had one as the
   * worktree was made — reviewers set the checkout up from it if they need to
   * run anything.
   */
  worktreeGuide?: string
  status: ReviewStatus
  workspaceId?: string
  /**
   * When the watcher closed the review's herdr panes, once triage (or
   * consensus) landed. Unset while a session in them is still busy.
   */
  panesClosedAt?: string
  /** When the watcher removed the worktree it made (`worktree`), after the panes closed. */
  worktreeRemovedAt?: string
  reviewers: Reviewer[]
  triage: Triage
  findings: Finding[]
  tickets: ReviewTickets | null
  /** The findings that lost the vote and are on record, each with its fate. Set by the consensus session's hand-back. */
  undecided?: UndecidedFinding[]
  consensus?: ReviewConsensus
  /** An agreement review — see ReviewAgreement. Always carries `project`. */
  agreement?: ReviewAgreement
  /** Adversarial verification of every agreed finding before it's filed or handed back. */
  verify?: boolean
  /** The review skill the reviewers ran when it was the codebase's own (agreement reviews), e.g. 'code-review' from <repo>/.claude/skills. Unset = the global /code-review. */
  reviewSkill?: string
  /** The commit HEAD was when the review started — what PR comments anchor to. */
  headSha?: string
  /**
   * The PR's own head at that moment, set only when it differs from
   * `headSha`: a PR review project's branch carrying local fixes on top of
   * the PR. GitHub knows this commit and not `headSha`, so a post anchors to it.
   */
  prHeadSha?: string
  /** The consensus session's approvability assessment (agreement reviews). */
  assessment?: ReviewAssessment
  /** Every Post to PR press, oldest first. */
  prPosts?: ReviewPrPost[]
  /** Which pass this is — see ReviewPass. Unset = consensus. */
  pass?: ReviewPass
  /** The claude model id the reviewers run on (default REVIEW_MODEL) and their effort (default the CLI's). */
  model?: string
  effort?: ReviewEffort
  context?: ReviewContext
  /**
   * The jTicket project this review belongs to — every review has one (a
   * consensus review's is `consensus.projectKey`; only records from before
   * that rule have neither). Its findings are tickets there, and the finished
   * review opens on that project's Review tab.
   */
  project?: string
  createdAt: string
  updatedAt: string
}

export interface ReviewMeta {
  key: string
  title: string
  repoPath: string
  branch: string
  prNumber?: number
  base: string
  status: ReviewStatus
  findingCount: number
  /** Findings already added to jTicket as tickets. */
  ticketedCount: number
  reviewersDone: number
  reviewerCount: number
  projectKey?: string
  /** The jTicket project the review belongs to (`Review.project`). */
  project?: string
  consensus?: boolean
  /** An agreement review (a PR review project's, or a plan review project's). */
  agreement?: boolean
  /** A plan review's subject — the plan project it read (no branch, no base). */
  subject?: ReviewSubject
  /** The approvability verdict, once the consensus session handed it back. */
  verdict?: ApprovalVerdict
  /** The auto-loop iteration that asked, for a consensus review. */
  loop?: number
  createdAt: string
  updatedAt: string
}

/** A jTicket project key — PROJ-n. */
export const PROJECT_KEY_SHAPE = /^[A-Za-z][A-Za-z0-9]*-\d+$/

/**
 * A triage review's findings that can still become tickets. A review split before findings
 * carried `ticketKey` recorded only the ticket keys, not which findings were
 * picked — treat it as fully split, or a second press would duplicate them.
 */
export function unticketedFindings(review: Pick<Review, 'findings' | 'tickets'>): Finding[] {
  const legacySplit = !!review.tickets?.ticketKeys.length && !review.findings.some((f) => f.ticketKey)
  return legacySplit ? [] : review.findings.filter((f) => !f.ticketKey)
}

/** Reviewers that no longer hold up triage. */
export const reviewerSettled = (r: Reviewer) => r.status === 'done' || r.status === 'skipped'

/**
 * Whether a review's reviewers are all in and its triage (or consensus) can
 * start. A consensus needs every reviewer's report — a skipped reviewer can't
 * agree with anything — so there a skip holds it up.
 */
export function readyForTriage(review: Pick<Review, 'reviewers' | 'consensus' | 'agreement'>): boolean {
  if (review.consensus || review.agreement) return review.reviewers.every((r) => r.status === 'done')
  return review.reviewers.every(reviewerSettled) && review.reviewers.some((r) => r.status === 'done')
}

/**
 * Whether every reviewer of the review raised the finding. A finding with no
 * reviewer is a check's (an agreement review's `context.checks`), which needs
 * no vote. Without the review's slots (an older caller), every finding counts
 * as agreed.
 */
export function raisedByAll(review: { reviewers?: readonly unknown[] } | null | undefined, f: Pick<Finding, 'reviewers'>): boolean {
  const slots = review?.reviewers?.length ?? 0
  return !slots || !f.reviewers.length || f.reviewers.length >= slots
}

/** A review's page in jTicket (jReview's `/r/<key>` room moved here) — prefix JTICKET_PUBLIC for a link outside the app. */
export const reviewPath = (key: string) => `/reviews/${encodeURIComponent(key)}`

/** Whether the consensus session (not the triager) closes this review: a consensus or an agreement review. */
export const votes = (review: Pick<Review, 'consensus' | 'agreement'>) => !!(review.consensus || review.agreement)

/** The PR's owner/repo and number off its URL (https://github.com/o/r/pull/n) — null when it isn't a GitHub PR URL. */
export function prCoordinates(url: string): { owner: string; repo: string; number: number } | null {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url)
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null
}

/**
 * Whether a herdr tab label is one of this review's: its reviewer tabs
 * ('review K', overflow 'review K · 2') or its triage tab ('triage K'). The
 * trailing space keeps review 'foo' off 'review foo-2'. The review watcher's
 * sweep closes these tabs; the auto loop closes only the pane of a dead
 * session it is about to replace (closeReviewSessionPane).
 */
export function isReviewTab(label: string, key: string): boolean {
  return [`review ${key}`, `triage ${key}`].some((base) => label === base || label.startsWith(`${base} `))
}
