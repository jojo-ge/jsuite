// The outcome session reporting what it made. The record is appended to the
// project's outcomes (a later outcome keeps the earlier ones) and the running
// mark comes off. Taken with no session out too (a cancelled session that
// finished anyway).
//
// Body: {
//   summary?: string,       // two or three sentences: what was produced, what it is missing
//   documents?: string[],   // DOC-n (or a pool document's key) of every document made
//   projects?: string[],    // PROJ-n of every project made
// }
//
// 400: a malformed body, or a ref that names nothing. 409: a project made
// since the session started has auto mode on, its integration branch cut, or
// a ticket in progress or picked up — an outcome's projects are created and
// nothing more.
// When the research sits in a graph, each plan or build project named that was
// made since the session started joins it as a node directly after the research node (not moved on into); outside a
// graph nothing is made.
// Returns { wasRunning, record, linked: [{graph, nodeId, project}] }.
export default defineEventHandler(async (event) => recordResearchOutcome(getRouterParam(event, 'id'), await readBody(event).catch(() => null)))
