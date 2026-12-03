// Send back: findings the human picks on a plan review become decision tickets
// on the plan it reviewed (planSendBack + sendBackDraft); each finding ticket
// records the ticket it became (`ticket.sentBack`), so sending it twice files
// nothing new. A plan review records the plan it read, so this needs no graph
// (server/utils/reviewHandoff.ts).
//
// A PR review sends nothing back: a build's own reviews file their findings on
// the build. What a PR review in a graph sent to the build before it, while it
// did, stays as it was — its `review:sent-back` ticket and the finding's link.
//
// Which modes send back, and what a finding becomes, are a rule per mode
// (SEND_BACK_RULES).
//
// Pure: no Nuxt, no I/O — tests/reviewHandoff.test.ts. The store side is
// server/utils/reviewHandoff.ts.
import { findingWhere, isFindingTicket, type TicketFinding } from './reviewFindings'

/** What a finding ticket records once it was sent back (`ticket.sentBack`). */
export interface TicketSentBack {
  /** The ticket it became, and that ticket's project. The key is kept for display; the id is what's looked up. */
  ticketId: string
  ticketKey: string
  projectId: string
  at: string
}

/** Every ticket a send-back files carries this label. */
export const SENT_BACK_LABEL = 'review:sent-back'

export interface SendBackRule {
  /** The mode of the project findings go back to. */
  upstreamMode: string
  /** What the new ticket is: its type and agency tag. */
  type: string
  agency: 'afk' | 'hitl'
  acceptanceCriteria: string[]
  /** The last line of the new ticket: what to do with it, and where. */
  instruction: string
}

/** Per review mode that sends back: where its findings go, and what they become there. */
export const SEND_BACK_RULES: Record<string, SendBackRule> = {
  // A plan review's findings are questions about the plan, settled the way a
  // plan settles everything: a decision ticket the human grills and resolves.
  planreview: {
    upstreamMode: 'plan',
    type: 'decision',
    agency: 'hitl',
    acceptanceCriteria: ['The decision is made and written in this ticket\'s resolution, and the spec and the ticket plan are revised to match'],
    instruction: 'Decide it on this plan (grill it, write the decision in the resolution), revise the spec and the ticket plan to match, then rerun the plan review.',
  },
}

// ── Send back ───────────────────────────────────────────────────────────────

/** A ticket on the review project, as the planner reads it. */
export interface SendBackSource {
  id: string
  key: string
  title: string
  description: string
  labels: readonly string[]
  finding?: TicketFinding
  sentBack?: TicketSentBack | null
}

export interface SendBackPlan<S extends SendBackSource> {
  /** Findings to send: each gets a new ticket. */
  send: S[]
  /** Findings already sent, with the ticket they became — nothing new is filed. */
  already: Array<{ key: string; ticketKey: string }>
  /** Picked keys that can't be sent, and why. */
  refused: Array<{ key: string; why: string }>
}

/**
 * What a Send back press does with the picked keys. `tickets` are the review
 * project's tickets; `ticketExists` says whether a recorded ticket is still
 * there (one the human deleted can be sent again). Only finding tickets go
 * back; a key picked twice counts once.
 */
export function planSendBack<S extends SendBackSource>(input: { keys: readonly string[]; tickets: S[]; ticketExists: (id: string) => boolean; projectKey: string }): SendBackPlan<S> {
  const plan: SendBackPlan<S> = { send: [], already: [], refused: [] }
  const byKey = new Map(input.tickets.map((t) => [t.key.toUpperCase(), t]))
  const seen = new Set<string>()
  for (const raw of input.keys) {
    const key = String(raw).trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const t = byKey.get(key)
    if (!t) plan.refused.push({ key, why: `not a ticket on ${input.projectKey}` })
    else if (!isFindingTicket(t)) plan.refused.push({ key: t.key, why: 'not a review finding — only findings are sent back' })
    else if (t.sentBack && input.ticketExists(t.sentBack.ticketId)) plan.already.push({ key: t.key, ticketKey: t.sentBack.ticketKey })
    else plan.send.push(t)
  }
  return plan
}

/** The footer a plan review writes on a finding ticket ("A record, not work: …") — wrong on the ticket it becomes. */
const RECORD_FOOTER = /\n-{3,}\n+A record, not work:[\s\S]*$/

/**
 * The ticket a finding becomes on the project it goes back to: the finding's title,
 * its description without the record-only footer (with the file and line in
 * front when the description doesn't name them), and a link back to the
 * finding ticket and its review project. `base` is jTicket's public URL.
 */
export function sendBackDraft(
  source: SendBackSource,
  ctx: { rule: SendBackRule; review: { key: string; title: string }; base: string },
): { title: string; description: string; acceptanceCriteria: string[]; type: string; labels: string[] } {
  const f = source.finding
  let body = source.description.replace(RECORD_FOOTER, '').trim()
  if (f?.file && !body.includes(f.file)) body = `**Where:** ${findingWhere(f)}\n\n${body}`.trim()
  const { base, review, rule } = ctx
  const footer =
    `Sent back from [${source.key}](${base}/tickets/${source.key}), a finding of the review [${review.key} · ${review.title}](${base}/projects/${review.key}?tab=review). ` +
    rule.instruction
  return {
    title: source.title,
    description: [body, '', '---', footer].join('\n').trim(),
    acceptanceCriteria: [...rule.acceptanceCriteria],
    type: rule.type,
    labels: [rule.agency, SENT_BACK_LABEL, ...(f ? [`severity:${f.severity}`, `category:${f.category}`] : source.labels.filter((l) => /^(severity|category):/.test(l)))],
  }
}
