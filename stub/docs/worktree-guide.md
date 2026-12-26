# Stubapp — worktree guide for agents

Every session that makes a worktree in this app reads this guide: a ticket's
session, an orchestrator, a merge sweep, the session that connects a project's
integration branch. The app has its own worktree tooling. Use it; never
hand-roll `git worktree add` for a tree you mean to run anything in.

`./stubapp <command> [args]` runs `bin/<command>.ts` and targets the stack of
the directory you are in. `MAIN` below is the main checkout; from any worktree,
`MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`.

## The three forms, cheapest first

| Form | Make it with | What you get | Use it for |
|---|---|---|---|
| **A sandbox per ticket** (the default) | `./stubapp wt-create <branch>` | a git worktree, a sleeping `app` container and its own test database; no host port, no app server | one ticket's tests, lint and typecheck |
| **A pooled sandbox**, for an orchestrator | `./stubapp wt-create pool-<name> --detach` | the same, detached, switched from ticket branch to ticket branch | an orchestrator's tickets, one after another |
| **A slot** (the full form) | `./stubapp slot create <n> <branch>` | a second full checkout: its dev and test databases, `nuxt dev` on the host at `https://wt<n>.stubapp.local` | only when the project's variable gives the project one (Project variables, below) |

Take the cheapest form that fits. Most tickets only run their specs and
`check`, which is what a sandbox is for.

**Three rules**

1. Never `pnpm install` on the host inside a sandbox. Its `node_modules` is the `app` container's.
2. Never switch, reset or clean the main checkout. It is the operator's.
3. Make a sandbox from the checkout it belongs to (the main checkout, or the project's slot), never from inside another sandbox; `wt-create` refuses there.

## A sandbox per ticket

From the main checkout, or from inside the project's slot (Project variables
says which):

```bash
./stubapp wt-create <ticket-branch>                          # the branch exists: checked out as it is
./stubapp wt-create <ticket-branch> --from <integrationBranch>  # a new branch from <integrationBranch>
cd .worktrees/<slug>
```

- jTicket cuts a ticket's branch before its session starts, so the first form is the usual one. A new branch with no `--from` starts at the slot's HEAD in a slot and at the default branch in the main checkout.
- The path is `.worktrees/<slug>/` of the checkout you ran it in. `<slug>` is the branch made safe for a directory and cut at 40 characters: `feature/Cart-Fix` is `feature-cart-fix`. Its compose project is `stubapp-wt-<slug>`. `wt-create` ends by printing the sandbox's teardown command, slug and all: keep that line.
- `.env`, the stack and Nuxt's types are all made by `wt-create`. Nothing is copied by hand.
- git refuses a branch another worktree holds. Work in that worktree instead.
- After the lockfile moves (a rebase, a merge): `./stubapp wt-sync` inside the sandbox reinstalls the `app` container (`bin/wt-sync.ts`). It asks nothing and needs no terminal. The runners stop on a stale install and say so.
- `./stubapp wt-list` lists this checkout's sandboxes.

## A pooled sandbox, for an orchestrator

```bash
./stubapp wt-create pool-<name> --detach --from <integrationBranch>  # once, from the main checkout or the slot
cd .worktrees/pool-<name>
./stubapp wt-switch <ticket-branch>               # each ticket: an existing branch
./stubapp wt-switch <ticket-branch> --from <ref>  # or a new one
./stubapp wt-switch --detach <integrationBranch>  # between tickets: frees the branch for the merge sweep
```

