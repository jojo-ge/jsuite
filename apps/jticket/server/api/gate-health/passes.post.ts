// A monitor run's pass over the codebase's suite — the monitor's report to
// Gate health, beside the sightings it posts to /api/gate-health/issues
// (source: monitor). Body:
//
//   project:  PROJ-n           the monitor run's own project
//   runs:     [{outcome: 'passed' | 'failed', failed?: n, ms?: n, note?}]   3 to 5
//   summary?: string
//
// Recorded on the codebase (the page shows the last pass above the issue
// list). A clean pass closes nothing: every unsolved test issue the pass did
// not sight is noted "not seen in the last pass", with the pass's date and
// run count, and keeps its status. Post the sightings first, then the pass.
// 400 for a project that is not a monitor run, or a run count outside 3–5.
// Returns { pass, notSeen: [GI-n] }.
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const store = loadStore()
  const res = recordGatePass(store, body, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
