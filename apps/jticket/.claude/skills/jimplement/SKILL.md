---
name: jimplement
description: Implement a jTicket ticket — claim it, build it in a worktree, open its PR and record the outcome on the board.
disable-model-invocation: true
argument-hint: "[TICK-n]"
---

# jImplement

`/implement`, driven by [jTicket](http://localhost:43000). The tickets are the spec: read
the work from the board, claim it before touching code, build it, and write the outcome
back so the next session — or another human — can see what happened without reading the
diff.

This skill **does** the work. If the way to the destination isn't clear yet — decisions
still open, questions to resolve — that's `/jplan`, not this. If there's no
breakdown at all yet, that's `/to-jticket` in tickets mode first.

Who runs it: a person typing `/jimplement [TICK-n]` (or a project key, or nothing),
jTicket's herdr buttons, its auto loop and run plans. An orchestrator's subagent, and a
One session batch, read this file by path instead.

**The hand-off is short on purpose.** jTicket types one line: the ticket, its branch, the
kind of PR, and who dispatched it. Everything else is in this file and on the ticket —
the acceptance criteria included, which you read in §3. If the line ends with
"This hand-off continues: run `jt get /api/handoffs/…`", run that first: it is the rest
of the same message.

## Connect first — always

```bash
jt projects >/dev/null && echo up || echo down
```

If it is **down**, tell the user and stop: the board is the only source of the work, and
the server starts when they ask for it. jTicket is
`apps/jticket` of the jSuite checkout (`jsuite root`); `jsuite status`, then `jsuite start`
(starts every app).

Every call below goes through `jt` (on PATH after `./jsuite setup`; else
`bin/jt` in the jSuite checkout; `jt help`), every endpoint included. It
prints a ticket or project as JSON — `jt set` too, the ticket as updated — and lists
(`jt ls`, `jt prs`, `jt projects`) as tab-separated rows (`--json` for raw, which is what
`jq` needs), reads a
field from a file with `field=@file.md`, and reaches any endpoint without a verb as
`jt get|post|patch|put|delete PATH [JSON]`.

API reference: the `to-jticket` skill's [reference/api.md](../to-jticket/reference/api.md).
Markdown dialect for anything you write into a description or resolution: the `to-jdoc`
skill, [SKILL.md](../to-jdoc/SKILL.md).

## 1. Choose the ticket

The user invokes with a ticket key, a project key, a name, or nothing at all.

```bash
# they named a ticket
jt show TICK-7

# they named a project — take the first frontier ticket, in key order
jt ls projectId=PROJ-2 frontier=true --json | jq '.[0]'

# they named nothing — show the board and ask which project
jt projects
```

The **frontier** is `todo` + unblocked + unclaimed + takeable on this machine (on a
shared project the peer's tickets are read-only here, so they never surface), and jTicket
computes it for you.
Start only tickets whose `blocked` is `false` — a blocked ticket's blockers hold facts you need. If the
frontier is empty but tickets remain, say so and stop; something is blocked or claimed.

A ticket's `type` says what kind of work it is (`story`, `task`, `bug`, `review`,
`verification`, `research`, `decision`, `docs`); its agency is a tag in `labels`.
A **`hitl`** ticket needs the human in the loop. Confirm they're here for it before
claiming, and leave their side of it to them. Put its questions to them **in this
terminal** (`/grilling`) — they come to the herdr pane to answer. **`afk`** tickets you can take cold. A
**`prototype`**-tagged ticket is throwaway work that stays on its branch — build it to
answer its question, with no PR and no merge.

## 2. Claim it — before any work

Assignee first, so a concurrent session skips it. The assignee *is* the claim.

```bash
jt set TICK-7 assignee=claude status=in_progress
```

## 3. Load the context

- The ticket's `description` (what to build) and `acceptanceCriteria` (when it's done).
  Read every criterion **verbatim** before the first edit: they are what the work is held
  to and what the resolution proves, one by one (§5). A ticket that lists none is held to
  its description — say in the resolution what you held it to.
