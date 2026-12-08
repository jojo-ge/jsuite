---
name: jplan
description: Plan a huge chunk of work — more than one agent session can hold — as a shared map of Figure-out tickets in the local jTicket app (a plan-mode project), each a feature's worth of decisions grilled with the human in one sitting into a decision doc on the plan, until the way to the destination is clear. Invoked as "/jplan [destination]" with a loose idea to chart a map, or with a map's project key or name (and optionally a ticket) to work exactly one Figure-out ticket. Planning only — building is /jimplement.
disable-model-invocation: true
argument-hint: "[destination]"
---

# jPlan

A loose idea has arrived — too big for one agent session, and wrapped in fog: the way
from here to the **destination** isn't visible yet. Planning is about finding that way,
not charging at the destination. This skill charts the way as a **shared map** in
[jTicket](http://localhost:43000), then works its tickets one at a time until the route is
clear.

Planning happens a feature at a time, so the map's tickets are **Figure-out bundles**:
`Figure out: account deletion` is a set of related decisions about one feature, grilled
with the human in one sitting. Working one ends in a **decision doc** on the plan — what
was decided, why, and what it rules out. That doc is the decision's one home: the
ticket's resolution links it, the map's **Decisions so far** gists it, later steps
(`/jplan-to-jtickets`, the plan review, the builds) read it, and the plan's last step
turns it into an ADR.

The destination varies per effort, and naming it is the first act of charting — it shapes
every ticket. It might be a spec to hand off and iterate on, a decision to lock before
planning starts, or a change made in place like a data-structure migration. The map is
domain-agnostic — engineering work, course content, whatever fits the shape.

Two rules hold throughout: **plan, don't do** (below), and **never work more than one
Figure-out ticket per session**.

The plan page's **Grill Figure-outs** button runs this skill over the map's open Figure-out
tickets one session at a time, in key order. A session it starts ends its prompt with a
"started by …'s Figure-out queue" line. The queue starts the next ticket only after this one
is marked done with its decision doc. If the human stops partway, leave the ticket open and
record what was decided in a comment.

## Connect first — always

```bash
jt projects >/dev/null && echo up || echo down
```

If it is **down**, tell the user and stop. jTicket is `apps/jticket` of the jSuite
checkout (`jsuite root`); `jsuite status`, then `jsuite start` (starts every app).

Every jTicket call goes through `jt` (on PATH after `./jsuite setup`; else
`bin/jt` in the jSuite checkout; `jt help`), never hand-built `curl`: `jt ls`, `jt show`, `jt set`,
`jt project`, and `jt get|post|patch|put|delete PATH [JSON|@file.json|-]` for the rest.
Full API reference: the `to-jticket` skill's
[reference/api.md](../to-jticket/reference/api.md); markdown dialect for map bodies,
questions, and answers: the `to-jdoc` skill, [SKILL.md](../to-jdoc/SKILL.md).

## Plan, don't do

jPlan is **planning** by default: each ticket resolves a decision, and the map is
done when the way is clear — nothing left to decide before someone goes and does the
thing. The pull to just do the work is usually the signal you've reached the edge of the
map and it's time to hand off. An effort can override this in its **Notes** — carrying
execution into the map itself — but absent that, produce decisions, not deliverables.

When the map is done, the hand-off to builds is `/jplan-to-jtickets`: the plan project's
**Ticket plan** tab dispatches it (**Draft ticket plan**) to write the spec, draft the build
tickets and propose the builds in the plan's graph.

## Refer by name

Every map and ticket has a **name** — its title. In everything the human reads —
narration, the map's Decisions-so-far — refer to it by that name, never by a bare key or
id. A wall of `TICK-42, TICK-43, TICK-44` is illegible; names read at a glance. The key
and URL don't vanish — a name wraps its link — but they ride *inside* the name, never
stand in for it:

```markdown
[Choose the Rive runtime](http://localhost:43000/projects/PROJ-2) — settled on the web runtime
```

## How a map lives in jTicket

| Plan concept | jTicket |
| --- | --- |
| The effort | a **project** with `"mode": "plan"` |
| Map | the project's `description` **is** the map body |
| Figure-out bundle | a **ticket** titled `Figure out: <feature>`, `type: "decision"`, tag `hitl`; its `description` lists the bundle's decisions |
| Decision doc | a **doc** on the plan tagged `decision` (`POST /api/docs {project, tags: ["decision"], …}`), recorded on its ticket as `decisionDoc` |
| Supporting ticket | rare: a `research` (AFK), prototype (`research` + **`prototype` tag**) or `task` ticket that blocks the bundle it serves |
| HITL / AFK | a **`hitl` / `afk` tag** in `labels` — exactly one per ticket |
| Blocking | **`blockedBy`** (ticket keys) — rendered natively in the UI |
| Claim | set **`assignee`** — an assigned ticket leaves the frontier |
| Frontier | `jt ls projectId=PROJ-n frontier=true` — key-ordered |
| Close | `status: "done"` — a Figure-out ticket only with its `decisionDoc` recorded (409 otherwise) |
| Resolution | the ticket's **`resolution`** field: a short gist linking the decision doc — comments are for discussion, not the answer |

A plan project renders its tickets grouped into **Frontier · In progress ·
Blocked · Resolved**, frontier ring-highlighted, map body one click away above them; each
resolved ticket's row carries its decision doc, and the Overview tab lists every
**Decision** — each Figure-out ticket beside the doc it ended in.

One project holds one map. When an effort splits into independent territories,
give each its own plan project.

## The map body

The whole map at low resolution, loaded once per session, stored as the project's
`description`:

```markdown
## Destination

<what reaching the end of this map looks like — the spec, decision, or change this effort
is finding its way to. One or two lines; every session orients to it before choosing a
ticket.>

## Notes

<domain; skills every session should consult; standing preferences for this effort>

## Decisions so far

<!-- the index — one line per resolved ticket: enough to judge relevance, then open the
     ticket for the detail it holds -->

- [<Figure-out ticket title>](<ticket url>) — <one-line gist> · [decision doc](<doc url>)

## Not yet specified

<!-- see "Fog of war": in-scope fog you can't ticket yet; graduates as the frontier advances -->

## Out of scope

<!-- see "Out of scope": work ruled beyond the destination; closed, never graduates -->
```

The map is an **index**, not a store. It lists the decisions made and points at the
decision docs that hold them; a decision lives in exactly one place — its decision doc —
so the map and the ticket's resolution never restate it, only gist it and link. Open
tickets are **not** listed; they are found by query.

## Tickets

Each ticket belongs to the project. A **Figure-out bundle** is one feature's decisions —
the ones you'd settle together in one sitting with the human, sized to one 100K-token
session. Title it `Figure out: <feature>`; its `description` names the feature and lists
the decisions the grilling must settle:

```markdown
## Feature

<what this feature is, in the domain's words — and why it needs deciding now>

## Decisions

- <a decision this sitting settles — phrased as the question>
- <…>
```

Cut bundles by feature, not by question: one ticket per sitting, never one per question.
Two bundles that can't be grilled apart are one bundle; one that wouldn't fit a sitting is
two features. A bundle that needs another's answers first is `blockedBy` it.

Its `resolution` is empty until it resolves, then a short gist linking the decision doc.
Assets created while resolving — the decision doc, a prototype, a research note — are
**linked** from the resolution, not pasted into it.

A session **claims** a ticket by setting `assignee` to the dev driving the map, **first**,
before any work, so concurrent sessions skip it. That assignee *is* the claim: a `todo`,
unassigned ticket is unclaimed.

A ticket is **unblocked** when every ticket in its `blockedBy` is `done` or `merged`; the **frontier**
is the `todo`, unblocked, unclaimed tickets that are takeable on this machine (on a shared
project the peer's half is read-only here, so it stays off). jTicket computes all three
for you — `blocked`, `claimed`, `frontier` come back on every GET.

## Ticket types

Every ticket is either **HITL** — human in the loop, worked *with* a human who speaks for
themselves — or **AFK**, driven by the agent alone. A HITL ticket only resolves through
that live exchange; the agent never stands in for the human's side of it (a grilling agent
that answers its own questions has broken this). This is the `hitl` / `afk` tag in the
ticket's `labels`; the sub-type below is its `type` (plus the `prototype` tag).

- **Figure-out** (HITL) — `type: "decision"`, tag `hitl`, titled `Figure out: <feature>`.
  **The default, and nearly every ticket on a map.** A grilling, one question at a time,
  run **in this terminal** with the `/grilling` skill and `/domain-modeling` alongside — the
  human comes to the herdr pane to answer — through every decision the bundle lists (and
  any the sitting turns up). It ends in a **decision doc** on the plan (see *Work through
  the map*), and jTicket refuses to close it without one.

The rest are **supporting tickets** — filed only when a bundle can't be grilled without
them, each one `blockedBy`-linked ahead of the bundle it serves. When the research a plan
needs is more than a ticket or two, it belongs in a research project before the plan
(`/to-jresearch`), not on the map.

- **Research** (AFK) — `type: "research"`, tag `afk`. Reading documentation, third-party APIs, or
  local resources like knowledge bases. Creates a markdown summary as a linked asset —
  in jTicket that's a **doc** (`POST /api/docs`, labelled `plan:asset`, tagged `["research"]`), linked from
  the resolution. Use when knowledge outside the current working directory is required.
- **Prototype** (HITL) — `type: "research"` with tags `prototype` + `hitl`. Raise the fidelity of the discussion by
  making a cheap, rough, concrete artifact to react to — an outline, a rough take, a stub,
  or UI/logic code via the `/prototype` skill. Links the prototype as an asset. Use when
  "how should it look" or "how should it behave" is the key question. The `prototype`
  tag is what makes a research ticket this one — throwaway, never shipped.
- **Task** (HITL or AFK) — `type: "task"`, tag `afk` or `hitl`. Manual work that must happen before a
  *decision* can be made — nothing to decide, prototype, or research, but the discussion
  is blocked until it's done. Signing up for a service so its API can be judged,
  provisioning access, moving data so its shape can be seen. This is the one type that
  *does* rather than decides — and it earns its place by unblocking a decision, not by
  delivering the destination. The agent drives it alone where it can (AFK); otherwise it
  hands the human a precise checklist (HITL). Resolved when the work is done; the
  resolution records what was done and any resulting facts (credentials location, new
  URLs, row counts) later tickets depend on.

## Fog of war

The map is _deliberately_ incomplete: don't chart what you can't yet see. Beyond the live
tickets lies the **fog of war** — the dim view of decisions and investigations you can
tell are coming but can't yet pin down, because they hang on questions still open.
Resolving a ticket clears the fog ahead of it, graduating whatever's now specifiable into
fresh tickets — one at a time, until the way to the destination is clear and no tickets
remain.

The map's **Not yet specified** section is where that dim view is written down: the
suspected question, the area to revisit later. It's the undiscovered frontier _toward_ the
destination — everything here is in scope, just not sharp enough to ticket. Write as
loosely or as fully as the view allows; it doubles as a signpost for collaborators reading
where the effort is headed.

**Fog or ticket?** The test is whether you can state the question precisely now — _not_
whether you can answer it now.

- **Ticket when** the question is already sharp — even if it's blocked and you can't act
  on it yet.
- **Not yet specified when** you can't yet phrase it that sharply. Don't pre-slice the fog
  into ticket-sized pieces: it's coarser than a ticket, and one patch may graduate into
  several tickets, or none, once the frontier reaches it.

**Not yet specified** excludes what's already decided (Decisions so far), what's already a
live ticket, and what's out of scope.

## Out of scope

Fog only ever gathers _toward_ the destination. The destination fixes the scope, so work
beyond it is **out of scope** — it isn't fog, and it doesn't belong in **Not yet
specified**. It gets its own **Out of scope** section on the map: work you've consciously
ruled out of _this_ effort. Scope, not sharpness, lands it here.

Out-of-scope work never graduates — the frontier stops at the destination — so it returns
only if the destination is redrawn, and then as a fresh effort, not a resumption.

Ruling something out of scope is a scoping act, not a step on the route. When a ticket
that already exists turns out to sit past the destination — mis-scoped in while charting,
or exposed by a resolution — **close it** (`status: "done"`, so it is unambiguously off
the frontier) and label it `plan:out-of-scope` so it is distinguishable from a ticket
that was actually walked — **in one PATCH**: the label is what lets a Figure-out ticket
close with no decision doc (`jt patch /api/tickets/TICK-n '{"status":"done","labels":[…,"plan:out-of-scope"]}'`,
the labels read and appended first), and leave one line in the map's **Out of scope** section: the
gist plus why it's out of scope, linking the closed ticket. It stays out of **Decisions so
far**, which records the route actually walked — a scope boundary isn't a step on it.

## Invocation

Two modes. Either way, **never work more than one Figure-out ticket per session.**

### Chart the map

The user invokes with a loose idea — or with a plan project that already exists, empty,
because it was made by **Move on** in a graph or by a research project's outcome.

0. **Read the research before it.** When the plan already exists and research sits
   directly before it in its graph, read that research's **outcome** (the instruction, the
   summary, every document it made) and its **findings documents** before naming
   anything: the research is what this map starts from. Its findings are settled facts
   with sources — chart from them rather than filing tickets that re-ask them. Tickets
   it lists as still open or never run are fog: questions to carry onto the map, not
   answers. Unfinished research doesn't stop you; say in the map's **Notes** what it was
   missing.

   ```bash
   # Research directly before this plan in its graph — what it delivered
   P=PROJ-3   # the plan project
   read G NODE < <(jt get /api/projects/$P/graph | jq -r '"\(.graph.key // "") \(.node.id // "")"')
   [ -n "$G" ] && jt get "/api/graphs/$G/nodes/$NODE/briefing" \
     | jq '[.upstreams[] | select(.mode == "research" and .project) | {key: .project.key, title, research: .project.research}]'
   # then read each findings document and each outcome document:
   jt get /api/documents/<findings[].documentKey>     # or an outcome product's DOC-n
   ```

