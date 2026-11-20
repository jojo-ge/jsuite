/**
 * SSE: a codebase's fleet, live (?repo=). Pushes the snapshot GET /api/fleet
 * returns — now, and again whenever it changes. One reader per codebase is
 * shared by every open page, and it only runs while someone is subscribed.
 */
const HEARTBEAT_MS = 25_000

export default defineEventHandler((event) => {
  const path = fleetRepoParam(loadStore(), getQuery(event).repo)
  const stream = createEventStream(event)
  let closed = false
  const push = (data: unknown) => {
    if (closed) return
    stream.push(JSON.stringify(data)).catch(() => {})
  }

  const off = subscribeFleet(path, push)
  const beat = setInterval(() => push({ ping: true }), HEARTBEAT_MS)
  stream.onClosed(() => {
    closed = true
    off()
    clearInterval(beat)
  })

  // What is known already goes out at once; the first read follows.
  setImmediate(() => {
    getFleet(path, 10_000).then(push).catch(() => {})
  })
  return stream.send()
})
