---
name: nuxt-backend-unit-tests
description: Writes comprehensive backend tests for this Nuxt app's server layer--happy paths, every error path, and every branch--using Vitest, real Postgres (test DB), factories, and service-level `Db` injection. Use when adding or improving backend tests, test coverage, service specs, or when the user asks for thorough unit tests, edge cases, or branch coverage for server code.
---

# Backend unit tests (this repo)

## Scope

- **Primary target:** [server/services/](server/services/) methods that take **`db: Db`** first (see [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md)).
- **Runner:** `./stubapp test-be` -- pushes the schema to the test database inside the container + **`vitest run --project server`** ([test/server/](test/server/), `fileParallelism: false`, [global-setup.ts](test/server/global-setup.ts) calls `cleanDb()` in `beforeEach` to empty all tables before every test). A spec path or `-t` narrows the run and takes no lock: `./stubapp test-be test/server/services/note.service.test.ts`.
- **Fixtures:** [getTestDb()](test/server/setup.ts), [factories](test/server/factories/).

Route specs are worth adding when the wiring decides something a service spec cannot see: a 404 for a malformed segment, a 422 for a body the schema refuses. [test/server/serve-routes.ts](test/server/serve-routes.ts) serves the route files through the real `defineApiHandler` and h3; each is handed over as a literal `import()`, so the spec is related to the routes it serves.

### Canonical example

[test/server/services/note.service.test.ts](test/server/services/note.service.test.ts) tests [NoteService](server/services/note.service.ts). It demonstrates: happy paths with full-shape assertions, every `notFound` path with its own `it`, side effects read back from the table, the instant passed in as data and pinned, and rows made through [the note factory](test/server/factories/note.factory.ts). Use it as the reference when writing new test files.

[test/server/routes/notes.test.ts](test/server/routes/notes.test.ts) is its route-level sibling: each case sends a request to the note's five routes and reads what a caller gets back.

## Goal: comprehensive, not shallow

Aim to justify **every branch and throw** in the unit under test. Enumerate cases across these dimensions:

1. **Happy path** -- success with realistic data; assert full shape (or critical fields + invariants), not only "defined".
2. **Validation** -- each required field missing, each boundary violation (min/max length, ranges, formats) the service or schema enforces.
3. **Each error path** -- every `notFound`, `badRequest`, `validationFailed`, or rethrown failure the code can hit gets its own **`it`** with a dedicated arrange (DB/fixtures) so the failure is **proven**, not accidental.
4. **State errors** -- duplicate unique values, invalid state transitions, already-performed actions (a second delete of the same row, say).
5. **Branching logic** -- `if` / `else`, `switch`, early `return`, ternaries that change behavior: **one scenario per branch**.
6. **Boundaries** -- empty collections, null/optional DB fields, past/future dates if logic depends on time (pass an explicit `Date`, never the wall clock).
7. **Side effects** -- after a mutation, assert the DB actually changed (or didn't, on rollback/failure) -- not just the return value.
8. **Pagination**, if present -- first page, last page, beyond last page, empty result set, exactly-full page.

If a branch feels "unreachable", either delete it or test why it exists; don't leave dead code untested.

**Red phase (TDD):** when tests are written before the implementation, confirm they fail for the **right reason** -- the behavior is missing -- not because of setup bugs (bad factory calls, missing imports, unmigrated DB). Fix setup failures before trusting the red run.

## File layout

- One spec per service module: **`test/server/services/<name>.service.test.ts`** mirroring **`server/services/<name>.service.ts`**.
- **`describe('noteService.update')`** (or `describe` per public function) and **`it`** names that state **behavior** (`changes only the fields it is given`, `throws 404 when …`), not implementation (`calls db.update`).

## Assertions

- **Success:** `expect(result).toEqual({ ... })` for the whole answer, or `toMatchObject` plus exact `toBe`/`toEqual` for the fields that must be exact (ids, instants).
- **H3 errors** from [server/utils/errors.ts](server/utils/errors.ts) helpers:

```typescript
await expect(NoteService.get(getTestDb(), 'no-such-note')).rejects.toMatchObject({
  statusCode: 404,
  data: { code: 'NOT_FOUND' },
})
```

Match **`statusCode`** and **`data.code`** (see `ErrorCode` in [shared/api-error.ts](shared/api-error.ts)) when using `notFound` / `badRequest` / `validationFailed`.

- **Async:** always **`await expect(promise).rejects...`** for thrown async errors.
- **Time:** a service that stamps a row takes `now: Date` from its caller ([ADR-0011](../../../docs/adr/0011-the-server-owns-now.md)). Pass a fixed instant and assert the row carries it, as the note spec's `T0` and `minutesAfter(n)` do.

## Data setup

- Prefer **factories** for rows: `createNote(overrides?)` writes one note and returns its row.
- **`beforeEach`** already clears tables -- tests must not depend on order; **do not** share mutable state across `it` blocks.
- Pass **`getTestDb()`** into every service call under test.

**Runtime config** -- [test/server/runtime-config.ts](test/server/runtime-config.ts):

```typescript
import { stubRuntimeConfig } from '../runtime-config'

stubRuntimeConfig({ databaseUrl: testDatabaseUrl() })
```

Global setup installs the `useRuntimeConfig` stub once and resets it in
`beforeEach`, so no `afterEach` is needed and a stub never leaks between tests.
Unlisted keys fall back to `nuxt.config.ts`'s defaults -- an environment that
configured nothing. An unknown key **throws**: a typo would otherwise stub
nothing and pass green. Values are deliberately `unknown`, so a test can supply
what a broken env-var coercion would hand the code.

This is the suite's **only** runtime-config scheme. Don't hand-swap
`globalThis.useRuntimeConfig` in a spec. The route spec uses it to point the
routes' own pool at the test database.

The stub takes config **values**, not `NUXT_*` env strings: nothing in this
suite exercises Nuxt's env coercion, so a test cannot prove what a given env
var becomes. Code that reads config must not depend on that coercion -- gate
destructive behavior on `config.x === true`, never on truthiness.

## Harness gotchas

- **Migrate the test DB through the runner.** `./stubapp test-be` resets and pushes the schema itself, so a spec never runs against an old one. A bare `vitest` run skips that, and `cleanDb()` crashes with `relation "..." does not exist` on a database nothing pushed to -- run the suite through the runner, never change test code for this.
- **A new table is cleaned once it is reachable.** `cleanDb()` empties every table with a foreign-key path to one of `CLEAN_ROOT_TABLES` in [test/server/setup.ts](test/server/setup.ts); a table with no such path goes into that list.
- **The route spec mocks the logger.** `defineApiHandler` logs a refusal it did not expect; [test/server/routes/notes.test.ts](test/server/routes/notes.test.ts) expects each one, so it replaces `server/utils/logger.ts` with no-ops. A new route spec does the same.

## Anti-patterns

- Only testing the happy path.
- One giant test that asserts many unrelated outcomes (hard to name and debug).
- Asserting only `toBeDefined()` on large objects.
- Mocking the DB for service tests in this project -- use the **real test Postgres** and factories unless isolating pure functions with no I/O.
- Calling `new Date()` in a spec to decide what a service should have stamped -- pass the instant in and assert it back.
- Relying on the main stack's **`DATABASE_URL`** -- tests use **`DATABASE_URL_TEST`** / Docker **`db-test`** only.

## Related skills

- **Implementing the feature under test:** [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md) (TDD order, `Db` injection).
- **New tables / factories:** [nuxt-drizzle-model](../nuxt-drizzle-model/SKILL.md).