- `wt-switch` refuses on uncommitted work: commit the ticket first. When the lockfile moved with the branch, the container's install follows it.
- Give a pool a name no other session will pick (the orchestrator's id). Two sessions in one pool destroy each other's work.

## Run the checks

Inside a sandbox, every runner execs into its own `app` container, on its own
test database:

```bash
./stubapp test-unit <spec>   # unit specs: test/unit/, bin/**/__tests__/
./stubapp test-be <spec>     # backend specs, on the sandbox's test database
./stubapp test-fe <path>     # frontend specs, in a Nuxt environment
./stubapp lint-fix           # eslint --fix on the changed files
./stubapp check              # guards, lint, three typecheck passes
./stubapp test-e2e <spec>    # E2E specs: Chromium and nuxt dev on the host, on the sandbox's test database
```

E2E runs in a sandbox like the other suites, so `verification-sweep --all`
from inside one runs every suite. Playwright and the `nuxt dev` it boots are
host processes: they run on the host install of the checkout that cut the
sandbox, and reach the sandbox's own test database through a relay container,
`e2e-db-relay`, published on a free loopback port for the run alone
(`bin/lib/e2e-sandbox.ts`). When the branch has moved `pnpm-lock.yaml`, or
that install is stale, it is not the branch's: E2E then runs from the
sandbox's host mirror, `.worktrees/.host/<slug>/` beside the sandbox, a copy of
its working tree refreshed on every run, with a host install of the branch's
own lockfile (the first run installs it; later ones reuse it while the
lockfile holds). Its `test-results/` are in the mirror. The sandbox's teardown
removes the mirror with it.

### The check levels

| Level | Who runs it | Command | Locks |
|---|---|---|---|
| A ticket's own checks | the ticket's session, before its PR | filtered specs (`./stubapp test-unit <spec>`, `./stubapp test-be <spec>`, `./stubapp test-fe <path>`), then `./stubapp check` | filtered specs take none; `check` takes the slot's |
| Light | a merge sweep whose merge is light | `./stubapp verification-sweep --light --since <ref>` | the slot's only |
| Full gate | the merge sweep on the integration tip | `./stubapp verification-sweep --all` | the machine's, then the slot's |
| Failed suites only | the merge of a red tip's fixes | `./stubapp verification-sweep --only <failed>,check` | as the suites it names |

- `<ref>` is the integration tip before the merges. A light sweep runs `check`, then in `unit`, `be` and `fe` only the specs related to the files changed since `<ref>`, and in `e2e` only the spec files that were themselves changed. It never runs a whole suite.
- `<failed>` is the suites that failed, comma-separated: `unit`, `check`, `be`, `fe`, `e2e`. A red sweep's last line is the command that reruns exactly those (after a light sweep, with its `--light --since <ref>`); its `--only` names are the merge report's `failed` list. The merge of the fixes runs those suites plus `check`: `--only <failed>,check`.
- A sandbox takes the locks of the checkout that cut it. A queued run prints who holds the lock and waits. That wait is normal: never file a ticket whose only job is to run a check.
- Run the sweeps from the checkout that holds the integration branch.

## The full form: a slot

Use a slot only when the project's variable names one, or when the operator
asks. Slots 1 to 4 exist; each holds one branch.

```bash
./stubapp slot list                                 # every environment: branch, stack, dev server, its sandboxes
./stubapp slot create <n> <branch> --no-seed        # make slot n on the branch
cd "$(./stubapp slot path <n>)"                     # go there
./stubapp slot switch <n> <branch>                  # another branch: sync when the lockfile moved, then migrate
./stubapp slot sync <n>                             # after a lockfile move
./stubapp slot migrate <n>                          # after a migration landed
./stubapp slot dev-stop <n>                         # stop the host dev server when nobody needs the app
```

A slot's runners work as a sandbox's do, through its `app` container, and its
E2E uses its own test database. Slot n's ports start at app.json's base +
10n; from a shell, reach its app on `localhost:<base + 10n>`.

## Project variables

One variable, `slot_environment`, names the checkout that is the project's
home. Read it with
`curl -s http://localhost:43000/api/projects/<key> | jq -r '.vars.slot_environment // "0"'`.
Any other value, or any other variable: stop and tell the operator.

| Value | The integration branch is checked out in | Ticket sandboxes are cut in | Its runs take |
|---|---|---|---|
| unset, or `0` | the main checkout, or a sandbox cut in it | the main checkout's `.worktrees/` | slot 0's lock, shared with every project that sets none |
| `1`, `2`, `3` or `4` | slot n, `.worktrees/slot-<n>/` | the slot's own `.worktrees/` | slot n's lock, the project's own |

### Unset, or `0`

- **Connect the integration branch.** `git worktree list` first. The main checkout holds it: that is its checkout; make no worktree and record no link. A sandbox holds it: adopt it. Otherwise, from the main checkout: `./stubapp wt-create <integrationBranch>`, and link `MAIN/.worktrees/<slug>`.
- **A ticket's sandbox:** from the main checkout, `./stubapp wt-create <ticket-branch> --from <integrationBranch>`.
- **Teardown:** `<n>` is 0.

### `1` to `4`

- **Connect the integration branch.** `./stubapp slot list`, then:
  - slot n holds it: adopt it;
  - slot n is free: `./stubapp slot create <n> <integrationBranch> --no-seed`;
  - slot n holds a done project's branch, is clean and has no sandbox: `./stubapp slot switch <n> <integrationBranch>`, and say so in the link's notes;
  - anything else: ask the operator. Never switch or destroy a slot that is not free.

  Link `MAIN/.worktrees/slot-<n>`. `slot create` leaves `nuxt dev` running: `./stubapp slot dev-stop <n>` unless the operator wants the app. Leave the containers up; the tests need them.
- **A ticket's sandbox:** inside the slot, so it starts at the integration tip and takes the slot's lock: `cd "$(./stubapp slot path <n>)"`, then `./stubapp wt-create <ticket-branch>`.
- **Teardown:** `<n>` is the slot. The slot stays until the operator ends the project.

## Teardown

Commit first: the branch carries the work. **A ticket's sandbox goes as soon as
its PR is open.**

The one command, for a sandbox in any state (running, stopped, half-made,
dirty, deleted by hand, unknown to git), from anywhere in the app, inside the
sandbox too:

```bash
./stubapp slot destroy-sandbox <n> <slug> --yes --force  # <n>: the slot it was cut in, 0 for the main checkout
```

It removes the stack with its volumes and image, the worktree, and the host
mirror an E2E run left in `.worktrees/.host/<slug>/`; run from
inside the sandbox, it names the directory to `cd` to. The branch is kept. Uncommitted leftovers in a
sandbox whose PR is open are disposable, which is what `--force` is for.

### Worktrees whose branch has merged

```bash
./stubapp wt-merged <integrationBranch>                           # list them
./stubapp wt-merged <integrationBranch> <headBranch> --remove     # right after merging <headBranch>: that one only
./stubapp wt-merged <integrationBranch> --remove                  # every leftover
```

`wt-merged` lists every worktree of the repo whose branch the base already
contains, by a merge commit or a squash. It never lists the main checkout, a
slot, the worktree holding the base's branch, a detached worktree or a pooled
sandbox. `--remove` removes each with its branch, asking nothing: a sandbox as
`slot destroy-sandbox` does, any other worktree with `git worktree remove`.

## Other things under `.worktrees/`

- `jreview-<key>/`: a review checkout jTicket adds, detached and with no stack. Read code in it. To run anything on that commit, cut a pooled sandbox on it: `./stubapp wt-create review-<key> --detach --from <sha>`.
- Any directory `wt-create` did not make, `jreview-<key>/` included, is no sandbox: a sandbox's `.env` starts with the line `wt-create` writes, and nothing else writes it. `wt-list` names such a directory in a line, `wt-nuke` leaves it, and `slot destroy <n>` refuses while slot n holds one. So make a ticket's checkout with `wt-create`, never with `git worktree add`.
- `.slots/`: the slots' dev-server pid files and logs.
- `.host/<slug>/`: a sandbox's host mirror, where `test-e2e` ran when the home's install was not the branch's. It goes with the sandbox (`slot destroy-sandbox`, `wt-nuke`, `wt-merged --remove`); never install or edit in it.

## Sources

The files this guide rests on. A change to one of them is a reason to read the
guide again. `./stubapp jticket-setup` saves them with every module the
`bin/lib/` ones import, so list a module the guide describes, not what it
imports.

- `stubapp`
- `app.json`
- `docker-compose.wt.yml`
- `docker-compose.slot.yml`
- `bin/wt-create.ts`
- `bin/wt-switch.ts`
- `bin/wt-sync.ts`
- `bin/wt-list.ts`
- `bin/wt-merged.ts`
- `bin/slot.ts`
- `bin/check.ts`
- `bin/lint-fix.ts`
- `bin/test-unit.ts`
- `bin/test-be.ts`
- `bin/test-fe.ts`
- `bin/test-e2e.ts`
- `bin/verification-sweep.ts`
- `bin/lib/sandbox.ts`
- `bin/lib/sandbox-mark.ts`
- `bin/lib/stack-commands.ts`
- `bin/lib/wt.ts`
- `bin/lib/slot.ts`
- `bin/lib/slot-ops.ts`
- `bin/lib/docker.ts`
- `bin/lib/e2e-sandbox.ts`
- `bin/lib/host-mirror.ts`
- `bin/lib/host-lock.ts`
- `bin/lib/verification-sweep.ts`
