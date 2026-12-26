// File as ticket — a gate issue (GI-n or id) becomes a `bug` on the project
// the operator picked. Pressed by hand only: nothing files a ticket by itself.
// Body:
//
//   project:  string          PROJ-n or id — in the issue's codebase
//   agency?:  'afk' | 'hitl'  afk (default): agents pick it up
//
// The ticket carries the test, file, gate and the latest errors, labelled
// `gate:issue`; the issue links it (and keeps every earlier ticket it was
// filed as), and once the ticket is finished the issue reads fixed. Starts
// nothing.
//
// 400 without a project or with one in another codebase; 404 for an unknown
// issue or project; 409 for a record-only, research, backlog or done
// project, or an issue already filed (its ticket still open) or fixed.
// Returns { issue, ticket: {id, key, projectKey} }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ project?: unknown; agency?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = fileGateTicket(store, getRouterParam(event, 'id'), body, now(), JTICKET_PUBLIC)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
