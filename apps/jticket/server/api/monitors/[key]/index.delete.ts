// Delete a monitor and every run of it: the run projects and the finding
// tickets that are their record go with it (anything a human added to a run
// is left with no project), and its herdr tabs are closed. 409 while a run is
// still out — cancel it first.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  const monitor = monitorByRef(store, getRouterParam(event, 'key'))
  const out = monitorRuns(store, monitor).find((p) => p.monitorRun.status === 'running')
  if (out) {
    const agents = await herdrAgents()
    if (out.monitorRun.session && (agents?.has(out.monitorRun.session.agent) ?? true)) {
      throw createError({ statusCode: 409, statusMessage: `${monitor.key} is running (${out.key}) — cancel that run first` })
    }
  }
  const runs = deleteMonitor(store, monitor, now())
  saveStore(store)
  await closeMonitorTabs(monitor, runs)
  return { deleted: monitor.key, runs }
})
