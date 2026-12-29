# 0007. Questions come before the start; a started run goes to its end

- Status: Accepted
- Date: 2026-12-29
- Decision doc: [DOC-415 — The waits for a human: decisions](https://jticket.local/e/the-waits-for-a-human-decisions)
- Plan: PROJ-192 (Run time and gate health in jTicket)
- Made precise by: [0008](0008-plan-review-1-corrections.md) (Decisions 1 to 3) and [0009](0009-plan-review-2-corrections.md) (Decisions 1 to 3)

## Context

Runs stood still for the operator for 177.7 hours in 30 days (DOC-393). The largest part was open HITL tickets: 90.4 hours in six waits. In all six the HITL ticket was already last in its plan, and only the final review, the push or the next build waited behind it. Gates held runs for another 22.1 hours, nearly all of it one forgotten gate. About 40 of the 53.5 hours of Retry pauses, and most slot questions, already have tickets in PROJ-183, which this decision does not change.

## Decision

The rule: **questions come before the start. Once a run has started, it goes to its end without the operator.**

- **Hands-on HITL tickets:** a run plan, built by hand or for a graph run, leaves them out by default. The build gets its final review, push and pull request, and the ticket stays open. The one exception: when an AFK ticket is blocked by the HITL ticket, all unblocked work runs first, the run waits for the HITL ticket last, and the blocked tickets follow. The jButton's plain loop uses the same single rule, not a second copy; its button and confirm window stay as they are.
- **Graphs:** a graph goes on when the build before has shipped with a HITL ticket open. It still stops when a ticket in a later build is blocked by that HITL ticket, when an AFK ticket is open in the build before, at a `verify` or `risk` cut, and when the build before was not pushed.
- **Ask first:** **Run graph** first starts one session that reads the open HITL tickets of the graph's builds and asks what words can settle. Each answer goes on its ticket, which becomes AFK. A skipped question leaves its ticket HITL. A run plan built by hand still asks as it does today, and the jButton asks nothing new.
- **Decide and record:** a session that a run starts (ticket sessions, merge sweeps, slot connections) takes the option it would have recommended, at once, and writes the choice and reason on the ticket and in the pull request. This does not hold for a HITL ticket the operator launches or for a Figure-out.
- **Never a session's choice:** what is hard to undo; money, accounts, secrets, or anything sent or published outside this Mac under the operator's name; and facts only the operator knows. For these it files a HITL ticket and does the rest, and the run pauses, saying why, only where it cannot go on. Product direction is not on this list: a session may decide it when the ticket and decision docs do not say, and records it.
- **Walkthroughs:** one is HITL only when a named criterion needs the operator's hands, secrets or eyes. Every other walkthrough is AFK and its resolution holds the proof of each criterion. `to-jticket` and `jplan-to-jtickets` hold this rule.
- **Blockers outside a step:** when an open AFK ticket of the same project blocks everything in a step, the engine adds it to the step and runs it. When the engine cannot run it (HITL, paused or in another project), the run pauses and names it.
- **Gates:** only the operator adds one. A planning session neither adds nor proposes a gate, and a plan made for a graph run has none.
- **Notices:** unchanged. A HITL ticket left open by a shipped build shows in the roll-up pull request as still to walk, on the build's page and on its graph node.
- **Plans first:** in a graph, a plan comes before every build that one of its open decisions touches; a build that none touches can start at once. Sessions that make graphs follow this, and jTicket does not enforce it.
- **Risk:** the operator classes none of this as high risk.

## Options rejected

- A HITL ticket in a step of its own by default, or hands-on tickets first in a graph. Moving a HITL ticket inside a plan removes none of the six waits, and five of the six were blocked by the last AFK ticket of their own build.
- A label saying "this ticket holds nothing": somebody would have to remember it.
- A question with a default that applies after a time: that is still a question during a run.
- HITL as the default for every `verification` ticket; two tickets for each walkthrough.
- The advice in `jrunplan` to put a gate after a HITL step or a migration.
- Web Push, ntfy, Remote Control, hourly reminders, and notices for the waits that send nothing today.
- Holding every build of a graph until the whole plan is finished.

## Consequences

- A pull request can open before its walkthrough is done, and a bug the operator finds later needs another merge and check.
- A run writes no outcome report while a ticket is open.
- Later builds can stack on work the operator has not walked. A fix found then reaches them through jTicket's existing merge down.
- With no phone route, jTicket needs no login or access rule for one.
- The graph run's planning text and the `jrunplan` skill both change.
- Left open: whether a reviewer should decide a question for the operator itself, which TICK-1860 files as a HITL ticket.
- The work is one build, PROJ-213, after PROJ-194 (A run pays for one full sweep), so it lands on an engine whose steps recover alone.
