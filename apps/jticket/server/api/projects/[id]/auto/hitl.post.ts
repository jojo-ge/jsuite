// The human starting the HITL tickets an auto-mode run is waiting on — the
// Run setup tab's and the strip's Launch buttons. The engine never dispatches
// a HITL ticket; it waits on one that holds AFK work (humanWait in
// app/utils/autoLoop.ts), and this is how the human starts them without leaving the run: each gets the hand-off
// the run gives its other tickets, in a herdr tab of its own.
//
// Body: { tickets?: ["TICK-7", …] } — which of the waited-on tickets; left
// out (or empty), all of them.
//
// Returns { launched: [{ticket, agent, tabId}], failed: [{ticket, error}] }.
// 409 when auto is off, the phase in progress waits on no HITL ticket, or a
// named ticket isn't one it waits on; when nothing could be started, the
// first failure's own error (herdr down, a frozen ticket).
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = (await readBody<{ tickets?: unknown }>(event)) ?? {}
  if (body.tickets !== undefined && !Array.isArray(body.tickets)) {
    throw createError({ statusCode: 400, statusMessage: 'send {"tickets": ["TICK-n", …]} or nothing' })
  }
  const raw: unknown[] = Array.isArray(body.tickets) ? body.tickets : []
  const keys = [...new Set(raw.map((k) => String(k).trim()).filter(Boolean))]
  const project = findByRef(loadStore().projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return launchHumanTickets(project.id, keys)
})
