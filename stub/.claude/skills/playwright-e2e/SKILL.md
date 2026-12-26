---
name: playwright-e2e
description: Writes Playwright end-to-end tests for this Nuxt app — browser-driven specs that exercise full user flows (page navigation, forms, CRUD via UI) with per-spec DB isolation via fixtures. Use when adding or improving E2E tests, smoke tests, browser tests, integration tests of UI flows, regression coverage for a page or feature, or when the user asks for "Playwright tests", "end-to-end tests", or wants to exercise a flow in a real browser.
---

# Playwright E2E (this repo)

## Scope

- **Target:** complete user-visible flows in a real browser — page renders, redirects, form submissions, multi-step CRUD.
- **Not for:** service-level logic (use [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md)) or page wiring and component rendering (use a page spec or a colocated component test in the Vitest `nuxt` project — see [nuxt-frontend-composition](../nuxt-frontend-composition/SKILL.md)).
- **Runner:** `./stubapp test-e2e` **on the host** — the one suite that does not run in docker. It checks the browser first, makes (or empties) the run's own database, `<app>_test_e2e`, in the main stack's `db-test` server on its published host port, then runs Playwright, whose `webServer` boots a host `pnpm dev` on a free port against that database ([global-setup.ts](test/playwright/global-setup.ts) pushes the schema). Only the database is containerized, so the main stack is up first (`./stubapp up`). It takes no lock.
- **Browsers:** Chromium alone, Playwright's bundled build. Install it once per host with `pnpm test:e2e:install`. When it is missing, a full `./stubapp test-e2e` stops before it touches the database and prints the install command; a run narrowed by a spec path or `--grep` only warns and carries on. `executablePath` is pinned only when `PW_CHROMIUM_PATH` is set (e.g. a system chromium in CI) — [playwright.config.ts](playwright.config.ts). An app adds another engine, and its browser to `test:e2e:install`, when it has a spec that needs one: [bin/lib/__tests__/e2e-browsers.test.ts](bin/lib/__tests__/e2e-browsers.test.ts) holds the two together.

### Canonical example — mirror it first

- [test/playwright/notes.spec.ts](test/playwright/notes.spec.ts) — the note's whole round trip: the list shows what the factory seeded, the form makes a note, the note's page edits it and deletes it. Each step is checked on screen **and** in the database.

## File layout & projects

```
test/playwright/
  fixtures.ts           # test/expect + the clean database and the seed
  global-setup.ts       # drizzle-kit push against the E2E database
  helpers.ts            # APP_BOOT_TIMEOUT
  <name>.spec.ts        # one flow per file
```

One project in [playwright.config.ts](playwright.config.ts):

