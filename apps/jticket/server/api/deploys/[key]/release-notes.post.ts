// Start (or re-run) the session that writes a deploy's release notes: one
// Opus 5.5 medium session (JTICKET_DEPLOY_NOTES_MODEL / _EFFORT; prompt kind
// `deploy:notes`, skill `jrelease-notes`) reads GET …/changes, publishes ONE
// doc on the codebase's Post-deploy project tagged `release-notes`, and
// reports it to POST …/release-notes/report. Marking a deploy as gone out
// starts one by itself. 409 for a deploy that hasn't gone out, or while one is out.
export default defineEventHandler(async (event) => {
  const res = await startDeployNotes(getRouterParam(event, 'key'))
  setResponseStatus(event, 201)
  return res
})
