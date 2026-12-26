# Mutations own their cache invalidation

A write names exactly the query keys it dirties, and nobody else refreshes
after it. Each domain keeps its cache keys in one file,
`app/composables/<domain>/keys.ts` (`notesListKey`, `noteKey(id)` in
`app/composables/notes/keys.ts`). A read uses a key for its `key`, and a write
names the same key in its `invalidate`: one source, so the two never drift.

`invalidate` on `useMutation` ([ADR-0001](0001-mutation-composables-share-one-factory.md))
is required and typed `false | string | string[] | ((args, result) => string | string[])`.
The function form is for a key built from the call, such as the note's id.
`false` means "this write dirties no keyed query", never "the caller will
refresh". There is no `true`: refresh-everything does not compile.

A write that touches another domain's data imports that domain's `keys.ts`;
the import is the record of the coupling.

## Considered options

- **Refresh-everything as the default, with a key as the exception.** Rejected.
  Callers could not tell who owned the refresh, so they added their own after
  each write, and every write paid for a full refresh and a targeted one.
- **An `onSuccess` hook for the caller.** Rejected. It keeps the knowledge of
  what a write changes in each page, so every caller declares it again.

## Consequences

- A page never calls `refresh()` after a write. "What refreshes after this
  write" sits beside the write.
- A paginated list's key names the list, not the page, so a write that names
  it refetches the page on screen (`usePaginatedQuery`).
