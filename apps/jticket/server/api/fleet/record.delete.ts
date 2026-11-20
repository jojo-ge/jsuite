// Drop a codebase's fleet record (?repo=). The Fleet page falls back to what
// jTicket can see by itself — git worktrees and compose containers, no
// actions — until the setup runs again. Job logs are kept.
export default defineEventHandler((event) => {
  const store = loadStore()
  const path = fleetRepoParam(store, getQuery(event).repo)
  const repo = findKnownRepo(store, path)
  const had = !!repo?.fleet
  if (repo && had) {
    repo.fleet = null
    saveStore(store)
  }
  return { cleared: had }
})