1. **Name the destination.** Run a `/grilling` and `/domain-modeling` session to pin down
   what this map is finding its way to — the spec, decision, or change. The destination
   fixes the scope, so it's settled first.
2. **Map the frontier.** Grill again, **breadth-first** this time: fan out across the
   whole space rather than deep on any one thread, surfacing the open decisions — then
   **group them by feature** into Figure-out bundles, the ones that would be settled
   together in one sitting. **If this surfaces no fog** — the way to the destination is
   already clear, the whole journey small enough for one session — you don't need a map.
   Stop and ask the user how they'd like to proceed.
3. **Create the project (its description is the map) and the Figure-out tickets you can
   specify now**, plus any supporting ticket a bundle can't be grilled without — one
   `jt post /api/import @map.json`. When the plan project already exists,
   write the map into it instead (`jt patch /api/projects/PROJ-n` with its
   `description`) and import only the tickets, referencing it by key. Import resolves `project` and `blockedBy` by **title
   or key**, and wires edges in a second pass after every ticket exists, so a single
   call is enough — no create-then-wire dance.
4. Everything you can't yet specify stays in the fog — the **Not yet specified** section
   of the map body.
5. **Verify** the edges landed (import drops unresolvable refs silently), then report the
   map by name with its URL.
6. Stop — charting the map is one session's work; do not also resolve tickets.

