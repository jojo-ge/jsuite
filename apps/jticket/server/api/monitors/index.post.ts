// Create a monitor in a codebase. Two shapes:
//   { repo, purpose, name? }               a draft — what it should watch; its
//                                          setup session (POST …/:key/setup)
//                                          writes the recipe
//   { repo, name, purpose?, tool?, recipe, access?, sources?, verified?, author? }
//                                          a whole monitor — what a discovery
//                                          session POSTs for each one picked
// `recipe` is markdown for agents; `access` names how the check authenticates
// and never holds a secret; `sources` are repo-relative files the recipe rests
// on, hashed now. 400 with neither purpose nor recipe. Starts nothing.
import { cleanMonitorFields } from '../../../app/utils/monitors'

export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const store = loadStore()
  const path = monitorRepoParam(store, body.repo ?? getQuery(event).repo)
  const { fields, problems } = cleanMonitorFields(body)
  if (problems.length) throw createError({ statusCode: 400, statusMessage: problems.join('; ').slice(0, 500) })
  const made = createMonitor(store, path, fields, now())
  if (!made.ok) throw createError({ statusCode: 400, statusMessage: made.error })
  saveStore(store)
  setResponseStatus(event, 201)
  return monitorView(store, made.monitor, new Map())
})
