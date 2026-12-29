---
name: jrunplan
description: Build a jTicket project's run plan — who runs each ticket on which model and effort, and where merges and reviews go. Dispatched by the Run setup tab's Build button.
disable-model-invocation: true
argument-hint: "[PROJ-n]"
---

# jRunPlan — build the run plan

jTicket's Run setup tab handed you a project. You write its **run plan**: the
ordered steps auto mode walks — which tickets run together, who runs each
(its own agent, or an orchestrator working a group through subagents), on
which model at which effort, and where merges and reviews go. The
human reads the plan on the board and presses Start; you don't run anything.
Nobody is watching your pane: decide rather than ask — with two exceptions,
both put with the question tool, which flags your pane for the human.
Splitting the project into several builds (§3) is the human's call: you
propose it and wait. And a HITL ticket that waits only on answers the human
can give in words (§4) is asked now, while you build, so the run never
stands still on it. The plan is done only when
`PUT …/run-plan` answers `problems: []` and you have reported back (§6).

```bash
P=PROJ-2   # the project key you were invoked with
```

Every jTicket call goes through `jt` (on PATH after `./jsuite setup`; else
`bin/jt` in the jSuite checkout; `jt help`), never hand-built `curl`.

## 1. Read everything the plan rests on

```bash
jt project $P | jq '{key, title, description, repo, integrationBranch, runPlan}'
jt get "/api/docs?projectId=$P" | jq '[.[] | {key, title, documentKey, labels, status}]'     # specs, slice reports, outcome reports
jt ls projectId=$P --json | jq '[.[] | select(.status != "done" and .status != "merged") | {key, title, type, labels, status, blockedBy, acceptanceCriteria, description}]'
```

A doc's record carries only metadata; read its content with
`jt get /api/documents/<documentKey>`. `blockedBy` holds ticket **ids**; map
them to keys with the full list (`jt ls --json | jq 'map({(.id): .key}) | add'`). A ticket
labelled `hitl` is the human's; `paused` is parked; everything else is AFK —
yours to place.

You are cd'd into the repo. For each open ticket, find the code it touches
(`grep`, `git log -- <path>`, the files its description names) so you know
which tickets share an area and how heavy each is. Read the spec docs the
project links; a slice report from an earlier run says what already exists.

How long tickets have actually taken in this codebase is measured — read it
before you predict anything (§2):

```bash
REPO=$(jt project $P | jq -r '.repo | @uri')
jt get "/api/analytics?repo=$REPO" | jq 'def m: (. // 0) / 60000 | round; {all: (.summary | {tickets, medianMinutes: (.medianToCloseMs | m), p90Minutes: (.p90ToCloseMs | m)}), byType: [.byType[] | {key, tickets, medianMinutes: (.medianToCloseMs | m), p90Minutes: (.p90ToCloseMs | m)}], byModel: [.byModel[] | {key, tickets, medianMinutes: (.medianToCloseMs | m)}]}'
```

Minutes are picked up → closed. A codebase with no history answers zeros —
then the weights are all you have.

What a merge's tip check costs here is measured too — you set each merge's
check in §4, and this is the price of a `full` one:

```bash
jt get "/api/harness/journal?kind=merge-reported" | jq --arg repo "$(jt project $P | jq -r .repo)" '[.events[] | select(.repo == $repo and .data.verify != null and .data.verify.status != "skipped") | {scope: (.data.verify.scope // "full"), minutes: (.data.ms / 60000 | round)}] | group_by(.scope) | map({scope: .[0].scope, sweeps: length, medianMinutes: (map(.minutes) | sort | .[length / 2 | floor])})'
```

No sweeps yet → assume a full gate costs what the codebase's whole test
suite takes.

Done when, for every open AFK ticket, you can say: its weight, its area, its
open blockers, and what it unblocks.

## 2. Weigh the work

There is no size field — you judge. Signals: acceptance-criteria count and
specificity, the description's reach, type (`bug`/`docs` tend light,
`story` heavy), how many files and modules the area spans, whether it
changes a contract others build on, whether tests exist around it.