- The ticket's `comments` — the human leaves direction there before handing a ticket
  over. A comment can narrow, extend, or override the description; if a comment and the
  description conflict, the newer comment wins (ambiguous → §5, "A choice nobody settled").
- The `resolution` of every ticket in its `blockedBy` — that's where the decisions this
  ticket rests on were recorded.
- Any doc the description links. `/api/docs/DOC-n` is only the tracker record; the
  content lives in the shared document pool:
  `jt get /api/documents/$(jt get /api/docs/DOC-n | jq -r .documentKey)`.
- **A slice report**, when the hand-off names one ("Read the slice report DOC-n before
  you start"): `jt get /api/documents/DOC-n`. It is what the previous slice of this
  project built, where, and the decisions it made — build on it.
- **Project variables**, when the hand-off names them (`Project variables: name=value`):
  the worktree guide's "Project variables" section (§4) says what each means for where
  this project's branches and worktrees go. Follow it.

```bash
jt show TICK-7 | jq '{title, description, acceptanceCriteria, blockedBy, comments}'
jt show TICK-3 | jq -r '.resolution'
```

If the ticket contradicts the codebase, or the acceptance criteria can't be met as
written, never reinterpret the ticket quietly. With a person at the pane, **stop and raise
it**. In a session that a run dispatched, decide and record (§5, "A choice nobody settled").

## 4. Build it

### In the codebase's worktree — its way, not a generic one

When the hand-off says "in a worktree", the worktree is made the way **this
codebase** does worktrees. Every codebase differs (deps, env files, ports,
a script of its own), so jTicket keeps each codebase's answer as its **worktree
guide** — ask for it before creating anything:

```bash
REPO="$(jt project PROJ-2 | jq -r .repo)"
jt get "/api/repos/worktree?repo=$(jq -rn --arg r "$REPO" '$r|@uri')" \
  | jq '{state, changed, root: .guide.root, body: .guide.body}'
```

- **`ready`** — follow `body` for where the worktree goes, how it is created,
  set up, run, tested and torn down. Check the ticket's branch out into it (the
  branch jTicket cut, or your own). Take the **cheapest form the guide offers
  that your ticket needs** — most tickets only run tests, lint and typecheck,
  and a guide's slim/test-only form is for exactly that; reach for the full
  form only when you must run the app, a browser, or something the guide says
  the slim form lacks.
- **`stale`** — follow it, but `changed` names files that moved since it was
  written; adapt where they disagree and say so in your report.
- **`missing`** — no guide yet: a plain `git worktree add` next to the repo,
  set up the way the repo's `CLAUDE.md`/`AGENTS.md` says. Tell the human the
  codebase has no guide (Codebase settings → Worktrees → Run kickoff).

**To see the change running, never start, stop or restart the live app.** Run it from
your worktree the way the guide says, or the repo's `CLAUDE.md` where the guide is silent.

Tear down the way the guide says once the PR is open — unless the hand-off
says otherwise. The PR holds the commits, so anything still uncommitted in the
worktree is disposable: use the guide's forced form rather than leaving the
worktree behind (a refused non-interactive teardown is not a reason to skip
it). Keep the branch — the merge sweep deletes it after merging. If teardown
fails anyway, name the path in your report. Build only in the worktree.

Standard `/implement` discipline, plus the project's own conventions — **before the
first edit**, read the repo's `CLAUDE.md`/`AGENTS.md` (and the one nearest each path you
will touch) and invoke whatever skills it names for the layers you're touching. If you
are reading this file by path because the hand-off reached you as pasted text, it is this
skill's invocation all the same: follow this file directly — don't call the Skill tool
for `jimplement`.

- Use `/tdd` where possible, at pre-agreed seams.
- Typecheck regularly; run single test files as you go.
- Scope the change to the ticket. Work you discover that belongs to a *different* ticket
  goes on the board (§6), not into this diff.
