// Review findings → tickets, on the store. The rules (which ticket a finding
// is, what it carries, what makes it record-only) are app/utils/reviewFindings.ts;
// this file applies them to a Store the caller loaded and saves.
//
// Four writers, all in reviewActions.ts:
//   - the human's "Add N to KEY" for a triage review     → fileTriageFindings
//   - an agreement review's hand-back (POST /findings)    → fileAgreementFindings
//   - a consensus review's hand-back (POST /consensus
//     with `findings`) — a regular pass's, its questions
//     for the operator, and an architecture pass's mandatory and advisory ones     → fileConsensusFindings
//   - a Post to PR press                                  → stampPosted
// A consensus review's out-of-scope follow-ups are filed by its own session,
// through /api/import.
//
// Explicit imports, no Nitro globals: tests/reviewTickets.test.ts runs these
// over a plain Store object.
import {
  FINDING_LABEL,
  FINDING_KINDS,
  POSTED_LABEL,
  PROVED_LABEL,
  findingAcceptance,
  findingLabels,
  findingRecord,
  findingReviews,
  findingTicketKind,
  findingWhere,
  isFindingTicket,
  planFindingTickets,
  questionDescription,
  ticketFindingOf,
  type ConsensusFindingKind,
  type OperatorQuestion,
} from '../../app/utils/reviewFindings'
import { raisedByAll, reviewPath, type Finding, type Review } from '../../app/utils/reviewTypes'
import { PLAN_FINDING_ACCEPTANCE } from '../../app/utils/planReview'
import { entityOwnership, sharedTicketKey } from './ownership'
import { cleanLabels, isFinishedStatus, newId, nextKey, stampCompletion, type Project, type Store, type Ticket } from './store'

type ReviewForTicket = Pick<Review, 'key' | 'title' | 'pr' | 'triage' | 'agreement'> & Partial<Pick<Review, 'subject' | 'reviewers'>>

/** A new ticket on `project`, minted the way /api/import mints one — a bug unless `type` says otherwise. */
export function mintTicket(
  store: Store,
  project: Project,
  fields: Pick<Ticket, 'title' | 'description' | 'acceptanceCriteria' | 'labels'> & Partial<Pick<Ticket, 'finding' | 'type'>>,
  ts: string,
): Ticket {
  const ticket: Ticket = {
    id: newId('tick'),
    // A shared project mints under the shared key with this side's parity.
    key: project.share ? sharedTicketKey(project.share, store.tickets.filter((t) => t.projectId === project.id)) : nextKey(store, 'ticket'),
    title: fields.title,
    description: fields.description,
    acceptanceCriteria: fields.acceptanceCriteria,
    type: fields.type ?? 'bug',
    status: 'todo',
    projectId: project.id,
    assignee: '',
    labels: cleanLabels(fields.labels),
    resolution: '',
    blockedBy: [],
    comments: [],
    branch: '',
    prompt: '',
    promptMode: '',
    completedAt: null,
    pickedUpAt: null,
    ...entityOwnership(project.share),
    transfer: '',
    transferAt: '',
    finding: fields.finding,
    createdAt: ts,
    updatedAt: ts,
  }
  store.tickets.push(ticket)
  return ticket
}

const raisedBy = (f: Finding) => (f.reviewers.length ? `reviewer${f.reviewers.length === 1 ? '' : 's'} ${f.reviewers.join(', ')}` : 'the triager')

/** A triage finding's ticket: work for an agent, so it has to stand on its own. `base` is jTicket's public URL. */
export function triageTicketDescription(r: ReviewForTicket, f: Finding, base: string): string {
  return [
    `**Severity:** ${f.severity} · **Category:** ${f.category} · **Where:** ${findingWhere(f)}`,
    '',
    f.summary,
    '',
    f.detail,
    '',
    '---',
    `Raised by ${raisedBy(f)} in review [${r.title}](${base}${reviewPath(r.key)}) — see the [triage report](${base}/e/${r.triage.docKey}).`,
  ].join('\n')
}

/**
 * Who stands behind an agreement finding, for its ticket's footer: every
 * reviewer, a check, or (a finding that lost the vote) the reviewers that
 * raised it and what the prover made of it.
 */
