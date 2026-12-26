# The server owns "now"

Every time-dependent decision on the server reads one clock, and the client
never tells the server what time it is.

- **The seam.** `Clock = { now(): Date }` (`server/utils/clock.ts`), with
  `systemClock` in production and `fixedClock(instant)` in tests. Two adapters
  are what make it a real seam.
- **One request, one now.** `defineApiHandler` builds a `requestClock()` that
  reads the wall clock once, lazily, and memoizes it; the route gets it as
  `clock` ([ADR-0005](0005-the-handler-context-supplies-the-database-and-the-time.md)).
  Every reading of the time in one request agrees on a single instant.
- **Services take the time as data.** A service that stamps a row or judges a
  rule takes `now: Date` from its caller (`NoteService.create(db, input, now)`)
  and never calls `new Date()` itself. A note's `createdAt` and `updatedAt`
  are the request's instant, so a spec can pin them.
- **An entry point outside a request owns its own clock.** The seed
  (`server/database/seed.ts`) and the Nitro error hook, which runs outside any
  handler, read `systemClock` and hand the instant in; the sinks they call
  (`server/utils/error-sink.ts`, `server/utils/devErrorSink.ts`) mint none.

## Considered options

- **`new Date()` wherever an instant is needed.** Rejected. There is no seam
  to freeze, so every branch on time is untestable, and two readings in one
  request can fall either side of a boundary.
- **The client sends the instant or the day it means.** Rejected. Any request
  could then name a different time and move a rule's boundary for itself.

## Consequences

- `service-clock-guard` fails a `new Date()` with no argument in
  `server/services/` and `server/utils/`; `clock.ts`, the seam itself, is the
  one file its register lets read the wall clock.
- Tests freeze time with `fixedClock` and get deterministic branches for free.
- A rule judged on a calendar day needs a zone to turn the instant into a day.
  The app adds that with the first rule that needs one, and the day is the
  server's too.
