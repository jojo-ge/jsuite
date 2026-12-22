// Start (or re-run) a deploy's inspection: one Opus 5.5 high session
// (JTICKET_DEPLOY_INSPECT_MODEL / _EFFORT; prompt kind `deploy:inspect`, skill
// `jdeploy-inspect`) checks what production is running and works the
// post-deploy tickets due for the deploy, reading only, then reports to
// POST …/inspection/report. Marking a deploy as gone out starts one by
// itself. 409 for a deploy that hasn't gone out, or while one is out.
export default defineEventHandler(async (event) => {
  const res = await startDeployInspection(getRouterParam(event, 'key'))
  setResponseStatus(event, 201)
  return res
})
