# 0001. What jStub keeps from trythings

- Status: Accepted
- Date: 2026-12-21
- Decision doc: [DOC-300 — What jStub keeps — decisions](https://jticket.local/e/what-jstub-keeps-decisions)
- Plan: PROJ-151 (jStub)

## Context

jStub is a small Nuxt app that jTicket can run, with the weight on tests and guards. Every build of jStub copies from trythings at commit `3bf5aea9`. Before copying, one line had to be drawn: which parts of trythings are setup that every app needs, and which are product code an app builds itself. This decision draws that line. Where it differs from the earlier trythings setup inventory, this decision holds.

## Decision

- **No sign-in.** The stub ships no sign-in and no accounts. Better Auth and its tables, `GET /api/me`, the access modules, the gate matrix and its census, the Playwright sign-in helpers, the test sign-in route, `test-auth-code`, email sending and rate limiting all leave.
- **The example is a `note`**: a title, a body, created and updated times. It belongs to nobody and is not soft-deleted. It has one table, one migration, a factory and a seed; five routes (paginated list, read, create, update, delete); one service that takes the time as data, with a reads module and Zod input schemas; query and mutation composables on the shared factories, calling `apiFetch` and branching on an error code; a list page and a detail page with an edit form, in plain Vue on Tailwind 4; one example component in `layers/ui` under `App/`; and at least one spec in each of the four suites (unit, backend on real Postgres, frontend, Playwright).
- **Guards:** a guard stays only if its rule holds in a plain Nuxt app and the example gives it something to check. 13 stay: `adr-register-guard`, `conflict-marker-guard`, `migration-snapshot-guard`, `api-url-param-guard`, `error-status-branch-guard`, `global-fetch-guard`, `route-params-guard`, `route-infra-guard` (its context names shrink to the database and the time), `service-clock-guard`, `wire-date-guard`, `wire-type-boundary-guard`, `doc-corpus-guard` (drops `BRAND.md`, `DESIGN.md`, `PRODUCT.md`) and `line-scan-guard` (drops its drawn-scene import). All 11 frontend guards leave, and ten more leave with the parts they guarded.
- **Screens:** no component library by default. `layers/ui` stays with its one-way import rule (the UI layer imports nothing from the server) and one component under `App/`; there is no `Core/`.
- **Nuxt UI is the one switch**, chosen at creation and off by default. It only installs and wires Nuxt UI (module, config, CSS import); the example, guards and tests are the same in both shapes, and jStub's gate also generates and checks the option shape.
- **Server:** three of six middleware stay (request id, the encoded-`?` guard on `/api/` paths, the HTTPS redirect). The handler context carries the database and the time, nothing else. Logging, the dev error sink, the required-config check, the transaction helper, the error-code module and the pagination helper stay.
- **ADRs:** 15 of trythings' 28 are re-recorded in the stub, numbered 0001–0015 and rewritten to describe only the stub's code. In every copied file a citation of a kept ADR takes its new number, a citation of one left behind is reworded without the number, and every trythings ticket key is removed. Decisions about jStub itself stay in jSuite, not in a generated app's register.
- **Skills:** 12 carry over — five as they are, seven repointed at the `note` example. `nuxt-auth` and the two `Core/` component skills leave.
- **`CLAUDE.md`** keeps the setup sections, trimmed, and leaves three marked places for the app: an empty "Product rules" section, `CONTEXT.md` with headings only, and `GLOSSARY.md` with the setup's words only.
- **E2E** runs Chromium only.

## Options rejected

- A minimal sign-in kept so tests have a user; a membership check on the example.
- An empty app; a Group example; an owner field kept "for later".
- Carrying a guard because an app may need it later.
- Nuxt UI as a dependency of every app; Storybook in the stub; a brand theme; trythings' `Core/` primitives on reka-ui.
- An option that rewrites the example in Nuxt UI components or adds guards or Storybook; any second switch.
- Storage, images, the transcoder, email or push in the handler context.
- Keeping trythings' ADR numbers with gaps; an ADR in each app recording what the stub chose not to ship.
- `BRAND.md`, `DESIGN.md` and `PRODUCT.md` in the stub.
- Installing WebKit in every sandbox for no spec.

## Consequences

- The stub no longer proves two patterns trythings relies on: E2E specs that sign in for themselves, and the gate matrix. An app with accounts builds both again.
- Every kept guard has real code to check, so a generated app's sweep exercises all 13.
- Copied files must have ADR citations renumbered and trythings ticket keys removed, or `adr-register-guard` fails or, worse, passes on a number that now names another decision.
- Each app brings back the frontend guards its own design system needs.
- Nothing here is high risk; nothing deploys and nothing waits on production.
