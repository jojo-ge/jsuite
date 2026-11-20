// Dispatch a monitor's setup into herdr: one Fable 5.2 high session works out
// how this codebase reaches what the monitor should watch (or, for a check of
// the code itself, what to read), asks the human in its pane for what the
// repo can't say, proves the check once and PUTs the recipe. Prompt kind
// `monitor:setup`, skill `jmonitor-setup`. For a draft, or to bring a recipe
// up to date. 409 while a setup session is already out.
export default defineEventHandler(async (event) => {
  const res = await startMonitorSetup(getRouterParam(event, 'key'))
  return { monitor: res.monitor.key, agent: res.agent, paneId: res.paneId, sessionId: res.sessionId, workspace: res.workspace }
})
