// The questions before a graph's run starts its first build, read by the
// session that asks them (skill `jgraph-questions`): the open HITL tickets of
// every build the run will still start — the list that made the session due.
// With no run on, what a start would ask about; with the questions over, [].
//
// Returns { graph: {key, title, repo}, open, tickets: [{key, title, project}] }
// — `open` = the run is waiting for the report (POST here).
export default defineEventHandler((event) => graphQuestionsView(getRouterParam(event, 'id')))
