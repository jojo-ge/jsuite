// The smallest questions about a ticket or a local PR that a run's rules and
// the pages share.

/** Finished: done or merged — a ticket that no longer exists counts as finished. */
export const isTicketFinished = (t: { status: string } | undefined) => !t || t.status === 'done' || t.status === 'merged'

/** A PR with nothing left to land: merged, or closed. */
export const isPrLanded = (p: { status: string } | undefined) => !p || p.status === 'merged' || p.status === 'closed'

/** Ticket keys in key order, by number (TICK-9 before TICK-10). */
export const byTicketKey = (a: string, b: string) => {
  const n = (k: string) => Number(k.split('-').pop())
  return n(a) - n(b) || a.localeCompare(b)
}
