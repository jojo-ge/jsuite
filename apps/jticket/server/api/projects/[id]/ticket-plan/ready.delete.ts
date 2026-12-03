// Cancel the plan's readying session: close its herdr pane (best-effort) and
// take the mark off. Branches cut, ADRs committed and slots set stay.
// Returns { cancelled: boolean }.
export default defineEventHandler(async (event) => {
  return { cancelled: await cancelPlanReadying(String(getRouterParam(event, 'id'))) }
})
