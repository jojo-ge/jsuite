# 0004. The jStub wizard and how jStub joins jSuite

- Status: Accepted
- Date: 2026-12-21
- Decision doc: [DOC-305 — The wizard and how jStub joins jSuite — decisions](https://jticket.local/e/the-wizard-and-how-jstub-joins-jsuite-decisions)
- Plan: PROJ-151 (jStub)

## Context

jStub's starting decisions say a person runs `jsuite stub new <name>` and gets a working app, and that jStub is tested by generating a throwaway app and running its sweep — but not how either is built into jSuite. trythings' old `create-app.sh` renamed with a hand-kept list of `sed` lines; `tnt` appears 264 times across 70 files of its `bin/`; jSuite has no worktree guide and its gate is written down nowhere; jTicket already keeps one heavy suite (`test:e2e`) out of `pnpm test`; and brain-app, the first user, is an empty `.git` on `main` that jTicket already has four projects on.

## Decision

- **Two commands:** `jsuite stub new <name>` (the wizard) and `jsuite stub test`. `stub/` holds only what is copied into an app. The wizard is plain node beside `bin/jt` with no import from jTicket; `./jsuite` hands `stub …` to it. The test is a vitest suite inside `apps/jticket` under its own config, and drives the wizard through its flags.
- **Placeholder `stubapp`**, renamed by one blanket replace of three forms (`stubapp`, `STUBAPP`, `Stubapp`) in file contents and names, over the files git knows under `stub/`. The test fails if any form is left.
- **Target folder:** one that does not exist, an empty one, or one holding only a `.git` with no commits (kept, with its branch). New repos start on `main`. The name and the folder are asked separately.
- **Wizard steps:** ask (each with a flag), check everything before the first write, copy and rename, `.env`, install/start/migrate/seed, smoke test (red stops before the commit), first commit naming the jSuite commit it came from, `./<app> jticket-setup`.
- **Never deletes:** finished steps are noted in a gitignored file; a rerun continues from the first unfinished step; a folder with content and no note file is refused.
- **jTicket down:** the wizard says what it cannot check (stopped apps' blocks, duplicate names) and asks to go on, default no. A flag skips the jTicket step; the test passes it and never writes to the live jTicket.
- **Nuxt UI:** one yes/no question, default no (`--nuxt-ui`). The option's files, including a second committed lockfile, live with the wizard, not in `stub/`. In the test the default shape gets the full sweep, the Nuxt UI shape `check`, `fe` and `e2e`.
- **Throwaway apps** live in `~/code/jstub-test/<app>/`, are removed at the end pass or fail (`--keep` leaves one), one test at a time under a lock, leftovers of a crashed run removed at the next start. The test deletes nothing outside that folder and the Docker projects named after its apps.
- **Check levels for the stub test:** ticket `jsuite stub test --only <suites>`, light `--only check,unit`, full gate `jsuite stub test`.
- **When it runs:** outside `pnpm test`; jSuite's gate runs it only when a change touches `stub/`, the wizard or the test, or `fleet.ts`, `fleetLocks.ts`, `fleetSlots.ts` under `apps/jticket/app/utils/`. The rule is written in jSuite's `CLAUDE.md`.
- **Keeping the guide true:** a unit spec in the app fails when the guide names a missing command or `bin/` file; the stub test passes the guide through jTicket's slot-variable reader (must answer `slot_environment`) and checks every listed source file exists.
- **Routing:** one row in jSuite's `CLAUDE.md` and the jsuite skill sends "make a new app" to `jsuite stub new`. An agent may run the wizard after confirming the name, folder and Nuxt UI answer; it never picks a name. Making an app is not a jTicket project.
- **Build split:** the first build carries copy, rename, `.env` and `jsuite stub test` with the gate's path rule; each later build adds its own checks to the test; the last carries the questions, target rules, rerun, smoke test, commit, `jticket-setup` call, Nuxt UI option and routing rows.

## Options rejected

- `list`, `clean` or `doctor` commands; wizard code inside `stub/`; a test that reaches into the wizard's code.
- `stub` or `jstub` as the placeholder; a per-file rename list.
- Copying into a folder with content; replacing an existing `.git`; taking the app's name from its folder.
- Removing the target after a failure; a separate `--resume`; a first commit of an app whose gate is red.
- Refusing to make an app while jTicket is down; going on without saying what was not checked.
- `pnpm add` at creation time; a production build in the sweep; the full sweep on both shapes.
- A throwaway app inside the jSuite checkout; cleanup by a name pattern that could match a real app.
- The stub test inside `pnpm test`, or on every jSuite merge.
- A fourteenth guard in `check`; trusting the hand walkthrough alone.
- A field in the app's JSON file linking it back to jStub; a skill of the wizard's own; an agent making an app nobody named.

## Consequences

- Files added later under `stub/` are renamed without anyone listing them.
- A slow failed step (an install, say) is not repeated from scratch, and the wizard cannot remove a folder someone cares about.
- A dependency change to the stub means refreshing two lockfiles; the option shape's frozen install fails the test when they drift.
- The light level is not stack-free: `check` and `test-unit` run inside the app's container, so it needs the app installed and its `app` container up.
- Most jSuite builds never pay for the stub test's Docker stack and browser.
- "Check jStub" is a seventh capability, carried by the first build. Nothing here is high risk; nothing deploys.
