/**
 * One log source of one environment (?repo=&env=&source=&tail=).
 *
 * `source` is an id from the environment's `logs`, or `job` — the output of
 * the last action run on the environment's root, which every environment has.
 *
 * By default this is an SSE stream: the last `tail` lines (500; 1–5000), then
 * new lines as they are written. Each message is {lines, reset?} — `reset`
 * means the source started over, so drop what is on screen — and carries an
 * event id, so a browser that reconnects resumes where it was. Nothing is
 * followed once the connection closes.
 *
 * `&follow=0` answers the tail once, as plain text — for curl and agents.
 */
import { JOB_LOG_SOURCE, findFleetEnv, type FleetLogSource } from '../../../app/utils/fleet'

const HEARTBEAT_MS = 25_000

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const path = fleetRepoParam(loadStore(), query.repo)
  const envId = String(query.env ?? '')
  const sourceId = String(query.source ?? JOB_LOG_SOURCE)
  const tail = clampTail(query.tail)

  const snapshot = await getFleet(path, 5_000)
  const found = findFleetEnv(snapshot.environments, envId)
  if (!found) throw createError({ statusCode: 404, statusMessage: `no environment "${envId}" in this fleet` })
  const source: FleetLogSource | undefined =
    sourceId === JOB_LOG_SOURCE
      ? { id: JOB_LOG_SOURCE, label: 'last action', kind: 'file', path: fleetJobLog(path, found.root.id) }
      : found.env.logs.find((l) => l.id === sourceId)
  if (!source) throw createError({ statusCode: 404, statusMessage: `"${found.env.name}" has no log source "${sourceId}"` })

  if (query.follow === '0' || query.follow === 'false') {
    const text = await readFleetLogTail(path, source, tail)
    if (text === null) throw createError({ statusCode: 400, statusMessage: `"${sourceId}" is a command source — it can only be followed` })
    setHeader(event, 'content-type', 'text/plain; charset=utf-8')
    return text
  }

  const stream = createEventStream(event)
  let closed = false
  const follower = followFleetLog(path, source, {
    tail,
    resume: String(getHeader(event, 'last-event-id') ?? ''),
    push: (batch) => {
      if (closed) return
      stream.push({ id: batch.cursor, data: JSON.stringify({ lines: batch.lines, reset: batch.reset === true }) }).catch(() => {})
    },
  })
  const beat = setInterval(() => {
    if (!closed) stream.push({ event: 'ping', data: '1' }).catch(() => {})
  }, HEARTBEAT_MS)
  stream.onClosed(() => {
    closed = true
    follower.stop()
    clearInterval(beat)
  })
  return stream.send()
})
