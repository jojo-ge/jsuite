# 0005. The stub's fixes are a build of their own, cut from master

- Status: Accepted
- Date: 2026-12-29
- Decision doc: [DOC-413 — Where the stub fixes are built: decisions](https://jticket.local/e/where-the-stub-fixes-are-built-decisions)
- Plan: PROJ-192 (Run time and gate health in jTicket)

## Context

The stub's own suite has three problems: the hung-suite spec races the first exec of its stand-in script, the slot-command spec looks for free ports without claiming them, and the stub's unit project sets no `testTimeout`. The question of where to fix them was asked on 2026-12-26, when `stub/` was only on the jStub branches. All six jStub builds merged into `master` later that day. At commit `5f9dbd2d` the code behind all three problems is on `master`; it was read there, and the specs were not run again.

## Decision

- **Own build:** the three fixes stay in PROJ-195 (The stub's own suite is stable). Its integration branch is cut from `master` and stacked on no other build. Its tickets, TICK-1864, TICK-1865 and TICK-1866, stay as they are.
- **Start:** it can start as soon as this was decided. It does not wait for the plan's other two Figure-out tickets, because neither is about the stub.
- **Risk:** the operator classes nothing in it as high risk, the spec cleanup that kills processes included. That cleanup targets only processes the specs started: the pids in each scratch repo's `dev.pid` files, and child processes a spec recorded.
- **One capability:** the stub's own suite gives a stable result in a short time. All three tickets serve it.

## Options rejected

- Stacking on a jStub branch: those branches are merged.
- Adding the fixes to the last jStub build: its pull request is merged, and that would reopen finished work.
- Holding this build until every question of the plan is answered. The exception is for this build only; the rule stays for the graph's other builds.
- A stop for risk before or after the build: the stub is not deployed, so production has nothing to verify.

## Consequences

- Nobody has to sync this build with jStub.
- This build adds `./jsuite stub unit`, and PROJ-193 (jsuite has a gate of its own) adds `./jsuite verify`. Both change the `./jsuite` launcher, so if they run at the same time the second to merge can get a small conflict there.
