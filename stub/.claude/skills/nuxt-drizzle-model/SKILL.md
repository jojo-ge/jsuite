---
name: nuxt-drizzle-model
description: Adds or changes Drizzle Postgres tables in this Nuxt app, exports row/insert types for application use, and adds matching test factories. Use when creating a new database model/table, extending schema.ts, adding factories, or when the user mentions Drizzle models, DB entities, or test data factories for new tables.
---

# Drizzle model + factory (this repo)

## When to use

- New **`pgTable`** in [server/database/schema.ts](server/database/schema.ts)
- Renaming columns, new FKs, indexes, or enums on existing tables
- **Factories** for backend tests under [test/server/factories/](test/server/factories/)

### Canonical example

The `note` table demonstrates the full pattern. It is the stub's example: copy its shape for the app's first table, then delete it.

| Layer | File |
|-------|------|
| Schema | [server/database/schema.ts](server/database/schema.ts) -- `export const note = pgTable(...)`, with the index its list reads by |
| Migration | [server/database/migrations/](server/database/migrations/) -- `0000_notes.sql` and the one drizzle snapshot |
| Model types | [server/types/models.ts](server/types/models.ts) -- `NoteRow`, `NewNote` |
| Factory | [test/server/factories/note.factory.ts](test/server/factories/note.factory.ts) -- `createNote(overrides?)`, unwrapping its row with [first-row.ts](test/server/factories/first-row.ts) |
| Seed | [server/database/seed.ts](server/database/seed.ts) -- the rows `./stubapp db-seed` writes |

## Checklist (new model)

1. [ ] Define **`export const <name> = pgTable(...)`** in [server/database/schema.ts](server/database/schema.ts) (singular export name, singular or snake SQL table name in `pgTable("table_name", { ... })`).
2. [ ] **Expose types** in [server/types/models.ts](server/types/models.ts) -- see below.
3. [ ] **Factory** -- `test/server/factories/<name>.factory.ts` with `create<Name>(overrides?)` returning `firstRow(rows, 'create<Name>')`.
4. [ ] **Test DB reset** -- nothing to do when the table has a foreign key to a table already cleaned: `cleanDb()` in [test/server/setup.ts](test/server/setup.ts) empties every table with a foreign-key path to one of `CLEAN_ROOT_TABLES`, found in the catalogue. A table with no such path goes into `CLEAN_ROOT_TABLES`.
5. [ ] **Migration** -- `./stubapp db-generate` writes the next migration and settles its snapshot, so the migrations folder keeps one, the newest ([bin/lib/migration-snapshot-guard.ts](bin/lib/migration-snapshot-guard.ts) fails `./stubapp check` otherwise). `./stubapp db-reset` applies it to the main stack. The **test DB** picks up the schema on the next **`./stubapp test-be`** (push).

## Schema conventions

- Import column builders from **`drizzle-orm/pg-core`** (`text`, `timestamp`, `boolean`, `pgEnum`, etc.).
- **FKs:** `.references(() => parent.id, { onDelete: "cascade" })` where appropriate.
- **Timestamps:** `createdAt` / `updatedAt` with `withTimezone: true` and `.defaultNow()`. The service stamps both from the request's clock ([ADR-0011](../../../docs/adr/0011-the-server-owns-now.md)); the database default covers only a row written by hand in `./stubapp db-shell`.
- **IDs:** `text("id").primaryKey()`. The service mints `crypto.randomUUID()`, and the seed and the factories readable slugs, so an id column is never narrowed to a UUID.
- **Indexes:** one for each order a list reads by, with the id as its tiebreaker (`note_created_at_idx` on `createdAt, id`).

## Expose types to the app (`server/types/models.ts`)

Central place for **Drizzle-derived types** so services, handlers, and tests import one shape without duplicating interfaces.

- **`InferSelectModel<typeof table>`** -- row as read from the DB (use for variables, return types from queries).
- **`InferInsertModel<typeof table>`** -- shape accepted by `insert` (optional for app code; factories use it heavily).

Naming: **`ThingRow`** for select, **`NewThing`** for insert (adjust if `Thing` collides with an existing app type).

```typescript
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm'
import type { thing } from '../database/schema'

export type ThingRow = InferSelectModel<typeof thing>
export type NewThing = InferInsertModel<typeof thing>
```

Add one block per table. Re-export from this file only; **do not** hand-write duplicate field lists that mirror the schema.

**Wire / API responses** need JSON-friendly types (dates as strings) -- keep those in **`server/types/<domain>/<action>.ts`** per the [nuxt-api-endpoint skill](../nuxt-api-endpoint/SKILL.md); use **`ThingRow`** inside services when working with raw rows. A row type never crosses the wire ([ADR-0012](../../../docs/adr/0012-response-types-describe-json.md)).

## Factory template

Mirror [note.factory.ts](test/server/factories/note.factory.ts):

- **Import** `getTestDb` from [test/server/setup.ts](test/server/setup.ts), the table from `../../../server/database/schema`, and `firstRow` from `./first-row`.
- **Module-level counter** (`let thingCounter = 0`) + **`Date.now()`** in defaults so uniqueness is easy (tests run **`fileParallelism: false`** but factories stay defensive).
- **Overrides:** `Partial<NewThing>` when every column is optional for insert; otherwise **`Pick` / `Omit`** so **required** FKs or NOT NULL fields are enforced in the function signature.
- **Insert:** `db.insert(thing).values({ ...defaults, ...overrides }).returning()`, then `firstRow(rows, 'createThing')` -- it throws on an empty insert instead of handing a spec `undefined`.
- **Times:** leave them to the database's defaults. A spec that judges an instant passes `createdAt` and `updatedAt` itself.

The Playwright fixtures seed through the same factories ([test/playwright/fixtures.ts](test/playwright/fixtures.ts), [ADR-0006](../../../docs/adr/0006-e2e-specs-seed-through-factories.md)): a new factory a browser spec needs is added to its `seed` there too.

If a model is only ever created via another factory, still add a dedicated **`createThing`** when tests need direct rows.

## Related skills

- New **HTTP surface** for the model -- [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md) (TDD, `Db` injection, routes).
- **Tests over it** -- [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md).
