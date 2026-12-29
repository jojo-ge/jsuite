// A plan's readied builds (app/utils/planReady.ts): the record — each build's
// branch, what it stacks on, its slot and worktree connect, what failed and
// why — the decision docs to write ADRs from, the builds they go on, the build
// tickets to amend (`sources`), and what did not get readied (`issues`). The
// slots a build could be given are GET /api/projects/:id/slot.
//
// Returns { plan, ready, decisions, adrBuilds, sources, issues }.
export default defineEventHandler((event) => {
  const store = loadStore()
  const plan = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!plan) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return planReadyOf(store, plan)
})
