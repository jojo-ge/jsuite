# 0003. What jTicket needs from a generated app

- Status: Accepted
- Date: 2026-12-21
- Decision doc: [DOC-304 — What jTicket needs from a generated app — decisions](https://jticket.local/e/what-jticket-needs-from-a-generated-app-decisions)
- Plan: PROJ-151 (jStub)

## Context

jStub exists so that jTicket can run a generated app hands-off and efficiently. jTicket asks a codebase for three things: checks at three levels, a Fleet record and a worktree guide. trythings answers each partly by hand and partly through files kept outside its repo: it has no single light-check command, a red sweep names its failed suites only in prose, its Fleet adapter and locks reader are gitignored, jTicket's built-in verification rules match only `tnt …` and `bin/…` forms, and `wt-create` assumes an `origin` remote. With no slot dashboard (ADR 0002), Fleet is the only place an app's environment buttons can be.

## Decision

- **Check levels:** a ticket runs its filtered specs (`bin/test-unit.ts`, `bin/test-be.ts`, `bin/test-fe.ts`) then `bin/check.ts`; a light merge runs a new `./<app> verification-sweep --light --since <ref>`; the full gate is `./<app> verification-sweep --all`; a red tip's fixes run `--only <failed>,check`. `--light` runs `check` and only the unit, backend and frontend tests related to files changed since `<ref>`, takes only the slot lock, and runs an E2E spec only when that spec file itself changed.
- **Red sweeps:** the sweep's last line prints the exact rerun command (e.g. `./brain verification-sweep --only be,fe,check`); its suite names fill the merge report's `failed` list. Suites are `unit`, `check`, `be`, `fe`, `e2e`; trythings' `backup` is not copied.
- **Fleet adapter is committed:** `bin/fleet.ts` answers `state` and `run`, `bin/fleet-locks.mjs` answers `locks`. `state` uses the reader `slot list` uses; `run` builds one `./<app> slot …` command. The record calls `tsx` directly for speed. Actions: on main, start/stop stack, migrate, seed; on a slot, stack and dev-server control, sync deps, migrate, seed, switch branch, destroy; on a free slot, create; on a sandbox, destroy. Only currently valid actions are listed; destroys are marked dangerous and refuse a dirty tree without force.
- **Test locks:** `bin/fleet-locks.mjs` is plain node with no `bin/lib` imports, reads only the app's own lock files, always lists the machine lock and slot locks 0–4, never takes a lock, and reports order `any`.
- **Worktree guide** is a committed file in the app, and `./<app> jticket-setup` does the whole jTicket step: register the codebase, save the guide (verified) and the Fleet record, register four verification rules built from the app's name, set the ceiling to full, get-or-create the TODO project. It is safe to rerun and never touches the decision register.
- **What agents use:** a sandbox per ticket (`bin/wt-create.ts <branch> --from <integrationBranch>`), a pooled sandbox for an orchestrator, and one teardown command (`./<app> slot destroy-sandbox <n> <slug> --yes --force`). The project variable is **`slot_environment`** — unset or `0` = main, `1`–`4` = a slot — named in backticks under a "Project variables" heading, which is part of the contract.
- **Three tooling fixes** in the copy, not workarounds in the guide: `test-be` reads `DATABASE_URL_TEST` from `.env`; `./<app> wt-merged <base> [<branch>] [--remove]` replaces pasted shell; `wt-create` with no `origin` starts from the local default branch.
- **jTicket's one change:** `--light` joins the flags read as a filtered run, with a test.
- **No `code-review` skill** of the app's own.
- **Proof:** jStub's gate runs the throwaway app's `fleet state` and `fleet-locks` through jTicket's `cleanFleetState` and `cleanFleetLocks`; one real jTicket run on a throwaway app is walked through by hand.

## Options rejected

- A light check given as a recipe of several commands, or one that runs a whole suite.
- A JSON result file for red sweeps; a second vocabulary for suite names.
- Adapter files outside the repo; an adapter that reads environments its own way; a second place that drives slots.
- A locks reader in TypeScript behind a loader; one that scans other apps' lock files.
- A guide living only in jTicket's store; jTicket calls written into the wizard.
- A second slot variable, or a different name per app.
- Changing jTicket's built-in rules for each new app; renaming the mode to `--changed <ref>`.
- A review checklist kept in step with guards and ADRs.
- A jTicket run inside the gate; proof by generate-and-sweep alone.

## Consequences

- A change to jTicket's Fleet contract fails jSuite's gate instead of silently breaking generated apps.
- A light check never queues behind another checkout's full suite.
- The push and roll-up PR at a run's end are not proven: the throwaway app has no remote. The first app with a remote is the first proof.
- `--light` and the rerun line belong to the "run the gate" build; the three tooling fixes to the "slots and sandboxes" build.
- This is two capabilities: drive a generated app's environments from Fleet, and run a build on it hands-off. Nothing here is high risk.
