// What makes a ticket a draft of a plan's ticket plan, and why one is never
// dispatched. Apart from ticketPlan.ts, which reads graphs: every rule about
// what may be dispatched asks this (isRecordOnly, reviewFindings.ts), the
// engine's among them, and through the graphs it led back to the engine
// (tests/importCycles.test.ts).

/** A ticket that is a draft of the ticket plan: planned for a build, not work yet. */
export const isDraftTicket = (t: { plannedFor?: string | null }): boolean => !!t.plannedFor

/** Why a draft can't be dispatched. */
export function draftError(ticket: { key: string }, project: { key: string } | null | undefined): string {
  return `${ticket.key} is a draft in ${project?.key ?? 'its plan'}'s ticket plan — it isn't work until the plan is approved and it moves into its build project; it is never dispatched from the plan`
}
