// A plan project's Figure-out queue, counted: the grilling out right now
// (and whether it is asking you), what is queued and held, whether Grill
// Figure-outs would start a run now and over which tickets.
//
// → { project, run, blocked, wouldRun } (server/utils/figureOutRun.ts).
// 409 for a project that isn't a plan.
export default defineEventHandler((event) => {
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return readFigureOutRun(store, project)
})