| Weight | Looks like | Runs as |
| --- | --- | --- |
| light | a one-file fix, a doc, a rename, a copy change, a test gap | grouped under an orchestrator — `sonnet` or `haiku`, `low`/`medium` |
| medium | a feature inside one module, a bug with a clear repro | grouped under an orchestrator on `opus` `medium`/`high`, or its own agent |
| heavy | a new module, a migration, a cross-cutting contract change, anything with design in it | its own agent — `opus` `high` (`fable` `high` only when it needs real judgment) |

Orchestrators pay off on **four or more related small or medium tickets**: one
orchestrator session (the engine picks its model) shares worktree slots, runs them through subagents (2 at
once) and spec-checks each. A heavy ticket alone gains nothing from one, and
neither does a box of two or three: measured over a real run, every
orchestrator that had one subagent going at a time cost more than the work it
supervised and sat idle most of its wall clock. Fewer than four → own agents.
Two groups may run side by side in one step — a box of light tickets on a
cheap runner beside a box of medium ones — each group carrying its own model
and effort (`groupRunners`). Keep one orchestrator's share to roughly eight
tickets at most; a longer list is split over consecutive steps.

**Every weight is a prediction, and you write it down.** After the run, each
ticket's prediction is scored against what it took — that is how the plans
this skill builds get better — so every open ticket you place carries one in
its step's `predictions` (§5):

| Field | What you commit to |
| --- | --- |
| `weight` | `light`, `medium` or `heavy` — the table above |
| `minutes` | picked up → closed, one number. Start from the codebase's measured median for that kind of ticket (§1) and move it for this ticket's reach |
| `risk` | `low`, `medium` or `high` — how likely the review is to find something wrong in its work |
| `why` | one line: what made it that weight, and why that runner |

Commit to the number you believe: a prediction parked at the median for every
ticket says nothing when the run is measured.

Done when every open ticket you will place has all four.

## 3. One build, or several?

Every run of this project ends the same way: jTicket pushes the integration
branch and opens **one roll-up PR**. A build is **one capability that can
stand alone** — one sentence with no "and" says what it does, and one
walkthrough shows it. So before you shape any steps, ask whether this
project is one capability.

How large the PR will be never decides this. A large capability stays one
build; never propose a split for line count, for a feature flag, or because
a cut would be "safe to ship".

Read what the human has already decided about scoping and risk here:

```bash
jt get /api/projects/$P/register | jq -r .markdown
```

Propose a split only when the open work holds a **second capability** and it
has one of the four reasons to be a build of its own:

| `reason` | The later build is its own because… | A graph's run |
| --- | --- | --- |
| `depends` | it is another capability that needs the first one's code | goes straight on |
| `improvement` | it makes better something the first build already delivers whole | goes straight on |
| `verify` | production must verify the first build before this one builds on it — migrating existing data, yes; adding a column, no | stops until the human continues |
| `risk` | the first build is one step of a high-risk change, checked before the next | stops until the human continues |

Small things fold in: a column, a prefactor, a helper and docs stay with the
capability they serve. **Risk is the human's call, never yours** — a `risk`
reason is proposed as a question ("is this high risk here?"), informed by
the register, never assumed.

Tickets move whole — a cut never runs through one — and blockers point
backwards: a ticket's open blocker sits in its own build or an earlier one.

**Propose it; never apply it on your own.** Call the `AskUserQuestion` tool —
it is what flags your pane in herdr as needing the human, so it is the only
way they find out. One question:

- `header`: `Split build`
- `question`: `<PROJ-n> holds <N> capabilities: <each in a few words>.
  Split it into <N> builds — <the reason for each cut, in a few words>?`
  For a `risk` cut the question asks it outright: `Is <the change> high risk
  here — should it be checked before <the next build> starts?`
- options, in this order:
  1. `Split as proposed (Recommended)` — `description`: one clause per
     build (`<title> — <reason>`). `preview`: the whole cut — for each build
     its capability in one sentence, its ticket keys, the reason it is cut
     from the one before it, and whether a graph's run stops there.
  2. `Keep one build` — `description`: `One run, one roll-up PR.`

  The tool adds **Other** itself: the human types a different cut.

