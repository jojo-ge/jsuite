# The handler context supplies the database and the time

Every app JSON route runs inside `defineApiHandler`
(`server/utils/defineApiHandler.ts`), and the context it hands the route
(`ApiHandlerContext`, `server/types/api.ts`) carries what every route needs, so
a route reaches out for nothing:

- the request: `event`, and the `body`, `query` and `params` parsed by the
  schemas the route declares ([ADR-0013](0013-zod-schemas-are-the-input-rules.md));
- `db`, the Drizzle handle, behind a lazy getter over the memoized
  `useDrizzle()`;
- `clock`, the request's clock, whose `now()` reads the wall clock once and
  memoizes it ([ADR-0011](0011-the-server-owns-now.md)).

Nothing else rides on the context. A route that needs another piece of
infrastructure adds it here, in the diff that needs it, and every route gets it
the same way.

Path segments come through the `params` option. A segment the schema refuses
answers `notFound`, before the body is read: a malformed id names no row, so a
caller learns nothing from it that a missing id would not tell them.

## Considered options

- **Each route calls `useDrizzle()` and `new Date()` itself.** Rejected. Every
  route then sources its own infrastructure, a spec cannot freeze the time,
  and two readings of "now" in one request can disagree.
- **A helper the route calls, such as `useRequestContext()`.** Rejected. The
  route still reaches out for infrastructure; the point is that the context it
  already receives carries it.
- **Eager fields instead of getters.** Rejected. The sources are memoized, so
  the two are the same at runtime, but a getter keeps the type honest: a route
  that never touches `db` builds nothing.
- **Params read by hand with `getRouterParam`.** Rejected. That gives an
  unchecked string with a non-null assertion, passed straight to a query.

## Consequences

- `db: Db` is still the first argument of every service method; only where the
  route gets it moved.
- Three checks hold the rule: an ESLint ban on importing the database module
  under `server/routes/api/` (`eslint.config.mjs`), `route-infra-guard`
  (a route builds no database handle and reads no wall clock) and
  `route-params-guard` (no `getRouterParam` under `server/routes/`).
- `useTransaction` (`server/utils/transaction.ts`) takes the context's `db`, and
  its `tx` is a `Db`, so a service runs inside a transaction unchanged.