export function raisedLine(r: ReviewForTicket, f: Finding): string {
  if (!f.reviewers.length) return 'a check raised this'
  if (raisedByAll(r, f)) return `every reviewer (${f.reviewers.join(', ')}) raised this`
  const who = `only reviewer${f.reviewers.length === 1 ? '' : 's'} ${f.reviewers.join(', ')} of ${r.reviewers!.length} raised this`
  return `${who}, and a prover ${f.verdict === 'confirmed' ? 'proved it' : 'could neither prove nor refute it'}`
}

/** A finding that not every reviewer raised and a prover proved. */
const provedAlone = (r: ReviewForTicket, f: Finding) => !raisedByAll(r, f) && f.verdict === 'confirmed'

/** A finding that not every reviewer raised and no prover proved: the human decides it, so its ticket is never an agent's. */
export const findingUnsettled = (r: ReviewForTicket, f: Finding) => !raisedByAll(r, f) && f.verdict !== 'confirmed'

/** How a PR finding's footer opens — the tickets filed while a PR review's were records open "A record, not work:" instead. */
export const FINDING_FOOTER = 'A review finding:'

/** An agreement finding's ticket: what the review found in the PR — scope, verdict, file and line included. */
export function agreementTicketDescription(r: ReviewForTicket, f: Finding, base: string): string {
  if (r.subject?.kind === 'plan') return planFindingDescription(r, f, base)
  const facts = [
    `**Severity:** ${f.severity}`,
    `**Category:** ${f.category}`,
    `**Where:** ${findingWhere(f)}`,
    ...(f.scope ? [`**Scope:** ${f.scope === 'in' ? 'in — the PR introduced or changed it' : 'out — it was there before the PR'}`] : []),
    ...(f.verdict ? [`**Verdict:** ${f.verdict}`] : []),
  ]
  const pr = r.pr ? `[PR #${r.pr.number}](${r.pr.url})` : 'the pull request'
  return [
    facts.join(' · '),
    '',
    f.summary,
    '',
    f.detail,
    ...(f.verification ? ['', `**Verification:** ${f.verification}`] : []),
    '',
    '---',
    `${FINDING_FOOTER} ${raisedLine(r, f)} in the review [${r.title}](${base}${reviewPath(r.key)})${r.agreement?.loop ? ` (run ${r.agreement.loop})` : ''} of ${pr} — see the [consensus report](${base}/e/${r.triage.docKey}). ` +
      'Post it to the PR from the project\'s Review tab, fix it locally (the board, or the jButton — the fix lands on the project\'s local mirror of the PR head, which nothing pushes), or close it when it no longer stands.',
  ].join('\n')
}

/**
 * A plan review's finding ticket: a decision on the plan, about what every
 * reviewer found in its spec or ticket plan. The build, ticket or decision it
 * concerns is in its title and summary (a plan finding is pinned to a file
 * only when it is about code).
 */
function planFindingDescription(r: ReviewForTicket, f: Finding, base: string): string {
  const plan = r.subject!.projectKey
  const facts = [
    `**Severity:** ${f.severity}`,
    `**Category:** ${f.category}`,
    ...(f.file ? [`**Where:** ${findingWhere(f)}`] : []),
    ...(f.verdict ? [`**Verdict:** ${f.verdict}`] : []),
  ]
  return [
    facts.join(' · '),
    '',
    f.summary,
    '',
    f.detail,
    ...(f.verification ? ['', `**Verification:** ${f.verification}`] : []),
    '',
    '---',
    `${FINDING_FOOTER} ${raisedLine(r, f)} in the review [${r.title}](${base}${reviewPath(r.key)})${r.agreement?.loop ? ` (run ${r.agreement.loop})` : ''} of [${plan}](${base}/projects/${plan})'s spec and ticket plan — see the [consensus report](${base}/e/${r.triage.docKey}). ` +
      'Decide it on this plan (grill it, write the decision in the resolution), revise the spec and the ticket plan to match, then rerun the review from the Ticket plan tab — or close it when it no longer stands.',
  ].join('\n')
}

/**
 * The human's pick for a triage review: one AFK bug ticket per finding on
 * `project`. Returns findingId → the new ticket's key.
 */
