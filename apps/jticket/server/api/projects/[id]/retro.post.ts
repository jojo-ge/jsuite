// Run (or rerun) a project's retro without touching its Done mark: one
// session on the global /retro skill (the `retro` hand-off, prompt layers
// applied) reads the project's sessions and reports findings back
// (POST …/retro/findings). Marks project.retro.running until it reports or
// is cancelled (DELETE …/retro); findings from an earlier retro stay on show
// until the new report replaces them.
//
// 409: no repo, a TODO list, or a retro herdr still lists.
// Returns { agent, paneId, sessionId } (202).
export default defineEventHandler(async (event) => {
  const project = findByRef(loadStore().projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = await startProjectRetro(project.id)
  setResponseStatus(event, 202)
  return res
})
