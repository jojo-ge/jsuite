---
name: jintake
description: Pick a new jTicket project's type before creating it — research, plan or build — by one rule about what is known, not how big the work is, and what to run for each answer. Use whenever you are about to make a jTicket project (POST /api/projects, or turning a conversation into tickets), or the user asks whether something should be researched, planned or built.
argument-hint: "[the work to place]"
---

# jIntake — which project type new work gets

jTicket's project types are not sizes. Pick by what is known about the work today:

**Outcome unknown → research; outcome known but decisions open → plan; acceptance criteria writable now → build.**

Ask the three questions in that order and stop at the first yes:

1. **Is the outcome unknown?** Nobody can yet say what the result should be:
   which option, whether it is possible, what the problem even is. → **research**.
2. **Is the outcome known but are decisions open?** The destination is clear, but
   choices on the way are not made yet: the data shape, the API, which behaviour
   wins. Grilling the human would settle them. → **plan**.
3. **Can you write the acceptance criteria now?** For each ticket you can say,
   today, how anyone would check it is done. → **build**.

A huge piece of work whose criteria you can already write is still a build, not a
plan. When it holds more than one capability — each able to stand alone — it is one
build per capability, stacked; its size alone never makes it two. A one-line question whose answer nobody knows
is still research. When you can't write a ticket's acceptance criteria without
inventing a decision, that ticket belongs in a plan.

Every `POST /api/projects` must name its `mode` (400 without one), so the answer
is always written down. Never reach for `standard` because it is the familiar one.

## What to run for each answer

The skills that chart each type (`to-jresearch`, `jplan`, `to-jticket`) are typed
by the human. You can make the project yourself through the API, and then tell
the human which command to type next.

| Answer | Project | Make it | Then |
| --- | --- | --- | --- |
| research | mode `research` | the human types `/to-jresearch [topic]` from this conversation; or `POST /api/projects {"mode": "research", "repo", "title", "description": "the brief", "research": {"outcome": "what it should end in"}}` (repo required), then one `research` ticket per independent question | **Run research** on the project (`POST /api/projects/:id/research-run`), then **Produce outcome** |
| plan | mode `plan` | the human types `/jplan [destination]`; or `POST /api/projects {"mode": "plan", "repo", "title", "description": "the destination"}` and the human types `/jplan PROJ-n` to chart its Figure-out map | **Grill Figure-outs** works the map; the **Ticket plan** tab turns it into builds |
| build | mode `standard` (shown as **Build**) | the human types `/to-jticket tickets`; or `POST /api/projects {"mode": "standard", "repo", "title"}` and tickets with acceptance criteria (format: the `to-jticket` skill's `reference/api.md`) | `/jimplement`, the board's run buttons, or the **jButton** |

`jt post /api/projects '{…}'` makes the call (`jt` drives `https://jticket.local`).
When you make the project yourself, say which answer you reached and why in one
line, so the human can correct it before any work starts.

## A plan and builds in one graph

Work can be part plan, part build: some criteria can be written today, others wait
on a decision. Make both projects, and order them by one rule:

**In a graph, a plan comes before every build that one of its open decisions touches.
A build that no open decision touches can start at once.**

Draw an edge from the plan to each build that waits on it, and none to a build that
doesn't: `POST /api/graphs/:id/nodes {"projectId", "after": ["<the plan's node id>"]}`
adds the build with its edge. The edge records the order and shows in the build's
briefing. jTicket doesn't enforce it: a graph's run doesn't wait for a plan, so say
which builds must.

## When it isn't ready to be placed

Something the human only wants written down for later goes in the **backlog**:
`POST /api/projects {"mode": "backlog", "repo", "title", "description"}`, a title and an
overview with no tickets. When they say to promote it, `jpromote` makes the project.

## When it was placed wrong

A build whose open tickets turn out to be research questions or open decisions
belongs, in part, to a research or plan project. Make that project, move or
re-file those tickets there, and let the build wait on what they settle.
