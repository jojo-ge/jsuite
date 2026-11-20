// Cancel a monitor's setup session: its tab is closed and the mark comes off.
// Whatever recipe the monitor already had stays.
export default defineEventHandler(async (event) => {
  return { cancelled: await cancelMonitorSetup(getRouterParam(event, 'key')) }
})
