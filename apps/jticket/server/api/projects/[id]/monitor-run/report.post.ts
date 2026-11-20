// A monitor run's session reporting back into the run's project.
//
// Body: {
//   status?: 'ok' | 'warn' | 'alert' | 'error',  // error = the check could not run;
//                                                // left out, the findings decide
//   summary?: string,                            // two or three sentences
//   headOid?: string,                            // the commit a check of the code read
//   findings: [{
//     fingerprint?: string,   // what makes it the same finding next run — reuse the
//                             // previous run's (GET /api/monitors/:key → previous)
//     severity?: 'critical' | 'high' | 'medium' | 'low' | 'info',
//     title: string,          // one line (required)
//     detail?: string, evidence?: string, suggestion?: string,
//     url?: string,           // the finding in the tool
//     where?: string,         // a file:line, a resource, an environment
//   }]                        // [] = nothing found
// }
//
// Each finding becomes a record-only ticket on the project, marked new or
// recurring against the monitor's previous reported run; what that run had
// and this one doesn't is kept as `gone`. A second report replaces the first.
// 400 when `findings` isn't a list, 409 when the project is not a monitor run.
// Returns { status, findings: [{ticket, fingerprint, state, severity}], gone, comparedTo, dropped, wasRunning }.
export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = recordMonitorReport(store, project, body, JTICKET_PUBLIC, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.result
})
