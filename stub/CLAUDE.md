# Stubapp — Claude Code Guide

## Product rules

<!--
The app's own rules: what it is for, who uses it, and the product decisions an
agent must hold to. Empty until the app writes them. Everything below this
section is the setup the app was made with.
-->

## Overview

A Nuxt 4 full-stack app on Postgres and Drizzle, in Docker, with its test
suites, its guards and its agent guidance around it. One example resource, a
`note`, runs through every layer: schema, service, routes, composables and
pages. Replace it with the app's own first resource; until then it is the
code to copy a pattern from. `README.md` says how to run everything.

## Stack

- **Runtime:** Nuxt 4 (Nitro server + Vue 3 frontend), Node 22
- **Database:** Postgres via Drizzle ORM
- **Styling:** Tailwind 4; no component library
- **Package manager:** pnpm (NOT npm or yarn), the version `packageManager` in `package.json` names
- **Testing:** Vitest (unit, backend on a real Postgres test database, frontend in a Nuxt environment) and Playwright (Chromium)
- **Infrastructure:** Docker on OrbStack, with Caddy in front

## Commands

`./stubapp <command> [args]` runs `bin/<command>.ts` with those arguments, from
the directory you are in. `./stubapp` alone lists the commands. Scripts in
`bin/` are the way to run project tasks: do not add equivalent scripts to
`package.json`.

| Task | Command |
|---|---|
| Fill in `.env` for the main stack | `./stubapp env` |
| Start the main stack (the app, its two databases, Caddy) | `./stubapp up` |
| Start the main stack's `app` container alone, for `check`, `test-unit` and `test-fe`, which only exec into it | `./stubapp up --app-only` |
| Stop it, data kept | `./stubapp slot down 0` |
| Migrate the main stack's database, or drop, migrate and seed its dev database, with no `db-generate` (Fleet's main checkout buttons) | `./stubapp slot migrate 0`, `./stubapp slot seed 0` |
| Remove it with its volumes | `./stubapp nuke` |
| Every environment: branch, containers, dev server, address | `./stubapp slot list [--json]` |
| The environments as jTicket's Fleet page reads them, with the actions valid now | `./stubapp fleet state` (jTicket calls `node_modules/.bin/tsx bin/fleet.ts state`) |
| Run one of those actions, as Fleet's buttons do | `./stubapp fleet run <env> <action> '<params-json>'`: prints and runs the one `./stubapp slot …` command it stands for |
| Register the app with jTicket: the codebase, the worktree guide, the Fleet record, the app's verification rules and the TODO project; safe to run again, and it keeps the operator's own rules and verify ceiling | `./stubapp jticket-setup` (`JTICKET_URL` names another jTicket, such as a sandbox) |
| Make slot n (1 to 4) on a branch, then install, start, migrate, seed and serve it | `./stubapp slot create [n] [branch]` |
| Start or stop a slot's stack and dev server | `./stubapp slot up <n>`, `./stubapp slot down <n>` |
| A slot's host dev server alone | `./stubapp slot dev-start\|dev-stop\|dev-restart <n>` |
| Sync, migrate, seed, switch the branch, destroy | `./stubapp slot sync\|migrate\|seed <n>`, `slot switch <n> <branch>`, `slot destroy <n>` |
| Make a ticket's sandbox here (the main checkout or a slot) | `./stubapp wt-create <branch> [--from <ref>]` |
| Make a pooled sandbox, detached, and switch it from inside | `./stubapp wt-create <name> --detach [--from <ref>]`, then `./stubapp wt-switch <branch> [--from <ref>]` |
| Bring a sandbox's container install up to its lockfile | `./stubapp wt-sync`, inside the sandbox |
| This checkout's sandboxes | `./stubapp wt-list [--json]` |
| Remove one sandbox, in any state, from anywhere | `./stubapp slot destroy-sandbox <n> <slug> --yes --force` |
| Remove every sandbox this checkout cut | `./stubapp wt-nuke [--yes]` |
| The worktrees whose branch is merged into a base, and removing them | `./stubapp wt-merged <base> [<branch>] [--remove]` |
| Unit tests (`test/unit/`, `bin/**/__tests__/`) | `./stubapp test-unit [spec] [vitest args]` |
| Backend tests, on the test database | `./stubapp test-be [spec] [vitest args]` |
| Frontend tests, in a Nuxt environment | `./stubapp test-fe [spec] [vitest args]` |
| E2E tests, Chromium on the host | `./stubapp test-e2e [spec] [playwright args]` |
| E2E browser, once per host | `pnpm test:e2e:install` |
| Guards, lint and typecheck | `./stubapp check` |
| Lint fix only, on the changed files or the paths given | `./stubapp lint-fix [path…]` |
| The next migration from `schema.ts` | `./stubapp db-generate` |
| Drop every table and migrate again | `./stubapp db-reset` |
| Drop, migrate and seed | `./stubapp db-seed` |
| psql in the main stack's database | `./stubapp db-shell` |
| The dev error log | `./stubapp dev-errors` |

