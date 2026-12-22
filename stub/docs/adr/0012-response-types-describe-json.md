# Response types describe JSON

A response type in `server/types/` says what the JSON carries, not what the
service held before it serialized. So there is **no `Date` in
`server/types/`**: an instant is a `string`, the service that builds the
response turns it into one with `toISOString()` (`toNoteResponse` in
`server/services/note.reads.ts`), and the client mapper takes the field as
declared, with no `String()` around it (`toNote` in
`app/composables/notes/types.ts`).

## The rule

- A response type spells `string` for every instant and calendar day
  (`NoteResponse.createdAt`, `server/types/notes/note.ts`).
- A response is spelled out field by field, never a Drizzle row type, which
  carries `Date`s.
- `wire-date-guard` (`bin/lib/wire-date-guard.ts`, run by `check`) fails on
  `Date` as an identifier in any tracked `.ts` file under `server/types/`,
  comments and strings aside. It exempts no file.

## Why

A response type that says `Date` while the client receives a string is a type
the reader must not trust, and that is worse than none. The type checker
cannot see the lie, so each mapper wraps the field in `String()` to cover a
shape that never arrives, and the next mapper copies the workaround.

## Considered options

- **Type the client against Nitro's serialized inference.** Rejected. It leaves
  the server's own types false for every server-side reader.
- **Keep `Date` and document the coercion.** Rejected. It keeps the workaround
  in every mapper for good.

## What the guard cannot see

A `Date` that reaches the wire through a type the file does not spell: a row
type returned as a response, a `ReturnType<…>` of a service, a type imported
from outside `server/types/`. Review holds those.
