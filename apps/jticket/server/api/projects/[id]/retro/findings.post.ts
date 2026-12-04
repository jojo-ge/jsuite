// The retro session reporting back: its findings replace what the project
// held and the running mark comes off. Taken with no retro out too (a
// cancelled session that finished anyway, a /retro run by hand).
//
// Body: {
//   summary?: string,          // two or three sentences on how the sessions went
//   findings: [{
//     category: 'navigation' | 'checks' | 'standards' | 'agents-md' | 'tool-economy' | 'no-ops' | 'information-access' | 'other',
//     severity: 'high' | 'medium' | 'low',
//     title: string,           // one line: what to change (required)
//     detail?: string,         // what happened and what it cost
//     evidence?: string,       // session ids, ticket keys, files, quoted errors
//     suggestion?: string,     // the concrete change
//     fingerprint?: string,    // the file or rule it names — matched, with
//                              // the category, against the codebase's backlog
//     matches?: string,        // RF-n: the open backlog finding this is
//                              // another sighting of (GET /api/retros)
//   }]                         // [] = nothing worth changing
// }
//
// A finding with no title is dropped (counted in `dropped`); the list is
// stored most severe first. Each finding is matched into the codebase's retro
// backlog (server/utils/retroBacklog.ts): one seen before adds this project as
// a sighting of that entry instead of a new one.
// 400 when `findings` isn't a list.
// Returns { wasRunning, dropped, retro, backlog: {created, seenAgain} }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ summary?: unknown; findings?: unknown }>(event)) ?? {}
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = recordRetroFindings(project, body, store)
  saveStore(store)
  return res
})