Then wait for the answer; write no plan meanwhile.

- **Split as proposed** → apply it. The body lists the *later* builds in
  order, each with the `reason` it is cut from the one before it (required —
  a 400 without one) and a `why` of a few words; every open ticket you leave
  out stays in this project, which keeps the first capability:

  ```jsonc
  // split.json — write it with the Write tool
  { "builds": [
    { "title": "Move existing baskets into carts",
      "note": "**Capability:** every basket saved before carts existed opens as a cart.\n**Walkthrough:** open an old account; its basket is there as a cart.\n**Stacks on:** Save a cart.",
      "reason": "verify", "why": "the basket migration must be checked on production data first",
      "tickets": ["TICK-14", "TICK-15", "TICK-16"] }
  ] }
  ```

  ```bash
  jt post /api/projects/$P/run-plan/split @split.json | jq '{graph: .graph.key, stays: .source.open, builds: [.builds[] | {project: .project.key, moved}]}'
  ```

  It makes the project's graph (or uses the one it is in), gives each later
  build its own project chained after this one, and moves the tickets. A 400
  lists what doesn't hold (`data.problems`: a ticket in progress or with a PR
  open, a blocker pointing at a later build, nothing left behind) — fix the
  cut; if the fix moves tickets the human didn't see, ask again first. Then
  read the open tickets again (§1): this project now holds only the first
  capability, and that is what you plan. The later builds are not yours: plan
  nothing for them, cut no branch, move on into nothing — each waits for the
  human's Move on and its own Build button.
- **Keep one build** → plan the whole project as it is.
- **Other** (their own cut, in their words) → rework it as they say. When
  what you would POST is exactly what they described, apply it; when you had
  to change it (a blocker, a ticket that can't move), ask once more with the
  new cut.

A project that already sits after another build in a graph was cut when its
plan was approved (`jt get /api/projects/$P/graph`): propose again only when
it plainly holds two capabilities. When your hand-off says the graph's run is
planning this build and nobody is at the keyboard, ask nothing and propose no
split: the cut into builds was settled when the ticket plan was approved.
Plan every open AFK ticket as it stands. No HITL ticket's questions are asked
now, so every one stays HITL and follows §4's rule for those: left out and
named in your closing line, unless it blocks AFK work. The plan has no gate.

Done when the project holds exactly one capability's work.

## 4. Shape the steps

- **Implement steps** hold tickets that can run side by side: disjoint areas,
  no open blocker among them.
- **Concurrency rule — at most 4 sessions at once in a step.** Too many
  sessions at once slow every one of them down. An orchestrator counts as one
  session whatever its budget, and each orchestrator works 2 tickets at once
  (`budget` is always 2 — a 1 is lifted to 2 on save; one subagent at a time
  is pure overhead). An implement step takes one of three shapes:

  | Shape | Own-agent tickets running | Orchestrators |
  | --- | --- | --- |
  | own agents only | up to 4 at once | 0 |
  | mixed | up to 3 at once | 1 |
  | orchestrators only | none — not one solo ticket | 2 |

  Never more than 2 groups in a step; with 2 groups, every ticket of the step
  is in one of them (the validator refuses a solo ticket beside two
  orchestrators; a third group is folded into the second on save; a budget
  over 2 is clamped).
- **A group needs four or more tickets.** Fewer is a `problems` entry: run
  them as own agents instead (a step of 3 own agents is cheaper and faster
  than an orchestrator over the same 3). If some of a group's tickets are
  already finished when the step starts, the engine counts what is left and
  runs a group that has shrunk under four as own agents — so size groups by
  the work that will actually be open when the step runs.
- **A step is a queue.** It may hold more tickets than it can run at once:
  `tickets` is the dispatch order, and the engine starts the next own-agent
  ticket as a session frees (the 5th of five solo tickets starts when one of
  the first four finishes; beside an orchestrator, the 4th starts when one of
  the first three does). **You choose the order** — that is the ordering
  rule, and it is yours, not a fixed "own agents first": put the heavy or
  long-running tickets first so they don't tail the step, the ones whose
  area the others touch least last, and the step's orchestrator group where
  you like. Dependencies never ride on queue order: an open blocker still
  needs its own earlier step with a merge between (next bullet).
- **Blockers**: a ticket's open blocker must sit in an **earlier** implement
  step with a **merge** step between them — the validator refuses anything
  else. Layer the blocker graph: everything unblocked first, then what it
  frees, a merge between each layer.
- **Merge after every implement step** — that is the default — and before
  every review (a review reads the integration branch). Every ticket branch is
  cut from the integration tip of the moment, so two implement steps with no
  merge between them build side by side on a tip that lacks the other's work:
  one run that put four steps before a single merge had 12 of 19 PRs conflict
  and a 38-minute sweep. Leave the merge out between two implement steps only
  when you have checked that the second step's tickets touch none of the
  files the first's do. The merge sweep also checks the merged tip (tickets
  run only the checks their own change needs), so a merge is where breakage
  between tickets is caught and fixed before the next step builds on it —
  how much it checks is yours to set (next bullet).
