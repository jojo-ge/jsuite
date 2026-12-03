// A build's final review (TICK-1226): the one review of its work whole — when
// it ran, the head it read, its verdict, the findings still open, and whether
// the branch has moved since (`stale`: reviewed at an older head). The
// project page's Overview reads it. { finalReview: null } for any project
// that isn't a build; `last: null` for a build with none yet.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return { finalReview: await readFinalReview(store, project) }
})
