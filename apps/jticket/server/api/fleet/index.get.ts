// A codebase's fleet (?repo= path, ~/… or slug): its local dev environments
// as they stand now, each joined to the project or ticket whose branch it
// holds. `source` says where they came from — 'contract' (the codebase's
// fleet record answered) or 'introspected' (jTicket's own read of git
// worktrees and docker compose; read-only) — and `error` why a record's state
// command could not be used. `jobs` is the last action run on each root
// environment. `?fresh=1` skips the short cache. See app/utils/fleet.ts.
export default defineEventHandler((event) => {
  const query = getQuery(event)
  const path = fleetRepoParam(loadStore(), query.repo)
  return getFleet(path, query.fresh ? 0 : 1_500)
})
