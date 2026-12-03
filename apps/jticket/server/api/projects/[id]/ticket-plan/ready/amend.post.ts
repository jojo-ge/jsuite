// The readying session amending one of the plan's sources — a build ticket
// still open that one of the plan's tickets was copied up from (Copy up,
// app/utils/planningWork.ts) — from the decision that covers it.
//
// Body: { ticket: TICK-n, comment: string, description?: string,
//         acceptanceCriteria?: string[] }
//   comment             what the decision decided for this ticket; jTicket
//                       adds a line linking the decision doc and the copy
//   description         the whole rewritten description — only where the
//                       decision changes the work
//   acceptanceCriteria  the whole rewritten list — likewise
//
// Never touches the ticket's status, labels, blockers or assignee.
// 400: not a source the readying listed, or a bad body; 409: the ticket is
// finished, the other side's, or being handed over.
// Returns { ticket, amend, issues }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ ticket?: unknown; comment?: unknown; description?: unknown; acceptanceCriteria?: unknown }>(event)) ?? {}
  return amendReadySource(String(getRouterParam(event, 'id')), body)
})
