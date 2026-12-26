// Cancel a deploy's inspection that is still out: its tab is closed and the
// mark comes off. What an earlier inspection reported stays.
export default defineEventHandler(async (event) => ({ cancelled: await cancelDeployInspection(getRouterParam(event, 'key')) }))