```bash
jt post /api/import - <<'JSON'
{
  "projects": [{ "title": "Rive Story Assets", "mode": "plan",
                 "description": "## Destination\n\n…\n\n## Notes\n\n…\n\n## Decisions so far\n\n## Not yet specified\n\n- …\n\n## Out of scope\n\n" }],
  "tickets":  [
    { "title": "Figure out: the Rive runtime", "project": "Rive Story Assets",
      "type": "decision", "labels": ["hitl"],
      "description": "## Feature\n\nHow Rive files play in the Nuxt app.\n\n## Decisions\n\n- Web runtime or the canvas build?\n- Loaded per story, or bundled?\n- What happens on a device with no WebGL?" },
    { "title": "Figure out: the designer hand-off", "project": "Rive Story Assets",
      "type": "decision", "labels": ["hitl"], "blockedBy": ["Figure out: the Rive runtime"],
      "description": "## Feature\n\nWhat a designer hands over and how it reaches a story.\n\n## Decisions\n\n- The file format and naming?\n- Where the files live, and who reviews them?" }
  ]
}
JSON
```

```bash
# verify: every ticket, its edges, and what the frontier actually is
jt ls projectId=PROJ-3 --json | jq '.[] | {key, title, type, labels, blockedBy, blocked, frontier}'
```

