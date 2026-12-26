# Zod schemas are the input rules

The app's input validation rules are its Zod schemas, and no other document
states them. A route's input is three parts, the body, the query and the path
segments, and each is parsed by the schema the route hands to
`defineApiHandler` (its `body`, `query` and `params` options) before the
handler runs. A route reads no body, query or param outside one.

## Where the rules live

- **The schemas:** `server/schemas/<domain>/<action>.ts`, one file per route
  action (`server/schemas/notes/create.ts`, `update.ts`), with a domain's field
  rules shared in its own folder (`server/schemas/notes/fields.ts`). The
  path-segment schemas are shared in `server/schemas/params.ts`, and the
  page and limit of every list in `server/schemas/pagination.ts`.
- **The input types:** a route's input type is inferred from its schema
  (`CreateNoteInput`, `server/types/notes/create.ts`), so the type and the rule
  cannot disagree.
- **The shared limits:** a bound the client checks too is a constant in
  `shared/`, and the schema imports it, so the server and the form read one
  number ([ADR-0007](0007-cross-boundary-types-are-twinned-policy-is-shared.md)).
- **Where they are applied:** `server/utils/defineApiHandler.ts`. A body or
  query that fails its schema answers 422 `VALIDATION_ERROR` (`validationFailed`)
  with each issue's path and message. A path segment that fails answers
  `notFound`, before the body is read, because a malformed id names no row
  ([ADR-0005](0005-the-handler-context-supplies-the-database-and-the-time.md)).

To learn what a route accepts, read its schema. A rule copied into a document
would drift from the code the day the schema changes.

## Consequences

- `route-params-guard` fails `check` on a `getRouterParam`, `getRouterParams`
  or `context.params` under `server/routes/`. Bodies and queries have no such
  guard; review holds them.
- A route outside `defineApiHandler` takes no input, or validates its own and
  says so in its header.
