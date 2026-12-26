# Responses carry answers, not ingredients

A response answers every question whose rule lives on the server. The client
never receives ingredients it would have to fold into an answer itself.

Two kinds of answer are in scope:

- **clock-derived** answers, which only the owner of "now" can give
  ([ADR-0011](0011-the-server-owns-now.md)): whether something has started,
  ended or is due;
- **caller-relative** answers, which only a party that knows who is asking can
  give: whether a row is the caller's own, what the caller may do with it.

The paginated list is the worked example. `paginate` (`server/utils/pagination.ts`)
sends `meta` with `totalPages`, `hasNext` and `hasPrev` beside `page`, `limit`
and `total`, and `usePaginatedQuery` reads them as sent. No page divides the
total by the limit to decide whether a next page exists.

Shipping the underlying rows as well is fine when the client renders them. The
rule is that the answer rides alongside them, not that the ingredients are
banned. Presentation stays on the client: how a date reads on screen
(`formatInstant`, `layers/ui/app/utils/date.ts`) is the screen's concern, not
an answer.

## Why

A client that folds ingredients writes its own copy of a server rule, and that
copy is weaker: it sees only the rows it was sent, judges on the device's
clock, and drifts when the server's rule changes. The contract handed it
ingredients and no answer.

## Considered options

- **A purpose-built endpoint for each screen that needs an answer.** Rejected.
  It leaves the hole in the resource's own contract open for every other
  reader.
- **A lint rule against folds on the client.** Rejected. It fires on the
  symptom, in the wrong layer: rendering the rows it was sent is legitimate.

## Consequences

- A write that changes an answer some read projects must invalidate that read's
  key ([ADR-0002](0002-mutations-own-their-cache-invalidation.md)).
- A response judged on a day the server chose carries that day back, so a
  client that needs it reads the server's day rather than deriving its own from
  the device clock.
