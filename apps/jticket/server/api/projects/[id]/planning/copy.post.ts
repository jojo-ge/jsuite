// Copy up — the button on a build's planning warning (PlanningWarning.vue).
// Body:
//
//   to:          'plan' | 'research'   the type of the NEW project
//   ticketKeys?: string[]   the build's planning tickets to copy — left out,
//                           every open one not copied up already
//   title?:      string     the new project's title — left out, the build's
//                           title with "— plan" / "— research"
//   outcome?:    string     a research project's outcome instruction
//
// A build's planning tickets are its open research, decision and Figure-out
// tickets (isPlanningTicket, app/utils/planningWork.ts). Each is copied onto a
// new project of that type in the build's codebase — in a research project as
// a `research` ticket — with a link back, labelled `planning:from-build`; the
// original stays on the build, labelled `planning:copied-up`, so it is never
// copied twice. With nothing to copy, no project is made (`project: null`).
// Starts nothing, and holds nothing on the build.
//
// 400 for a bad body; 409 for a project that isn't a build, is shared, or has
// no codebase. Returns { project: {id, key, title, mode, url} | null,
// sent: [{key, ticketKey}], already: [key], refused: [{key, why}] }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ to?: unknown; ticketKeys?: unknown; title?: unknown; outcome?: unknown }>(event)) ?? {}
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = copyPlanningUp(store, project, body, now(), JTICKET_PUBLIC)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  if (res.result.sent.length) {
    saveStore(store)
    setResponseStatus(event, 201)
  }
  return res.result
})
