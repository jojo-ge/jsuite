// The audit writes what it found onto its deploy.
//
// Body (every field optional): { verdict: 'ship' | 'no-ship', summary,
//   reportDoc: DOC-n, gateUrl, tickets: [TICK-n] | addTickets: [TICK-n],
//   head, base }
// `tickets` are the pre-deploy tickets this audit filed (replacing the list;
// `addTickets` adds). head/base move only while the deploy is unanswered — an
// audit run again at a newer commit is the same deploy. 400 names what is
// wrong (an unknown doc or ticket, a sha that isn't one, an empty window).
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const store = loadStore()
  const deploy = deployByRef(store, getRouterParam(event, 'key'))
  const problem = writeDeployFields(store, deploy, body, now())
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  saveStore(store)
  return deployView(store, deploy)
})
