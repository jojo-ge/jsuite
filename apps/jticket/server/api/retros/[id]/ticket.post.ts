// File as ticket — a retro backlog finding (RF-n or id) becomes a `task` on
// the project the operator picked. Body:
//
//   project:  string          PROJ-n or id — in the codebase that owns the finding
//   agency?:  'afk' | 'hitl'  afk (default): agents pick it up
//
// The ticket carries the finding's detail, suggestion and every project's
// evidence, labelled `retro:finding`, and lists the finding in its
// `retroFindings`; once it is finished the finding reads as fixed. A finding
// that came back after a fix is filed again: the new ticket holds it, and says
// which fix did not hold. Starts nothing.
//
// 400 without a project or with one in another codebase; 404 for an unknown
// finding or project; 409 for a record-only project, or a finding that is
// filed (its ticket still open) or fixed.
// Returns { finding, ticket: {id, key, projectKey} }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ project?: unknown; agency?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = fileRetroTicket(store, getRouterParam(event, 'id'), body, now(), JTICKET_PUBLIC)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