## Host shell

The Bash tool's shell is zsh on macOS, not bash on Linux.

- Write a variable before a colon with braces: `git show "${B}:app/x.vue"`. zsh reads a bare `$B:a…` as a history modifier and mangles the path.
- Quote globs and brackets: `--include="*.ts"`, `"a[1]"`. An unquoted glob that matches nothing stops the command with "no matches found".
- Hold a command in a function, not in a variable. zsh does not word-split `$CMD`, so `CMD="pnpm exec vitest"; $CMD` looks for one program with that whole name.
- There is no `timeout` and no `gtimeout`. Use the Bash tool's own `timeout` to bound a command.

## Slots

`app.json` holds the app's name and the base of its block of 100 host ports.
[bin/lib/app.ts](bin/lib/app.ts) works out every port, compose project,
database name and `.local` host from those two. Environment n takes the ten
ports from base + 10n: environment 0 is the main stack, and 1 to 4 are the
slots. There is no slot dashboard: jTicket's Fleet page is where slots are
watched.

A slot is a second full checkout, for running another branch beside the main
one. `./stubapp slot create [n] [branch]` makes slot n a git worktree at
`.worktrees/slot-<n>/` and gives it:

- a `.env` worked out for slot n from the main checkout's `.env`, secrets kept
  (`https://wt<n>.stubapp.local`, its databases on `localhost` at base + 10n + 1
  and + 2);
- its own stack, [docker-compose.slot.yml](docker-compose.slot.yml), under the
  compose project `stubapp-slot-<n>`: its database, its test database (named
  after the app, as in the main stack) and a sleeping `app` container for the
  runners and the database scripts;
- `nuxt dev` on the host, on the slot's app port. Its pid file and log are in
  `.worktrees/.slots/slot-<n>/`.

The main stack's Caddy routes `https://wt<n>.stubapp.local` to that dev server
([Caddyfile](Caddyfile)): the label's wildcard already claims the name, and
there is no Caddy per slot. So a slot's name answers only while the main stack
is up; from a shell, use `localhost:<base + 10n>`. Every `slot` command works
on the main checkout's slots, from the main checkout or from inside a slot
or a sandbox
([bin/slot.ts](bin/slot.ts) parses the arguments,
[bin/lib/slot-ops.ts](bin/lib/slot-ops.ts) does the work; paths and names in
[bin/lib/slot.ts](bin/lib/slot.ts)). A command that starts or runs a stack
refuses in one line when Docker is not OrbStack.

**A checkout's environment is its path.** A runner in `.worktrees/slot-<n>/`
works on slot n: its compose project, its databases and its locks
([bin/lib/docker.ts](bin/lib/docker.ts), `checkoutStackContext`, the one place
that decides it). Run the suites of a slot's branch from inside the slot.
After a change to app.json, `./stubapp env <n>` inside slot n rewrites its
`.env`. `nuke` refuses inside a slot: a slot goes with `slot destroy <n>`.

