// The auto loop's merge sweep reporting that it's finished. The loop's merge
// phase waits on this, not on PR statuses: once it lands, the loop moves on
// if every PR merged, or pauses with the reasons if any didn't.
//
// Body: { unmerged?: [{ pr: string, reason: string }], verify?: {status, summary, tickets} }   // [] = all landed
//
// 409 when no auto-loop sweep is waiting on a report. Returns the loop state.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = (await readBody(event)) ?? {}
  const found = findByRef(loadStore().projects, id)
  if (!found) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  // The tip its check was made on (git), read before the synchronous load → save.
  const tip = await integrationTip(found)
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const auto = recordMergeReport(project, body, tip, verifyCeilingFor(store, project))
  saveStore(store)
  void advanceAutoLoop(project.id)
  return auto
})
