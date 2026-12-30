# jreview-consensus — a consensus review (§2a–§4)

The rest of the `jreview-consensus` skill for a run whose `consensus` is set:
the auto loop's or a run plan's review of its own diff. You have read the run
and matched the findings (`SKILL.md` §1–§2; on an architecture pass §2a below
stands in for §2). An agreement review does not use
this file — it follows `agreement.md`.

Contents: §2a an architecture pass (no vote) · §3 the in-scope findings, which
jTicket files · §3a out-of-scope findings → Pre-deploy or Post-deploy · §4 hand
back, last.

## 2a. An architecture pass — no vote

With `pass: architecture` there is one report and agreement means nothing.
Instead:

You file nothing here either: every finding you keep is handed back in §4's
POST, as §3 describes, with one more field — its `kind`:

- Every finding with `**Category:** architecture` is **mandatory**
  (`"kind": "mandatory"`, `"category": "architecture"`): jTicket files it on
  `consensus.projectKey` as an AFK `task` (labels `afk`, `jreview`,
  `review:architecture`, `severity:…`, `category:architecture`,
  `auto-loop:<n>`; no `blockedBy`). The loop implements and merges these
  before the regular reviewers run.
- **A proven bug is mandatory too**, whatever its category: a finding of
  `medium` severity or higher that describes a wrong outcome, and whose proof
  is in the report (a command and what it printed, or the lines that take the
  scenario from its input to that outcome) or in the lines you read yourself
  in this checkout. Send it with `"kind": "mandatory"` and its own category,
  and put the proof in its `description`. Filed as advisory, nobody would fix
  it. A `low` one, or one with no proof, stays advisory.
- Every other finding with `**Category:** technical` is **advisory**
  (`"kind": "advisory"`, `"category": "technical"`): jTicket files it as a
  HITL `task` the loop leaves alone (labels `hitl`, `jreview`,
  `review:advisory`, `severity:…`, `category:technical`, `auto-loop:<n>`) on
  the loop's project, never a standing one. The human decides later.
- **Matching**: an earlier architecture pass — a slice review's — may have
  left the same decision open. jTicket matches each finding against the
  project's OPEN tickets **of its own kind** (mandatory against
  `review:architecture`, advisory against `review:advisory`) by title and
  file, and updates the one it matches (`finding.reviews` gains this review,
  a comment carries how you put it) instead of filing a duplicate. For the
  ones only a reader can tell are the same, read them and send the ticket's
  key as `ticketKey`:

  ```sh
  jt ls projectId=<consensus.projectKey> --json \
    | jq '[.[] | select((.labels | index("review:architecture") or index("review:advisory")) and (.status == "todo" or .status == "in_progress")) | {key, title, labels, description}]'
  ```

  A ticket of the other kind is never matched, whatever `ticketKey` says.
- Each finding's `description` is §3's, standing on its own.
- Drop a finding only when the code shows it plainly wrong; say so.
- `considered` = every finding in the report; `kept` = the mandatory ones.
- The answer's `ticketKeys` are the **mandatory** tickets only — the advisory
  ones (`tickets.advisory`) exist in jTicket but are not the loop's to fix.

## 3. The in-scope findings — jTicket files them

