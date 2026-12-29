# 0009. Corrections after the second plan review: passing a waiting step, and owners that hold

- Status: Accepted
- Date: 2026-12-29
- Decision doc: [DOC-420 — Plan review 2: corrections](https://jticket.local/e/plan-review-2-corrections)
- Plan: PROJ-192 (Run time and gate health in jTicket)
- Adds to: [0006](0006-retro-findings-reach-the-codebase-that-owns-the-fix.md), [0007](0007-the-waits-for-a-human.md) and [0008](0008-plan-review-1-corrections.md)

## Context

The second review of the plan filed four findings, TICK-2075 to TICK-2078, and put ten points on record with no ticket. The operator asked a session to make the changes. The first decision below follows from the operator's own rule in ADR 0007 that unblocked work runs first and the run waits last; the engine cannot pass a step today. The session chose the rest, and the operator could overrule any of it before approving the plan.

## Decision

1. **A run plan goes past a step that waits for the operator.** A step whose open tickets all wait behind an open HITL ticket sets them aside and the plan goes on. After the last step the run waits for the HITL ticket, then runs each AFK ticket it held, including one the plan left out. The final review and the push come after that. TICK-2079 builds it.
2. **The questions before a graph run cover only the builds it will still start.** The session does not ask about a build that shipped, is marked done or has its own run on, nor about a review's advisory notes. When a build already has a run plan, jTicket adds the answered ticket to the end of that plan.
3. **A slot connection can say that it failed.** The session a run's slot wait starts asks nothing and reports why it could not connect the branch, and the run's pause gives that reason. A session that stopped with no report no longer reads as connecting. Every other connection still asks in its pane. TICK-2080 builds it, before TICK-2057.
4. **The owner the operator sets holds.** A finding a report names by its key is found whoever owns it and keeps its owner. A finding remembers the owners it had, so a report giving an old one still finds it. When a retro runs again, its sighting comes off findings of every owner. A change of owner is refused when the new owner has an unfixed finding with the same fingerprint.
5. **Points on record, corrected too:**
   - links stored today on the finding come along, so the ten findings that read fixed still do (TICK-2064);
   - the one-time step adds links and does not replace them, because four tickets in its table also hold RF-2, RF-9, RF-13 and RF-41 (TICK-2067);
   - the retro's hand-off does not drop a fixed finding that came back (TICK-2066), and checks a finding against its owner's code (TICK-2062);
   - advisory notes are not listed as "still to walk" (TICK-2059).

## Options rejected

- A run that stands at a blocked step while a later step could run.
- A new plan in place of one the operator made by hand; skipping a question because its build already has a plan.
- A new notice for a failed slot connection: the operator wants notices as they are.
- A report that changes the owner back; jTicket joining two findings into one. The operator dismisses one of them.

## Consequences

- Passing over a step costs more engine work in PROJ-213, about 500 lines.
- The operator sees a failed slot connection on the page, and no longer gets the notice that a session asks a question.
- Known and left as they are:
  - whether a reviewer answers a question for the operator itself is undecided (TICK-1860 beside TICK-2057, both changing `jimplement`);
  - a finished build's slot can be given away (TICK-1853) before the operator walks its hands-on ticket;
  - deleting a project makes its tickets' fixed findings read open again;
  - a graph stops after the build that holds the HITL ticket, even when only a later build needs the answer;
  - no text says what the new HITL rule does with a paused AFK ticket.
