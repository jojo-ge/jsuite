// The release-notes session's report: the doc it published.
//
// Body: { session?, doc: DOC-n, summary? }
//
// 400 for a doc that doesn't exist; 409 for a deploy that hasn't gone out, or
// a report from a session other than the one out.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const store = loadStore()
  const deploy = deployByRef(store, getRouterParam(event, 'key'))
  const recorded = recordNotes(store, deploy, body, now())
  if (!recorded.ok) throw createError({ statusCode: recorded.status, statusMessage: recorded.error })
  saveStore(store)
  return { ok: true, deploy: deployView(store, deploy) }
})
