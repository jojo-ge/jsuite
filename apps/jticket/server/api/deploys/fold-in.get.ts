// What folding a codebase's old projects into its standing two would do
// (?repo=) — a dry run of POST /api/deploys/fold-in: one entry per old audit
// board (mode predeploy → Pre-deploy) and follow-ups project (→ Post-deploy),
// with the open tickets that would move and, for one that would be left
// alone, why. Reads only.
export default defineEventHandler((event) => {
  const store = loadStore()
  const path = resolveRepoParam(store, getQuery(event).repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  return { repo: path, fold: foldPlanFor(store, path) }
})
