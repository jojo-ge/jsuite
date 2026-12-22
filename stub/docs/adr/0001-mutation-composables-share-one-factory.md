# Mutation composables share one `useMutation` factory

Every write composable has the same body: a loading flag, an error, a request,
a refresh of what the write changed, and a log line when it fails. Written out
in each composable, that body is as wide as the composable itself, and each
copy drifts on its own. So every write goes through one factory,
`useMutation(fn, options)` in `app/composables/useMutation.ts`, and a domain
composable is a thunk and its options (`useCreateNote`, `useUpdateNote`,
`useDeleteNote` in `app/composables/notes/`).

The thunk owns the request and the mapping of its answer (`.then(toNote)`).
The factory owns the rest: `isLoading`, `error` as a `RequestFailure`
(`app/utils/failure.ts`), the `[label]` log seam (`app/utils/log-failure.ts`),
the optional local guess (`optimistic`) and its undo, `onFailure`, and the
refresh after a write lands. What to refresh is not the factory's choice: each
write names it in `invalidate` ([ADR-0002](0002-mutations-own-their-cache-invalidation.md)).
`execute` answers the thunk's result, or `null` when the request failed.

## Considered options

- **A URL string and a request config, with the factory doing the fetch.**
  Rejected. A write's URL is built from its arguments, and a thunk closes over
  them with full type inference. A config form has to thread a generic
  argument tuple through, and knows about mapping as a concept.
- **A `{ ok, data, error }` result.** Rejected. Callers read the result by
  truthiness, and `null` on failure is faithful at runtime.
- **A reporter hook passed to each write.** Rejected. One seam,
  `logFailure`, is where an app that adds an error tracker sends its faults:
  a one-file change.

## Consequences

- The contract is tested once, at the factory, and the domain writes are
  tested through the surfaces that use them
  (`app/composables/notes/note-writes.test.ts`).
- The factory is auto-imported from `app/composables/`, so a domain
  composable calls it with no import. The name collides with the `useMutation`
  of a query library, if an app adopts one; the rename comes with that change.
