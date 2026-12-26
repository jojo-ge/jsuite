# E2E specs seed through factories

A Playwright spec drives the browser only for the flow it is about. The state
it starts from is written straight into the database by the backend suite's
own factories (`test/server/factories/`), through the same `getTestDb()`
handle the backend suite uses. One module, `test/playwright/fixtures.ts`,
exports the extended `test` every spec imports:

- `cleanDb`, run before every spec whether it seeds or not: each spec starts
  from an empty database (`truncateDb`, `test/server/setup.ts`), so no spec
  depends on another's leftovers or on their order;
- `seed`, the seeding adapter over the factories (`seed.note(...)`), scoped to
  that spec's clean database.

```ts
import { expect, test } from './fixtures'

test('edits a note', async ({ page, seed }) => {
  const note = await seed.note({ title: 'Draft' })
  await page.goto(`/notes/${note.id}`)
  // …the one flow under test
})
```

## Considered options

- **Seed through the app's pages.** Rejected. Each spec walks other specs'
  flows to build its preconditions, copied from file to file, and a broken form
  fails every spec that needs a row.
- **A test-only API route that seeds.** Rejected. It describes every seedable
  shape a second time, as a request schema, beside the factories.
- **One shared database, cleaned once per run.** Rejected. Rows accumulate
  across specs and the specs become order-coupled.

## Consequences

- The factories are the one way a row is made in a test, in both suites.
- Two pools reach one database: the fixture's, and the dev server's. A seed
  is awaited and autocommitted before the page navigates, so the server sees
  it. A builder never wraps its seeding in a transaction the server cannot see.
- `cleanDb` truncates where the backend suite deletes, because the dev server
  still holds connections while the specs run.
- A spec that needs a richer starting state adds a scenario builder to `seed`
  over the factories, not a sequence of factory calls in the spec.
