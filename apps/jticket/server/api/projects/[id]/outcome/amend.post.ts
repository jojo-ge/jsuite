// The outcome session amending one of the research project's sources — a
// build ticket still open, on a build nobody marked done, that one of its
// research questions was copied up from (Copy up, app/utils/planningWork.ts)
// — from the findings that cover it.
//
// Body: { ticket: TICK-n, comment: string, description?: string,
//         acceptanceCriteria?: string[] }
//   comment             what the research found for this ticket; jTicket adds
//                       a line linking the copy's findings document and the copy
//   description         the whole rewritten description — only where the
//                       findings change the work
//   acceptanceCriteria  the whole rewritten list — likewise
//
// Never touches the ticket's status, labels, blockers or assignee.
// 400: not a ticket this research was copied up from, or a bad body; 409: not
// a research project, the other side of a share, the ticket finished, its
// build marked done, the other side's, or being handed over.
// Returns { ticket, doc, copy, described, at }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ ticket?: unknown; comment?: unknown; description?: unknown; acceptanceCriteria?: unknown }>(event)) ?? {}
  return amendResearchSource(getRouterParam(event, 'id'), body)
})
