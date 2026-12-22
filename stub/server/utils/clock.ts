/**
 * The Clock seam: the single source of "now" for the server.
 *
 * Services and read assembly never call `new Date()` for the current instant —
 * they take a `Date` sourced from a Clock. Two adapters make the seam real:
 * `systemClock` in production, `fixedClock` in tests (so every branch on time is
 * deterministic). The handler exposes a per-request clock whose `now()` is
 * memoized, giving the invariant "one request, one now".
 */
export interface Clock {
  now: () => Date
}

/** Production adapter: the wall clock. The one sanctioned `new Date()` for "now". */
export const systemClock: Clock = {
  now: () => new Date(),
}

/** Test adapter: a clock frozen at `instant`. */
export function fixedClock(instant: Date): Clock {
  return { now: () => instant }
}

/**
 * A request-scoped clock: reads the wall clock once, lazily, then returns that
 * same instant for the rest of the request. Backed by the handler context so
 * every reading of the time in one request agrees.
 */
export function requestClock(): Clock {
  let instant: Date | undefined
  return { now: () => (instant ??= new Date()) }
}
