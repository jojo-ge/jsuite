// A graph's run, read: every build's state in it (shipped, running, starting,
// waiting, stopped, held, ended without a push, waiting its turn), what the
// run stands still on for the operator, and whether Start would start
// (`blocked` says why not). With no run yet it is what pressing Start would
// do. The rules are app/utils/graphRun.ts.
//
// Returns { graph, on, run, nodes: [{nodeId, projectKey, title, state, why,
// needsYou, action, stops, step, upstream, mergeDown}], summary,
// plannedStops, blocked, slotVar, forks }. Its slots are GET …/slots.
export default defineEventHandler((event) => {
  const store = loadStore()
  return graphRunView(store, findGraph(store, getRouterParam(event, 'id')))
})
