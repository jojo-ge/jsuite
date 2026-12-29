// The auto loop's merge sweep reporting that it's finished. The loop's merge
// phase waits on this, not on PR statuses: once it lands, the loop moves on
// if every PR merged, or pauses with the reasons if any didn't. A run paused
// for waiting on it too long goes on by itself.
//
// Body: { sweep?, unmerged?: [{ pr: string, reason: string }],   // [] = all landed
//         verify?: {status, summary, tickets, failed,
//                   flakes?: [{file, test, kind?, suite?, reruns, error?}]} }
//
// `verify.flakes` — what failed and then passed when its file was rerun
// alone — becomes Gate health sightings in the project's codebase, with the
// sweep as their source (applyMergeReport): a green tip with flakes stays
// green, a malformed entry is dropped and named in the answer's
// `flakes.dropped` (never refusing the report), and the same sweep's report
// applied twice adds its sightings once.
//
// 409 when no auto-loop sweep is waiting on a report (its flakes are recorded
// all the same). Returns the loop state, with `flakes: {recorded, dropped}`.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = (await readBody(event)) ?? {}
  const found = findByRef(loadStore().projects, id)
  if (!found) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  // The tip its check was made on (git), and what the machine is doing, read before the synchronous load → save.
  const tip = await integrationTip(found)
  const repo = projectRepoPath(found)
  const load = repo ? await machineLoad(loadStore(), repo) : undefined
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const res = applyMergeReport(store, project, body, { tip, ceiling: verifyCeilingFor(store, project), now: now(), load })
  if (res.error) {
    if (res.flakes.recorded.length) saveStore(store)
    throw res.error
  }
  saveStore(store)
  void advanceAutoLoop(project.id)
  return { ...res.auto, flakes: res.flakes }
})
