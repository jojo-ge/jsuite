# API endpoint examples

> **Canonical examples:** Before using these templates, study the real endpoints listed in the [canonical examples table in SKILL.md](SKILL.md#canonical-examples): the note's five routes under `server/routes/api/notes/`.

## POST with body

`server/routes/api/<domain>/index.post.ts` — as [server/routes/api/notes/index.post.ts](server/routes/api/notes/index.post.ts):

```typescript
import type { CreateThingResponse } from '../../../types/things/create'
import { createThingBodySchema } from '../../../schemas/things/create'
import { ThingService } from '../../../services/thing.service'

export default defineApiHandler(
  async ({ body, db, clock }): Promise<CreateThingResponse> =>
    ThingService.create(db, body, clock.now()),
  { body: createThingBodySchema },
)
```

## GET with query

`server/routes/api/<domain>/index.get.ts` — as [server/routes/api/notes/index.get.ts](server/routes/api/notes/index.get.ts), which pages with `paginationQuerySchema` alone:

```typescript
import type { ListThingsResponse } from '../../../types/things/list'
import { listThingsQuerySchema } from '../../../schemas/things/list'
import { ThingService } from '../../../services/thing.service'

export default defineApiHandler(
  async ({ query, db }): Promise<ListThingsResponse> =>
    ThingService.list(db, query),
  { query: listThingsQuerySchema },
)
```

## Dynamic segment

`server/routes/api/<domain>/[id].patch.ts` — as [server/routes/api/notes/[id].patch.ts](server/routes/api/notes/[id].patch.ts). Declare the segment with the `params` option. A malformed id answers 404 before the body is read:

```typescript
import type { UpdateThingResponse } from '../../../types/things/update'
import { idParamsSchema } from '../../../schemas/params'
import { updateThingBodySchema } from '../../../schemas/things/update'
import { ThingService } from '../../../services/thing.service'

export default defineApiHandler(
  async ({ params: { id }, body, db, clock }): Promise<UpdateThingResponse> =>
    ThingService.update(db, id, body, clock.now()),
  { params: idParamsSchema, body: updateThingBodySchema },
)
```

Two segments, or one that is not an id, take their own schema in `server/schemas/params.ts`, built on `rowIdSchema`.

## A patch that must name a field

[server/schemas/notes/update.ts](server/schemas/notes/update.ts) refuses an empty patch with a `refine`, so a body that would change nothing but `updatedAt` is a 422, not a write:

```typescript
export const updateThingBodySchema = z.object({
  name: thingNameField.optional(),
}).refine(
  body => body.name !== undefined,
  { message: 'Name at least one field to change' },
)
```