- **Set each merge's tip check: `full` or `light`.** Where the merges go is
  decided by blockers; how much each one checks is decided by risk, and the
  two don't come at the same pace. `full` runs the codebase's whole pre-PR
  gate on the merged tip — every suite, the same cost whether one small PR
  landed or ten (§1 measures what it costs here). `light` runs
  only lint, typecheck and the merged PRs' own tests, filtered down to the
  files they touched — a minute or three. A light merge defers the gate, it
  never drops it: a failure only a whole suite sees is found at the next
  full sweep — the run's end at the latest — and pinned on the PRs that
  landed without one. **When in doubt, `light`**: a mid-plan merge is `light`
  unless the next step builds on behaviour that only a whole suite proves.
  Write one line of why in `verifyWhy`. A mid-plan merge needs `full` when
  a later step builds on one of these, landed in it:

  - a migration or a schema change;
  - a changed shared contract — an API, a type or a module interface — whose
    callers sit outside the merged PRs' own files, so their tests don't run
    in a light check;
  - a dependency or lockfile bump, or build, test or CI config;
  - a `heavy` or `risk: high` ticket that changed behaviour across modules.

  How many PRs meet in the merge, or how long ago the last full sweep was,
  is no reason by itself.

  Two are **light whatever you write** — the floor. The merge a review reads
  (the next step but gates is a review): reviewers find what a full gate
  would, and the review's last fix merge runs the full gate — or, when the
  review leaves nothing to merge, one gate sweep does. And the plan's last
  merge: the run's end runs the full gate, in the engine's own final review
  or in one gate sweep before the push. A review's architectural fixes merge
  light too, as its regular pass follows them, and a merge of a red tip's fix
  tickets runs only the suites that failed plus check. `PUT …/run-plan`
  answers `merges: [{stepId, verify, asked, floor}]` — what each will run
  (`floor`: `review`, `last` and `codebase` all → light).

  **Read the codebase's ceiling first:** `jt get /api/repos | jq --arg r
  "$(jt project $P | jq -r .repo)" '.repos[] | select(.path == ($r |
  sub("^~"; env.HOME))) | .verifyCeiling'`. `light` means the operator has
  ruled out whole suites in this codebase: every merge runs light, the
  last one included (`floor: codebase`), and no full sweep comes anywhere.
  Then set every merge `light`, say so in `verifyWhy`, skip the list
  above, and place merges by blockers alone.
- **Tickets that edit the same file don't run side by side.** Each added row
  in a register (an ADR index, a guard list, a route table, the same
  paragraph of `CLAUDE.md`) conflicts with the next at merge. Put such
  tickets in one orchestrator lane or in successive steps — the queue order
  inside a step does not serialise them — or say in each ticket which row,
  number or section is its own.
