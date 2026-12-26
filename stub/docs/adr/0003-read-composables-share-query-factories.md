# Read composables share query factories

The read-side sibling of [ADR-0001](0001-mutation-composables-share-one-factory.md).
Every read composable goes through one of two factories:

- `useQuery` (`app/composables/useQuery.ts`) for one resource, as
  `useFetchNoteDetail` reads one note;
- `usePaginatedQuery` (`app/composables/usePaginatedQuery.ts`) for a
  page-at-a-time list, as `useFetchNoteList` reads the note list.

A domain composable gives its url, its key from `keys.ts`
([ADR-0002](0002-mutations-own-their-cache-invalidation.md)), its mapper and a
`label`. The factory owns the rest, and the part both factories share is
written once, in `app/composables/shared/readSeam.ts`:

- `isLoading` for the first fetch only, and `isFetching` for any fetch;
- `isError` and `error` as a `RequestFailure`, the shape `useMutation` stores;
- the last good value kept through a failed refresh
  (`app/composables/shared/keepLastGoodOnError.ts`), so a network blip does
  not blank the screen;
- the `[label]` log seam, `logFailure`.

`usePaginatedQuery` adds the page, its `meta` and the navigation (`next`,
`prev`, `goTo`), all read from the `meta` the route sends.

## Considered options

- **Per-composable logging and states.** Rejected. Hand-written copies log on
  some reads and not on others, and each decides on its own what a refresh
  does to the screen.
- **A `transform` required on every read.** Rejected. A passthrough read is
  legal, so `transform` is optional and the factory defaults it to the
  identity; `useFetch` then always gets a concrete transform, which keeps its
  `data` typed.

## Consequences

- Each factory is tested once at its own interface; a domain read is tested
  through the page that uses it.
- A read whose url depends on a value that can be empty (an id from another
  read) needs a gated factory that waits for it. The app adds one when its
  first such read arrives.
