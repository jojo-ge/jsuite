---
name: jplan-to-jtickets
description: Turn a resolved jTicket plan into a ticket plan — the spec, draft build tickets and a proposed graph of builds — and report back. Proposes only. Dispatched by a plan's Ticket plan button as /jplan-to-jtickets PROJ-n.
disable-model-invocation: true
argument-hint: "[PROJ-n]"
---

# jPlan → jTickets — draft the ticket plan

A plan project's Ticket plan button handed you a **plan** whose map has been
walked: its decisions are in its Figure-out tickets' **decision docs** (each ticket's
`decisionDoc`, tagged `decision`; older plans keep them in the resolutions). You turn it into a
**ticket plan**: the spec, the build tickets, and the builds they go into.

The goal that decides every choice: **one build per capability.** A build is
one capability that can stand alone — you can say what it does in one sentence
with no "and", and walk someone through it in one go. Its work lands as one
roll-up PR. How many lines that PR has never decides a cut.

You **propose**; the human disposes. Everything you write is a draft: draft
tickets on the plan (off every board, never dispatched) and **proposed**
nodes in the plan's graph (no projects yet). The human edits them in the
Ticket plan tab and presses Approve. Decide rather than ask — with one
exception: **which changes are high risk is the human's call, never yours**
(§3). You are done when the ticket plan's warnings are only the ones you
chose (§6) and you have reported back (§7).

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
say so in §7. You are cd'd into the repo: find the code each decision touches and what
already exists.

Done when you can name every capability the destination needs, the changes
each takes and the area of code each lands in.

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

Name the **capabilities** first: the things the destination lets someone do,
each one able to stand alone. One build per capability. Test each:

- **It stands alone** — with it merged and nothing after it, something works that didn't.
- **One sentence, no "and"** says what it does.
- **One walkthrough** shows it.

Small things fold into the capability they serve: a column it needs, a
prefactor, a helper, its docs. They are tickets in that build, not builds.

A second build exists only for one of four **reasons**, and every cut is
recorded with its reason on the edge into the later build (§4):

| Reason | The later build is its own because… | A graph's run |
| --- | --- | --- |
| `depends` | it is another capability that needs the earlier one's code | goes straight on |
| `improvement` | it makes better something the earlier build already delivers whole | goes straight on |
| `verify` | production must verify the earlier build before this one goes live — migrating existing data, yes; adding a column, no | builds it, and **holds its release** until the human says it is checked |
| `risk` | the earlier build is one step of a high-risk change, checked before the next | builds it, and **holds its release** until the human says it is checked |

**Never cut** for line count or file count, for a feature flag, or because a
cut would be "safe to ship". A large capability stays one build.

**Risk is asked, never assumed.** Read the codebase's decision register first:

```bash
jt get /api/projects/$P/register | jq -r .markdown
```

It holds what the human has already decided about risk and scoping here. Then
ask **one** `AskUserQuestion` (it raises the herdr notification): list the
changes you think might be high risk — with what the register already says
about each — and ask which ones are. Use the answer to place `risk` cuts, and
record each thing the human newly decided, in their words:

```bash
jt post /api/projects/$P/register "$(jq -n --arg s "<the decision, one sentence>" --arg w "<why, if they said>" '{kind:"risk", statement:$s, why:$w}')"
```

`kind` is `risk`, `scoping` (how work is cut here), `gate` (where a run must
or must not stop) or `other`. The register informs the question; it never
answers it for you. If the question goes unanswered, place no `risk` cut and
say so in §7.

- **Stack** a build on the one it is cut from: it comes after that build in
  the graph and its branch is cut from that build's. Builds that don't need
  each other's code come off the plan side by side — a fork.
- **Run side by side what only shares a seam.** Read
  [contracts.md](../to-jticket/reference/contracts.md), then ask of every
  `depends` cut: does the later build need the earlier one's finished code, or
  only to know what it looks like? Where two or more builds need only the
  second, put a **contract** build before them, make them **lanes**, and end
  them in a **convergence** build. These two are the exceptions to one build
  per capability: neither stands alone, and their notes say which lanes they
  serve. The graph runs up to four builds at once. A build after several
  others is always a convergence: its lanes come from one contract, or from
  another build they share.
- **No Review or Plan review nodes.** A build reviews its own work inside
  its run, so a Review node after it would review it twice; the graph
  refuses one (400). Where a build deserves more review than its run gives,
  say so in its note — the human asks for it on the build's Review tab.

Every node's `note` is what the human reads beside the drafts. For a build:

