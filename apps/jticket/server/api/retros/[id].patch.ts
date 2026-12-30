// Change a retro backlog finding (RF-n or id). Body, one of:
//
//   dismissed: boolean  dismiss it, or restore it. A dismissed finding leaves
//                       the open list; a later retro that reports it again adds
//                       a sighting to it rather than raising it afresh
//   owner:     string   the codebase that must make the fix (path, ~/… or slug,
//                       one jTicket knows). The finding moves to that
//                       codebase's list with its sightings and stays there: a
//                       later report naming an owner it had still finds it
//
// 400 with neither, both, or an unknown owner; 404 for an unknown finding; 409
// when dismissing or moving one that is filed — its ticket is where it is
// decided — or moving it to a codebase that has the same finding, not fixed.
// Returns the finding whole, as GET /api/retros?full=1 lists it.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ dismissed?: unknown; owner?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = patchRetroFinding(store, getRouterParam(event, 'id'), body, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
