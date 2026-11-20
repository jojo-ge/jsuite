// Write a monitor — what its setup session calls once the check has run once
// for real, and how a human renames one. Fields left out stay as they are:
//   { name?, purpose?, tool?, recipe?, access?, sources?, verified?, author? }
// A written `recipe` takes the setup mark off and is unverified unless the
// same call says `verified: true`; `sources` (repo-relative paths) are hashed
// now, so a later change to one marks the monitor stale. 400 on text over its
// cap or a source outside the repo.
import { cleanMonitorFields } from '../../../../app/utils/monitors'

export default defineEventHandler(async (event) => {
  const store = loadStore()
  const monitor = monitorByRef(store, getRouterParam(event, 'key'))
  const { fields, problems } = cleanMonitorFields(await readBody(event))
  if (problems.length) throw createError({ statusCode: 400, statusMessage: problems.join('; ').slice(0, 500) })
  const problem = writeMonitorFields(monitor, fields, now())
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  saveStore(store)
  return monitorView(store, monitor, await monitorAgents(store, [monitor]))
})
