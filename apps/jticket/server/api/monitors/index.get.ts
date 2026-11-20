// A codebase's monitors (?repo= path, ~/… or slug): each with where it stands
// (draft / ready / stale, and whether a setup session is out), its runs
// newest first, the newest run that reported (`lastRun`) and the run out now
// (`running`). See app/utils/monitors.ts.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  const path = resolveRepoParam(store, getQuery(event).repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const monitors = monitorsOfRepo(store, path)
  const agents = await monitorAgents(store, monitors)
  return { repo: path, monitors: monitors.map((m) => monitorView(store, m, agents)) }
})
