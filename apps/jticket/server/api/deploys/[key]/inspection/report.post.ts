// The inspection session's report.
//
// Body: { session?, status?: 'ok' | 'warn' | 'alert' | 'error', live?, summary?,
//   checks?: [{ ticket: TICK-n, result: 'held' | 'failed' | 'skipped', note? }] }
//   live    the commit production was found running
//   status  left out, it is read off the checks: a failed one alerts, a
//           skipped one warns; `error` = the inspection could not look
//
// It records what was found; it closes no ticket — the session closes the
// checks that held itself, with the evidence in their resolution. 409 for a
// deploy that hasn't gone out, or a report from a session other than the one out.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const store = loadStore()
  const deploy = deployByRef(store, getRouterParam(event, 'key'))
  const recorded = recordInspection(deploy, body, now())
  if (!recorded.ok) throw createError({ statusCode: recorded.status, statusMessage: recorded.error })
  saveStore(store)
  return { ok: true, deploy: deployView(store, deploy) }
})
