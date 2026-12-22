# Stubapp

A Nuxt 4 app on Node 22 and pnpm 10.34.9. Every command goes through the runner
at the repo root:

```bash
./stubapp                 # lists the commands
./stubapp <command> ...   # runs bin/<command>.ts with those arguments
```

The runner runs from the directory you are in, so inside a slot or a sandbox it
targets that stack.

## Host requirements

- **OrbStack** — required. The app's Caddy takes its `.local` names from an
  OrbStack label and publishes no host port 80 or 443, so nothing goes in
  `/etc/hosts`. Docker Desktop does not resolve those names, so the app does
  not run without OrbStack.
- **pnpm** 10.34.9 — the version `packageManager` in `package.json` names.
- **Node** 22.

## The app's name and ports

`app.json` holds the app's name and the base of its block of 100 host ports.
Every host port the app uses is worked out from that base; no other file
writes a host port as a number.

`bin/lib/app.ts` does the working out. Environment n (0 is the main stack, 1
to 4 the slots) takes the ten ports from base + 10n, one per row of its service
table: `app` 0, `db` 1, `dbTest` 2. An app adds a service of its own with one
row there, and every environment gets a `PORT_<NAME>` for it. The compose
projects, the database names and the `.local` hosts are worked out from the
name in the same file.

```bash
cp .env.example .env
./stubapp env             # fills in the main stack's URLs, names and ports
```

## The main stack

```bash
./stubapp up              # the app, its database, its test database and Caddy
./stubapp slot down 0     # stop them; the data is kept
./stubapp nuke            # remove them with their volumes (asks; --yes skips)
```

`up` refuses, in one line and with nothing started, when Docker is not
OrbStack. It ends when the page answers: at `https://stubapp.local` in a
browser, and at `localhost:<base>` from a shell, where the databases answer on
the next two ports (`DATABASE_URL` and `DATABASE_URL_TEST` in `.env`). `up` is
`./stubapp slot up 0`: environment 0 is the main stack.

`docker-compose.yml` names its compose project `stubapp`, and the runner
passes the same name with `-p`, so the folder's name never matters and `nuke`
removes this project alone. Caddy publishes no host port: its one OrbStack
label, `stubapp.local,*.stubapp.local`, claims the app's host and every name
under it. An address the app adds, such as `staff.stubapp.local`, gets a site
block in the Caddyfile's marked place and needs no new claim.

## The example: notes over the API

The app starts with one resource, a `note`: a title, a body, a created time
and an updated time. It belongs to nobody and a delete removes the row. It is
there so every layer has real code to copy a pattern from; replace it with the
app's own first resource.

| Route | Answers |
| --- | --- |
| `GET /api/notes?page=&limit=` | a page of notes, newest first, with `meta` (default page 1, 20 a page, at most 100) |
| `GET /api/notes/:id` | one note |
| `POST /api/notes` `{title, body?}` | the note it made |
| `PATCH /api/notes/:id` `{title?, body?}` | the note after the edit; at least one field |
| `DELETE /api/notes/:id` | `{id}` of the note that is gone |

A refusal carries its code in `data.code` (`shared/api-error.ts`): a bad body
or query is a 422 `VALIDATION_ERROR` with the refused fields in `data.issues`,
a missing note or a malformed id a 404 `NOT_FOUND`. Times cross the wire as
ISO strings, and the response types under `server/types/` say `string`.

Where it lives:

- `server/database/schema.ts` — the `note` table; `server/database/migrations/` its one migration and drizzle snapshot.
- `server/services/note.service.ts` — the service; it takes the time as data. `note.reads.ts` beside it holds the queries and the serializer.
- `server/schemas/notes/` — the Zod schemas for its input; `server/types/notes/` — its response types.
- `server/routes/api/notes/` — the five routes. Each takes the database and the clock from its handler context (`server/types/api.ts`), which carries nothing else.
- `test/server/factories/note.factory.ts` — the factory; `server/database/seed.ts` — the seed.

Under every route: `defineApiHandler` (`server/utils/`) parses params, body and
query and logs a route's failure; three middleware (`server/middleware/`) mint
the request id, refuse an encoded `?` in an `/api/` path, and redirect proxied
plain HTTP to HTTPS outside dev; two plugins check the required config at
startup (`NUXT_DATABASE_URL` always, `NUXT_APP_URL` in production) and send
server errors to the dev error log.

## The example on screen

The app's address lists the notes three to a page, with a form that makes one;
`/notes/:id` opens one in a form that edits it, and deletes it. The pages are
plain Vue on Tailwind 4. There is no component library: an app that wants one
adds it.

- `app/pages/index.vue` and `app/pages/notes/[id].vue` — the two pages.
- `app/composables/notes/` — `keys.ts` (the cache keys), `types.ts` (`toNote`,
  the one mapper from the wire), the two reads and the three writes. Nested
  composables are not auto-imported: import them by path.
