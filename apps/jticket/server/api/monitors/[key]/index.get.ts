// One monitor (MON-n or its id): the row GET /api/monitors gives, plus
// `previous` — the findings of its newest run that reported, which the next
// run reuses the fingerprints of so the same finding reads as recurring
// rather than new, and the priority of unless something about it changed. A
// run session reads this first.
export default defineEventHandler(async (event) => {
  const store = loadStore()
  const monitor = monitorByRef(store, getRouterParam(event, 'key'))
  const agents = await monitorAgents(store, [monitor])
  const previous = previousRunFindings(store, monitor)
  return {
    ...monitorView(store, monitor, agents),
    previous: {
      run: previous.run?.key ?? null,
      reportedAt: previous.run?.monitorRun.reportedAt ?? null,
      findings: previous.findings.map(({ fingerprint, title, severity, priority }) => ({ fingerprint, title, severity, priority })),
    },
  }
})
