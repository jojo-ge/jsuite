// Report a gate issue to the codebase's register — what a session does when
// a test failed and passed on a rerun of its file alone (`jt flake` is the
// same call). Body:
//
//   ticket? | project? | repo?   what it ran for (TICK-n, PROJ-n, a path) — one names the codebase
//   kind?:    flake (default) | timeout | infra   — failing comes only from a monitor
//   gate?:    test (default) | e2e | lint | typecheck | guards | build
//   file:     the test's file (flake, timeout) — required for them
//   test?:    the test's name
//   suite?:   an infra failure's suite; with `error`, what tells one apart
//   error?:   the error output (an excerpt is kept)
//   reruns?:  how many reruns it took
//   command?, scope?: whole | filtered
//   source?:  session (default) | sweep | monitor | shell
//   monitorRun?: PROJ-n   a monitor's run project (source: monitor)
//   at?, session?:  a monitor's transcript sighting — when it happened, and
//                   the session it was found in (the same session and test
//                   again adds nothing)
//
// The same test twice is one entry with two sightings; a flake and a timeout
// of one test share an entry. The server stamps what the machine was doing
// (the lock, the agents at work). 400 — storing nothing — for no codebase
// jTicket knows, an unknown kind or gate, or a flake with no file.
// Returns { issue, sighting, existed, duplicate, message }.
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  // The machine's load, read before the synchronous load → save (each part bounded; it never refuses a report).
  const first = loadStore()
  const repo = gateReportRepo(first, body, now())
  if (!repo.ok) throw createError({ statusCode: repo.status, statusMessage: repo.error })
  const load = await machineLoad(first, repo.value)
  const store = loadStore()
  const res = recordGateReport(store, body, { now: now(), load })
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
