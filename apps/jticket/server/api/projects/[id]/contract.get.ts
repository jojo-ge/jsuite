// A build's contract: its decisions page (null until an agent has prepared
// it), whose turn it is, what the answers have written so far, and — for the
// session that prepares it — the branch, the builds that wait and what was
// settled on the graph's other contracts. Reads only.
export default defineEventHandler((event) => contractView(getRouterParam(event, 'id')))
