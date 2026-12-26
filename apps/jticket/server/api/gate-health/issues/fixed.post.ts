// A session fixed a gate issue inline — the test failed three reruns, so it
// was a real failure the session had to fix before finishing, and Gate health
// already listed it. `jt flake fixed` is the same call. Body:
//
//   issue?:  GI-n                     the entry, when the session knows it — or
//   file?, test?:                     the test (a session knows the test, not always the key)
//   ticket? | project? | repo?        what it ran for (needed with file/test)
//   pr?:     PR-n                     the PR the fix went in
//   note?:   one line
//
// Turns an open or filed issue fixed, recording the ticket or PR it named; a
// later sighting reopens it. One that matches no entry answers `fixed: false`
// with why and stores nothing. 400 with neither an issue nor a test; 409 for
// a derived issue (it closes by itself when its figure recovers).
// Returns { fixed, already?, issue, message }.
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const store = loadStore()
  const res = recordGateFixed(store, body, now())
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  if (res.value.fixed && !res.value.already) saveStore(store)
  return res.value
})
