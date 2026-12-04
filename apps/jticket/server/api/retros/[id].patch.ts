// Dismiss a retro backlog finding (RF-n or id), or restore it: {dismissed:
// true | false}. A dismissed finding leaves the open list; a later retro that
// reports it again adds a sighting to it rather than raising it afresh.
//
// 400 without a boolean `dismissed`; 404 for an unknown finding; 409 when
// dismissing one that is filed — its ticket is where it is decided.
// Returns the finding as GET /api/retros lists it.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ dismissed?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = dismissRetroFinding(store, getRouterParam(event, 'id'), body.dismissed, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
