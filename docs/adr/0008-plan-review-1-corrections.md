# 0008. Corrections after the first plan review: close-outs, merge order and old code

- Status: Accepted
- Date: 2026-12-29
- Decision doc: [DOC-419 — Plan review 1: five corrections](https://jticket.local/e/plan-review-1-five-corrections)
- Plan: PROJ-192 (Run time and gate health in jTicket)
- Adds to: [0006](0006-retro-findings-reach-the-codebase-that-owns-the-fix.md) and [0007](0007-the-waits-for-a-human.md), changing no decision of either

## Context

The first review of the plan filed five findings, TICK-2070 to TICK-2074. The operator asked a session to fix them. The session chose each fix itself, without a question to the operator, who could overrule any of them before approving the plan.

Three facts of the engine shape the fixes: it waits for a HITL ticket before the push until the new rules are live; it never dispatches a ticket twice, nor reads the blockers of one it has dispatched; and a ticket reads done when its pull request opens, before its code is on the integration branch.

## Decision

1. **The operator's two steps leave the builds.** TICK-2061 and TICK-2069 go to jSuite's Post-deploy project, PROJ-212. Both need their build on `master`, so inside the build the run would wait for a ticket that waits for the run.
2. **A session that needs an answer closes out.** It files a HITL ticket with the question, files what is left as a new AFK ticket blocked by it, adds that ticket as a blocker to each open ticket its own ticket blocks, and marks its own ticket done. The run does all other work, waits for the answer, and runs the new ticket before the final review. A carryover ticket also keeps the open blockers of the ticket the engine closed.
3. **A blocker's pull request lands first.** When a step takes a ticket in, the engine merges that ticket's pull request before it starts the ticket it blocks, one after another in a chain. The merge runs at the `light` level, and the next full sweep names its pull requests. A blocker with no pull request frees the ticket at once. A stopped run with such a step can be continued.
4. **A retro names a session only when it ran with the fix.** For a session on old code, the report matches the fixed finding and names no session: the finding stays fixed and the sighting is counted. jTicket's only check stays the session's start time against the ticket's finish time.
5. **The cut between PROJ-213 and PROJ-214 has no reason set.** The edge reads "not said" and its text says the builds are independent. Their order is for one main line, the load on this Mac, and shared edits to the prompts and `CLAUDE.md`.

## Options rejected

- A HITL ticket in a build when it can be done only after that build is merged.
- A session that leaves its own ticket open and blocked: that needs a second dispatch, a new watchdog state and a new wait in the engine.
- A blocked ticket that starts without the code it waited for.
- A second check in jTicket that compares commits: jTicket does not record which commit of the codebase a session ran on.
- A cut reason that is not true, set only to fill the field. `depends` and `improvement` do not hold, and `verify` or `risk` would stop the graph's run.

## Consequences

- Neither build holds a HITL ticket; the operator's two steps wait in Post-deploy.
- The close-out is today's rule with one blocker added. Its text is in TICK-2057, and the engine's part is in TICK-2053 for the jButton's loop and TICK-2079 for a run plan (see [0009](0009-plan-review-2-corrections.md)).
- Whether a sighting is on old code rests on the retro's judgement, backed only by the time check.
