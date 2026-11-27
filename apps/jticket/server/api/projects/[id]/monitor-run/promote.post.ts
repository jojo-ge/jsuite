// Move to build — the button on a monitor run's banner. Body:
//
//   level?:      'critical' | 'high' | 'medium' | 'low' | 'all'
//                every finding at that priority and up (low = all)
//   ticketKeys?: string[]   named findings — on their own the pick, beside a
//                           level only the named ones among it
//   title?:      string     the new build project's title — left out, it is
//                           named after the monitor, the level and the day
//   agency?:     'afk' | 'hitl'   afk (default): agents pick the tickets up
//
// Every move makes a NEW build project in the run's codebase — findings never
// go into a project that already exists — and each finding becomes a `bug`
// ticket on it (its title, description and a link back; labels `monitor:promoted`, `priority:<level>`,
// `severity:<s>`), and the finding ticket — which stays on the run as its
// record — notes the ticket it became (`ticket.promoted`). A finding is the
// same across runs by its fingerprint: one already moved whose work ticket is
// still open files nothing (`already`); one whose work ticket was closed
// before this run reported is moved again. With nothing to move, no project
// is made (`project: null`). Starts nothing.
//
// 400 without a level or keys; 409 for a project that isn't a reported
// monitor run. Returns { project: {id, key, title, url} | null, level,
// sent: [{key, ticketKey, priority}], already, refused }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ level?: unknown; ticketKeys?: unknown; title?: unknown; agency?: unknown }>(event)) ?? {}
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = promoteFindings(store, project, body, now(), JTICKET_PUBLIC)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  if (res.result.sent.length) saveStore(store)
  return res.result
})
