---
name: jplan-to-jtickets
description: Turn a resolved jTicket plan project into a ticket plan — write the spec as a doc on the plan, draft the build tickets on it (each planned for a proposed build), and propose the graph's shape (builds sized as reviewable slices — no review or plan-review nodes); then report back. Proposes only. Invoked as "/jplan-to-jtickets [PROJ-n]" by a plan project's Ticket plan button. Not for general use.
disable-model-invocation: true
argument-hint: "[PROJ-n]"
---

# jPlan → jTickets — draft the ticket plan

A plan project's Ticket plan button handed you a **plan** whose map has been
walked: its decisions are in its Figure-out tickets' **decision docs** (each ticket's
`decisionDoc`, tagged `decision`; older plans keep them in the resolutions). You turn it into a
**ticket plan**: the spec, the build tickets, and the builds they go into.

The goal that decides every choice: **reasonably reviewable slices.** Each
build is one project whose work lands as one roll-up PR, and a person must be
able to review that PR in **one sitting**. Cut the work into as many builds as
that takes, never fewer to save steps.

You **propose**; the human disposes. Everything you write is a draft: draft
tickets on the plan (off every board, never dispatched) and **proposed**
nodes in the plan's graph (no projects yet). The human edits them in the
Ticket plan tab and presses Approve. Nobody is watching your pane: decide
rather than ask. You are done when the ticket plan's warnings are only the
ones you chose (§6) and you have reported back (§7).

```bash
P=PROJ-3   # the plan project key you were invoked with
```

Every jTicket call goes through `jt` (`jt help`), never hand-built `curl`.
Field formats (descriptions, notes, doc blocks): the `to-jdoc` skill.

## 1. Read the plan and the code

```bash
jt project $P | jq -r .description                                   # the map: Destination, Notes, Decisions so far, Out of scope
jt ls projectId=$P --json | jq '[.[] | {key, title, type, labels, status, description, resolution}]'
jt get "/api/docs?projectId=$P" | jq '[.[] | {key, title, documentKey, labels}]'   # read content: jt get /api/documents/<documentKey>
jt get /api/projects/$P/ticket-plan | jq '.decisions'               # every Figure-out ticket, with its decision doc (doc.docKey) or null — still open
jt get /api/projects/$P/ticket-plan                                  # what an earlier run already drafted
```

**The decision docs are what you build from.** Read every one in full
(`jt get /api/documents/DOC-n`): what was decided, why, and what it rules out.
They are the decisions' one home — the spec cites them and each draft names
the ones it implements; neither restates them. A plan from before decision docs
keeps its decisions in the resolutions: read those the same way, and cite the
ticket instead.

When research sits directly before the plan in its graph, read what it delivered
alongside the plan's own docs — its outcome (instruction, summary, every document it
made) and its findings documents. They are sourced facts the spec builds on: cite them
from the spec rather than restating them, and where the research left tickets open or
never ran them, say in the spec what that leaves unknown.

```bash
# Research directly before this plan in its graph — what it delivered
read G NODE < <(jt get /api/projects/$P/graph | jq -r '"\(.graph.key // "") \(.node.id // "")"')
[ -n "$G" ] && jt get "/api/graphs/$G/nodes/$NODE/briefing" \
  | jq '[.upstreams[] | select(.mode == "research" and .project) | {key: .project.key, title, research: .project.research}]'
# then read each findings document and each outcome document:
jt get /api/documents/<findings[].documentKey>     # or an outcome product's DOC-n
```

A **Figure-out still open** (a `decisions` row with no `doc`, or not
`finished`) is a decision not yet made. Draft no work that rests on it — not
even a guess — and leave it out: the ticket plan lists it as an `info`
problem, the spec says what waits on it, and §7 names it as work left out.
Other open plan tickets (supporting research, a prototype): build around one
only if it doesn't change the shape; otherwise leave the affected work out and
say so in §7. You are cd'd into the repo: find the code each decision touches, what
already exists, and how large each change really is.

