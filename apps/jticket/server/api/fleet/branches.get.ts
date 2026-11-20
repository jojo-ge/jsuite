// The codebase's local branches (?repo=), most recently committed first —
// what the Fleet page offers for an action's `branch` parameter.
export default defineEventHandler(async (event) => {
  const path = fleetRepoParam(loadStore(), getQuery(event).repo)
  return { branches: await fleetBranches(path) }
})
