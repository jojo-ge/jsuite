// A codebase's deploys (?repo= path, ~/… or slug): its two standing projects
// with what is open in each, every deploy record newest first (its window,
// the audit's verdict, the answer, the tickets due for it, its inspection and
// release notes), which one waits for its answer (`pending`), which is live
// (`live`), whether an audit can start now (`gate`), and the old per-audit
// and follow-ups projects still to fold in (`fold`). See app/utils/deploys.ts.
export default defineEventHandler((event) => {
  const store = loadStore()
  const path = resolveRepoParam(store, getQuery(event).repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  return deploysSnapshot(store, path)
})
