// A plan's readied builds (app/utils/planReady.ts): the record — each build's
// branch, what it stacks on, its slot and worktree connect, what failed and
// why — the decision docs to write ADRs from, the build they go on, and what
// did not get readied (`issues`).
//
// Query: slotVar? — the project variable the worktree guide reads a build's
//        slot from; given, each build that starts now carries the slots to
//        offer (`slots.builds[KEY]`: proposed first — free, then idle, then
//        held; app/utils/fleetSlots.ts) — its own codebase's, under the
//        variable that codebase's guide names when it isn't the plan's — or
//        `slots.skipped[KEY]` says why there are none (`slots.why` when that
//        holds for every build).
//        Sent empty (?slotVar=) when the plan's guide names none: its own
//        builds are skipped, the others still get their codebase's slots.
//        slots? — the values the plan's guide accepts, comma-separated (1,2).
//
// Returns { plan, ready, decisions, adrBuilds, slots, issues }.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  const plan = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!plan) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const q = getQuery(event)
  const slots = typeof q.slots === 'string' ? q.slots.split(',').map((s) => s.trim()).filter(Boolean) : undefined
  return planReadyOf(store, plan, { slotVar: typeof q.slotVar === 'string' ? q.slotVar : undefined, slots })
})
