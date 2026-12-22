---
name: nuxt-pagination
description: Adds offset-based pagination to Drizzle list queries and consumes paginated endpoints through the usePaginatedQuery factory. Use when creating paginated list endpoints, adding pagination to existing queries, building paginated list UIs, or when the user asks about listing, paging, or paginated API responses.
---

# Pagination (this repo)

The note list is the example, end to end: `GET /api/notes` pages the notes newest first, and the list page reads it three to a page with Newer / Older.

## Key files

| File | Purpose |
|------|---------|
| [server/utils/pagination.ts](server/utils/pagination.ts) | `paginate()` — applies limit/offset + parallel count query; `paginationMeta()` — the `meta` block from a total the service counted itself |
| [server/schemas/pagination.ts](server/schemas/pagination.ts) | `paginationQuerySchema` — reusable Zod base for `page` & `limit` (default 1 and 20, `limit` at most 100) |
| [server/types/pagination.ts](server/types/pagination.ts) | `PaginatedResponse<T>`, `PaginationMeta`, `PaginationInput` |
| [app/composables/usePaginatedQuery.ts](app/composables/usePaginatedQuery.ts) | `usePaginatedQuery` — the factory for page-at-a-time list reads (prev/next) |

And the note's own: the route [server/routes/api/notes/index.get.ts](server/routes/api/notes/index.get.ts), the read [server/services/note.reads.ts](server/services/note.reads.ts) (`NoteReads.page`), the composable [app/composables/notes/useFetchNoteList.ts](app/composables/notes/useFetchNoteList.ts) and the page [app/pages/index.vue](app/pages/index.vue).

## How it works

`paginate()` takes a Drizzle `$dynamic()` select query, runs it with `limit`/`offset`, fires a **parallel** `count()` query against the same table+filters, and returns `{ data, meta }`.

```typescript
paginate(db, query, table, { page, limit }, where?)
```

| Param | Type | Notes |
|-------|------|-------|
| `db` | `Db` | Connection or transaction — same `Db` injection pattern as services |
| `query` | `PgSelect` | Must call `.$dynamic()` so `paginate` can chain `.limit().offset()` |
| `table` | `AnyPgTable` | Schema table for the count query (e.g. `schema.note`) |
| `{ page, limit }` | `PaginationInput` | Typically comes straight from the validated query params |
| `where` | `SQL` (optional) | Pass the **same** filter used on `query` so the total reflects the filtered set |

## Adding a paginated list endpoint (step by step)

### 1. Query schema

The note list has no filter, so its route uses `paginationQuerySchema` directly — no schema file needed. A list with filters extends it:

`server/schemas/<domain>/list.ts`:

```typescript
import { z } from 'zod'
import { paginationQuerySchema } from '../pagination'

export const listThingsQuerySchema = paginationQuerySchema.extend({
  search: z.string().optional(),
})
```

### 2. Response type

`server/types/<domain>/list.ts` — as [server/types/notes/list.ts](server/types/notes/list.ts):

```typescript
import type { PaginatedResponse } from '../pagination'
import type { NoteResponse } from './note'

/** `GET /api/notes`: a page of notes, newest first. */
export type ListNotesResponse = PaginatedResponse<NoteResponse>
```

### 3. Service method

The note's, in [server/services/note.reads.ts](server/services/note.reads.ts):

```typescript
async page(db: Db, input: PaginationInput): Promise<ListNotesResponse> {
  const { data, meta } = await useTransaction(db, async (tx) => {
    const query = tx.select().from(schema.note).orderBy(desc(schema.note.createdAt), desc(schema.note.id)).$dynamic()
    return paginate(tx, query, schema.note, input)
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })

  return { data: data.map(toNoteResponse), meta }
}
```

Three things to copy from it:

