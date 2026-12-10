// The claude sessions jTicket dispatched, with where each stands in herdr:
// open in a pane, closed by the session sweeper (and why), reopened — and
// whether Reopen would work (server/utils/sessionSweep.ts).
//
//   ?ticket=TICK-n     a ticket's sessions (its own, and batches that covered it)
//   ?project=PROJ-n    a project's sessions
//   ?closed=1[&repo=]  the sessions the sweeper closed, newest close first
//
// `limit` caps the list (50; 30 for closed).
export default defineEventHandler((event) => {
  const q = getQuery(event)
  const store = loadStore()
  const limit = Number(q.limit) > 0 ? Math.min(Number(q.limit), 200) : undefined
  if (q.closed) return { sessions: sessionLines({ closed: true, repo: resolveRepoParam(store, q.repo), limit }) }
  if (q.ticket) {
    const ticket = findByRef(store.tickets, String(q.ticket))
    if (!ticket) throw createError({ statusCode: 404, statusMessage: 'ticket not found' })
    return { sessions: sessionLines({ ticket: ticket.key, limit }) }
  }
  if (q.project) {
    const project = findByRef(store.projects, String(q.project))
    if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
    return { sessions: sessionLines({ project: project.key, limit }) }
  }
  throw createError({ statusCode: 400, statusMessage: 'pass ticket=, project= or closed=1' })
})