export function fileTriageFindings(store: Store, project: Project, review: ReviewForTicket, findings: Finding[], ts: string, base: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of findings) {
    const ticket = mintTicket(
      store,
      project,
      {
        title: f.title,
        description: triageTicketDescription(review, f, base),
        acceptanceCriteria: [findingAcceptance(f)],
        labels: findingLabels(f, { recordOnly: false }),
        finding: findingRecord(review.key, f),
      },
      ts,
    )
    out.set(f.id, ticket.key)
  }
  return out
}

export interface AgreementFiling {
  /** findingId → its ticket (new or matched). */
  byFinding: Map<string, string>
  created: string[]
  /** Open tickets of an earlier run (or an earlier POST) this review's findings matched — updated in place. */
  matched: string[]
  /** Tickets this review filed earlier and no longer raises — closed. */
  withdrawn: string[]
}

/**
 * File an agreement review's findings on its project: each becomes a
 * ticket carrying its scope, verdict, file and line (a HITL decision on a
 * plan reviewing itself; fixable locally on a PR review, where an in-scope
 * one is AFK, but one that lost the vote and that no prover proved is HITL;
 * record-only on a retired plan review project) — or, when
 * the project already holds an open ticket for it (a rerun, a re-POST),
 * updates that ticket instead of filing a duplicate. Each finding may name
 * the ticket it is (`ticketKey`, the consensus session's own match).
 */
export function fileAgreementFindings(store: Store, project: Project, review: ReviewForTicket, findings: Finding[], ts: string, base: string): AgreementFiling {
  const mine = store.tickets.filter((t) => t.projectId === project.id && isFindingTicket(t))
  const byKey = new Map(mine.map((t) => [t.key, t]))
  const plan = planFindingTickets({ reviewKey: review.key, findings, tickets: mine })

  // A PR review's findings can be fixed on its local mirror. A plan's own
  // review files decisions on the plan: HITL, for the human to settle there.
  // A retired plan review project's are records.
  const fixable = project.mode === 'prreview'
  const onPlan = project.mode === 'plan'
  const proved = (f: Finding) => (provedAlone(review, f) ? [PROVED_LABEL] : [])
  const unsettled = (f: Finding) => findingUnsettled(review, f)
  const byFinding = new Map<string, string>()
  const created: string[] = []
  const matched: string[] = []
  for (const f of findings) {
    const fields = {
      title: f.title,
      description: agreementTicketDescription(review, f, base),
      acceptanceCriteria: onPlan ? [PLAN_FINDING_ACCEPTANCE] : ([] as string[]),
    }
    const ticket = byKey.get(plan.link.get(f.id) ?? '')
    if (!ticket) {
      const fresh = mintTicket(store, project, { ...fields, ...(onPlan ? { type: 'decision' as const } : {}), labels: [...findingLabels(f, { recordOnly: true, fixable: fixable && !unsettled(f) }), ...proved(f)], finding: findingRecord(review.key, { ...f, unsettled: unsettled(f) }) }, ts)
      byFinding.set(f.id, fresh.key)
      created.push(fresh.key)
      continue
    }
    // A ticket this review withdrew and now raises again comes back open.
    if (ticket.finding?.withdrawnAt && isFinishedStatus(ticket.status)) {
      ticket.completedAt = stampCompletion(ticket, 'todo', ts)
      ticket.status = 'todo'
      ticket.resolution = ''
    }
    // A plan's decision is the human's once filed — they may have reworded it
    // while settling it: a rerun refreshes its labels and finding record only.
    Object.assign(ticket, onPlan ? {} : fields, {
      labels: cleanLabels([...findingLabels(f, { recordOnly: true, fixable: fixable && !unsettled(f), keep: ticket.labels.filter((l) => l !== PROVED_LABEL) }), ...proved(f)]),
      finding: findingRecord(review.key, { ...f, unsettled: unsettled(f) }, ticket.finding),
      updatedAt: ts,
    })
    byFinding.set(f.id, ticket.key)
    matched.push(ticket.key)
  }

  for (const key of plan.withdraw) {
    const ticket = byKey.get(key)!
    ticket.completedAt = stampCompletion(ticket, 'done', ts)
    ticket.status = 'done'
    ticket.resolution = `Withdrawn — the review ${review.key} handed its findings back again without this one.`
    ticket.finding = { ...ticket.finding!, withdrawnAt: ts }
    ticket.updatedAt = ts
  }
  return { byFinding, created, matched, withdrawn: plan.withdraw }
}

