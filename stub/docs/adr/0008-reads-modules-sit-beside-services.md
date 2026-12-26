# Reads modules sit beside services

A service's read half lives in a **Reads module** beside it, at
`server/services/<domain>.reads.ts`: object-literal and `db`-first like the
service. `NoteReads` (`server/services/note.reads.ts`) holds the note's queries
and `toNoteResponse`, the one serializer every note answer goes through, the
writes' included. Each read is one `(db, params) → answer` entry that owns the
whole assembly behind it: the query, the pagination, the transaction a
consistent page needs, the shaping of the response.

The service keeps the writes and the decisions that throw. A read through the
service reads top to bottom as decide → read → return: `NoteService.get` asks
`NoteReads.detail` and answers `notFound` when it finds nothing, because what a
missing note means is the service's call. A condition that is part of the
query, such as a `WHERE` that narrows what a caller may see, sits in the read.

The route always goes route → service → reads, even for a read the service
only forwards (`NoteService.list`), so a reader never has to ask which kind of
route this is.

## The trigger

Split a read out when its assembly would bury the service's logic flow, or
when two services need the same read. A thin single-query read may stay in
the service.

## Considered options

- **A repository per table.** Rejected, and this is the suggestion this record
  exists to stop. Tests run against real Postgres, so Postgres is the only
  adapter such a seam would ever have; a `findById` wrapper is as wide as its
  body, and it moves each table's queries away from the logic that reads them.
  The split is by responsibility, a whole read behind one interface, not by
  table.
- **The Reads module owns every decision, and the service only forwards.**
  Rejected. A throw is control flow the service owns; hiding it in the read
  hides where the decision is made.
- **A top-level `server/read-models/` folder.** Rejected for now. The
  `.reads.ts` suffix makes the split legible, and every Drizzle query still
  lives in `server/services/`.

## Consequences

- A Reads module is the read half of one service, on the same tables and in
  the same transactions; it is not a projection from another store.
- It is tested at its own interface against real Postgres, through the service
  (`test/server/services/note.service.test.ts`).
