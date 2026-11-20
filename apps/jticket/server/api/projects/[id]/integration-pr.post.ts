// Open the project's ONE real GitHub PR: integration branch → its base (the
// default branch, or the integration branch of the build it stacks on —
// project.integrationBase, app/utils/stacking.ts).
// Ticket-sized review happens in local PRs; this is the roll-up the world sees.
// Pushes the branch first (so the PR reflects everything merged locally), then
// creates the PR via gh — or returns the existing one, so the button is safe to
// re-click. The auto loop makes the same call as every run ends
// (shipRun, server/utils/rollupPr.ts).
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return openRollupPr(store, project)
})
