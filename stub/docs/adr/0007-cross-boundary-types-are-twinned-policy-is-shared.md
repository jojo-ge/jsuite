# Cross-boundary types are twinned, policy is shared

[ADR-0004](0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md)
settles one half of the client/server seam: a shape the wire carries is
**twinned**, not imported. This record settles the other half, and says which
rule applies.

**The question: does the wire carry it, or do both sides enforce it?**

- **A type**, a shape the wire carries: the server owns the declaration, and
  the UI layer keeps a twin in its own vocabulary (`NoteResponse` on the
  server, `UINote` in `layers/ui`).
- **A decision**, a value neither side owns and both must enforce on their
  own: it is stated once, in the root `shared/`, and both sides import it.
  `shared/note.ts` holds the note's limits (`NOTE_TITLE_MAX`, `NOTE_BODY_MAX`):
  the input schemas refuse past them (`server/schemas/notes/fields.ts`), and
  the pages count against them before they send. `shared/api-error.ts` holds
  the error codes a refusal carries and the client branches on.

When both answers are yes, the decision wins: a closed set the wire carries and
both sides enforce lives in `shared/`.

The two failure modes differ. A twinned **shape** drifts loudly: the mapper
names both the server type and the twin, so a renamed field fails to compile
there. A twinned **decision** drifts silently: a limit written as `200` on each
side keeps compiling after one side changes to `100`, and the drift shows up
as a form that sends what the server then refuses.

## Where the file sits

Nuxt auto-imports `shared/utils/` for both the app and Nitro, and
`server/utils/` for Nitro. A name exported from `shared/utils/` and re-exported
by a `server/utils/` module is registered twice, and every build warns. So **a
shared module whose names a `server/utils/` module re-exports sits directly
under `shared/`**, as `shared/api-error.ts` does for `server/utils/errors.ts`.
`shared/utils/` stays fine for a name no server utility re-exports, such as
`shared/utils/redactQueryParams.ts`.

## Considered options

- **Import the server's module from the client.** Rejected. A type import
  erases, but a value import pulls the server module's graph into the client
  bundle to carry one number. `shared/` is the seam Nuxt provides for this.

## Consequences

- `shared/` is for policy, not a general drawer for shared code. A shape that
  crosses the wire still goes through the twins.
- A shared decision holds only while every site names it. A site that writes
  the number again is the drift this record exists to prevent.