// ── A consensus review's findings ───────────────────────────────────────────

/**
 * One agreed, in-scope finding of a consensus review, as its session hands it
 * back: the facts the matcher reads, plus the ticket text the session wrote
 * (it stands on its own — the implementer reads nothing else). An
 * architecture pass's carry their `kind`: `mandatory` (AFK, the loop fixes it)
 * or `advisory` (HITL, the human's); a regular pass's carry none, but a
 * `question` only the operator can answer (HITL), which comes with its
 * `question`. `otherFiles` are the files its fix changes besides `file`.
 *
 * A finding with a `proof` lost the vote and a prover proved it: `reviewers`
 * are the slots that raised it, and its ticket carries PROVED_LABEL. It is
 * the loop's work like an agreed one.
 */
export type ConsensusFinding = Pick<Finding, 'id' | 'title' | 'severity' | 'category' | 'file' | 'line' | 'scope' | 'verdict' | 'verification' | 'ticketKey'> & {
  description: string
  acceptanceCriteria?: string[]
  kind?: Exclude<ConsensusFindingKind, 'finding'>
  question?: OperatorQuestion
  otherFiles?: string[]
  reviewers?: number[]
  proof?: string
}

/**
 * A consensus finding ticket's labels, tagged with the loop that raised it: a
 * regular pass's is AFK work for the loop (a triage finding's), its question
 * for the operator HITL `review:question`; an
 * architecture pass's mandatory one AFK `review:architecture`, its advisory
 * one HITL `review:advisory`.
 */
export const consensusFindingLabels = (f: Pick<ConsensusFinding, 'severity' | 'category' | 'kind' | 'proof'>, loop?: number): string[] => [
  ...(f.kind
    ? [FINDING_KINDS[f.kind].agency, 'jreview', FINDING_KINDS[f.kind].label, `severity:${f.severity}`, `category:${f.category}`]
    : findingLabels(f, { recordOnly: false })),
  ...(f.proof ? [PROVED_LABEL] : []),
  ...(loop ? [`auto-loop:${loop}`] : []),
]

export interface ConsensusFiling {
  /** findingId → its ticket (new or matched). */
  byFinding: Map<string, string>
  created: string[]
  /** Open finding tickets the findings matched — updated in place, nothing new filed. */
  matched: string[]
  /** The advisory findings' tickets (new or matched) — in `byFinding` too, but the human's, never the loop's to fix. */
  advisory: string[]
  /**
   * The loop's fix tickets: every finding's (new or matched) but an advisory
   * one's, in the order sent. A question's is among them, so the review that
   * raised it reads as having a finding open; being HITL, it is never dispatched.
   */
  forLoop: string[]
}

type ConsensusReview = Pick<Review, 'key' | 'title'> & { consensus?: { loop?: number } | null }

/**
 * File a consensus review's agreed, in-scope findings on the loop's project:
 * each becomes a ticket — a regular pass's an AFK bug, or a HITL
 * `review:question` decision for the operator, an architecture pass's
 * an AFK `review:architecture` task (mandatory) or a HITL `review:advisory`
 * one (advisory) — or, when the project already holds an OPEN ticket of the
 * same kind for the same problem (a slice review's finding a later review
 * raises again), updates that ticket instead: its finding record gains this
 * review (`finding.reviews`), its severity and category follow this review's,
 * its agency and title stay as they are, and a comment notes the review that
 * raised it again. A finding whose earlier ticket is finished gets a new one,
 * and a finding never takes a ticket of another kind. Matching is
 * planFindingTickets' (the session's `ticketKey` first, then title and
 * place), once per kind; unlike an agreement review, a consensus re-POST
 * withdraws nothing — its tickets are the loop's work.
 */
