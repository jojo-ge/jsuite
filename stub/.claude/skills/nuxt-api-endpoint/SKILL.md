---
name: nuxt-api-endpoint
description: Adds Nitro API routes in this Nuxt app using defineApiHandler, per-request Zod schemas, typed responses, fat services, and TDD (backend tests). Use when creating or changing server API endpoints, /api routes, validation, or when the user asks for a new endpoint following project conventions.
---

# Nuxt API endpoint (this repo)

The backend Non-Negotiable Patterns in [CLAUDE.md](../../../CLAUDE.md) apply (TDD, thin route / fat service, `db: Db` first arg, `defineApiHandler`, error helpers). Endpoint-specific rules on top:

- Zod schemas live in **their own file per request** (`server/schemas/<domain>/<action>.ts`), never inlined in the route ([ADR-0013](../../../docs/adr/0013-zod-schemas-are-the-input-rules.md)). Response types per request in `server/types/<domain>/<action>.ts` (use `z.infer` from the schema file for input types).
- **Response types describe JSON** ([ADR-0012](../../../docs/adr/0012-response-types-describe-json.md)): no `Date` anywhere under `server/types/`. An instant is `string`, and the service that builds the response serializes it with `toISOString()` (`row.archivedAt?.toISOString() ?? null` for a nullable one). Spell the fields out rather than returning a Drizzle row type, which carries `Date`s. `toNoteResponse` in [server/services/note.reads.ts](server/services/note.reads.ts) is the one serializer every note answer goes through. A field with a closed set of values is typed by the set, not `string`: a `$type<…>()` on the column makes the row hand it out without a cast. `./stubapp check` fails on a `Date` in `server/types/` ([bin/lib/wire-date-guard.ts](bin/lib/wire-date-guard.ts)); the handler context ([server/types/api.ts](server/types/api.ts)) is exempt, because it is never sent.
- **Responses carry answers, not ingredients** ([ADR-0009](../../../docs/adr/0009-responses-carry-answers-not-ingredients.md)): a route answers what the screen shows, worked out on the server, not the rows a client would have to combine.

## Handler pipeline (fixed order)

[server/utils/defineApiHandler.ts](server/utils/defineApiHandler.ts) runs, for every request:

1. Logger (`useRequestLogger`, tagged with the request path) and the request's clock
2. **Params** (if `options.params`) -- **404** + `ErrorCode.NOT_FOUND`: a malformed id names no row, so it answers as a missing one does
3. **Body** (if `options.body`) -- 422 + `ErrorCode.VALIDATION_ERROR` + `issues`
4. **Query** (if `options.query`) -- same 422 shape
5. Your handler function. An error it throws that is not an h3 error is logged and answered as a 500 with `ErrorCode.INTERNAL`.

## `defineApiHandler` options

```typescript
// No input
defineApiHandler(async ({ db }) => { ... })

// + validated body
defineApiHandler(handler, { body: someBodySchema })

// + validated query (strings from URL -- use z.coerce.* where needed)
defineApiHandler(handler, { query: someQuerySchema })

// + a dynamic segment: every `[x]` in the file path, named by a schema
defineApiHandler(async ({ params: { id }, db }) => NoteService.get(db, id), {
  params: idParamsSchema,
})
```

**Route params.** A route never reads a param by hand: `./stubapp check` fails on `getRouterParam` under `server/routes/` ([bin/lib/route-params-guard.ts](bin/lib/route-params-guard.ts)). Take a schema from [server/schemas/params.ts](server/schemas/params.ts) (`idParamsSchema`), or add one there built on `rowIdSchema`. Its keys must be the segments of the file path, or every request to the route is a 404. Ids are `text`, and the seed and the factories mint readable slugs, so never narrow an id to a UUID.

## Handler context

`{ event, params, body, query, db, clock }` — see [server/types/api.ts](server/types/api.ts) ([ADR-0005](../../../docs/adr/0005-the-handler-context-supplies-the-database-and-the-time.md)).

