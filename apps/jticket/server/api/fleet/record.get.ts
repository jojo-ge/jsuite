// A codebase's fleet record (?repo=): the two commands that show and drive
// its local dev environments, as its setup session proved them. `state` is
// re-derived per read — 'stale' means a file the record rests on changed
// (`changed` names them). GET /api/fleet/contract is what the commands must do.
export default defineEventHandler((event) => {
  const store = loadStore()
  const path = fleetRepoParam(store, getQuery(event).repo)
  const record = findKnownRepo(store, path)?.fleet ?? null
  return { repo: path, record, ...fleetRecordState(path, record) }
})