You don't file the agreed **in-scope** findings yourself: you hand them back
in §4's POST, and jTicket files each — but a question for the operator, below — as an AFK
bug ticket on `consensus.projectKey` (labels `afk`, `jreview`, `review:finding`,
`severity:…`, `category:…`, `auto-loop:<consensus.loop>`; no `blockedBy`, so
it lands on the loop's frontier) — **or**, when the project already holds an
OPEN `review:finding` ticket for the same problem, updates that ticket
instead and files nothing new: its record notes this review, and a comment
carries how you put it this time. That is what keeps a later review (the
whole-build review at the end of a run) from re-filing what a slice review
left open. A finding whose earlier ticket is finished gets a new ticket.

jTicket matches by title and file on its own. For the ones only a reader can
tell are the same, read the project's open finding tickets:

```sh
jt ls projectId=<consensus.projectKey> --json \
  | jq '[.[] | select((.labels | index("review:finding")) and (.status == "todo" or .status == "in_progress")) | {key, title, where: .finding.file, line: .finding.line, description}]'
```

When an agreed finding is the same defect as one of them — same root cause
at the same place, however worded — send that ticket's key as the finding's
`ticketKey`. No match → leave it out. Never close, edit or comment on those
tickets yourself.

Each finding you hand back:

```json
{
  "title": "Retry loop never backs off after a 429",
  "severity": "high",
  "category": "correctness",
  "file": "src/client/retry.ts",
  "line": 42,
  "otherFiles": ["src/client/errors.ts"],
  "description": "…",
  "ticketKey": "TICK-41"
}
```

`acceptanceCriteria` is optional: leave it out unless the finding needs
something more specific. jTicket's default depends on the category. For
`docs` it is "The document no longer says what the failure scenario
describes, and the codebase's doc checks pass; add no test that pins its
wording". For any other it is "The failure scenario described above no longer
occurs, and a test covers it". The `description` is the
ticket's text — markdown that must stand on its own, the implementer reads
nothing else:

```
**Severity:** high · **Category:** correctness · **Where:** `src/client/retry.ts:42`

<one sentence stating the defect>

**Failure scenario:** <input/state → wrong outcome>

**Suggested fix:** <what to change>

**How each reviewer put it:**
- Reviewer 1: <their claim, one line>
- Reviewer 2: <their claim, one line>

---
Agreed by every reviewer in review [<title>](https://jticket.local/reviews/<key>) — reports: [reviewer 1](https://jticket.local/e/<docKey1>) · [reviewer 2](https://jticket.local/e/<docKey2>).
```

**Group them before you hand them back.** Each finding becomes one fix
ticket, and fix tickets on one file collide: run side by side they 409 at
the merge, and the merge session ends up writing code that no implementer or
reviewer saw. So, with the agreed in-scope findings in hand:

1. Sort them by the file in their **Where:** line.
2. Findings on the **same function** (method, hook, composable, component)
   become **one** finding:
   the clearest title covering all of them, the highest severity among them,
   the `file` and `line` of the first, and a description whose **Failure
   scenario** section lists every one of them, each as its own bullet (with
   its line), so the one implementer fixes them all. Keep each reviewer's
   words under **How each reviewer put it**. When one of them matched an
   open finding ticket, send that ticket's `ticketKey`; when several matched
   different open tickets, keep those findings apart — one per ticket.
3. **Doc-only and comment-only findings** — a stale doc, a wrong comment, a
   misleading name in prose — become **one** finding together, whatever
   files they sit in: category `docs`, the highest severity among them, the
   `file` and `line` of the first, every other file in `otherFiles`, and a
   description listing each one with its own **Where:**.
4. Findings in different functions of the same file stay separate, and so do
   findings on different files whose fixes meet in one. The loop orders them
   for you: a fix ticket that shares any path with an earlier one goes out
   only after that one has merged, so it branches from the new tip. It knows a
   ticket's paths from `file` and `otherFiles` alone. So when a fix has to
   change other files too — the caller and the callee of one contract, a type
   and its reader, a rule and the page that states it — list them in
   `otherFiles`. Never set `blockedBy` for that — the loop does the ordering.

**A bug that an architecture pass left advisory** may have an open
`review:advisory` ticket. A finding never matches that one: hand the bug back
as a finding of its own, and say in its `description` that the fix closes
TICK-n too, so the implementer marks both done.

**A question only the operator can answer is not a fix.** The reviewers agree
that something is off, but no code, spec or recorded decision says which way
is right: the change rests on somebody's reading of the ticket, and each
answer leads to a different change. Hand it back as a question, apart from
the findings you group:

```json
{
  "kind": "question",
  "title": "Does the task check in to Sentry while its settings are off?",
  "severity": "low",
  "category": "spec",
  "file": "server/tasks/reset.ts",
  "line": 30,
  "description": "…",
  "question": {
    "ask": "With the settings off, should the task still send its Sentry check-in?",
    "answers": [
      { "answer": "Yes, keep the check-in", "changes": "Nothing in the code; the ADR records it as your decision." },
      { "answer": "No, stay silent", "changes": "The sweep adapter gets a disabled reason, and a spec covers it." }
    ]
  }
}
```

jTicket files it as a HITL `decision` ticket labelled `review:question`, the
question and its answers first, and no agent is ever sent to it. It takes two
answers or more, each with what it changes (400 otherwise). Leave
`acceptanceCriteria` out. When part of the finding is wrong whatever the
answer, hand that part back as a finding of its own. Before you ask, read
what was asked before: an open one is matched like any finding
(`ticketKey`), and one already answered, in its `resolution`, is not asked
again.

```sh
jt ls projectId=<consensus.projectKey> --json \
  | jq '[.[] | select(.labels | index("review:question")) | {key, title, status, description, resolution}]'
```

No agreed in-scope findings → nothing to hand back here.

### 3a. Out-of-scope findings → Pre-deploy or Post-deploy

The loop fixes only what the slice set out to do; out-of-scope findings
would pull it off task. They go into the codebase's two **standing
projects** instead — one static place per codebase, never a project per
build. Get them (the call makes them when they aren't there):

```sh
jt post /api/projects/standing '{"repo": "<repoPath>"}' | jq '{pre: .predeploy.key, post: .postdeploy.key}'
```

**You decide which of the two each finding goes to**, by one question: would
it be wrong to deploy again without settling this?

| Goes to | When | Examples |
| --- | --- | --- |
| **Pre-deploy** | yes — it is a defect in code that is live or goes live with the next deploy | a bug a user can hit, a security or data-integrity hole, existing behaviour broken |
| **Post-deploy** | no — it can wait until after the next deploy, or can only be done once this work is live | debt, a refactor, hardening, a cleanup, a missing test for behaviour that works, a nice-to-have |

Unsure → Post-deploy. Nothing there is forgotten: its open tickets become
due when the next deploy is marked as gone out, and they hold the audit
after that until they are closed.

A Pre-deploy finding that is a **suspected** bug — the reviewers agree it
looks wrong, nobody showed it failing — also gets the label `reproduce`: it
is handed to `/jreproduce` first, and becomes a fix ticket once a failing
test proves it. One the reviewers demonstrated needs no `reproduce`.

Then file them yourself — write the JSON to a file and post it:

```json
{
  "tickets": [
    {
      "title": "…",
      "type": "bug",
      "project": "<the Pre-deploy or Post-deploy key>",
      "labels": ["afk", "jreview", "review:follow-up", "from:<projectKey>", "severity:…", "category:…"],
      "description": "…",
      "acceptanceCriteria": ["The failure scenario described above no longer occurs, and a test covers it"]
    }
  ]
}
```

For a finding of category `docs`, the criterion is §3's `docs` one instead.

```sh
jt post /api/import @tickets.json
```

`from:<projectKey>` names the build the review was of (`from:PROJ-7`). The
description is §3's, with a first line saying which review and project it
came from (no `auto-loop:<n>` label). `type` is `bug` for a defect and `task`
for the rest. These keys are **not** in §4's POST.

Before filing, read what is already open in the project you chose
(`jt ls projectId=<key> label=review:follow-up`): a finding that matches an
open ticket there adds a comment to it (`jt comment`) instead of a duplicate.

## 4. Hand back — last

This POST flips the review to *ticketed*, which is what the auto loop waits
on, so send it last — after the out-of-scope tickets (§3a) exist. A regular pass sends
its in-scope findings (§3), most severe first; write the JSON to a file with the
Write tool — never a Bash heredoc, which is refused when its text names a denied
command:

```json
{ "findings": [ { "title": "…", "severity": "high", "category": "correctness", "file": "…", "line": 42, "description": "…" } ], "considered": 9, "kept": 2 }
```

```sh
jt post /api/reviews/<key>/consensus @consensus.json
```

The answer's `ticketKeys` are the loop's fix tickets (a question's is among
them, but it is the operator's and is never dispatched), and `tickets: {created,
matched}` says which were filed new and which open tickets were updated.

An architecture pass (§2a) sends every kept finding, mandatory and advisory,
each with its `kind` — `{"findings": [{"kind": "mandatory", "category":
"architecture", …}, {"kind": "advisory", "category": "technical", …}],
"considered": 9, "kept": 1}`; the answer's `tickets.advisory` names the
advisory ones, which stay out of `ticketKeys`. A regular pass's findings
carry no `kind` but `question` (§3); the others are refused there.

Zero agreed findings is a normal outcome — POST `{"findings": [],
"considered": <n>, "kept": 0}` so the loop moves on.

Then reply with one line — "N considered → M agreed → tickets … (U updated, K to Pre-deploy <key>, L to Post-deploy <key>)"
plus the review's URL (`https://jticket.local/reviews/<key>`) — and stop. Don't implement
anything; the auto loop dispatches the tickets. The review watcher closes this
pane (and the reviewers') once you've gone idle.