- **`db`** is the request's Drizzle handle. **Destructure it from the context** and pass it to services — routes do **not** call `useDrizzle()` themselves (backed by a lazy memoized getter in [server/utils/defineApiHandler.ts](server/utils/defineApiHandler.ts)). Tests pass `getTestDb()`. ESLint refuses a `useDrizzle` import under `server/routes/api/`, and [bin/lib/route-infra-guard.ts](bin/lib/route-infra-guard.ts) fails a route that builds its own database or clock.
- **`clock`** is the sanctioned request-scoped "now": `clock.now()` is memoized, so one request reads one instant. Services never call `new Date()`; they take `now: Date` from the route ([ADR-0011](../../../docs/adr/0011-the-server-owns-now.md)), and [bin/lib/service-clock-guard.ts](bin/lib/service-clock-guard.ts) fails one that mints its own.
- A route that needs another dependency adds it to the context, in the diff that needs it: the context carries nothing a route does not use.

## File layout (repeatable)

Pick a **domain** folder name (e.g. `notes`) and an **action** verb (`get`, `list`, `create`, `update`, `delete`).

| Piece | Path |
|-------|------|
| Route | `server/routes/api/<path>.<method>.ts` (Nitro file routing) |
| Zod schema(s) | `server/schemas/<domain>/<action>.ts` -- export schemas only |
| Types | `server/types/<domain>/<action>.ts` -- response types + `z.infer<typeof ...>` for inputs |
| Service | `server/services/<domain>.service.ts`, reads in `server/services/<domain>.reads.ts` beside it ([ADR-0008](../../../docs/adr/0008-reads-modules-sit-beside-services.md)) |

If an endpoint has **no** body and **no** query, omit the schema file; still add a **types** file for the response.

### Canonical examples

The note's five routes are the pattern. Copy them for the app's own first resource.

| Layer | Read pattern (`GET /api/notes/:id`) | Write pattern (`POST /api/notes`) |
|-------|-------------------------------------|-----------------------------------|
| Route | [server/routes/api/notes/[id].get.ts](server/routes/api/notes/[id].get.ts) | [server/routes/api/notes/index.post.ts](server/routes/api/notes/index.post.ts) |
| Schema | [server/schemas/params.ts](server/schemas/params.ts) (the id) | [server/schemas/notes/create.ts](server/schemas/notes/create.ts), fields shared in [server/schemas/notes/fields.ts](server/schemas/notes/fields.ts) |
| Types | [server/types/notes/get.ts](server/types/notes/get.ts) | [server/types/notes/create.ts](server/types/notes/create.ts) |
| Service | [server/services/note.reads.ts](server/services/note.reads.ts), through `NoteService.get` | [server/services/note.service.ts](server/services/note.service.ts) |
| Tests | [test/server/services/note.service.test.ts](test/server/services/note.service.test.ts) | [test/server/routes/notes.test.ts](test/server/routes/notes.test.ts) |

The others: the paginated list [server/routes/api/notes/index.get.ts](server/routes/api/notes/index.get.ts) (see [nuxt-pagination](../nuxt-pagination/SKILL.md)), the edit [server/routes/api/notes/[id].patch.ts](server/routes/api/notes/[id].patch.ts) with [server/schemas/notes/update.ts](server/schemas/notes/update.ts), and the delete [server/routes/api/notes/[id].delete.ts](server/routes/api/notes/[id].delete.ts).

## Templates

**Schema** (`server/schemas/<domain>/<action>.ts`) — query params arrive as strings, so **prefer `z.coerce`** for numbers/booleans:

```typescript
import { z } from 'zod'

export const createThingBodySchema = z.object({
  name: z.string().trim().min(1).max(255),
})
```

**Types** (`server/types/<domain>/<action>.ts`):

```typescript
import type { z } from 'zod'
import type { createThingBodySchema } from '../../schemas/things/create'

export type CreateThingInput = z.infer<typeof createThingBodySchema>

export interface CreateThingResponse {
  id: string
  name: string
  /** ISO 8601, UTC. */
  createdAt: string
}
```

**Route** — `defineApiHandler` is auto-imported from `server/utils` (after `nuxt prepare`); `db` and `clock` come from the context:

