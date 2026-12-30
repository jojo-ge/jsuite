// Ready the plan's approved builds (again): cut every one's integration branch
// that has none — upstream first, a later build stacked on its upstream — then
// dispatch the `ticketplan:ready` session, which writes the ADRs and amends the
// build tickets the plan was copied up from. Approve does this itself; this is the retry. A slot or connect an
// earlier readying recorded is kept.
//
// 409: not a plan, shared, a ticket plan still drafting, no approved build, or
// a readying session still out. Returns { ready, issues } (202).
export default defineEventHandler(async (event) => {
  const res = await startPlanReadying(String(getRouterParam(event, 'id')))
  setResponseStatus(event, 202)
  return res
})
