# Mode: tickets

Break a plan, spec, or conversation into a set of **tickets** — tracer-bullet vertical
slices, each declaring the tickets that **block** it — and publish them to jTicket.

This mirrors the `to-tickets` skill; jTicket is the tracker, and `blockedBy` is its
native blocking relationship.

A topic to break into research questions — a research project's tickets — goes to
**`/to-jresearch`**: its tickets are standalone briefs, not vertical slices.

Steps, in order: 1. Gather context · 2. Explore the codebase · 3. Draft vertical
slices · 4. Quiz the user · 5. Publish (the import call) · 6. Verify and report.

## 1. Gather context

Work from whatever is already in the conversation. If the user passes a reference — a
spec path, a `DOC-n` key, an issue number or URL — fetch it and read the full body.

```bash
# a spec already in jTicket: the DOC-n record is metadata only — its content is the
# shared block document it points at
jt get "/api/documents/$(jt get /api/docs/DOC-3 | jq -r .documentKey)"
```

## 2. Explore the codebase

If you have not already, explore to understand the current state of the code. Ticket
titles and descriptions should use the project's domain glossary vocabulary and respect
any ADRs in the area you are touching.

Look for opportunities to prefactor to make the implementation easier — "make the change
easy, then make the easy change."

## 3. Draft vertical slices

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests)
  — vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges** — the other tickets that must complete before it
can start. A ticket with no blockers can start immediately.

**Look for the seam behind each edge.** A ticket that waits only to know what another's
code will look like, not for the code itself, can run beside it once that seam is written
down. When two or more tickets wait like that, read [contracts.md](contracts.md) and cut a
contract, its approval, the lanes and one ticket that brings them together. In the quiz,
say what runs side by side because of it.

Set each ticket's **`type`** — the kind of work it is: `story` (a user-facing slice —
most vertical slices), `task` (technical work with no user-visible change, e.g. a
prefactor or a refactor batch), `bug`, `review`, `verification` (QA / acceptance /
post-deploy check), `research` (output is knowledge), `decision` (a choice to grill
out), or `docs`.

Tag each ticket's **agency** in `labels`: `afk` if an agent can pick it up cold with no
human context, `hitl` if it needs a human in the loop — exactly one. Add `prototype` if
the work is throwaway and must never ship.

**A walkthrough is AFK when a session can prove it.** It is `hitl` only when one of its
criteria needs one of three things from the operator:

- their **hands** — an act only they can do;
- their **secrets** — a login or a key no session has;
- their **eyes** — a judgement only they can make by looking.

The ticket's description names that criterion and says which of the three it needs
("Criterion 2 needs your eyes: …"). Check the reason before you write it: a guess that a
session can't reach something is not one. Every other walkthrough is `afk`, a
`verification` ticket included, and its description says that the resolution holds the
proof of each criterion. One walkthrough is one ticket — never one for a session and a
second for the operator.

**Wide refactors are the exception to vertical slicing.** A wide refactor is one
mechanical change — rename a column, retype a shared symbol — whose **blast radius** fans
across the whole codebase, so a single edit breaks thousands of call sites at once and no
vertical slice can land green. Don't force it into a tracer bullet; sequence it as
**expand–contract**. First expand: add the new form beside the old so nothing breaks.
Then migrate the call sites in batches sized by blast radius (per package, per
directory), each batch its own ticket blocked by the expand, keeping CI green batch to
batch because the old form still exists. Finally contract: delete the old form once no
caller remains, in a ticket blocked by every migrate batch. When even the batches can't
stay green alone, keep the sequence but let them share an integration branch that all
block a final integrate-and-verify ticket — green is promised only there.

## 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket show:

- **Title** — short descriptive name
- **Blocked by** — which other tickets (if any) must complete first
- **What it delivers** — the end-to-end behaviour this ticket makes work
- **Type** and **AFK / HITL** (plus `prototype` if it applies) — for a HITL walkthrough,
  the criterion that makes it one, and whether it needs hands, secrets or eyes

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct — does each ticket only depend on tickets that
  genuinely gate it?
- Should any tickets be merged or split further?
- Which project should these land under — a new one, or an existing one?

**Iterate until the user approves the breakdown. Do not publish before that.**

Resolve the destination before publishing:

```bash
jt projects            # key, title, mode per row (--json for raw)
```

## 5. Publish

One `POST /api/import` for the whole breakdown. Import resolves `project` and
`blockedBy` by **title or key**, so no ids are needed and edges can reference tickets
declared later in the same call.

Write the payload to a file, then import it:

```jsonc
// tickets.json
{
  "projects": [{ "title": "Checkout", "description": "Everything payments-related", "mode": "standard" }],
  "tickets": [
    { "title": "Add cart schema", "description": "Persist a cart across sessions.",
      "type": "story", "labels": ["afk"], "project": "Checkout",
      "acceptanceCriteria": ["A cart survives a refresh", "Two tabs see one cart"] },
    { "title": "Cart UI", "description": "Edit quantities from the cart page.",
      "type": "story", "labels": ["afk"], "project": "Checkout", "blockedBy": ["Add cart schema"],
      "acceptanceCriteria": ["Quantity edits persist"] }
  ]
}
```

```bash
jt post /api/import @tickets.json
```

**Reuse, don't duplicate.** Import always creates — it never upserts. If the project
already exists, omit it from the payload and reference it **by key** from the tickets:

```jsonc
{ "tickets": [ { "title": "…", "project": "PROJ-2", "blockedBy": ["TICK-3"] } ] }
```

Ticket bodies follow this shape — see the `to-jdoc` skill
([SKILL.md](../../to-jdoc/SKILL.md)) for the markdown dialect:

<ticket-template>

**`title`** — short descriptive name.

**`description`** — the end-to-end behaviour this ticket makes work, from the user's
perspective; not layer-by-layer implementation. Reference the source spec (`DOC-n`) or
parent ticket if there is one.

**`acceptanceCriteria`** — one line each, checkable, inline markdown only. A criterion says
what must hold and how to see it, in terms a session can meet from its own worktree:
name the behaviour or the command's mode (`the runner's main-stack mode passes`), never a
place only one session can stand (`passes from the main checkout`) — the main checkout is
shared and usually on another branch. Don't ask for a full-suite run as a criterion
unless the ticket really is about the suite: an auto-loop run checks the whole suite on
the integration branch before it ships, and a ticket that demands its own queues behind
every other.
A ticket whose only job is to run a check is not a ticket (a walkthrough is: it uses what
was built, the way a person would). A criterion that waits on a
date ("after the 15th, re-run…") goes in a follow-up ticket of its own, not in this one.

**`blockedBy`** — the titles or keys of the tickets that gate this one; omit or `[]` for
"can start immediately".

</ticket-template>

Avoid specific file paths and code snippets — they go stale fast. Exception: if a
prototype produced a snippet that encodes a decision more precisely than prose can
(state machine, reducer, schema, type shape), inline it and note briefly that it came
from a prototype. Trim to the decision-rich parts.

Do **not** modify or close any parent ticket or doc.

## 6. Verify and report

Import drops unresolvable refs silently, so check the edges actually landed:

```bash
jt ls projectId=PROJ-2 --json | jq '.[] | {key, title, type, blockedBy, blocked, frontier}'
```

Report the created keys and titles, flag anything whose `blockedBy` came back empty when
it shouldn't have, and point the user at `http://localhost:43000/projects/PROJ-n`.

Then work the **frontier** — any ticket with `frontier: true` — one at a time with
`/jimplement` (the board-driven implementer), clearing context between tickets.
