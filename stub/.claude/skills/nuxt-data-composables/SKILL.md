---
name: nuxt-data-composables
description: Creates per-domain data-fetching composables (FetchDetail, FetchList, Create, Update, Delete) built on the shared factories useQuery, usePaginatedQuery and useMutation, with typed mappers and keyed cache invalidation. Use when adding data-fetching composables, creating CRUD composables for a domain, or when the user asks for fetch/mutation composables following project conventions.
---

# Domain Data-Fetching Composables

Each domain gets a folder under `app/composables/<domain>/`. Per-domain composables are **thin declarations** over shared factories ([ADR-0001](../../../docs/adr/0001-mutation-composables-share-one-factory.md) for writes, [ADR-0003](../../../docs/adr/0003-read-composables-share-query-factories.md) for reads): the factory owns the loading/error/log skeleton; the domain file owns only the URL, key, mapper, and invalidation keys. Never hand-roll `isLoading`/`error` refs or `status → computed` plumbing.

The note's composables are the example: [app/composables/notes/](app/composables/notes/).

## Auto-import gotcha (SSR-500 trap)

**Nested `app/composables/<domain>/*.ts` files are NOT auto-imported.** Consumers must import them explicitly:

```ts
// app/pages/index.vue
import { useFetchNoteList } from '~/composables/notes/useFetchNoteList'
```

Forgetting this fails at runtime (`useFetchNoteList is not defined`), not typecheck. Only **top-level** `app/composables/*.ts` — the factories `useQuery`, `usePaginatedQuery`, `useMutation` — are auto-imported, so domain files use them without an import line. So are `apiFetch` and `apiParam` from `app/utils/`.

## Composable Inventory

| Composable | Purpose | Factory | The note's |
|---|---|---|---|
| `useFetch<Domain>Detail` | Single-item read | `useQuery` | [useFetchNoteDetail.ts](app/composables/notes/useFetchNoteDetail.ts) |
| `useFetch<Domain>List` | Prev/next paginated list | `usePaginatedQuery` | [useFetchNoteList.ts](app/composables/notes/useFetchNoteList.ts) |
| `useCreate<Domain>` | Create | `useMutation` | [useCreateNote.ts](app/composables/notes/useCreateNote.ts) |
| `useUpdate<Domain>` | Update | `useMutation` | [useUpdateNote.ts](app/composables/notes/useUpdateNote.ts) |
| `useDelete<Domain>` | Delete | `useMutation` | [useDeleteNote.ts](app/composables/notes/useDeleteNote.ts) |
| `use<Domain><Flow>` | A page's flow over several of the above | none: it composes them | [useNoteEditor.ts](app/composables/notes/useNoteEditor.ts) |

## File Layout

```
app/composables/<domain>/
├── keys.ts               # query-key builders (ADR-0002)
├── types.ts              # the server types it re-exports + to<Domain>() mapper
├── useFetch<Domain>Detail.ts
├── useFetch<Domain>List.ts
├── useCreate<Domain>.ts
├── useUpdate<Domain>.ts
└── useDelete<Domain>.ts
```

Naming: `use{Verb}{Domain}` — verb first (`useFetchNoteDetail`, `useCreateNote`). A singleton drops the `Detail` suffix. No barrel `index.ts`.

## Keys — `keys.ts` per domain

Every keyed query's cache key comes from a builder in that domain's `keys.ts`; the fetch composable uses it for `key` and mutations use it for `invalidate` — one source, no string drift ([ADR-0002](../../../docs/adr/0002-mutations-own-their-cache-invalidation.md)).

```ts
// app/composables/notes/keys.ts
/** Every page of the note list shares this key: it names the list, not the page. */
export const notesListKey = 'notes-list'

/** One note's detail read. */
export const noteKey = (id: string) => `note-${id}`
```

Static keys are constants, parameterized keys are builders.

## Detail read — `useQuery`

Real example, complete file but its comment:

```ts
// app/composables/notes/useFetchNoteDetail.ts
import type { MaybeRefOrGetter } from 'vue'
import { ErrorCode } from '~~/shared/api-error'
import { noteKey } from './keys'
import { toNote } from './types'

export function useFetchNoteDetail(id: MaybeRefOrGetter<string>) {
  const read = useQuery({
    url: () => `/api/notes/${apiParam(toValue(id))}`,
    key: () => noteKey(toValue(id)),
    transform: toNote,
    label: 'useFetchNoteDetail',
  })

  const isGone = computed(() => read.error.value?.code === ErrorCode.NOT_FOUND)

  return { ...read, isGone }
}
```