Done when you can name every change the destination needs, the area of code
each lands in, and its rough size in changed lines.

## 2. Write the spec

One doc on the plan, labelled `spec`, following `to-jdoc` (status `draft`).
It states what will be built and why, from the plan's decisions, and **cites
each decision doc it builds on by key** (`DOC-n`, with its title) where it
uses it — every decision doc on the plan appears in the spec, or the spec says
why it doesn't apply. It links the decisions rather than restating them. A
section **Left out** names each Figure-out still open and the work that waits
on it. If a `spec` doc is already on the plan, revise that one (`to-jdoc` →
Revise) instead of adding another.

## 3. Cut the builds

A build is a **slice**: one coherent, self-contained change a reviewer can
hold in their head, verifiable on its own. Size it by its diff:

| Diff | Verdict |
| --- | --- |
| up to ~400 changed lines, ~15 files | a good slice |
| ~400–800 lines | acceptable when it is one idea; say why in the note |
| over ~800 lines or ~30 files | too large — its graph node flags it; split it |

- **Split a large build** along seams the code already has (a prefactor
  first, then the feature; the data layer, then the screens that use it;
  one module at a time for a wide refactor, expand → migrate → contract).
- **The border between two builds is production.** Every run of a build ends
  with its branch pushed and its roll-up PR opened, and that PR may be merged
  and deployed before the next build is written. So cut only where
  everything before the cut would run on production with no issue: no
  half-built feature a user can reach, no call into code a later build adds,
  no migration whose reader or writer arrives later, a green build and test
  suite. Two medium builds beat one big one; a big one is still right when
  the work has no such cut — keep it whole and say why in its note.
- **Stack** a build on another when it needs that build's code before it is
  merged. The human chooses the base at Move on, so write the upstream it
  expects to stack on in its note. Builds that don't need each other's code
  come off the plan side by side.
- **Size here, not later.** A build project's Build with Fable can still
  split a build that grows past a reviewable slice once it runs — that is the
  fallback, not a reason to cut loosely now.
- **No Review or Plan review nodes.** A build reviews its own work inside
  its run, so a Review node after it would review it twice; the graph
  refuses one (400). Where a build deserves more review than its run gives,
  say so in its note — the human asks for it on the build's Review tab.

Every node's `note` is what the human reads beside the drafts. For a build:

```markdown
**Slice:** <what this build delivers, one or two lines>
**Size:** ~<n> changed lines across ~<m> files (<the areas>)
**Safe to ship:** <why production runs fine with this build merged and the later ones not yet>
**Stacks on:** <upstream build's title> | the default branch
**Why its own build:** <the seam it cuts along>
```

## 4. Propose the shape

The plan's graph, get-or-create (the button already made it; this is
idempotent):

```bash
read G PLAN < <(jt post /api/projects/$P/ticket-plan/graph | jq -r '"\(.graph.key) \(.planNodeId)"')
```

Add each node with its incoming edges (`after`: node ids). Capture each id,
and stop if one comes back empty or `null` — a failed add leaves the nodes
after it with an edge to nothing, which is dropped silently:

```bash
add() { local id; id=$(jt post /api/graphs/$G/nodes "$1" | jq -r '.node.id // empty'); [ -n "$id" ] || { echo "add failed: $1" >&2; return 1; }; echo "$id"; }
B1=$(add "$(jq -n --arg note "$B1_NOTE" --arg plan "$PLAN" '{mode:"standard", title:"Cart schema and API", note:$note, after:[$plan]}')")
B2=$(add "$(jq -n --arg note "$B2_NOTE" --arg b "$B1" '{mode:"standard", title:"Cart UI", note:$note, after:[$b]}')")
```

Edges carry work from one node to the next and decide what each briefing
shows:

- first builds come after the plan;
- a stacked build comes after the build it stacks on (stacking needs that
  direct edge).