- Once done, use `/code-review` to review the work — unless the hand-off comes from an
  orchestrator (jTicket's orchestrated auto loop), which spec-checks it instead.
- **The order of checks is fixed**: the specs for the files you touched, lint and
  typecheck while you work → commit → `/code-review` → apply its fixes → only then the
  codebase's full pre-PR gate, **once**. Review almost always changes the tree, so a
  full run started before it is a run you repeat — and on a loaded machine each full run
  queues for minutes.
- **A codebase that never runs a whole suite** (the hand-off says so: "This codebase
  never runs a whole test suite" — its `verifyCeiling` is `light`): wherever this skill, the codebase's docs or the ticket's
  criteria say the full gate or a full run, run lint, typecheck and the tests of the
  files you touched, filtered to them, the way the worktree guide says. No exceptions.
- **Dispatched by jTicket's auto loop** (the hand-off says so): skip the full gate
  altogether, unless the ticket's acceptance criteria ask for a full run. The full
  gate runs on the integration branch later in the run, before it ships; the merge that
  lands your PR usually runs only a light check. A red integration tip becomes a fix
  ticket. Your checks are the ones your change needs. This takes precedence over a
  codebase rule that asks for the full gate before every PR.
- **A check that is running is never cut short.** Wait for it — in the foreground, or by
  ending your turn until its notification arrives. Never stop it, skip it, or tear down
  the worktree under it to close the ticket sooner; never file a ticket whose only job
  is to run a check.

### Contracts and stubs

`CONTRACT-STUB(TICK-n)` in the code marks a body that TICK-n will write: the seam around
it is settled, and others are building against it now. What it means for your ticket:

- **You write the contract** (the ticket says so): write each seam exactly as the ticket
  has it, with a stub behind it that compiles, returns the right shape or throws, and
  carries the mark with the ticket that replaces it. Every existing test still passes.
- **You build a lane**: replace the stubs marked with your ticket and take each mark out.
  Leave the others: a sibling is writing them at this moment. Change only files the
  contract gives your lane. You may **add** to a seam — an optional field, a new function
  — and say so in the pull request. **Changing or removing** part of one breaks the lanes
  beside you, and the human approved it: file it as a question (below, "A choice nobody
  settled") and build what you can on the seam as it stands.
- **You bring lanes together**: the lanes are merged already. Replace every stub left
  (`git grep -nE 'CONTRACT-STUB\(TICK-[0-9]+\)'` finds none), then run the contract's **Fit** checks.

### A failing test: the retry rule (Gate health)

Any check — a whole run or a filtered one — that fails on a test is retried the same
way. The codebase's **known flakes** — the unsolved test issues Gate health lists — are
one call away; look before you decide a failure is yours:

```bash
jt get "/api/gate-health?project=PROJ-2&figures=0" | jq '[.issues[] | {key, kind, file, test, status}]'
```

Knowing a test is flaky excuses nothing: rerun it as below, and report each sighting.

1. **Rerun the failing test's file alone**, up to **three** times — unless the codebase's
   own gate already reruns failed files alone and prints a verdict (`failed alone`,
   `passed alone`): that verdict stands, so rerun nothing by hand. Passed alone is a flake
   (2), failed alone a real failure (3).
2. **It passes on a rerun → a flake.** Report it, then carry on as if it had passed:
   ```bash
   jt flake TICK-7 file=apps/web/tests/cart.test.ts test="cart > adds an item" \
     reruns=1 gate=test error=@/tmp/cart-fail.txt   # prints the issue's key, GI-n
   ```
   `gate` is `test`, `e2e`, `lint`, `typecheck`, `guards` or `build`. A timeout is
   `kind=timeout`; an infrastructure failure — a database not up, a port taken — is
   `kind=infra suite=<the suite>` with its `error`, no file needed. Report every one,
   known or not: a known flake excuses nothing, and each sighting is what Gate health
   counts.
3. **Still failing after the third rerun, or failed alone → a real failure.** Fix it
   before you finish, whether or not your change caused it, and report no flake. If Gate health already
   lists that test (the call above), say it is fixed:
   ```bash
   jt flake fixed TICK-7 GI-4 pr=PR-12          # or: jt flake fixed TICK-7 file=… test="…"
   ```

Gate health (`https://jticket.local/gate-health`) is where these land; nothing there is
pushed at anyone, and filing a ticket for one is the operator's call.

### Commits and the PR

Every commit subject **starts** with the key that owns the branch, so the board key is
readable from `git log`, from the PR list, and from a squashed merge subject:

- **A ticket branch** — one ticket's work — takes the **ticket** key:
  `TICK-7 feat(cart): persist across refresh`.
- **An integration branch** — the shared branch several tickets in a project land on
  before a final integrate-and-verify — takes the **project** key:
  `PROJ-2 feat(cart): migrate the checkout call sites`.

The same prefix goes in the PR title, and it is the branch's prefix, not the prefix of
whichever ticket you happen to be on: opening a PR from an integration branch titled
`TICK-9 …` hides the fact that it carries the whole project. Name the branch to match
(`tick-7-persist-cart`, `proj-2-cart-migration`).

Only open a PR when the user asks for one — and note **which kind** they asked for:

**A LOCAL PR** ("local PR", "PR in jticket", or the hand-off prompt says so) is jTicket's
own review unit: ticket branch → integration branch, merged by jTicket with a squash —
**everything stays on this machine — no push, no `gh`**. On a **PR review project** the
hand-off calls the ticket "a PR review finding": the integration branch there is
`jreview/pr-<n>`, the never-pushed local mirror of someone's pull request, so the fix is
a local PR onto that mirror and the pull request itself is never touched. A finding
ticket that still calls itself "a record, not work" predates local fixes — fix it. The prompt usually names the branch
jTicket already cut (`on the existing branch tick/TICK-7-…`); work on that branch. If it
doesn't, cut one first:

```bash
jt branch TICK-7
# → { "branch": "tick/TICK-7-persist-cart", ... }  (off the integration branch, local only)
```

**The order is fixed: commit → open the PR → mark the ticket `done`, last.** A `done` ticket on a local-PR hand-off means "its PR exists and is ready to merge"
— jTicket's auto loop starts the merge sweep the moment every ticket is `done`, and a PR
that lands a few seconds later is skipped: never merged, never reviewed.

1. **Commit** the work on the ticket branch.
2. **Open the PR** as soon as there is committed work to show. The description becomes
   the squash commit body, so write it like one:

   ```bash
   jt post /api/prs '{ "ticket": "TICK-7", "description": "Persists the cart via localStorage; survives refresh." }'
   ```

   Check the response carries a PR `key`. If the call fails, the ticket is **not**
   finished — fix what it complains about and open it again. Mark `done` as the last call,
   after the PR exists.
3. **Keep working if there's more to do.** An open PR is not a finished ticket. The PR
   follows the branch, so further commits on it — review fixes, remaining acceptance
   criteria, a red test — land in the same PR, one PR per ticket. The ticket stays
   `in_progress` throughout. Reword the description (`PATCH /api/prs/PR-n`) if the change
   grew.
4. **Mark the ticket `done`** (§5) only once the PR is open **and** the work is complete —
   acceptance criteria met, your checks green and none still running. That PATCH is the
   last step. Under an
   orchestrator, the orchestrator marks it done after its spec check: your last step is
   the report back.

If the ticket turns out to need no code change (already fixed, invalid, investigation
only), there's nothing to merge: skip the PR — record why in the resolution
and mark it `done`.

Do **not** merge it yourself — the merge button is the human's. Merging moves the ticket
to `merged` and deletes the branch; a conflicted merge marks the PR `conflicted`, and the
fix is to rebase the ticket branch onto the integration branch and let them retry.

**A GITHUB PR** (they said "PR to master" / "PR to the integration branch") goes through
`gh` as before. List every ticket the branch closes in the body, by key and title with
its jTicket URL, and check that each of those tickets is recorded (§5) before you push:

```bash
git commit -m "TICK-7 feat(cart): persist across refresh"
gh pr create --title "TICK-7 Persist the cart across refresh" --body-file body.md
```

with `body.md`, written with the Write tool outside the checkout:

```markdown
Closes TICK-7 — Persist the cart across refresh
http://localhost:43000/tickets/TICK-7
```

## 5. Record the outcome

Write the answer back **before** reporting to the user. The resolution is what a future
session reads instead of the diff. Anything that isn't the final answer — a question for
the human, a mid-flight progress note, why you're handing the ticket back — goes in a
**comment** under your own name:

```bash
jt comment TICK-7 "AC 2 can't be met as written — the cart API has no totals endpoint. Handing back."
```

```markdown
## What was built

<two or three lines: the shape of the change, in the domain's language>

## Where

- `path/to/thing.ts` — <what it does now>

## Proof

1. <criterion 1, verbatim> — `tests/cart.test.ts` "survives a refresh": removed the
   `localStorage.setItem` call it serves, saw it fail, put it back.
2. <criterion 2, verbatim> — typecheck: `CartState` no longer accepts `null`.

## Left

- <criterion with no proof, verbatim> — why it has none → TICK-9 (the follow-up).

## Notes

<decisions taken while building that a later ticket depends on; anything deferred>
```

**Every acceptance criterion gets a proof in the resolution** — each one quoted verbatim
from the ticket. Name the spec or check that proves each one. A spec proves a criterion only once
you have seen it fail without the code: remove the line it serves (or revert the
change), run it, watch the case fail, and restore the line. A spec that still passes
with its code removed proves nothing — fix it before you claim the criterion. A
criterion you can't prove that way goes under **Left**, with the reason, and becomes a
follow-up ticket (§6) named beside it. Leave out **Left** when nothing is left.

**A criterion about a document's text is proved without a spec.** For a wording fix
(category `docs` on a review finding), quote what the document says now and run the
codebase's doc checks. Never write a test that pins the wording: it proves nothing, and
the next edit has to delete it.

### A choice nobody settled: decide, record, do not ask

This is the rule of every session that a run dispatched: the hand-off says "Dispatched by
jTicket's auto loop", or an orchestrator sent you. Nobody is at the pane. A session a
person started, and a **`hitl`** ticket the human launched, ask in the pane instead.

A choice is yours when the ticket and its decision docs do not settle it, or cannot be
followed as written, and another answer would build something else. **Take the option you
would recommend, at once.** Product direction is included: what a feature does or is
called. Record it as a comment on the ticket, in this form, and put the same lines in the
pull request's description:

```bash
jt comment TICK-7 "**Decided during the run:** the task checks in while its settings are off. Why: <the reason>. The other answer would give the adapter a disabled reason."
```

A detail of the code that changes nothing the ticket talks about is only a line under
**Notes**.

**Three kinds of choice are never yours:**

1. **Hard to undo** — it deletes or overwrites data, changes production, or cannot be put
   back with a revert.
2. **Money, accounts, secrets** — a purchase, a login, a credential, or anything sent or
   published outside this Mac under the operator's name.
3. **Facts only the operator knows** — company details, legal text, contact addresses, real
   names.

In a lane there is a fourth: changing or removing part of an approved contract ("Contracts
and stubs", above).

For any of these, file a HITL ticket with the question and your recommendation, then do
the rest of your work. Name the ticket in the resolution. File no other question this way.
The label lets a review find it and not ask again:

```bash
jt post /api/tickets '{"projectId": "PROJ-2", "type": "decision", "labels": ["hitl", "review:question"],
  "title": "Which address do the receipts go out from?",
  "description": "**Question for the operator:** …\n\n- **<answer>** (recommended: <why>) — <what it changes>\n- **<answer>** — <what it changes>"}'
```

**When a part of your ticket cannot go on without that answer**, close your ticket out, in
this order. A run dispatches no ticket twice, so what is left has to be a new one:

1. File what is left as a new AFK ticket in the same project, blocked by the HITL ticket:
   `"labels": ["afk"], "blockedBy": ["TICK-12"]`.
2. Add that new ticket (TICK-13 here) as a blocker to each open ticket that yours blocks, in
   any project:
   ```bash
   ID="$(jt show TICK-7 | jq -r .id)"
   jt ls --json | jq -r --arg id "$ID" '.[] | select(.status != "done" and .status != "merged") | select(.blockedBy | index($id)) | .key'
   jt set TICK-9 blockedBy="$(jt show TICK-9 | jq -r '.blockedBy + ["TICK-13"] | join(",")')"   # each key it printed
   ```
3. Open the pull request of the work that is done, if there is any, and mark your own ticket
   done. An orchestrator's subagent reports back instead: the orchestrator marks it done.

### Close the ticket

```bash
jt set TICK-7 status=done resolution=@resolution.md assignee=claude
```

On the **local PR** path this PATCH comes **after** the PR is open (§4) — confirm it with
`jt prs ticket=TICK-7`
before sending `status:"done"`. Recording the resolution earlier is fine; send it without
`status` until the PR exists.

Only mark `done` when the acceptance criteria are actually met and your checks are green.
If they aren't, and a person started this session, leave it `in_progress` — with its PR
open, if you opened one — record what's left in the resolution, and say so.

**Dispatched by jTicket's auto loop** (the hand-off says so): the loop waits on this
ticket, so it ends `done` and never with a question pending. If
the criteria can't be met, record what's done and what's left in the resolution, file the
remainder as a new AFK ticket in the same project (§6), and mark this one `done` anyway —
with the three steps above when what is missing is the operator's answer.
That is for work that cannot be finished — **not** for a check that is still running or
queued: wait for it. A session that stops with its ticket open is checked in with every
10 minutes ("jTicket's auto loop checking in…") and the choice is yours each time: still
waiting on your own run → say so and keep waiting; finished → PR open, mark it done;
stuck → close it out as above. The loop never closes the ticket of a session that is
still there.

## 6. Advance the board

Building always turns up more than the ticket held. Before reporting:

- **Work you deferred or discovered** → a new ticket in the same project, with `blockedBy`
  set to this one where it depends on it. Send only `tickets` in the import call and
  reference the project by key — import never upserts, so passing the project again duplicates it.
- **A ticket this work invalidated** → update its description, or close it and say why.
- Then confirm the frontier moved:

```bash
jt ls projectId=PROJ-2 --json \
  | jq '.[] | {key, title, status, blockedBy, blocked, frontier}'
```

Report back by **key and title** with the URL — `TICK-7 — Persist the cart` — plus what
the frontier is now. One ticket per invocation: with a person at the pane, ask whether to
take the next; in a session that a run dispatched, stop there.

## Gotchas

- **The Bash tool's shell is zsh, on macOS.** Write `"${B}:path"` with braces
  (`git show "${B}:app/x.ts"`) — `$B:app` reads `:a` as a modifier and mangles the path.
  Quote globs and brackets (`--include="*.ts"`, `'62[78]'`). A command held in a variable
  doesn't split: use a function. There is no `timeout`/`gtimeout`, and a bare `sleep` is
  refused: bound a wait with the command's own flag or a Monitor until-loop.
- **Write file content with the Write tool, never a Bash heredoc** — a heredoc whose text
  names a denied command is refused, and the whole file has to be sent again. JSON for
  jTicket goes the same way: Write it to a file, then `jt post … @file`.
- **`cd` out of a worktree before you remove it** — to the main checkout — or the next
  command fails on a working directory that no longer exists.

- **PATCH replaces arrays wholesale** — `blockedBy`, `labels`, `acceptanceCriteria`. Read,
  append, write back.
- **Refs resolve by id or key only** outside `/api/import` — a title in `blockedBy` or
  `projectId` is silently dropped, no error. GET it back and check.
- **`blocked` / `claimed` / `frontier` are derived on read.** Writing them does nothing.
- **Comments are append-only** — `POST /api/tickets/:id/comments` with
  `{ author, body }`; PATCHing `comments` does nothing. Discussion goes in comments, the
  final answer in `resolution`; anything longer becomes a doc (`POST /api/docs`) linked
  from it.
- **Deletes are unrecoverable** — the store is one JSON file. Delete only a ticket the user
  names by key; anything else you would remove, close with a resolution saying why.
- Other sessions may be working the same project in parallel. Re-read a ticket before
  patching it if time has passed since you loaded it.