- **The order is total**: newest first, then the id as a tiebreaker — see [Ordering must be total](#ordering-must-be-total).
- **The page and the total read one snapshot.** `paginate` runs two statements; in one `repeatable read` transaction a row written between them cannot make `meta.total` disagree with `data` ([nuxt-db-requests](../nuxt-db-requests/SKILL.md)).
- **Rows are serialized after the page**: `data.map(toNoteResponse)`, so the answer carries ISO strings, not `Date`s ([ADR-0012](../../../docs/adr/0012-response-types-describe-json.md)).

With a filter:

```typescript
async list(db: Db, input: PaginationInput & { search?: string }) {
  let where: SQL | undefined
  if (input.search)
    where = ilike(schema.thing.name, `%${input.search}%`)

  const query = db
    .select()
    .from(schema.thing)
    .where(where)
    .orderBy(desc(schema.thing.createdAt), desc(schema.thing.id))
    .$dynamic()

  return paginate(db, query, schema.thing, input, where)
}
```

**Key rules:**
- Build `where` as a variable so you can pass it to **both** the query and `paginate`.
- Call `.$dynamic()` **after** `.where()` and `.orderBy()` — `paginate` appends `.limit().offset()`.
- Always add an `.orderBy()`, and make it **total**.

#### When the total needs a join — `paginationMeta`

`paginate()` counts with a single-table `count()` against `table`. That cannot express a total whose filter reaches through a join (rows filtered by a column of another table).

Such a service counts for itself and assembles the response with `paginationMeta(total, { page, limit })`, so every paginated endpoint still returns one identically-shaped `meta`:

```typescript
const { page, limit, ...filter } = input
const where = thingsInFolderWhere(filter) // joined filter, built once

const [total, rows] = await Promise.all([
  countThingsInFolder(db, where), // the service's own count, same `where`
  selectThingsInFolder(db, where, limit, (page - 1) * limit),
])

return { data: rows.map(toThingResponse), meta: paginationMeta(total, { page, limit }) }
```

The rule `paginate` enforces for you still holds and is now yours to keep: **the count and the page must run off the same `where`**, or `meta.total` describes a different set than `data` came from. Build the clause once, in a named helper, and hand it to both.

### 4. Route handler

[server/routes/api/notes/index.get.ts](server/routes/api/notes/index.get.ts):

```typescript
import type { ListNotesResponse } from '../../../types/notes/list'
import { paginationQuerySchema } from '../../../schemas/pagination'
import { NoteService } from '../../../services/note.service'

export default defineApiHandler(
  async ({ query, db }): Promise<ListNotesResponse> => {
    return NoteService.list(db, query)
  },
  { query: paginationQuerySchema },
)
```

A `limit` past 100, or a page below 1, is a 422 naming the field.

## Response shape

Every paginated endpoint returns:

```json
{
  "data": [ ... ],
  "meta": {
    "page": 1,
    "limit": 20,
    "total": 57,
    "totalPages": 3,
    "hasNext": true,
    "hasPrev": false
  }
}
```

## Common patterns

### Multiple filters (AND)

```typescript
import { and, eq, ilike } from 'drizzle-orm'

const conditions: SQL[] = []
conditions.push(eq(schema.thing.folderId, folderId))
if (input.search)
  conditions.push(ilike(schema.thing.name, `%${input.search}%`))

const where = and(...conditions)
const query = db.select().from(schema.thing).where(where).orderBy(desc(schema.thing.createdAt), desc(schema.thing.id)).$dynamic()
return paginate(db, query, schema.thing, input, where)
```

### Custom select columns

```typescript
const query = db
  .select({ id: schema.thing.id, name: schema.thing.name })
  .from(schema.thing)
  .orderBy(desc(schema.thing.createdAt), desc(schema.thing.id))
  .$dynamic()

return paginate(db, query, schema.thing, input)
```

### Ordering must be total

Offset paging is only coherent if the `ORDER BY` puts the rows in **one** order. A sort on `createdAt` alone leaves ties unordered, and Postgres is free to break them differently per query — so a page boundary that falls between two rows sharing an instant drops one row and repeats the other. Always append a unique tiebreaker, as the note list does:

```typescript
.orderBy(desc(schema.note.createdAt), desc(schema.note.id))
```

This is not theoretical: seed data and bulk actions routinely write several rows in the same millisecond. Index the order you page by (`note_created_at_idx` on `createdAt, id` in [server/database/schema.ts](server/database/schema.ts)).

## Anti-patterns

- **Forgetting `.$dynamic()`** — `paginate` cannot chain `.limit().offset()` on a finalized query.
- **Mismatched `where`** — if the query has a filter but you don't pass `where` to `paginate` (or to your own count, when using `paginationMeta`), the total count describes a different set than the page.
- **No `orderBy`** — Postgres does not guarantee row order without it; pages may contain duplicates or gaps.
- **A non-unique `orderBy`** — ties are ordered arbitrarily, so a page boundary inside a tie drops and repeats rows. Add an `id` tiebreaker.
- **Calling `paginate` inside a loop** — each call runs two queries; restructure to a single paginated query.
- **Deriving a filtered view by filtering a page in the client** — `items.filter(byFolder)` reads "this folder's rows *among the loaded page*", and its `.length` is a wrong total rendered as a count. Filter on the server and take the count from `meta.total`.

## Testing paginated services

Follow the [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md) skill. [test/server/services/note.service.test.ts](test/server/services/note.service.test.ts) is the example ("pages the notes newest first, with the page's meta", "answers an empty page when there are no notes"); the route spec [test/server/routes/notes.test.ts](test/server/routes/notes.test.ts) adds the query's own cases (the page and size asked for, a size past the limit refused). Key assertions:

```typescript
it('pages the notes newest first, with the page\'s meta', async () => {
  const older = await createNote({ createdAt: minutesAfter(1), updatedAt: minutesAfter(1) })
  const middle = await createNote({ createdAt: minutesAfter(2), updatedAt: minutesAfter(2) })
  const newest = await createNote({ createdAt: minutesAfter(3), updatedAt: minutesAfter(3) })

  const first = await NoteService.list(getTestDb(), { page: 1, limit: 2 })
  expect(first.data.map(n => n.id)).toEqual([newest.id, middle.id])
  expect(first.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2, hasNext: true, hasPrev: false })

  const second = await NoteService.list(getTestDb(), { page: 2, limit: 2 })
  expect(second.data.map(n => n.id)).toEqual([older.id])
  expect(second.meta).toMatchObject({ page: 2, total: 3, hasNext: false, hasPrev: true })
})
```

Also cover: an empty result set, an exactly-full last page, a page past the last, and two rows with the same `createdAt` across a page boundary (the tiebreaker's case).

## Frontend: the list read

A prev/next list, one page on screen at a time, is `usePaginatedQuery` behind a domain composable — see [nuxt-data-composables](../nuxt-data-composables/SKILL.md). It is keyed: a mutation names the list's key and the page on screen refetches ([ADR-0002](../../../docs/adr/0002-mutations-own-their-cache-invalidation.md)). No caller refreshes a list by hand after a mutation.

The app has no append-as-you-scroll list yet, and no list whose id resolves late. Neither fits `usePaginatedQuery`: it is built on `useFetch`, which fires at once (an empty id reads `/api/things//items`), and `watch: false` freezes the cache key at setup rather than fixing it. The first domain that needs one adds a factory for it on `useAsyncData`, beside `usePaginatedQuery`, with the same `readSeam`.

## `usePaginatedQuery` — page at a time

```ts
// app/composables/notes/useFetchNoteList.ts
export function useFetchNoteList() {
  return usePaginatedQuery({
    url: '/api/notes',
    key: notesListKey,
    transform: toNote,
    label: 'useFetchNoteList',
    limit: 3,
  })
}
```

Write the url inline, as a literal, and write no generic: when the path matches a GET route, `transform`'s parameter is checked against the items of the page that route answers (`ReadPageItem`). `transform` maps **one item**; the factory keeps the page's `meta`.

### Options

| Option | Notes |
|--------|-------|
| `url` | The route, inline |
| `key` | From the domain's `keys.ts`. It names the list, not the page: every page shares it |
| `transform` | One raw item → one view model |
| `label` | The `[label]` a failure is logged under |
| `limit` | Items per page (default 20, the server's own default) |

### Returned state

| Property | Type | Description |
|----------|------|-------------|
| `items` | `ComputedRef<TItem[]>` | Current page rows, mapped |
| `meta` | `ComputedRef<PaginationMeta \| null>` | Full meta from the API |
| `page` | `Ref<number>` | Current page (writable) |
| `limit` | `Ref<number>` | Items per page (writable) |
| `status` | `Ref<'idle' \| 'pending' \| 'success' \| 'error'>` | Fetch status |
| `error` | `ComputedRef<RequestFailure \| null>` | The last fetch's failure |
| `isLoading` | `ComputedRef<boolean>` | First load (no data yet) |
| `isFetching` | `ComputedRef<boolean>` | Any fetch in flight, a page change included |
| `isError` | `ComputedRef<boolean>` | The last fetch failed; `items` may still hold the last good page |
| `isEmpty` | `ComputedRef<boolean>` | Loaded but zero items |
| `hasNext` / `hasPrev` | `ComputedRef<boolean>` | Page navigation guards |
| `totalPages` | `ComputedRef<number>` | Total page count |
| `total` | `ComputedRef<number>` | Total item count |

### Navigation helpers

| Method | Behaviour |
|--------|-----------|
| `next()` | Go to next page (no-op if on last) |
| `prev()` | Go to previous page (no-op if on first) |
| `goTo(p)` | Jump to page `p` (no-op outside `1..totalPages`) |
| `refresh()` | Re-fetch current page |

Calling any of these updates `page`, which `useFetch` watches, so the page refetches. The list page calls `goTo(1)` after a create, because the new note is the newest.

### The page's states

[app/pages/index.vue](app/pages/index.vue) renders, in order: loading, a failed first read with Try again (`isError && !notes.length`), the empty state (`isEmpty`), then the page, with a "Couldn't refresh" line above it when a later fetch failed, and a pager while `totalPages > 1` whose buttons are disabled while `isFetching`. Its spec, [test/nuxt/notes-page.test.ts](test/nuxt/notes-page.test.ts), drives each.

## Checklist (new paginated endpoint)

- [ ] Query schema extends `paginationQuerySchema` (or uses it directly)
- [ ] Response type uses `PaginatedResponse<T>`
- [ ] Service builds `where` variable, passes to both query and `paginate` — or to its own count and `paginationMeta` when the total needs a join
- [ ] Query has `.$dynamic()` and a **total** `.orderBy()` (unique tiebreaker), with an index on it
- [ ] The page and the count read one snapshot when they must agree (a `repeatable read` transaction)
- [ ] Route uses `defineApiHandler` with `query:` option
- [ ] Tests cover: first page, last page, empty results, filtered counts, **tied sort values across a page boundary**
- [ ] Frontend: a domain composable on `usePaginatedQuery`, its key from `keys.ts`, and every mutation that changes the list names it
- [ ] Page renders loading/empty/error states

## Related skills

- **Endpoint structure & TDD:** [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md)
- **Database access & transactions:** [nuxt-db-requests](../nuxt-db-requests/SKILL.md)
- **Backend tests:** [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md)