**`slot list` is the one reader of the environments' state**
([bin/lib/slot-status.ts](bin/lib/slot-status.ts), `readEnvironments`):
each environment with the sandboxes cut in it, from one `docker ps` and one
`docker volume ls`. `./stubapp slot list --json` prints it for other tooling,
and `wt-list` prints its home's slice of the same read (`readSandboxes`).

**jTicket's Fleet page reads the same state** through
[bin/fleet.ts](bin/fleet.ts) `state`, which maps `readEnvironments` into
jTicket's Fleet contract ([bin/lib/fleet.ts](bin/lib/fleet.ts)): the main
checkout, the slots (a free one as a place to create), the sandboxes as their
children, and only the actions valid now, each id named after the `slot`
command it stands for. jTicket polls it every few seconds, so its record calls tsx directly,
not `./stubapp`. Fleet's buttons call `bin/fleet.ts run <env> <action>
<params-json>`, which reads the state again, refuses an environment or an
action that is not in it now, checks the parameters against the action's,
and runs the one `./stubapp slot …` command the action stands for
(`fleetSlotCommand`), so Fleet can do nothing the terminal cannot. A destroy
gets `--yes`, because jTicket has asked, and `--force` only when the force
box was ticked, so `slot` still refuses uncommitted work.

**Never `pnpm install` on the host inside a checkout another stack runs from.**
The `app` container's `node_modules` rides on the same directory, and a host
install replaces its Linux tree with a macOS one. A slot's host install, for its
dev server, is `slot create`'s and `slot sync <n>`'s, with the arguments
[bin/lib/host-install.ts](bin/lib/host-install.ts) gives a checkout nested below
the main one: `sync` installs on the
host and rebuilds the slot's container with a fresh `node_modules` volume. `test-unit`, `test-be`,
`test-fe` and `check` stop before their first container step when the
container's install is not the one `pnpm-lock.yaml` describes, and say what to
run ([bin/lib/install-freshness.ts](bin/lib/install-freshness.ts)).

**pnpm's settings are in [pnpm-workspace.yaml](pnpm-workspace.yaml), never in `.npmrc`.** pnpm 11 ignores them there without an error.

## Sandboxes

**The worktree guide, [docs/worktree-guide.md](docs/worktree-guide.md), is
what every session that makes a worktree here follows**: the three forms,
cheapest first, the one teardown, the check levels and the `slot_environment`
project variable. jTicket serves it to its sessions. A change to the tooling it
names goes into it in the same PR:
[test/unit/worktree-guide.test.ts](test/unit/worktree-guide.test.ts) fails when
it names a command, a subcommand, a flag or a `bin/` file that does not exist,
or a source that is gone ([bin/lib/worktree-guide.ts](bin/lib/worktree-guide.ts)).

**`./stubapp jticket-setup` is how jTicket learns the guide**, and everything
else it needs ([bin/lib/jticket-setup.ts](bin/lib/jticket-setup.ts)): it
registers the main checkout as a codebase, saves the guide with its sources as
verified, saves the Fleet record (`bin/fleet.ts` and `bin/fleet-locks.mjs`,
called with `tsx` and `node` directly, with the modules they import as
sources), registers four verification rules built from the app's name (so
Analytics counts `./stubapp check`, `test-*` and `verification-sweep` runs)
in place of every rule whose id starts `stubapp-`, keeping any other rule, the
operator's, and gets the TODO project. It never sends the verify ceiling: that is the operator's,
in Codebase settings, and the full gate until they set one. Every step
replaces or finds what it owns, so run it again after the guide or the Fleet
adapter changes; jTicket marks the guide or the record stale until you do. It
never touches jTicket's decision register. With jTicket not running it says
so in one line and exits 1.

A sandbox is a ticket's checkout: a git worktree where its session runs its
checks, with a sleeping `app` container and its own test database, and no
host port and no app server. `./stubapp wt-create <branch> [--from <ref>]`,
run in the main checkout or in a slot (its home), makes it at
`.worktrees/<slug>/` of that checkout and gives it:

- the branch: checked out when it exists, else made from `--from`, else from
  the home's default: in a slot, the slot's HEAD; in the main checkout, the
  default branch, origin's (fetched) when the repo has an `origin` remote and
  the local one (`init.defaultBranch`, else `main`, else `master`) when it has
  none;
- a `.env` from its home's, secrets kept, whose database URLs name its own test
  database inside its compose network (`db-test:5432`) and which names no host
  port and no address;
- its own stack, [docker-compose.wt.yml](docker-compose.wt.yml), under the
  compose project `stubapp-wt-<slug>`: its test database and the runners'
  container. It publishes nothing, so any number run side by side.

The slug is the branch made safe for a directory: `feat/Note-7_an-Export` is
`feat-note-7-an-export`. [bin/lib/wt.ts](bin/lib/wt.ts) holds the names and
paths, [bin/lib/sandbox.ts](bin/lib/sandbox.ts) the commands' work, and
[bin/lib/stack-commands.ts](bin/lib/stack-commands.ts) what they share with
`slot` and `nuke`: making a worktree, switching it, taking its stack down and
removing it in any state are written there once, for slots and sandboxes both.

**A directory under `.worktrees/` is a sandbox only when `wt-create` made
it.** Its mark is the first line of the `.env` `wt-create` writes there
([bin/lib/sandbox-mark.ts](bin/lib/sandbox-mark.ts)). A worktree put there
any other way, with `git worktree add` or by another tool, is no sandbox, so
a ticket's checkout is always made with `wt-create`. `wt-list` names such a
directory in a line and `wt-nuke` leaves it; `slot destroy <n>` refuses while
slot n holds one, `--force` or not, because removing the slot's checkout
would take it; `wt-merged --remove` removes it as any other worktree. Only
`slot destroy-sandbox <n> <slug> --yes --force` removes one, because it was
given its name: that is how a sandbox left half-made, with no `.env` yet,
still goes. The runners go by the path alone, so inside such a directory they
aim at a stack that was never made.

**Inside a sandbox, run its suites from it:** `./stubapp test-unit`,
`test-be`, `test-fe` and `check` exec into its `app` container, on its own
test database. A sandbox is its home's environment, so its whole suites and
`check` take its home's locks and queue with it; a filtered run takes none.
`test-e2e` runs in a sandbox too, on the host, on its home's host install
and the sandbox's own test database
([bin/lib/e2e-sandbox.ts](bin/lib/e2e-sandbox.ts) says how), so
`verification-sweep --all` runs every suite from inside a sandbox. When the
branch has moved `pnpm-lock.yaml`, or the home's install is stale, it runs
from the sandbox's host mirror instead, `<home>/.worktrees/.host/<slug>/`: a
copy of its working tree with a host install of the branch's own lockfile,
which the sandbox's teardown removes with it. `env` and `nuke` refuse there.

**A pooled sandbox**, for an orchestrator, is made once, detached, under a
name: `./stubapp wt-create pool-1 --detach`. Inside it,
`./stubapp wt-switch <branch> [--from <ref>]` (or `--detach <ref>`) moves it to
the next ticket's branch; it refuses on uncommitted work. When the lockfile
moved with the branch, the container's install follows it, and Nuxt's types
are prepared either way.

**A sandbox has no host install.** Its `node_modules` is the `app`
container's, so never `pnpm install` on the host inside one. After the
lockfile moves, `./stubapp wt-sync` inside the sandbox reinstalls the
container; it asks nothing and needs no terminal. The runners stop on a stale
install and name it.

**One teardown, for a sandbox in any state:**
`./stubapp slot destroy-sandbox <n> <slug> --yes --force`, where `<n>` is the
slot it was cut in, 0 for the main checkout. It removes the stack with its
volumes and image, the worktree, and its host mirror. That works when the directory is
half-made, deleted by hand, unknown to git or locked, and when only Docker
objects are left. It runs from anywhere in the app, inside the sandbox too,
and then names the directory to `cd` to. The branch is kept. Without `--force`
it refuses on uncommitted work; without `--yes` and with no terminal it
refuses. A ticket's sandbox goes as soon as its PR is open. `slot destroy <n>`
removes the sandboxes cut in the slot with it.

**`wt-list` and `wt-nuke` work on this checkout's sandboxes:** the directories
`wt-create` made under its `.worktrees/`, and the compose projects starting
`stubapp-wt-` that are its own. A project no checkout has a directory for belongs to one only:
the slot whose `.worktrees/<slug>` git's worktree list still names, else the
main checkout. An app's name has no hyphen, so another app's projects never
match. `wt-nuke` removes each with its uncommitted work and its host mirror,
and any host mirror under `.worktrees/.host/` whose sandbox is gone;
another checkout's sandboxes and the slots are never touched.

**`wt-merged <base> [<branch>]` finds the leftovers a merge leaves:** every
worktree of the repo whose branch `<base>` already contains, by a merge commit
or a squash (merging it would change nothing), one directory a line, from
anywhere in the repo. It never lists the main checkout, a slot, the worktree
holding `<base>`'s branch, a detached worktree or a pooled sandbox, whatever
it is on; a branch with no commits of its own (a fast-forward merge reads so
too) only when `<branch>` names it. `--remove` removes each with its branch,
asking nothing, uncommitted leftovers lost: a sandbox with its compose
project, as `slot destroy-sandbox` does, any other worktree with
`git worktree remove`.

## Verification

After every backend change: `./stubapp test-be`, then `./stubapp check`.
After every change to `bin/` or anything else the `unit` project covers:
`./stubapp test-unit`. It is the only runner that reaches `test/unit/` and
`bin/**/__tests__/`; `test-be` runs the `server` project and `test-fe` the
`nuxt` project, so neither touches them.

**One whole suite of the app at a time, and one `check` per slot.** A full
`./stubapp test-be` or `./stubapp test-fe` takes the app's machine lock, then
its slot's ([bin/lib/host-lock.ts](bin/lib/host-lock.ts)); `./stubapp check`
takes only the slot's. The slot is the checkout's: slot 0's in the main
checkout, slot n's inside `.worktrees/slot-<n>/`. Each queues behind the holder and prints who holds it.
The locks are named after the app, so two apps' suites run side by side. While
a ticket is in progress, run filtered specs: a spec path, `-t` or `--changed`
forwards to vitest and takes no lock
([bin/lib/vitest-args.ts](bin/lib/vitest-args.ts)). `STUBAPP_NO_HOST_LOCK=1`
skips both locks, for CI.

**`node bin/fleet-locks.mjs` prints the locks for jTicket's Fleet page**
([bin/fleet-locks.mjs](bin/fleet-locks.mjs)): the machine lock and slot locks
0 to 4, held or not, each with its holder and the runs waiting for it, read
from `ps` and the locks' `.owner` files. It never takes a lock. It is plain
node with no import from `bin/lib`, because jTicket runs it every few
seconds; a change to the lock files' names or the flock helper's command line in
[bin/lib/host-lock.ts](bin/lib/host-lock.ts) goes into it too, and
`bin/lib/__tests__/fleet-locks.test.ts` fails until it does.

**A run that takes no lock runs under a worker cap**
([bin/lib/vitest-workers.ts](bin/lib/vitest-workers.ts)): a filtered
`test-fe` on 2 workers, `test-unit` on 3. `VITEST_MAX_WORKERS=<n>` in the
shell sets another count.

**A container step that prints nothing for 10 minutes is stopped**
([bin/lib/hung-suite.ts](bin/lib/hung-suite.ts)): what it left in the
container is killed, the run says where it got to, and it exits 124.
`SUITE_IDLE_MIN=<minutes>` sets another limit. A hung suite proved nothing,
red or green.

**A full `./stubapp test-e2e` judges its own failures**
([bin/lib/e2e-rerun.ts](bin/lib/e2e-rerun.ts),
[bin/lib/judged-run.ts](bin/lib/judged-run.ts)). After a failed full run it
reruns only the failed spec files, once, one at a time. A file that fails
alone fails the run; a file that passes alone is a load flake, listed and
forgiven. A narrowed run runs once, as given. So do not rerun the failed files
by hand: read the verdicts.

Never file a ticket whose only job is to run a check: wait for the lock.

`./stubapp check` starts with its plain-node guards, on the host, before any
container work. Every guard registers itself:
[bin/lib/guard-registry.ts](bin/lib/guard-registry.ts) imports each
`bin/lib/*-guard.ts` and `*-register.ts` module, runs its `checkGuard` export in
file-name order, and names every guard that fails, not only the first. A guard
module that `check` does not run names why in `NOT_RUN_BY_CHECK`. **Each
guard's file header says what it refuses, why, and what its register keeps**:
read it before you add an entry or fix a site. A new guard is its own file
with its `checkGuard`, plus one line below, in file-name order. A new
line-scan guard starts at `defineLineGuard` in
[bin/lib/line-scan-guard.ts](bin/lib/line-scan-guard.ts), not from a copy of
one. `bin/lib/__tests__/check-guard-docs.test.ts` fails when this list and the
guard modules differ.

- [bin/lib/adr-register-guard.ts](bin/lib/adr-register-guard.ts) — no ADR number claimed twice; every `ADR-NNNN` and every link into `docs/adr/` has a file git tracks ([register](docs/adr/README.md)).
- [bin/lib/api-url-param-guard.ts](bin/lib/api-url-param-guard.ts) — every interpolation in a client `/api/` URL is one whole `apiParam(…)` call ([app/utils/api-param.ts](app/utils/api-param.ts)).
- [bin/lib/conflict-marker-guard.ts](bin/lib/conflict-marker-guard.ts) — no merge-conflict marker in a tracked file.
- [bin/lib/doc-corpus-guard.ts](bin/lib/doc-corpus-guard.ts) — every link in a tracked `.md` lands on a tracked file, and every doc is reachable; an unlinked doc needs an `ENTRY_POINT_DOCS` entry or deleting (ADR-0010).
- [bin/lib/error-status-branch-guard.ts](bin/lib/error-status-branch-guard.ts) — the client tells refusals apart by `ErrorCode`, never by a status compared to a literal.
- [bin/lib/global-fetch-guard.ts](bin/lib/global-fetch-guard.ts) — app code calls the API through `apiFetch`, never a bare `$fetch` or `useFetch` (ADR-0015).
- [bin/lib/line-scan-guard.ts](bin/lib/line-scan-guard.ts) — the skeleton the line-by-line guards are built on; it refuses nothing itself, so `check` does not run it.
- [bin/lib/migration-snapshot-guard.ts](bin/lib/migration-snapshot-guard.ts) — the migrations folder keeps one drizzle snapshot, the newest, tracked.
- [bin/lib/route-infra-guard.ts](bin/lib/route-infra-guard.ts) — a route takes the database (`db`) and the time (`clock`) from the handler context, never builds them (ADR-0005).
- [bin/lib/route-params-guard.ts](bin/lib/route-params-guard.ts) — a route's path segments come through `defineApiHandler`'s `params`, never `getRouterParam`.
- [bin/lib/service-clock-guard.ts](bin/lib/service-clock-guard.ts) — a service or server utility takes "now" from its caller (ADR-0011).
- [bin/lib/wire-date-guard.ts](bin/lib/wire-date-guard.ts) — no `Date` in a response type under `server/types/` (ADR-0012).
- [bin/lib/wire-type-boundary-guard.ts](bin/lib/wire-type-boundary-guard.ts) — no generic on a fetch call or data factory, and `server/types` imported only by a domain's `types.ts`.

**`./stubapp check` fails when its `eslint --fix` rewrites a file.** The lint
step keeps the fix, but it fingerprints every file `git status` lists before
and after the step and fails with the files whose content moved
([bin/lib/lint-rewrites.ts](bin/lib/lint-rewrites.ts)). Read each one's diff,
keep or revert the rewrite, and run `check` again. A rewrite of a config file
is a change to review, not a format fix.

**Run `./stubapp lint-fix` before the first `check`.** It runs `eslint --fix` on
the files the branch changed, or the paths given, prints what it rewrote, and
takes no lock ([bin/lib/lint-fix.ts](bin/lib/lint-fix.ts)).

`check` runs three typecheck passes: the Nuxt pass (`app/`, `server/`,
`layers/`, `test/nuxt/`), then [tsconfig.test.json](tsconfig.test.json) (the
rest of `test/`, and `bin/`), then [tsconfig.e2e.json](tsconfig.e2e.json)
(`test/playwright/`, with the `dom` lib). A new test folder outside them is
unchecked until it is added to one. The Nuxt pass is `nuxi typecheck` rebuilt
in [bin/lib/nuxt-typecheck.ts](bin/lib/nuxt-typecheck.ts), because nuxi exits 0
when vue-tsc dies of a heap OOM. There is no `pnpm typecheck` script:
`check` is the way to typecheck.

## Skills

Project skills live in `.claude/skills/`. Invoke the relevant one with the
`Skill` tool **before** writing code for that task. Each one's examples are the
note's files.

- [nuxt-api-endpoint](.claude/skills/nuxt-api-endpoint/SKILL.md) — a new or changed `/api` route: `defineApiHandler`, its schemas and types, the service, TDD.
- [nuxt-backend-unit-tests](.claude/skills/nuxt-backend-unit-tests/SKILL.md) — service and route specs on the real test database.
- [nuxt-db-requests](.claude/skills/nuxt-db-requests/SKILL.md) — `db: Db` injection and `useTransaction` for more than one statement.
- [nuxt-drizzle-model](.claude/skills/nuxt-drizzle-model/SKILL.md) — a new table or column, its row types, its migration and its factory.
- [nuxt-pagination](.claude/skills/nuxt-pagination/SKILL.md) — a paginated list, from `paginate()` to `usePaginatedQuery`.
- [nuxt-data-composables](.claude/skills/nuxt-data-composables/SKILL.md) — a domain's reads and writes on the factories, with their keys and mapper.
- [nuxt-frontend-composition](.claude/skills/nuxt-frontend-composition/SKILL.md) — what goes in a page, a flow composable and a component, and page specs.
- [playwright-e2e](.claude/skills/playwright-e2e/SKILL.md) — a browser spec over a whole flow.
- [get-real-diff](.claude/skills/get-real-diff/SKILL.md) — the branch's diff without tests, docs and generated files.
- [nuxt](.claude/skills/nuxt/SKILL.md), [vue](.claude/skills/vue/SKILL.md), [vitest](.claude/skills/vitest/SKILL.md) — framework references, for an API question the project skills do not answer.

[test/unit/skill-paths.test.ts](test/unit/skill-paths.test.ts) fails when a
skill, or this file, names a path that does not exist. A renamed file takes
its pointers with it.

## Non-Negotiable Patterns

**Backend**
- `defineApiHandler` for every app JSON route, never a bare `defineEventHandler`. A route takes `db` and `clock` from its context and its input from its schemas ([ADR-0005](docs/adr/0005-the-handler-context-supplies-the-database-and-the-time.md), [ADR-0013](docs/adr/0013-zod-schemas-are-the-input-rules.md)).
- TDD: write failing service tests first, then implement until green (`test/server/services/note.service.test.ts` before `server/services/note.service.ts`).
- Thin route, fat service: logic and Drizzle queries live in `server/services/`, reads in a `<domain>.reads.ts` beside the service (`server/services/note.reads.ts`; [ADR-0008](docs/adr/0008-reads-modules-sit-beside-services.md)).
- `db: Db` as the first argument of every service method that touches Postgres; the instant as data where it stamps a row or judges a rule ([ADR-0011](docs/adr/0011-the-server-owns-now.md)).
- Zod schemas in `server/schemas/<domain>/<action>.ts`; response types in `server/types/<domain>/<action>.ts`, with no `Date` (the note's: `server/schemas/notes/`, `server/types/notes/`) ([ADR-0012](docs/adr/0012-response-types-describe-json.md)).
- Error helpers from `server/utils/errors.ts` (`notFound`, `badRequest`, `validationFailed`), never a hand-rolled `createError`.

**Frontend**
- Pages are thin shells: metadata, data wiring and mutation handlers. View-model computeds, state machines and markup beyond one layout wrapper go to a composable or a component. `app/pages/notes/[id].vue` keeps its state in `app/composables/notes/useNoteEditor.ts`; both note pages still render their own markup, so copy their wiring, not their templates.
- Components are prop-driven: data, loading and error come in as typed props, events go out, and a component never calls `apiFetch` (`layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue`).
- Data composables per domain in `app/composables/<domain>/` (`app/composables/notes/`), named `use{Verb}{Domain}`, on the shared factories ([ADR-0001](docs/adr/0001-mutation-composables-share-one-factory.md), [ADR-0003](docs/adr/0003-read-composables-share-query-factories.md)); a write names the keys it dirties ([ADR-0002](docs/adr/0002-mutations-own-their-cache-invalidation.md)).
- App code calls the API through `apiFetch` ([ADR-0015](docs/adr/0015-app-code-calls-the-api-through-apifetch.md)), and branches on an error's code, never its status.
- UI components live in `layers/ui/app/components/App/`, and the UI layer imports nothing from `server/` or the app's composables ([ADR-0004](docs/adr/0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md)).

**Docs**
- A doc earns its place only by carrying what the code cannot: a decision, a recipe for unshipped work, or a fact about the outside world ([ADR-0010](docs/adr/0010-what-earns-a-doc-its-place.md)).

**Testing**
- Real Postgres, no database mocks. Factories for every model (`test/server/factories/note.factory.ts`). An empty database before each test.
- Test every branch: the happy path, every error path, every conditional arm, the edge cases.

## Canonical Reference Files

**The note (full create/read/update/delete, with a paginated list)**
- Table: `server/database/schema.ts`; migration: `server/database/migrations/`
- Service: `server/services/note.service.ts`; reads: `server/services/note.reads.ts`
- Routes: `server/routes/api/notes/`
- Schemas: `server/schemas/notes/`; response types: `server/types/notes/`
- Pagination: `server/utils/pagination.ts`, `server/schemas/pagination.ts`, `server/types/pagination.ts`
- Tests: `test/server/services/note.service.test.ts`, `test/server/routes/notes.test.ts`
- Factory: `test/server/factories/note.factory.ts`
- Composables: `app/composables/notes/`, on the factories `app/composables/useQuery.ts`, `app/composables/usePaginatedQuery.ts` and `app/composables/useMutation.ts`; the page's flow: `app/composables/notes/useNoteEditor.ts`
- Pages: `app/pages/index.vue`, `app/pages/notes/[id].vue` (their wiring: see Non-Negotiable Patterns); their specs: `test/nuxt/notes-page.test.ts`, `test/nuxt/note-page.test.ts`
- Component: `layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue`, its type in `layers/ui/app/utils/types.ts`
- E2E: `test/playwright/notes.spec.ts`, its fixtures in `test/playwright/fixtures.ts`

**Architecture decisions**
- The register, one row per decision, and its rules: [docs/adr/README.md](docs/adr/README.md)
- The setup's words, one line each: [GLOSSARY.md](GLOSSARY.md); the app's own domain language: [CONTEXT.md](CONTEXT.md)