```typescript
import type { CreateThingResponse } from '../../../types/things/create'
import { createThingBodySchema } from '../../../schemas/things/create'
import { ThingService } from '../../../services/thing.service'

export default defineApiHandler(
  async ({ body, db, clock }): Promise<CreateThingResponse> => {
    return ThingService.create(db, body, clock.now())
  },
  { body: createThingBodySchema },
)
```

**Service** — `db: Db` first (type from [server/database/index.ts](server/database/index.ts)), the instant as data where it stamps a row; error helpers **`notFound`**, **`badRequest`** and **`validationFailed`** from [server/utils/errors.ts](server/utils/errors.ts):

```typescript
import type { Db } from '../database'
import { eq } from 'drizzle-orm'
import * as schema from '../database/schema'
import { notFound } from '../utils/errors'

export const ThingService = {
  async getById(db: Db, id: string) {
    const [row] = await db.select().from(schema.thing).where(eq(schema.thing.id, id)).limit(1)
    if (!row)
      notFound('Thing')
    return row
  },
}
```

`validationFailed(issues)` answers the same 422 a schema failure does, for a check a schema cannot make (a key that names nothing, a rule across rows), so a client reads one shape whichever layer refused.

## TDD & backend tests

- **Command:** `./stubapp test-be` -- resets the test database's schema, runs `drizzle-kit push` against it (`db-test` inside Docker), then **`vitest run --project server`** inside the `app` container. A spec path narrows it: `./stubapp test-be test/server/routes/notes.test.ts`.
- **Test files:** `test/server/**/*.test.ts` (Vitest project **`server`**, `fileParallelism: false`, global setup in [test/server/global-setup.ts](test/server/global-setup.ts)).
- **DB in tests:** [test/server/setup.ts](test/server/setup.ts) -- `getTestDb()`, `cleanDb()` (empties the tables before every test).
- **Factories:** [test/server/factories/](test/server/factories/) -- e.g. `createNote` ([note.factory.ts](test/server/factories/note.factory.ts), overrides supported).
- **Route specs:** [test/server/serve-routes.ts](test/server/serve-routes.ts) serves route files under Nitro's method and path through the real `defineApiHandler` and h3, so a spec sends a real request and reads what a caller gets back. Hand it each route file's path with a loader that imports it by a plain string, `'server/routes/api/notes/index.get.ts': () => import('../../../server/routes/api/notes/index.get')`: vitest relates the spec to a route only through an import it can read, and a light sweep runs only related specs. [test/server/routes/notes.test.ts](test/server/routes/notes.test.ts) is the example: the 404 for a malformed id, the 422 with its `issues`, and the happy paths.

**TDD flow (new endpoint):**

1. Add types (and Zod schema if body/query).
2. Add **`test/server/services/<domain>.service.test.ts`** -- failing cases first (happy path, every error path), using `getTestDb()` and factories.
3. Implement **`ThingService.method(db, ...)`** until tests pass.
4. Add the route calling **`ThingService.method(db, ...)`** with the right `defineApiHandler` options, and a case in the route spec for what the wiring decides (a 404 for a bad segment, a 422 for a bad body).
5. Migration if schema tables/columns change (`./stubapp db-generate`, then `./stubapp db-reset` to apply it to the main stack).
6. Run **`./stubapp test-be`**, then **`./stubapp check`**, before considering the task done.

## Enums and error codes

- **No TypeScript `enum`.** Use **const object + derived union**: `ErrorCode` in [shared/api-error.ts](shared/api-error.ts), re-exported by [server/utils/errors.ts](server/utils/errors.ts).
- New machine-readable errors -- add a key to **`ErrorCode`** and a helper beside the others in `server/utils/errors.ts`. The client branches on the code, never on the status.

## Logging

- [server/utils/logger.ts](server/utils/logger.ts) -- `useLogger("ThingService")` in deep service code. `defineApiHandler` logs a request's unexpected failure itself, with the failed query's bound values redacted.

## Optional deep dive

For longer copy-paste examples (list with query, dynamic segments), read [examples.md](examples.md) in this skill folder.
