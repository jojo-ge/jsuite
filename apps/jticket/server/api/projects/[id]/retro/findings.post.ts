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
//   }]                         // [] = nothing worth changing
// }
//
// A finding with no title is dropped (counted in `dropped`); the list is
// stored most severe first. 400 when `findings` isn't a list.
// Returns { wasRunning, dropped, retro }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ summary?: unknown; findings?: unknown }>(event)) ?? {}
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = recordRetroFindings(project, body)
  saveStore(store)
  return res
})