Returns `{ data, status, isLoading, isFetching, isError, error, refresh }` with `error` normalized to `RequestFailure | null` and failures logged as `[label]`. `server`/`lazy`/`immediate`/`default` pass through to `useFetch`. Every read factory shares one seam for these states ([app/composables/shared/readSeam.ts](app/composables/shared/readSeam.ts)):

- `isLoading` is the **first** fetch only. A refresh (a mutation's `invalidate`, a page change) leaves it false, so the screen keeps what it shows instead of blanking under a loading message.
- A failed refresh **keeps the last good value** ([keepLastGoodOnError.ts](app/composables/shared/keepLastGoodOnError.ts)): `data` still holds it while `isError` and `error` say what went wrong, so a surface with data shows it with the failure beside it.

**An id that resolves late.** A `[id]` route's param is never empty, so the note's read fires at once. An id derived from another read must not fire `/api/notes/` while it is still empty, and `useFetch` with `watch: false` is no fix: it freezes the cache key at setup. That read needs a gated factory, which the app does not have yet: the first domain that needs one adds it beside `useQuery`, on `useAsyncData`, with the same `readSeam`.

### `error` is the reason, not the throwable

Every factory — read and write alike — stores a `RequestFailure` ([app/utils/failure.ts](app/utils/failure.ts)), never the value ofetch threw. Its `message` is the server's own `statusMessage` (`notFound('Note')` reads `Note not found`) rather than the fetch trace `[GET] "/api/notes/n1": 404 Not Found`, so **a component renders `error.message` directly** and never digs at `statusMessage` itself. `code` and `issues` are hoisted for the surfaces that branch on them (`isGone` above reads `NOT_FOUND`; a form reads `issues` field by field through `fieldIssue` in [shared/api-error.ts](shared/api-error.ts)). **Branch on `code`, never on `statusCode`**: a status is overloaded, and a proxy answers statuses with no code; `./stubapp check` fails a status comparison under `app/` or `layers/ui/app/` ([bin/lib/error-status-branch-guard.ts](bin/lib/error-status-branch-guard.ts)). `statusCode` stays on the failure for logs; everything else the throwable carried is on `cause`.

**`message` is always renderable copy, and never blank.** A failure that carried no reason at all — a dropped connection, an unhandled 500 — reads as `GENERIC_FAILURE` ("That didn't work. Try again."), never as the throwable's own message. So `{{ error.message }}` on its own is a complete banner. The reasoning is in `app/utils/failure.ts`.

## Prev/next list read — `usePaginatedQuery`

```ts
// app/composables/notes/useFetchNoteList.ts
import { notesListKey } from './keys'
import { toNote } from './types'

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

`transform` maps **one item**; the factory maps the page and keeps its `meta`. It returns the page's `items`, `meta`, `page`, the states above, and `next` / `prev` / `goTo`. The rest is in [nuxt-pagination](../nuxt-pagination/SKILL.md#usepaginatedquery--page-at-a-time).

**The key names the list, not the page.** Every page shares its `key`, so a mutation that names it in its `invalidate` refetches the page on screen. A param that narrows the set (a search, a filter) belongs in the key as well as in the query, or two filtered views share one cache entry.

## Mutations — `useMutation`

The thunk owns the `apiFetch` call and response mapping; the factory owns loading/error/invalidate/log. `invalidate` is **required** and names exactly the query keys the write dirties, via `keys.ts` builders ([ADR-0002](../../../docs/adr/0002-mutations-own-their-cache-invalidation.md)):

- key / key array — static keys, e.g. `notesListKey`
- thunk `(args, result) => key | key[]` — when a key depends on the call; resolved once the request has landed. `args` is the array `execute` was called with. Name the keys from `args`, not from a reactive id read inside the thunk: the thunk runs after the request resolves, and the caller may have moved the id on by then.
- `false` — this write dirties no keyed query (e.g. the flow navigates away and the next page mounts fresh). A real, named outcome — never "the caller will refresh"; callers never refresh by hand after a mutation, and bare `refreshNuxtData()` (refresh-everything) is unrepresentable. Every read factory takes a key, a paginated list included, so there is no read a mutation cannot name.

A failed write refreshes nothing: the factory invalidates only after the request lands.

```ts
// app/composables/notes/useUpdateNote.ts
import type { UpdateNoteInput } from './types'
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { noteKey, notesListKey } from './keys'
import { toNote } from './types'

export function useUpdateNote(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (id: string, input: UpdateNoteInput) =>
      apiFetch(`/api/notes/${apiParam(id)}`, { method: 'PATCH', body: input }).then(toNote),
    { invalidate: ([id]) => [noteKey(id), notesListKey], label: 'useUpdateNote', ...surface },
  )
}
```

Returns `{ execute, isLoading, isError, error }`; `execute` resolves to the mapped result or `null` on error (never throws). Cross-domain effects are expressed by importing the other domain's `keys.ts` — the import documents the coupling. The other two: [useCreateNote.ts](app/composables/notes/useCreateNote.ts) dirties the list alone, and [useDeleteNote.ts](app/composables/notes/useDeleteNote.ts) dirties the list but **not** the note's own read, which would refetch the note just deleted and answer `NOT_FOUND` under the page that asked for the delete. Its comment says why; a write that leaves a key out on purpose says so the same way.

`optimistic` is the one thing the factory does *before* the request: a callback that applies the change locally and returns its undo, which runs only if the request throws. No note write uses it; it is there for the first control that should not wait on the server.

### Surfacing a failure — `onFailure`

A surface that reports a failed write somewhere other than beside it (a toast, say) names how **once**, beside the call, with `onFailure?: (failure: RequestFailure) => void` — never by reading `error` back after `execute` and hand-rolling it. The factory calls it with the stored `RequestFailure` after the optimistic undo. A callback that throws is logged under `label`; `execute` still resolves `null`.

A domain composable takes the caller's `MutationSurfaceOptions` (`Pick<UseMutationOptions, 'onFailure'>`) as its last argument and spreads it into its options, as all three note writes do. The note pages pass none: their banners sit beside the form that failed, so they read `error` (`createError`, `saveError`, `deleteError`).

### A page's flow — a composable over the others

When a page needs a read, a form over it and the writes that act on it, the state between them (the form's fields, a confirm step, "Saved") lives in one flow composable in the domain folder, and the page binds what it returns. [useNoteEditor.ts](app/composables/notes/useNoteEditor.ts) is the note page's: the note's read, the edit form refilled from what the server kept after each save, and the delete with its confirm step. The page holds only where a delete lands (`onDeleted`). See [nuxt-frontend-composition](../nuxt-frontend-composition/SKILL.md).

## E2E Type Safety — no explicit generics

`defineApiHandler` returns the handler's own `Promise<…Response>` (`ApiEventHandler<TResponse>` in `server/utils/defineApiHandler.ts`), so Nitro's generated route types carry each route's answer to `useFetch`/`apiFetch` on their own. **Never** pass a generic (`apiFetch<CreateNoteResponse>(...)`, `useQuery<GetNoteResponse>(...)`) or annotate the `transform`/`.then` callback parameter. Map instead: a mutation ends in `.then(toThing)`, a read passes `transform: toThing`, and the mapper's typed parameter in `types.ts` is the one place the server type is imported. Its return type becomes `data`'s type.

Every value interpolated into an `/api/` URL, path segment or query value, is one `apiParam(…)` call from [app/utils/api-param.ts](app/utils/api-param.ts). vue-router hands back decoded params, so a raw `${id}` holding a `/` or `..` moves the request to another API path; `apiParam` keeps it one segment and returns `string`, so the template type and the route check below survive. [bin/lib/api-url-param-guard.ts](bin/lib/api-url-param-guard.ts) fails a raw interpolation in `./stubapp check`.

What checks that parameter against the route depends on how the path reaches the fetch:

- **A mutation** calls `apiFetch` with the path written inline, a literal or a template literal (`` `/api/notes/${apiParam(id)}` ``). Nitro matches it to `/api/notes/:id`, and `.then(toNote)` must accept the route's answer.
- **A `useQuery` read** is checked the same way when `url` is written inline: a literal, or a getter that returns a template literal (`` url: () => `/api/notes/${apiParam(toValue(id))}` ``). The factory keeps `url`'s literal type, and `ReadAnswer` in [app/composables/useQuery.ts](app/composables/useQuery.ts) resolves the route's GET answer for `transform`. A query string after the path still matches. A passthrough read with no `transform` gets the route's answer as `data`.
- **A list read** (`usePaginatedQuery`) is checked when `url` is written inline and matches a GET route: `ReadPageItem` in [app/composables/usePaginatedQuery.ts](app/composables/usePaginatedQuery.ts) takes the items of the page the route answers, and the item mapper's parameter must accept one. A route that answers no page gives `unknown`, which no mapper with a typed parameter accepts.
- **No route type reaches** a url typed `string` (a variable, or a constant typed so). There the mapper's parameter is not checked against anything, and it alone names the server type.
- **A path no GET route matches is not checked**: a mistyped path, or a route with no GET handler, reads like a url typed `string`, and any mapper compiles.

Two shapes defeat the check without a generic in sight, so do not write them either:

- **A typed receiver.** `const x: Thing = await apiFetch('/api/thing')` infers `apiFetch`'s `T` from the annotation, so the route type is dropped as surely as by `apiFetch<Thing>`. Let the mapper type the value.
- **A raw thunk.** A mutation that returns `apiFetch(...)` unmapped leaves the route type to be resolved through `useMutation`'s generic, which can blow TypeScript's recursion limit (`TS2321`). Every thunk maps, even when the mapping is small (`useDeleteNote`'s `.then(gone => gone.id)`).

`./stubapp check` enforces it: [bin/lib/wire-type-boundary-guard.ts](bin/lib/wire-type-boundary-guard.ts) fails a generic on `apiFetch`, `useFetch`, `useAsyncData` or any data factory, an annotated `transform`, a raw `fetch(`, and a `server/types` import anywhere but `app/composables/<domain>/types.ts`. Its registers name the factories and the few sites kept on purpose, each with its reason. App code calls the API through `apiFetch`, never a bare `$fetch` or `useFetch` ([ADR-0015](../../../docs/adr/0015-app-code-calls-the-api-through-apifetch.md), [bin/lib/global-fetch-guard.ts](bin/lib/global-fetch-guard.ts)); the factories hand `apiFetch` to `useFetch` themselves.

## Types & Mapper — `types.ts`

Import the server contract — the **response type** from `server/types/<domain>/<action>.ts`, never a Drizzle row type: a row carries `Date`s the wire does not. Map it to the **UI layer's** type, which a component takes ([ADR-0004](../../../docs/adr/0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md)), even if the mapping is trivial:

```ts
// app/composables/notes/types.ts (abridged)
import type { UINote } from '~~/layers/ui/app/utils/types'
import type { NoteResponse } from '~~/server/types/notes/note'

export type { CreateNoteInput } from '~~/server/types/notes/create'
export type { UpdateNoteInput } from '~~/server/types/notes/update'

export function toNote(raw: NoteResponse): UINote {
  return { id: raw.id, title: raw.title, body: raw.body, updatedAt: raw.updatedAt }
}
```

The write bodies are re-exported here too, so a mutation imports them from `./types` and `types.ts` stays the one client file that names `server/types`.

> **Dates:** the mapper takes the wire shape **as declared** ([ADR-0012](../../../docs/adr/0012-response-types-describe-json.md)). Response types say `string` for every instant, because the service serialized it with `toISOString()`, so a mapper copies the field — no `String()`, no conversion helper. A `String()` on a date field means the server type is lying; fix the type, not the mapper. Format for display with the dayjs helpers in [layers/ui/app/utils/date.ts](layers/ui/app/utils/date.ts) — never `toLocaleDateString()` or `new Date()` in a component.
>
> **Closed sets:** a field the server types by a closed set is typed by that set, never widened to `string`. Where the set lives follows [ADR-0007](../../../docs/adr/0007-cross-boundary-types-are-twinned-policy-is-shared.md): a set the server refuses on input and the UI offers or sends is policy, stated once in root `shared/` (as the note's length limits are, in [shared/note.ts](shared/note.ts)) and imported by both sides. A set the server alone sets and the UI only renders is a shape, and `layers/ui/app/utils/types.ts` twins it.
>
> **Partial answers:** a mutation that answers with less than the detail (the delete answers the id) maps to what it answers, never to a detail padded with stubs.

## Workflow

1. `keys.ts` — key builders for every keyed query.
2. `types.ts` — the UI type in `layers/ui/app/utils/types.ts`, then the mapper(s).
3. Read composables via `useQuery` / `usePaginatedQuery` — for lists, see [nuxt-pagination](../nuxt-pagination/SKILL.md#frontend-the-list-read).
4. Mutations via `useMutation`, each declaring `invalidate`.
5. Specs beside them, as [note-writes.test.ts](app/composables/notes/note-writes.test.ts) pins each write's keys.
6. Verify with `./stubapp test-fe` and `./stubapp check` (remember: consumers import domain composables explicitly).

Copy-paste templates: [templates.md](templates.md).
