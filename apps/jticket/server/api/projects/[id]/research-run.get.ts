// A research project's run, counted: the run on right now (finished, in
// flight, queued, held, waiting on the operator; which sessions are stopped),
// the last run once it has ended (with the tickets filed during it), whether
// Run research would start one now and over which tickets.
//
// → { project, run, last, blocked, wouldRun } (server/utils/researchRun.ts).
// 409 for a project that isn't a research project.
export default defineEventHandler((event) => {
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return readResearchRun(store, project)
})