Use `jq -n --arg body "$(cat map.md)"` to build the payload (into a file, then
`jt post /api/import @map.json`) when the map body is long — hand-escaping `\n` into a
shell string will mangle it.

### Work through the map

The user invokes with a map (a project key, or a name). A ticket is **optional** —
without one, you pick the next decision, not the user.

1. **Load the map** — the low-res view, not every ticket body:

   ```bash
   jt projects --json | jq '.[] | select(.mode == "plan")'
   jt project PROJ-3 | jq -r .description
   ```

2. **Choose the ticket.** If the user named one, use it. Otherwise take the first frontier
   ticket in key order:

   ```bash
   jt ls projectId=PROJ-3 frontier=true --json | jq '.[0]'
   ```

   **Claim it before any work** — assignee first, then read the question:

   ```bash
   jt set TICK-7 assignee=claude status=in_progress
   ```

3. **Resolve it — zoom as needed.** Read the decision docs of the bundles it builds on
   (`jt show TICK-n | jq .decisionDoc`, then `jt get /api/documents/<documentKey>`) and
   any related ticket on demand; invoke the skills the map's `## Notes` names. Respect the
   ticket's kind: a **Figure-out** ticket is a grilling — `/grilling` and
   `/domain-modeling` in this terminal, through every decision its description lists,
   one question at a time — and a `hitl` ticket resolves only through live exchange with
   the human: never answer their side of it. (A supporting ticket is worked as its
   sub-type above says, and closes with its resolution — no decision doc.)

   Before grilling a Figure-out, read what the human has already decided about risk
   and scoping in this codebase, so you don't ask it again:

   ```bash
   jt get /api/projects/PROJ-3/register | jq -r .markdown
   ```

   The grilling also names the feature's **capabilities** — each thing it lets someone
   do that can stand alone (one sentence with no "and", one walkthrough) — and asks
   which of its changes the human classes as **high risk**. Risk is their call: ask,
   never assume, and never read the register as the answer for a change it doesn't
   name. Record each thing they newly decide that holds beyond this feature, in their
   words:

   ```bash
   jt post /api/projects/PROJ-3/register "$(jq -n --arg s "<the decision, one sentence>" --arg w "<why, if they said>" '{kind:"risk", statement:$s, why:$w}')"
   ```

   `kind` is `risk`, `scoping` (how work is cut into builds here), `gate` (where a
   graph's run must or must not stop) or `other`.

4. **Write the decision doc** — a Figure-out ticket's answer. With the `to-jdoc` skill,
   publish a doc **on the plan**, tagged `decision`, titled for the feature
   (`Account deletion — decisions`). It holds, for each decision the sitting settled:
   **what was decided**, **why** (the reasons and constraints the human gave), and **what
   it rules out** (the options rejected, and the doors it closes). It also lists the
   feature's **capabilities** and what the human said about **risk** and about anything
   production must verify before more is built on it — the ticket plan cuts its builds
   from these. Write it so a build
   session that reads only this doc gets the decisions right. Then record it on the
   ticket, write the resolution and close — one PATCH:

   ```bash
   jt post /api/docs @decision.json          # {"project": "PROJ-3", "tags": ["decision"], "title": "…", "blocks": […]}
   # → {"key": "DOC-12", …}
   cat > answer.md <<'MD'
   Decided in [Account deletion — decisions](http://localhost:43000/projects/PROJ-3?tab=docs&doc=DOC-12):
   soft delete for 30 days, then a hard purge; exports are the user's own job.
   MD
   jt patch /api/tickets/TICK-7 "$(jq -n --rawfile r answer.md '{decisionDoc: "DOC-12", resolution: $r, status: "done"}')"
   ```

   jTicket refuses (409) to close a plan's Figure-out ticket without its `decisionDoc` —
   a doc on the plan whose document is tagged `decision` (400 for any other). Then
   append a one-line gist to the map's **Decisions so far**, linking the ticket and the
   decision doc.

   The map body is a whole-field replace: `jt project PROJ-3 | jq -r .description` to a
   file, insert the line under **Decisions so far**, then PATCH the complete body back
   (`jt patch /api/projects/PROJ-3 "$(jq -n --rawfile d map.md '{description:$d}')"`).
   Never PATCH a fragment.

5. **Advance the frontier.** Add newly-surfaced tickets (one import call, edges and all);
   graduate any fog the answer has made specifiable, **clearing each graduated patch from
   Not yet specified** so it lives only as its new ticket. If the answer reveals a ticket —
   this one or another — sits beyond the destination, **rule it out of scope** rather than
   resolving it on the route. If the decision invalidates other parts of the map, update
   or delete those tickets.

The user may run unblocked tickets in parallel, so expect other sessions to be editing
jTicket concurrently. Before writing the map body, re-read it — another session may have
appended a decision since you loaded it.

## Gotchas

- Outside `POST /api/import`, refs resolve by **id or key only** — a title in `blockedBy`
  or `projectId` on `jt new`/`jt set` is silently dropped. Use keys.
- Import **always creates, never upserts**. To add tickets to an existing map, send only
  `tickets` and reference the project by key. Passing the project again duplicates it.
- The sub-type is `type` (+ the `prototype` tag), never a label — the old
  `wayfinder:research|prototype|grilling|task` labels are gone (the server folds any it
  is sent into the type). Agency is always exactly one of `afk` / `hitl` in `labels`;
  the server adds `afk` when neither is there.
- Every array field — `blockedBy`, `labels`, `acceptanceCriteria` — is **replaced
  wholesale** by PATCH. Read, append, write back.
- `blocked` / `claimed` / `frontier` are derived on read; writing them does nothing.
- `completedAt` is stamped by the server when a ticket moves to `done` (and cleared when it
  moves out) — writing it does nothing. `?finished=true` lists resolved tickets
  newest-first, which is how you recap what a map has landed.
- The answer goes in `resolution`; longer assets become docs (`jt post /api/docs @doc.json`).
  Ticket **comments** (`jt comment TICK-n "body"`) are for discussion only — human direction left
  before handoff (read them before working a ticket) and your own questions or progress
  notes, never the resolution itself.
- Closing a plan's Figure-out ticket (`done`/`merged`; POST or import straight into a
  finished status too) is **409** unless it carries `decisionDoc`; the answer's
  `data.failed` is `no-decision-doc` or `document-missing`. Record the doc and the
  status in one PATCH. A ticket labelled `plan:out-of-scope` and a supporting ticket
  (research, task) close without one.
- Deletes are immediate and unrecoverable — the store is one JSON file. Delete a ticket
  only when the user asks for that ticket by key.
