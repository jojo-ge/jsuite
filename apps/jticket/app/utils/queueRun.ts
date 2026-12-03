// What every queue run's POST takes — Run research (research-run.post.ts) and
// Grill Figure-outs (figure-out-run.post.ts) alike. No body (or `{}`) starts a
// run; every other call is one field: `stop` (true|false), `retry` (true), and
// for a kind that offers it `dismiss` (true). Anything else is refused rather
// than read as a start — a mistyped Stop must never dispatch sessions.
//
// The run itself is auto mode with `queue` set (app/utils/autoLoop.ts →
// QUEUE_POLICY); the shared start/stop/retry is server/utils/queueRun.ts.

/** A call a queue run's POST takes besides the start. */
export type QueueRunCall = 'stop' | 'retry' | 'dismiss'

const CALL_SHAPE: Record<QueueRunCall, { shape: string; ok: (v: unknown) => boolean; why: string }> = {
  stop: { shape: '{stop: true|false}', ok: (v) => typeof v === 'boolean', why: 'stop must be true or false' },
  retry: { shape: '{retry: true}', ok: (v) => v === true, why: 'retry must be true' },
  dismiss: { shape: '{dismiss: true}', ok: (v) => v === true, why: 'dismiss must be true' },
}

/** 'a, b or c' / 'a and b' — a list in a sentence. */
function listed(items: readonly string[], last: string): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`
}

/**
 * What is wrong with a queue run's POST body, or null. `calls` are the calls
 * this kind takes besides the start.
 */
export function queueRunBodyProblem(body: unknown, calls: readonly QueueRunCall[]): string | null {
  if (body == null || body === '') return null
  const shapes = `{} to start, ${listed(calls.map((c) => CALL_SHAPE[c].shape), 'or')}`
  const send = `send ${shapes}`
  if (typeof body !== 'object' || Array.isArray(body)) return `the body must be a JSON object: ${shapes}`
  const b = body as Record<string, unknown>
  const keys = Object.keys(b)
  const unknown = keys.filter((k) => !(calls as readonly string[]).includes(k))
  if (unknown.length) return `unknown field${unknown.length === 1 ? '' : 's'} ${unknown.join(', ')} — ${send}`
  if (keys.length > 1) return `send one of ${listed(calls, 'and')} at a time (got ${keys.join(', ')})`
  for (const c of calls) if (c in b && !CALL_SHAPE[c].ok(b[c])) return CALL_SHAPE[c].why
  return null
}