- **Reviews are for drift and breakage, not polish.** Reviewing after every
  step breeds out-of-scope work. Guidance, not law — scale it to the project:
  on a large board, two or three implement steps and roughly ten landed
  tickets between reviews; on a small one, none at all. Place reviews
  **between slices only** — after an implement step and its merge, before
  the next slice builds on it — never as the plan's last step: the engine
  ends a finished build (no AFK ticket left open) with its own whole-branch
  review, architectural pass first, before the push, and the Run setup tab
  draws it after your last step. A review you put at the end would read the
  same branch twice. End the plan with its last merge. Reviewer count 2 (3–4 only for a slice where disagreement is likely).
  Pick the reviewers' effort by how technical the slice was: `low`/`medium`
  for routine work, `high` for a slice that changed contracts or concurrency.
  Turn on the architectural pass (`review.arch`) only after a slice that
  introduced or reshaped a module boundary.
- **HITL tickets** are never dispatched. The run waits on one only while AFK
  work is blocked by it: it sets the ticket and that work aside, does every
  other step, and waits after the last one. One that blocks no AFK work holds
  nothing: the run ends with it still open. Runs have sat for hours waiting on
  a question nobody saw, so before you shape any step, settle each open HITL
  ticket (next paragraph): most only need the human's words, and you collect
  those now. Only a ticket that needs a **hands-on act** stays HITL — a
  manual test on a device, a login or a secret, a purchase, a call to a
  person, a deploy only they may run. Paused tickets stay out.

  **Ask a HITL ticket's word answers during the build.** For each open HITL
  ticket, read what it waits on (its description, acceptance criteria and
  comments). When the human can unblock it by *saying* something — a choice
  between options, a name, a value, a yes or no, a priority — ask it with the
  `AskUserQuestion` tool: one call per ticket (up to 4 questions in it), the
  `header` the ticket key, each `question` standing on its own (name the
  ticket and what the answer changes), 2–4 concrete options with your
  recommendation first and marked `(Recommended)` — the tool adds **Other**
  for an answer in their own words. Wait for the answer, then:

  ```bash
  jt comment TICK-n "**Answered while building the run plan:**
  - <question> — <answer>"
  # labels are replaced wholesale: swap hitl for afk, keep the rest
  jt set TICK-n labels="$(jt show TICK-n | jq -r '[.labels[] | if . == "hitl" then "afk" else . end] | unique | join(",")')"
  ```

  A ticket titled `Figure out: …` is the human's whatever its label: retitle
  it without the prefix too (`jt set TICK-n title="…"`), so its agent
  records the decision from your comment. Now it is AFK: weigh it and
  predict it (§2) and place it like any other. When the human can't answer
  yet, or the answer turns out to need their hands, it stays HITL — say
  which in your closing line.

  **Leave a ticket that stays HITL out of the plan, and name it in your
  closing line** (§6). The run then goes to its final review and its push,
  and the ticket stays open for the human. With no AFK work left to place,
  write no plan: report back (§6), naming the tickets.

  **One exception: it blocks AFK work.** When an open AFK ticket is blocked
  by the HITL ticket, directly or through another ticket, the HITL ticket
  goes last: first every step of work it does not block, then an implement
  step holding the HITL ticket, then a step with the tickets it blocks — a
  merge between them, as for any blocker. The run waits once, with
  everything else done.
