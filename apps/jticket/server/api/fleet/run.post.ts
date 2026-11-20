// Run one action on one environment of a codebase's fleet (?repo=).
//   { env: "<environment id>", action: "<action id>", params?: { name: value } }
// → 202 { job }. The environment and the action must be in the fleet as the
// codebase reports it right now, and the parameters must be ones the action
// declared; the command is the record's `run` template, run detached in the
// repo root with its output going to the environment's job log (log source
// `job`). One action at a time per root environment: 409 while one runs.
// 409 too for a codebase with no record, or a read-only one.
//
// The body must be sent as JSON. A page on another site can make a browser
// POST here, but not with that content type unless this server answers its
// preflight, which it never does — so this is what keeps a stray web page
// from running commands on the machine.
export default defineEventHandler(async (event) => {
  if (!String(getHeader(event, 'content-type') ?? '').toLowerCase().includes('application/json')) {
    throw createError({ statusCode: 415, statusMessage: 'send the body as application/json' })
  }
  const path = fleetRepoParam(loadStore(), getQuery(event).repo)
  const body = (await readBody<{ env?: unknown; action?: unknown; params?: unknown }>(event)) ?? {}
  const env = typeof body.env === 'string' ? body.env : ''
  const action = typeof body.action === 'string' ? body.action : ''
  if (!env || !action) throw createError({ statusCode: 400, statusMessage: 'env and action are required' })
  const job = await startFleetJob(path, { env, action, params: body.params })
  setResponseStatus(event, 202)
  return { job }
})
