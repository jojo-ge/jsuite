// Cancel a monitor run that is still out: its herdr tab is closed and the run
// is marked cancelled. The project stays as the record that it was started;
// `cancelled` is false when the run had already ended.
export default defineEventHandler(async (event) => {
  const res = await cancelMonitorRun(getRouterParam(event, 'id'))
  return { cancelled: res.cancelled, status: res.project.monitorRun?.status }
})