```markdown
**Capability:** <what this build lets someone do — one sentence, no "and"; for a contract or a convergence: which, and the lanes it serves>
**Walkthrough:** <how you would show it working>
**Folds in:** <the small things carried along, or "nothing">
**Stacks on:** <upstream build's title> | the default branch
**Why its own build:** <depends | improvement | verify | risk> — <the reason in a few words>
**Size:** ~<n> changed lines across ~<m> files (a fact for the reader, not a reason)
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
add() { local body id; body=$(cat); id=$(jt post /api/graphs/$G/nodes "$body" | jq -r '.node.id // empty'); [ -n "$id" ] || { echo "add failed: $body" >&2; return 1; }; echo "$id"; }   # the node's JSON on stdin
B1=$(jq -n --arg note "$B1_NOTE" --arg plan "$PLAN" '{mode:"standard", title:"Save a cart", note:$note, after:[$plan]}' | add)
B2=$(jq -n --arg note "$B2_NOTE" --arg b "$B1" '{mode:"standard", title:"Move existing baskets into carts", note:$note, after:[$b], cut:{reason:"verify", why:"the basket migration must be checked on production data first"}}' | add)
```

`cut` is why this build is its own, recorded on its `after` edges: `reason`
one of `depends`, `improvement`, `verify`, `risk` (anything else is a 400) and
a `why` of a few words. A first build after the plan needs none. A `verify`
or `risk` cut holds the later build's pull request until the human has checked
— its `why` is what they read there, so say what to verify or what the risk is.

Edges carry work from one node to the next and decide what each briefing
shows:

- **in a graph, a plan comes before every build that one of its open decisions
  touches. A build that no open decision touches can start at once.** So the
  first builds you propose come after this plan. When another plan in the graph
  has an open decision that touches a build, that build comes after it too (its
  node id in `after`). A build already in the graph that no open decision
  touches stays where it is;
- a stacked build comes after the build it stacks on (stacking needs that
  direct edge);
- a lane comes after its contract, and a convergence after every one of its
  lanes: `after: [$LANE_A, $LANE_B]`.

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

**A walkthrough is AFK when a session can prove it.** Tag it `hitl` only when a
criterion needs the operator's hands, secrets or eyes, and have the ticket name
that criterion and say which of the three it needs. Every other walkthrough is
`afk`, a `verification` ticket included, and its description says that the
resolution holds the proof of each criterion. One walkthrough is one ticket.

**A contract build** holds a ticket for its open decisions
(`["hitl", "contract:decisions"]`, blocking its `afk` drafts), the contract
ticket and its approval (`["hitl", "contract:approval"]`); **a convergence** holds what is left once
its lanes are merged. What goes in each:
[contracts.md](../to-jticket/reference/contracts.md). No lane's draft is
blocked by the approval: the run holds the lanes itself.

**The plan's last build ticket marks its ADRs built.** After Approve
jTicket commits an ADR per decision doc, and nothing later changes its status. So the last ticket
of the last build carries this criterion (with parallel last builds, each
one's last ticket carries it for the decisions finished there):

> The ADR of each decision this plan built (DOC-a, DOC-b) says built in all
> three places — its status, its row in the ADR register, and the note on every
> ADR it amends — with the project and the tickets that built it.

Leave the register out where the codebase keeps none. A plan with no decision
docs has no ADRs, so its tickets carry no such criterion.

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
every node and edge back — an edge sent without `reason`/`why` keeps the ones it has (review nodes an older run proposed may stay — the
graph keeps them — but add none, and change no build into one):

```bash
jt get /api/graphs/$G | jq '{nodes: [.nodes[] | {id, mode, projectId, title, note, stackOn}], edges: [.edges[] | {from, to, reason, why}]}' > shape.json
# edit shape.json, then:
jt put /api/graphs/$G @shape.json | jq .problems
```

## 7. Report back — last

```bash
jt post /api/projects/$P/ticket-plan/built '{"summary": "<one line: N builds (the capabilities), what runs side by side behind which contract, why each is cut, which releases a check holds; left out: TICK-n Figure out: … (still open), …>"}'
```

The summary names **every Figure-out still open** by key and title as work
left out (or says `left out: nothing`). This unlocks the tab. Then reply with
a few lines — each build with its capability, what stacks on what and the
reason for each cut, the contracts the human will approve, the releases a
check holds, what you recorded in the
register, any build whose note asks for extra review, and the Figure-outs
left out — and stop. The build projects, Approve and every Move on are the human's.
