// Cancel the release-notes session that is still out: its tab is closed and
// the mark comes off. Notes already written stay linked.
export default defineEventHandler(async (event) => ({ cancelled: await cancelDeployNotes(getRouterParam(event, 'key')) }))
