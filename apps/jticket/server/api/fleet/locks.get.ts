// A codebase's lock history (?repo=, &days= 1–90, default 7): the runs that
// held or waited for its verification locks in the window — newest first —
// the runs still going with the steps seen so far, and per lock and per
// command how long runs take, how much they vary and how long they wait.
// Recorded by the sampler (server/plugins/fleetLocks.ts) from the fleet
// record's `locks` command; `recording: false` says nothing samples here.
// See app/utils/fleetLocks.ts.
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const path = fleetRepoParam(loadStore(), query.repo)
  const days = Math.min(90, Math.max(1, Number(query.days) || 7))
  const record = findKnownRepo(loadStore(), path)?.fleet ?? null
  const now = await currentLocks(path, record)
  return fleetLockHistory(path, days, now.ok ? now.locks.map((l) => l.id) : [])
})