Every node is `mode: "standard"` (a build): a `prreview` or `planreview` node
is refused. Leave `stackOn` unset: it is the human's choice at Move on.
Write each note line by line as in §3 (one `**Label:**` per line); the
Ticket plan tab keeps the line breaks.

## 5. Draft the tickets

One `POST /api/import` on the plan project, every ticket carrying
`plannedFor` = the id of the build it goes into. Follow `to-jticket`'s
[reference/to-tickets.md](../to-jticket/reference/to-tickets.md) for the
slicing and the ticket body (§3 vertical slices, §5 template); skip its quiz
step — the Ticket plan tab is where the human answers. Every draft is work an
agent or the human does in its build: `type` explicit (`story`, `task`, `bug`,
`docs`, …), exactly one of `afk`/`hitl`, a description that cites the spec's
`DOC-n` **and names the decision docs it implements** — a line
`**Implements:** DOC-a (<title>), DOC-b (<title>)` — and checkable
`acceptanceCriteria`. A draft that implements no decision (a prefactor, a
docs ticket) says `**Implements:** no decision — <why>`. The Ticket plan tab
reads the keys off the description (`drafts[].decisions`), so write them as
`DOC-n`.

```jsonc
{ "tickets": [
  { "title": "Persist the cart", "project": "PROJ-3", "plannedFor": "<B1>",
    "type": "story", "labels": ["afk"], "description": "…spec DOC-12…\n\n**Implements:** DOC-9 (Cart storage)", "acceptanceCriteria": ["…"] },
  { "title": "Edit quantities", "project": "PROJ-3", "plannedFor": "<B2>",
    "type": "story", "labels": ["afk"], "blockedBy": ["Persist the cart"], "acceptanceCriteria": ["…"] }
] }
```

Give every draft a title unique within the import: `blockedBy` names a
draft by its title (or a ticket by its key), and a title matches this
import's tickets before any older ticket with the same title. `blockedBy`
may name drafts of the same build, drafts of a build **upstream**
of this one, or resolved plan tickets; a blocker in a build that isn't
upstream would leave two builds waiting on each other. An import with a bad
`plannedFor` fails whole (400) and creates nothing.

## 6. Check it

```bash
jt get /api/projects/$P/ticket-plan | jq '{builds: [.builds[] | {title, drafts: [.drafts[] | {key, decisions}], after}], unplaced: (.unplaced | length), problems}'
```

`problems` are warnings for the human, never refusals. Fix each `warning`
(a proposed build with no drafts, a draft whose build is gone, a blocker in a
build that isn't upstream); an `info` may stand when you meant it (a draft
waiting on a plan ticket still open, a Figure-out still open, a draft that
implements no decision and says so). A draft that names no decision doc
because you forgot is fixed, not left. Done when every build has drafts and every warning
left is one you intend.

**Revising an earlier ticket plan** (§1 found one): change it in place.
`jt set TICK-n plannedFor=<node>` moves a draft, `jt patch` edits it,
`jt delete /api/tickets/TICK-n` drops one; a node's title or note, or an
edge, is a whole-shape `PUT /api/graphs/$G` — GET the graph, change it, send
every node and edge back (review nodes an older run proposed may stay — the
graph keeps them — but add none, and change no build into one):

```bash
jt get /api/graphs/$G | jq '{nodes: [.nodes[] | {id, mode, projectId, title, note, stackOn}], edges}' > shape.json
# edit shape.json, then:
jt put /api/graphs/$G @shape.json | jq .problems
```

## 7. Report back — last

```bash
jt post /api/projects/$P/ticket-plan/built '{"summary": "<one line: N builds (sizes), what stacks on what; left out: TICK-n Figure out: … (still open), …>"}'
```

The summary names **every Figure-out still open** by key and title as work
left out (or says `left out: nothing`). This unlocks the tab. Then reply with
a few lines — each build with its slice and size, what stacks on what, any
build whose note asks for extra review, and the Figure-outs left out — and
stop. The build projects, Approve and every Move on are the human's.
