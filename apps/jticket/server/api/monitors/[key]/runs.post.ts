// Run a monitor: a new project of mode `monitor` is this run's record, and one
// Opus 5.5 high session (JTICKET_MONITOR_MODEL / _EFFORT) follows the recipe,
// read-only, and reports into it — POST /api/projects/:id/monitor-run/report.
// Prompt kind `monitor:run`, skill `jmonitor-run`. 409 for a draft, and while
// a run is still out. Returns { monitor, project, agent, paneId, sessionId }.
export default defineEventHandler(async (event) => {
  const res = await startMonitorRun(getRouterParam(event, 'key'))
  setResponseStatus(event, 201)
  return res
})
