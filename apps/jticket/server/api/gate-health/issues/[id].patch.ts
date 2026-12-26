// Dismiss a gate issue (GI-n or id), or restore it: {dismissed: true | false}.
// A dismissed issue leaves the unsolved count; a later sighting adds to it
// and it stays dismissed. A derived issue stays dismissed while its figure is
// still over the line, and the dismissal lapses once the figure recovers.
//
// 400 without a boolean `dismissed`; 404 for an unknown issue; 409 when
// dismissing one that is filed (its ticket is where it is decided) or fixed.
// Returns the issue as GET /api/gate-health lists it.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ dismissed?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = dismissGateIssue(store, getRouterParam(event, 'id'), body.dismissed, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
