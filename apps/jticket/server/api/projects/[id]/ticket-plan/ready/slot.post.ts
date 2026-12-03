// The slot the human picked for a build that starts now (the readying
// session's last question). Set as the project variable the worktree guide
// names, then the worktree is connected through the cut-and-connect path.
//
// Body: { project: "PROJ-n", slotVar?: "slot_environment", value: "1" | "", why? }
//   value "" = no slot yet — nothing set or connected; `why` says why (none
//   free or idle, no worktree guide, no fleet record).
//
// 400: not a build the plan readied, no slotVar, a variable name a project
// can't have, a slot the codebase's fleet doesn't have. 409: no fleet record.
// Returns { build, slot, connect: { dispatched, why } | null }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  return setReadySlot(String(getRouterParam(event, 'id')), body)
})
