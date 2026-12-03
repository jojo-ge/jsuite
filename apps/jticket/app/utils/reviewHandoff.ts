// What is left of Send back: the record a finding ticket kept of the ticket it
// was sent back as. Send back is retired — a PR review's findings stay on the
// PR review project, a build's reviews file theirs on the build, and a plan's
// own review files its findings on the plan — but tickets sent back while it
// was offered keep `ticket.sentBack` and their `review:sent-back` label, and
// the Review tab still shows that ticket's status beside the finding.

/** What a finding ticket records once it was sent back (`ticket.sentBack`). */
export interface TicketSentBack {
  /** The ticket it became, and that ticket's project. The key is kept for display; the id is what's looked up. */
  ticketId: string
  ticketKey: string
  projectId: string
  at: string
}

/** Every ticket a send-back filed carries this label. */
export const SENT_BACK_LABEL = 'review:sent-back'