- **Gates are the operator's: add no gate step and propose none.** A plan
  holds one only when the operator put it there: a gate already in the saved
  plan (§1's `runPlan`), or one they asked for in the hand-off or on the
  project. Keep it where they want it, as
  `{ "id": …, "kind": "gate", "note": "<what they check>" }`. A plan for a
  graph's run has none (§3).

## 5. Write the plan

The body is `{ "steps": [...] }`. Every step has `id` (`s1`, `s2`, …, unique)
and `kind`; the rest by kind:

```jsonc
{ "id": "s1", "kind": "implement",                           // MIXED: 1 orchestrator + own agents, 3 of them at once
  "tickets": ["TICK-12", "TICK-13", "TICK-14", "TICK-15", "TICK-7", "TICK-8", "TICK-9", "TICK-10"],   // the QUEUE — own agents start in this order
  "dispatch": { "mode": "orchestrated", "model": "opus", "effort": "high", "budget": 2, "orchestrators": 1 },
  "groups": [["TICK-7", "TICK-8", "TICK-9", "TICK-10"]],   // the orchestrator's group: 4+ tickets, budget 2
  "groupRunners": [{ "model": "sonnet", "effort": "low" }], // per group; null = the step's dispatch
  "runners": { "TICK-12": { "model": "fable", "effort": "high" } },  // a solo ticket's own model/effort
  "predictions": {                                            // one per open ticket of the step, grouped or solo (§2)
    "TICK-12": { "weight": "heavy", "minutes": 45, "risk": "high", "why": "reshapes the store contract three modules read; needs judgment, so Fable" },
    "TICK-7":  { "weight": "light", "minutes": 6,  "risk": "low",  "why": "copy change in one component; Sonnet low under the orchestrator" }
    // … and TICK-13, -14, -15, -8, -9, -10
  }
  // TICK-12, -13, -14 start with the orchestrator; TICK-15 starts when one of them finishes
}
{ "id": "s2", "kind": "implement",                           // ORCHESTRATORS ONLY: two groups, nothing solo beside them
  "tickets": ["TICK-20", "TICK-21", "TICK-22", "TICK-23", "TICK-24", "TICK-25", "TICK-26", "TICK-27"],
  "dispatch": { "mode": "orchestrated", "model": "opus", "effort": "medium", "budget": 2, "orchestrators": 2 },
  "groups": [["TICK-20", "TICK-21", "TICK-22", "TICK-23"], ["TICK-24", "TICK-25", "TICK-26", "TICK-27"]],   // 4+ each
  "groupRunners": [{ "model": "haiku", "effort": "low" }, null]
}
{ "id": "s6", "kind": "implement",                           // OWN AGENTS ONLY: 4 at once, the 5th queued
  "tickets": ["TICK-30", "TICK-31", "TICK-32", "TICK-33", "TICK-34"],
  "dispatch": { "mode": "sessions", "model": "opus", "effort": "high", "budget": 2, "orchestrators": 1 },
  "groups": []
}
{ "id": "s3", "kind": "merge",                                // "verify": "full" (the default) or "light" — §4
  "verify": "light", "verifyWhy": "one medium ticket inside the season module; no later step builds on it" }
{ "id": "s4", "kind": "review", "reviewers": 2, "base": "",       // "" = since the previous review or plan start; "start"; or an earlier step id
  "review": { "model": "opus", "effort": "medium", "arch": null } } // arch: null, or { "model", "effort" } for the architectural pass first
```

Models: `opus`, `sonnet`, `haiku`, `fable`. Efforts: `low`, `medium`,
`high`, `xhigh`, `max`. `mode` follows the groups (any group → orchestrated).
A step without `dispatch` runs on the run's default (`opus` `high`) — set it
on every implement step instead, so the board says what you decided.

```bash
jt put /api/projects/$P/run-plan @plan.json | jq '.problems'
```

The answer's `problems` are what would stop the plan running (a blocker in
the wrong step, a missing merge, a ticket from another project, a solo ticket
beside two orchestrators, a group of fewer than four tickets). The rest of the
concurrency rule is applied on save (groups folded to 2, budget set to 2) and the queue is enforced by
the engine — so a step with more tickets than sessions is fine, and the order
you PUT is the order they start. Fix and PUT again until it is `[]`. The draft
saves each time, so the human sees
the board fill. A finished ticket (`done` with its PR open, or `merged`) may
stay in a step: the engine skips it, and a done one's PR is swept by the next
merge — so don't rebuild a plan just because part of it already ran.

## 6. Report back — last

```bash
jt post /api/projects/$P/run-plan/built '{"summary": "<one line: N steps, how the reviews are placed, anything left out — each HITL ticket by key; a split: which builds it made>"}'
```

It answers 400 naming every open ticket that still has no prediction: add
them to their steps' `predictions`, PUT, and report again.

This unlocks the tab. Then reply with a few lines — the steps in order, each
with its shape (own agents / mixed / two orchestrators), who runs what and
why that weight, and why the queue is in that order; which merges run a
light check and which the full gate, and why; which HITL tickets you
asked and relabelled AFK, and which stay HITL and why — left out, or last
because of the AFK tickets they block; after a split, the
builds it made, the reason for each cut and what each waits on — and stop. Don't start the plan;
that's the human's button.
