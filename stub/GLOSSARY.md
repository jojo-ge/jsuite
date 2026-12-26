# Glossary

The words of the setup the app was made with: its environments, its checks
and its records. The app's own domain language goes in
[CONTEXT.md](CONTEXT.md). The decisions these words carry are in the
[ADR register](docs/adr/README.md).

## Environments

**Environment**:
One running copy of the app's stack, numbered from 0, on its own ten ports of
the app's **port block**.
_Avoid_: instance, deployment

**Port block**:
The app's 100 host ports, from the base in `app.json`; **environment** n takes
the ten from base + 10n.
_Avoid_: port range

**Main stack**:
**Environment** 0: the main checkout's app, databases and Caddy.
_Avoid_: dev stack, local

**Slot**:
**Environment** 1 to 4: a second full checkout with its own stack, beside the
**main stack**.
_Avoid_: worktree (a slot is one, but not every worktree is a slot)

**Sandbox**:
A checkout cut for one task, with its own test database and no host ports,
that borrows the stack of the checkout it was cut in.
_Avoid_: slot

**Host mirror**:
A copy of a **sandbox**'s working tree beside it, with a host install of the
branch's own lockfile, where its E2E runs when the home's install is not the
branch's. It goes with the sandbox.
_Avoid_: shadow checkout

## Checks

**Suite**:
One of the app's test runs: unit, backend, frontend or E2E.

**Full run**:
A **suite** run whole, with no spec, name or change filter; it takes the
**machine lock**.
_Avoid_: whole run

**Filtered run**:
A **suite** narrowed to a spec, a test name or the changed files; it takes no
lock.
_Avoid_: partial run

**Machine lock**:
The one lock every **full run** of the app takes, so one runs at a time on the
machine.

**Slot lock**:
The lock each **environment** holds for `check` and its **full runs**, so one
runs at a time in it.

**Judged rerun**:
After a failed **full run**, the failed spec files run again, once each and
alone, to tell a real failure from a **load flake**.

**Load flake**:
A spec file that failed in a **full run** and passed alone in its **judged
rerun**; listed and forgiven.

**Hung suite**:
A **suite** stopped because it printed nothing for the idle limit; it proved
nothing, red or green.

**Sweep**:
One verdict over several **suites** and `check`, run in order; the gate before
a merge.

**Guard**:
A plain-node check `check` runs over what git tracks, each refusing one
broken rule.
_Avoid_: lint rule (ESLint's are separate)

**Register**:
The list a **guard** keeps of the sites its rule allows on purpose, each with
its reason.
_Avoid_: allowlist, exemptions

## Records

**ADR**:
One numbered record of a decision about the app's code, in `docs/adr/`.
_Avoid_: design doc, RFC

**Entry point**:
A doc read by its name rather than found by a link, so nothing has to link it.