- `app/composables/useQuery.ts`, `usePaginatedQuery.ts`, `useMutation.ts` — the
  factories every read and write is built on. A write names the keys it
  dirties in `invalidate`, which is required; nobody refreshes by hand.
- `app/utils/api-fetch.ts` — `apiFetch`, the one way app code calls the API;
  `app/plugins/00.api-fetch.ts` installs it. `app/utils/api-param.ts` —
  `apiParam`, through which every value placed in an `/api/` URL goes.
- `app/utils/failure.ts` — `RequestFailure`, what every factory's `error` is:
  the server's words in `message`, its `code` and a 422's `issues`. A page
  branches on the code, never the status: opening a note that is gone reads
  `NOT_FOUND` (`useFetchNoteDetail`'s `isGone`).
- `layers/ui/` — the UI layer: its stylesheet, its own types
  (`app/utils/types.ts`) and its components under `app/components/App/`, one
  so far (`UIAppNotesCard`). It imports nothing from `server/` or the app's
  composables (`test/unit/ui-layer.test.ts`).

## The database

```bash
./stubapp db-generate     # the next migration from schema.ts; keeps one snapshot
./stubapp db-reset        # drop every table and migrate again (asks)
./stubapp db-seed         # drop, migrate and insert the seed's notes
./stubapp db-shell        # psql in the main stack's database (SQL on stdin works too)
./stubapp dev-errors      # the dev error log: every 500 the server hit (`clear` empties it)
```

`db-reset` and `db-seed` run inside the `app` container of the main stack, so
`up` comes first. `db-generate` runs where it is called.

## Tests

```bash
./stubapp test-unit                          # the unit suite, in the main stack's app container
./stubapp test-unit test/unit/failure.test.ts   # one spec; any other vitest argument (`-t`) goes through too
./stubapp test-be                            # the backend suite, on the main stack's test database
./stubapp test-be test/server/routes/notes.test.ts   # one spec, or `-t "creates a note"`
./stubapp test-fe                            # the frontend suite, in a Nuxt environment
./stubapp test-fe test/nuxt/note-page.test.ts   # one spec, or `-t "starts from the note as read"`
./stubapp test-e2e                           # the Playwright suite, in Chromium on the host
./stubapp test-e2e test/playwright/notes.spec.ts   # one spec; any other Playwright argument (`--grep`, `--headed`) goes through too
```

`test-unit` runs vitest's `unit` project (`vitest.config.ts`): plain-node
specs under `test/unit/` and `bin/**/__tests__/`, the tooling's own and the
note's, with no database and no Nuxt environment. It needs `up` first, takes
no lock in any form, and runs on three workers (`bin/lib/vitest-workers.ts`;
`VITEST_MAX_WORKERS` in your shell wins). It stops before the run when the
container's install is not the one `pnpm-lock.yaml` describes, and says what
to run (`bin/lib/install-freshness.ts`).

`test-fe` runs vitest's `nuxt` project: specs that mount the app's pages and
components in a Nuxt environment on happy-dom, and the composables and utils
specs beside their files (`app/`, `layers/ui/app/`). So far: the note list
page and the note page's edit form (`test/nuxt/`), the note writes
(`app/composables/notes/note-writes.test.ts`) and the `layers/ui` card. A spec
answers the API in-process with `registerEndpoint`, or swaps the app's api
instance with `stubApiFetch` (`test/nuxt/stub-api-fetch.ts`), which is undone
after each test. The full run takes the machine's suite lock and then the
slot's, and runs on half the cores (`vitest.config.ts`); a run narrowed to a
spec or a `-t` takes neither lock and runs on two workers
(`bin/lib/vitest-workers.ts`). The run goes through the same idle watchdog as
`test-be`, and a hung one ends `fe hung after …` with exit 124.

`test/setup/` is the setup the `nuxt` project runs before every file:
same-origin fetch, the api-fetch restore, unmounting and a heap ceiling.
Nothing in it serves a sign-in session or a native shell: an app that adds
one adds its setup with it (`test/unit/vitest-setup.test.ts`).

`test-be` runs vitest's `server` project: the specs under `test/server/`,
against the main stack's test database, which it empties and gives the schema
first. Each test starts from an empty database (`cleanDb`,
`test/server/setup.ts`) and makes its rows through the factories in
`test/server/factories/`. A route spec serves the route files through
`defineApiHandler` and h3 and sends real requests (`test/server/serve-routes.ts`).
The project runs one file at a time, because every file shares the one
database. The full run takes the machine's suite lock and then the slot's, so
one full suite of the app runs at a time; a run narrowed to a spec or a `-t`
takes neither (`bin/lib/host-lock.ts`, `bin/lib/vitest-args.ts`). Every
container step runs under the idle watchdog: one that prints nothing for 10
minutes (`SUITE_IDLE_MIN=<minutes>` in your shell sets another limit) is
stopped, what it left in the container is killed, and the run ends with
`be hung after <where it got to>: it printed nothing for … and was killed`
and exit 124 (`bin/lib/hung-suite.ts`).

`test-e2e` runs Playwright on the host, in Chromium alone: there is no WebKit
project, and `pnpm test:e2e:install` installs Chromium, once per host. Before
anything else it asks Playwright which browser the run launches and whether it
is on disk, and stops with the install command when it is not
(`bin/lib/e2e-browsers.ts`). The app under test is a host `pnpm dev` on a free
port, which Playwright starts and builds into `.cache/nuxt-e2e`, so it never
rewrites the `.nuxt/` the container's suites read (`shared/e2e-build-dir.ts`).
Its database is `stubapp_test_e2e` in the main stack's test database server,
on `localhost` at the block's test database port (`bin/lib/e2e.ts`): its own,
so it runs beside `test-be`; `up` comes first. The runner makes it when it is
missing and empties its schema, and the global setup pushes the schema again.
Each spec starts from an empty database (`truncateDb`, `test/server/setup.ts`)
and makes its rows through the backend suite's factories (`seed` in
`test/playwright/fixtures.ts`); nobody signs in. `test-e2e` takes no lock in
any form.

