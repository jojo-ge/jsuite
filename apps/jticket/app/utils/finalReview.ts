// A build's final review, as a recorded fact (TICK-1226).
//
// The final review (autoLoop.ts: finalReviewDue … finishFinalReview) is the
// one review of a build's work whole — the integration branch against its
// base — and its record, `project.auto.finalReview`, outlives the run that
// ran it. This module reads that record into what the project page and a
// graph briefing show: when it ran, the head it read, its verdict, the
// findings still open, and whether the branch has moved on since.
//
// The verdict is read off the record, not asked of anyone: the final review's
// AFK findings are fixed and merged inside the run, so what is left to say is
// whether it found anything and whether what it found is closed —
//   clean          it filed no findings
//   fixed          every finding it filed is finished
//   findings-open  some are still open (a HITL finding left for the human, a carryover)
// Its record's fixTickets also hold a red tip's fix tickets (TIP_RED_LABEL —
// filed by the merge sweep, not by a reviewer); those are not findings.
// "Reviewed at an older head": the branch tip is no longer the tip the review
// ended on (its fixes merged) — work landed after it that nobody reviewed whole.

import { TIP_RED_LABEL, type AutoLoop, type FinalReviewRecord } from './autoLoop'
import { byTicketKey, isTicketFinished } from './ticketState'

export type FinalReviewVerdict = 'clean' | 'fixed' | 'findings-open'

export const FINAL_VERDICT_LABEL: Record<FinalReviewVerdict, string> = {
  clean: 'clean — no findings',
  fixed: 'findings fixed',
  'findings-open': 'findings open',
}

/** The last finished final review, read. */
export interface FinalReviewDone {
  startedAt: string
  endedAt: string
  /** The commit the regular reviewers read ('' = not recorded — read before this field existed, or the review record is gone). */
  head: string
  /** The integration tip when it ended, its fixes merged. */
  tip: string
  base: string
  reviewKey: string | null
  archReviewKey: string | null
  verdict: FinalReviewVerdict
  /** The findings it filed as tickets, both passes'. */
  findings: number
  /** Those still open, in key order. */
  openFindings: string[]
}

export interface FinalReviewFact {
  /** A final review is running now (`auto.final`). */
  running: boolean
  /** The last finished one; null = none yet. */
  last: FinalReviewDone | null
  /** The integration branch's tip now (null = not known: no branch, or git not asked). */
  branchTip: string | null
  /** The branch moved after the last final review: it was reviewed at an older head. False when either side isn't known. */
  stale: boolean
}

type TicketLike = { key: string; status: string; labels?: readonly string[] }

/**
 * The verdict of a finished final review, from the findings it filed (its
 * fix tickets but a red tip's) and their statuses now. A ticket the store no
 * longer holds was deleted — nothing is left open there.
 */
export function finalVerdict(fixTickets: readonly string[], ticketOf: (key: string) => TicketLike | undefined): { verdict: FinalReviewVerdict; findings: string[]; open: string[] } {
  const findings = [...new Set(fixTickets)].filter((k) => !ticketOf(k)?.labels?.includes(TIP_RED_LABEL)).sort(byTicketKey)
  const open = findings.filter((k) => !isTicketFinished(ticketOf(k)))
  return { verdict: !findings.length ? 'clean' : open.length ? 'findings-open' : 'fixed', findings, open }
}

/**
 * A build's final review as a fact. `tickets` are the store's (or the
 * project's — fix tickets live on the build); `branchTip` the integration
 * branch's tip when it was read.
 */
export function finalReviewFact(input: {
  auto: Pick<AutoLoop, 'final' | 'finalReview'> | null | undefined
  tickets: ReadonlyArray<TicketLike>
  branchTip?: string | null
}): FinalReviewFact {
  const rec: FinalReviewRecord | null = input.auto?.finalReview ?? null
  const branchTip = input.branchTip || null
  if (!rec) return { running: !!input.auto?.final, last: null, branchTip, stale: false }
  const byKey = new Map(input.tickets.map((t) => [t.key, t]))
  const { verdict, findings, open } = finalVerdict(rec.fixTickets, (k) => byKey.get(k))
  return {
    running: !!input.auto?.final,
    last: {
      startedAt: rec.startedAt,
      endedAt: rec.endedAt,
      head: rec.head || '',
      tip: rec.tip,
      base: rec.base,
      reviewKey: rec.reviewKey,
      archReviewKey: rec.archReviewKey,
      verdict,
      findings: findings.length,
      openFindings: open,
    },
    branchTip,
    stale: !!branchTip && !!rec.tip && branchTip !== rec.tip,
  }
}

export const shortSha = (sha: string) => sha.slice(0, 7)

/** "2026-12-03, read abc1234: findings fixed (3)" — one line for a finished final review. */
export function finalReviewSummary(last: FinalReviewDone): string {
  const read = last.head || last.tip
  const count = last.verdict === 'clean' ? '' : last.verdict === 'findings-open' ? ` (${last.openFindings.length} of ${last.findings})` : ` (${last.findings})`
  return `${last.endedAt.slice(0, 10)}${read ? `, read ${shortSha(read)}` : ''}: ${FINAL_VERDICT_LABEL[last.verdict]}${count}`
}

/** Why the branch counts as reviewed at an older head, as a clause ("its branch has moved since — …") — '' when it doesn't. */
export function staleLine(f: FinalReviewFact): string {
  if (!f.stale || !f.last) return ''
  return `its branch has moved since — ${staleWhy(f)}`
}
/** The same as a sentence of its own, for the project page — '' when it isn't stale. */
export function staleSentence(f: FinalReviewFact): string {
  return f.stale && f.last ? `The branch has moved since — ${staleWhy(f)}.` : ''
}
const staleWhy = (f: FinalReviewFact) => `reviewed at an older head (${shortSha(f.last!.tip)}; the tip is now ${shortSha(f.branchTip ?? '')})`

/** The final review as one short chip (the briefing's upstream line, the project page's heading); null = not a build. */
export function finalReviewChip(f: FinalReviewFact | null | undefined): { text: string; tone: 'info' | 'success' | 'warning'; title: string } | null {
  if (!f) return null
  if (!f.last) return f.running ? { text: 'final review running', tone: 'info', title: 'Its final review is running now.' } : { text: 'no final review yet', tone: 'warning', title: "Its work hasn't been reviewed whole yet — a finished run reviews it before it pushes." }
  const open = f.last.openFindings.length
  const text = `final review: ${FINAL_VERDICT_LABEL[f.last.verdict]}${open ? ` (${open})` : ''}${f.stale ? ' · older head' : ''}${f.running ? ' · another running' : ''}`
  const stale = staleLine(f)
  return {
    text,
    tone: open || f.stale ? 'warning' : f.running ? 'info' : 'success',
    title: `Final review ${finalReviewSummary(f.last)}${stale ? ` — ${stale}` : ''}.`,
  }
}
