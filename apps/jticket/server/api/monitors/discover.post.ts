// Dispatch a codebase's monitor discovery into herdr ({ repo }): one Fable 5.2
// session explores what the codebase runs on and reports to, proposes the
// monitors worth having to the human in its pane, and creates the ones they
// pick (POST /api/monitors). Prompt kind `monitor:discover`, skill
// `jmonitor-setup`. HITL — it gets its own tab and leaves no mark.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ repo?: unknown }>(event)) ?? {}
  return startMonitorDiscovery(body.repo ?? getQuery(event).repo)
})
