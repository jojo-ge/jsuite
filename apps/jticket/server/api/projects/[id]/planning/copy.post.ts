// Copy up — the build's planning warning (PlanningWarning.vue) and the
// board's Copy up button on picked tickets. Body:
//
//   to?:         'plan' | 'research'   the type of a NEW project — or, with
//                           `project`, must match its type
//   project?:    string     an existing plan or research project (key or id)
//                           in the build's codebase to copy into
//   ticketKeys?: string[]   the build tickets to copy — any open ticket of
//                           the build; left out, every open planning ticket
//                           (research, decision, Figure-out) not copied up yet
//   title?:      string     a new project's title — left out, the build's
//                           title with "— plan" / "— research"
//   outcome?:    string     a new research project's outcome instruction
//
// Each picked ticket is copied — into a plan as a Figure-out (a HITL
// `decision` titled "Figure out: …"), into a research project as an AFK
// `research` question — with a link back, labelled `planning:from-build`,
// and recording its source as `copiedFrom`. The build ticket itself is not
// written at all (its `copies` are derived on read), so no status, blocker or
// label changes and a run in progress carries on; a ticket with a copy is
// never copied again (`already`). With nothing to copy, no project is made
// (`project: null`). Starts nothing.
//
// 400 for a bad body; 404 for an unknown `project`; 409 for a project that
// isn't a build, is shared, or has no codebase, and for a `project` that is
// not a plan or research project in that codebase, is shared or marked done.
// Returns { project: {id, key, title, mode, url, created} | null,
// sent: [{key, ticketKey}], already: [key], refused: [{key, why}] }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ to?: unknown; project?: unknown; ticketKeys?: unknown; title?: unknown; outcome?: unknown }>(event)) ?? {}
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
