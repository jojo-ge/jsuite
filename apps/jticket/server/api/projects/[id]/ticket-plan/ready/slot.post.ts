// The slot the human picked for a build that starts now. Set as the project variable the worktree guide
// names, then the worktree is connected through the cut-and-connect path.
//
// Body: { project: "PROJ-n", slotVar?: "slot_environment", value: "1" | "", why? }
//   value "" = no slot yet — nothing set or connected; `why` says why (none
//   free or idle, no worktree guide, no fleet record).
//
// 400: not a build the plan readied, a slotVar that isn't the one the worktree
// guide names, a value that isn't one of the codebase's slots (its main
// checkout never is) or is reserved. 409: the codebase has no slots to pick from.
// Returns { build, slot, connect: { dispatched, why } | null }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  return setReadySlot(String(getRouterParam(event, 'id')), body)
})
