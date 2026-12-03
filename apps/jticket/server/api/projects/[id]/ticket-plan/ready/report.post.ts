// The readying session reporting back: the mark comes off and its summary is
// kept — what was readied, and every build left without a branch, a slot or
// a connect, with why.
//
// Body: { summary?: string }
// Returns { ready, issues }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ summary?: unknown }>(event)) ?? {}
  return reportPlanReady(String(getRouterParam(event, 'id')), body)
})