A full run judges its own failures: when it fails, the spec files that failed
rerun once, one at a time, and only a file that failed alone fails the run; a
file that passed alone is a load flake, listed and forgiven
(`bin/lib/e2e-rerun.ts`, `bin/lib/judged-run.ts`, `bin/lib/rerun-verdicts.ts`).
A narrowed run (a spec, `--grep`, `--project`) runs once, as given.

## Check

```bash
./stubapp check           # the guards, ESLint and the typecheck
./stubapp lint-fix        # eslint --fix on the files the branch changed (or the paths given)
```

`check` runs, in this order, and stops at the first step that fails:

1. **The guards**, on the host: every module in `bin/lib/` whose name ends
   `-guard.ts` or `-register.ts` exports a `checkGuard`, and the registry
   (`bin/lib/guard-registry.ts`) finds and runs each by its file name. A new
   guard is its own file, plus its line in the list below. Each runs even when another failed,
   so one run names every broken rule. The guards judge what git tracks, need
   no container and no lock, and print their verdict with the stack down.
2. **The install probe**: the container's install must be the lockfile's.
3. **The slot's lock**, never the machine's: a slot runs one check at a time.
4. **ESLint** (`eslint.config.mjs`), `--fix` with a content cache, in the app
   container. A fix that rewrites a file fails the check and names the file:
   read the rewrite, keep it, and run `check` again.
5. **The typecheck**, in the app container: the Nuxt pass over `app/`,
   `server/`, `layers/` and `test/nuxt/`, then `tsconfig.test.json` over the
   rest of `test/` and `bin/`, then `tsconfig.e2e.json` over the Playwright
   specs and their config, with the browser's `dom` types.

The guards so far, each a file in `bin/lib/` whose header says what it
refuses, and, for a guard with a register, what the register keeps:

- `conflict-marker-guard`: no merge-conflict markers in a tracked file.
- `migration-snapshot-guard`: one tracked drizzle snapshot.
- `api-url-param-guard`: a value in a client `/api/` URL goes through
  `apiParam`.
- `error-status-branch-guard`: the client branches on an `ErrorCode`, never
  on an HTTP status.
- `global-fetch-guard`: app code calls the API through `apiFetch`, never the
  global `$fetch`.
- `route-params-guard`: a route takes its path segments from the handler's
  `params` option, never `getRouterParam`.
- `route-infra-guard`: a route takes the database (`db`) and the time
  (`clock`) from the handler context, never builds them.
- `service-clock-guard`: services and server utilities take the time as data,
  never mint "now".
- `wire-date-guard`: a response type under `server/types/` names no `Date`.
- `wire-type-boundary-guard`: a response type comes from the route, not a
  generic at the call site, and a server type is imported only in a domain's
  `types.ts`.

`line-scan-guard` is the skeleton line-by-line guards are built on; it forbids
nothing itself.

`lint-fix` is the quick pass before `check`: no lock, no guard, no typecheck.
It reports every file ESLint rewrote, and exits non-zero when errors are left.

A commit runs `.husky/pre-commit`: gitleaks scans the staged changes for
secrets (8.25.0 or later; `brew install gitleaks`), then lint-staged runs
`eslint --fix` on the staged files. A false positive goes in `.gitleaks.toml`
with its reason.

## Dependencies

`pnpm-workspace.yaml` holds pnpm's settings. pnpm refuses a version published
less than three days ago; the comments there say what to do when a security fix
is younger than that. Install from the lockfile with
`pnpm install --frozen-lockfile`.
