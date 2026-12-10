// Reopen a session: `claude --resume <id>` in a new herdr tab of its
// project's workspace, transcript loaded (reopenSession,
// server/utils/sessionSweep.ts). A session that is open already is answered
// as it is (`already: true`) — the page then just goes to its pane. The
// reopened session is the human's: the session sweeper never closes it.
export default defineEventHandler((event) => reopenSession(getRouterParam(event, 'id')))