export function fileConsensusFindings(store: Store, project: Project, review: ConsensusReview, findings: ConsensusFinding[], ts: string, base: string): ConsensusFiling {
  const projectTickets = store.tickets.filter((t) => t.projectId === project.id)
  const byKey = new Map(projectTickets.map((t) => [t.key, t]))
  const link = new Map<string, string>()
  for (const kind of Object.keys(FINDING_KINDS) as ConsensusFindingKind[]) {
    const these = findings.filter((f) => (f.kind ?? 'finding') === kind)
    if (!these.length) continue
    const plan = planFindingTickets({
      reviewKey: review.key,
      findings: these,
      tickets: projectTickets.filter((t) => findingTicketKind(t) === kind).map((t) => ({ key: t.key, title: t.title, status: t.status, finding: ticketFindingOf(t) })),
    })
    for (const [id, key] of plan.link) link.set(id, key)
  }
  const loop = review.consensus?.loop
  const byFinding = new Map<string, string>()
  const created: string[] = []
  const matched: string[] = []
  for (const f of findings) {
    const description = f.question ? questionDescription(f.question, f.description) : f.description
    const ticket = byKey.get(link.get(f.id) ?? '')
    if (!ticket) {
      const fresh = mintTicket(
        store,
        project,
        {
          title: f.title,
          description,
          acceptanceCriteria: f.acceptanceCriteria?.length ? f.acceptanceCriteria : [findingAcceptance(f)],
          labels: consensusFindingLabels(f, loop),
          finding: findingRecord(review.key, f),
          type: FINDING_KINDS[f.kind ?? 'finding'].type,
        },
        ts,
      )
      byFinding.set(f.id, fresh.key)
      created.push(fresh.key)
      continue
    }
    const was = ticketFindingOf(ticket)
    const again = !findingReviews(was).includes(review.key)
    const kindLabel = FINDING_KINDS[f.kind ?? 'finding'].label
    ticket.finding = findingRecord(review.key, f, was)
    ticket.labels = cleanLabels([
      ...ticket.labels.filter((l) => !/^(severity|category):/.test(l) && l !== kindLabel && l !== PROVED_LABEL),
      kindLabel,
      `severity:${f.severity}`,
      `category:${f.category}`,
      ...(f.proof ? [PROVED_LABEL] : []),
    ])
    if (again) {
      ticket.comments.push({
        id: newId('cmt'),
        author: 'jreview consensus',
        body: [
          `Raised again by the review [${review.title}](${base}${reviewPath(review.key)})${loop ? ` (loop ${loop})` : ''} — **${f.severity}**, ${findingWhere(f)}. ` +
            'This ticket was updated instead of filing a duplicate; how the review put it this time:',
          '',
          description,
        ].join('\n'),
        createdAt: ts,
        ...entityOwnership(project.share),
      })
    }
    ticket.updatedAt = ts
    byFinding.set(f.id, ticket.key)
    matched.push(ticket.key)
  }
  const keysOf = (fs: ConsensusFinding[]) => [...new Set(fs.map((f) => byFinding.get(f.id)!))]
  return {
    byFinding,
    created,
    matched,
    advisory: keysOf(findings.filter((f) => f.kind === 'advisory')),
    forLoop: keysOf(findings.filter((f) => f.kind !== 'advisory')),
  }
}

/**
 * Stamp "posted to the PR" on the tickets of the findings a Post to PR press
 * sent: `finding.postedAt` / `postedUrl` and the `pr:posted` label. A ticket
 * filed before tickets kept a finding record gets one now. Returns the keys
 * it stamped.
 */
export function stampPosted(store: Store, reviewKey: string, findings: Finding[], at: string, url: string): string[] {
  const stamped: string[] = []
  for (const f of findings) {
    const ticket = f.ticketKey ? store.tickets.find((t) => t.key === f.ticketKey) : undefined
    if (!ticket) continue
    ticket.finding = { ...(ticket.finding ?? findingRecord(reviewKey, f)), postedAt: at, postedUrl: url }
    ticket.labels = cleanLabels([...ticket.labels, ...(ticket.labels.includes(FINDING_LABEL) ? [] : [FINDING_LABEL]), POSTED_LABEL])
    ticket.updatedAt = at
    stamped.push(ticket.key)
  }
  return stamped
}
