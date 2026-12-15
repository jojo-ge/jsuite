// Every graph whose run is on or still has a merge-down in flight
// (?repo=<codebase path> keeps the graphs that codebase holds — the graph's
// own or any node's, graphSpansRepo) — what the Running page
// lists above the builds' own cards. Each is the run as GET
// /api/graphs/:id/run answers it, with the graph's name and link.
export default defineEventHandler((event) => {
  const repo = String(getQuery(event).repo ?? '').trim()
  const store = loadStore()
  const path = repo ? resolveRepoDir(repo) : ''
  const live = new Set(graphsToAdvance(store))
  return store.graphs
    .filter((g) => live.has(g.id) && (!path || graphSpansRepo(store, g, path)))
    .map((g) => ({ ...graphRunView(store, g), name: graphView(store, g).name, url: `/graphs/${g.key}` }))
})
