// Send back — the Review tab's button on a plan review project. Body:
// { ticketKeys: string[] }. Each picked finding ticket becomes a HITL
// decision ticket on the plan it reviewed (its title, description and a link
// back), and the finding ticket records the ticket it became; one already sent
// files nothing new. 409 for any other project. Starts nothing — the human
// settles them on the plan, then reruns the review.
// Returns { target, sent: [{key, ticketKey}], already, refused }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ ticketKeys?: unknown }>(event)) ?? {}
  const store = loadStore()
  const result = sendBackFindings(store, getRouterParam(event, 'id'), body, now(), JTICKET_PUBLIC)
  if (result.sent.length) saveStore(store)
  return result
})