| Project | Browser | Specs |
|---|---|---|
| `chromium` | chromium | every `*.spec.ts` under `test/playwright/` (the config's `testDir`) |

There is **no** `setup` project, no `dependencies`, and no `storageState`: DB isolation lives entirely in the fixtures. The app has no accounts, so nobody signs in. An app that adds them adds a sign-in fixture to `fixtures.ts`, per spec, beside the clean.

## Fixtures

Every spec imports from the fixtures, not `@playwright/test`:

```ts
import { expect, test } from './fixtures'
```

[test/playwright/fixtures.ts](test/playwright/fixtures.ts) gives **every spec** a fresh slate: its `cleanDb` fixture is automatic and runs `truncateDb()` before the spec. It truncates, where the backend suite's `cleanDb` deletes, because the dev server still holds connections and a request in flight could leave a row behind a delete ([test/server/setup.ts](test/server/setup.ts)). Nothing is shared between specs, and the config runs one worker: every spec empties the one E2E database.

- **`seed`** — the seeding adapter, scoped to the spec's clean database. `seed.note(overrides?)` is the backend suite's `createNote` factory, writing through the same `getTestDb()` the Vitest suite uses. Rows a spec starts from are made through the factories, never through the app's API or its pages: a spec drives the page only for what it is about ([ADR-0006](../../../docs/adr/0006-e2e-specs-seed-through-factories.md)). A new factory a spec needs goes into `Seed` there.
- To read what a step stored, query the table through `getTestDb()`, as `notes.spec.ts`'s `stored()` does.

## Helpers ([test/playwright/helpers.ts](test/playwright/helpers.ts))

- `APP_BOOT_TIMEOUT` — how long to wait for the app to put a page on screen after a navigation. `nuxt.config.ts` sets `ssr: false`, so `page.goto()` resolves on an empty shell, and the first visit to a route on a fresh dev server waits on Vite. Pass it to the **first** assertion after a navigation and nowhere else.

## How to write a new spec

1. **Seed prerequisite state** via `seed`, with fixed instants where order matters.
2. **Accessible selectors** in order: `getByRole`, `getByLabel`, `getByText`, `getByPlaceholder`. CSS as last resort; add `data-testid` only when no accessible name exists (`note-card` is one: a card is a link whose name is its whole text). Name a region or form with `aria-label` so a spec can scope to it (`getByRole('region', { name: 'All notes' })`, `getByRole('form', { name: 'New note' })`).
3. **Wait for the page to boot.** The first assertion after `page.goto(...)` takes `{ timeout: APP_BOOT_TIMEOUT }`; later ones keep the default.
4. **Assert the effect twice**, for mutations: on screen, and where it matters, in the database. When a step's request is what is in doubt, wait on the API too:

   ```ts
   const apiCall = page.waitForResponse(r =>
     r.request().method() === 'DELETE'
     && /\/api\/notes\/[^/]+$/.test(r.url()))
   await page.getByRole('button', { name: 'Yes, delete it' }).click()
   expect((await apiCall).status()).toBe(200)
   await expect(page).toHaveURL(/\/$/)
   ```

   This distinguishes click-not-registered vs API-errored vs redirect-never-fired.
5. **Unique resource names** per invocation when a spec makes more than one: `` `Note ${Date.now()}` ``.
6. **Scope ambiguous selectors** by region (`page.getByRole('form', { name: 'Edit note' }).getByLabel('Title')`).

## Coverage checklist (per flow)

- [ ] Page renders (stable role/heading, not just title)
- [ ] Happy-path submit AND one obvious bad input blocked
- [ ] Mutations confirmed by a visible side-effect (item in list, title updated) and, where it matters, the stored row

Don't E2E every branch — error cases belong in backend specs and page specs. E2E proves wiring; unit tests prove logic.

## Anti-patterns

- Importing `test` from `@playwright/test` in a spec — skips the fixture, so no clean database and no `seed`.
- Calling `truncateDb()` or `cleanDb()` inside a spec — the fixture already cleaned before it.
- Seeding through the app's API or its pages instead of the factories.
- Reintroducing `storageState`, a `setup` project, or project `dependencies`.
- A fixed `waitForTimeout` — wait for the state the step reads.
- Asserting only on URL after a mutation (step 4).
- Treating post-navigation 404s in the dev-server log as failures — usually dangling refetches against a deleted resource. Assert your outcomes; ignore unrelated log noise.

## Running

```sh
./stubapp up                                     # once: the main stack, for its test database server
./stubapp test-e2e                               # full suite, on the host
./stubapp test-e2e test/playwright/notes.spec.ts # one file
./stubapp test-e2e --grep "deletes a note"       # by title
```

A full run judges its own failures: after a failed full run it reruns only the failed spec files, once, one at a time. A file that fails alone fails the run; a file that passes alone is a load flake, listed and forgiven. So do not rerun the failed files by hand: read the verdicts. A raw run outside the runner is `PW_PORT=<port> pnpm test:e2e`: the config refuses to load without the dev server's port.

On failure, read `error-context.md` and the screenshot under `test-results/` before tweaking selectors blindly.

## Related skills

- **Service logic and error paths:** [nuxt-backend-unit-tests](../nuxt-backend-unit-tests/SKILL.md)
- **API endpoint conventions:** [nuxt-api-endpoint](../nuxt-api-endpoint/SKILL.md)
- **Seeding factories:** [nuxt-drizzle-model](../nuxt-drizzle-model/SKILL.md)
