---
name: jreview-consensus
description: Close a consensus review run — hand the findings every reviewer agreed on to jTicket, which files them as tickets (or updates the open finding ticket a finding matches); or, for an agreement review (a PR review project's), verify them adversarially, judge approvability and hand them back as findings, which jTicket files on the PR review project as record-only tickets.
argument-hint: "[KEY]"
disable-model-invocation: true
---

# jreview-consensus

Several reviewers ran independently over the same diff and each published a
report document. Your job is to find the findings **every** reviewer raised:
agreement is the filter. A finding that only some reviewers raised lost the
vote, and its severity and a prover settle it, never your judgment (§2,
"Lost the vote"). You run in the reviewed checkout (cwd), so you can read the
code. Don't add findings of your own.

Argument: the review key.

API: jTicket — the review engine included — through the `jt` CLI
(`jt project KEY`, `jt projects --json`, `jt post PATH JSON|@file|-`, `jt new`,
`jt set` — `jt` alone prints the verbs). Never hand-build curl against :43000.

The run is one of two kinds, and §1 tells you which. Every review belongs to
a jTicket project and its findings always end up as tickets there — the two
kinds differ in who files them and what the tickets are for:

| | **Consensus review** (`consensus` is set) | **Agreement review** (`agreement` is set) |
| --- | --- | --- |
| Who asked | jTicket's auto loop or a run plan — the diff is this loop's own changes | a PR review project's Review tab — the diff is someone else's pull request (or a plan's own Start review — §P) |
| You run on | Sonnet 5.6 high — match and file, don't re-review | Opus 5.6 — you also verify each finding and judge approvability |
| Follow | §2 (or §2a) → §3 → §4 | §A, in place of §2a–§4 |
| Tickets | **jTicket** files one per agreed in-scope finding you hand back (§3) — or updates the open finding ticket it matches — work the loop implements next; an architecture pass's too (§2a); **you** file only the out-of-scope ones, into the codebase's standing Pre-deploy or Post-deploy project (§3a) | **jTicket** files one per finding you hand back (§A5) — the human posts them to the PR or has them fixed locally; a plan review's land on the plan as HITL decision tickets. You file none |
| You write | no document | the consensus document (§A4) |
| You POST | the findings (and any keys you filed) to `/consensus` (§4) — never `/findings` | the findings + assessment to `/findings` (§A5) — never `/consensus` |

## 1. Read the run

```sh
jt get /api/reviews/<key>
```

Gives `repoPath`, `base`, `branch`, `reviewers[]` (`n`, `docKey`, `status`),
`consensus` (`projectKey`, `loop`) — or, instead, `agreement` (`loop`) with
`project`, `pr`, `verify` and
`triage.docKey`: an agreement review, §A; with `subject` (`kind: plan`,
`projectKey`) as well it is a **plan review** — §A with §P's changes — and `pass` — `consensus` (or unset) for
the regular run, or `architecture`: ONE reviewer ran the `/jarch-review`
skill and the rules in §2a apply instead of §2. Every reviewer is `done` —
read each report:

```sh
jt get /api/documents/<docKey>
```

Findings are the callout blocks (ids `f1`, `f2`, … titled `[severity] claim`),
usually with `**Where:**` and `**Category:**` lines.

## 2. Match

- Two findings **match** when they describe the same underlying defect — same
  root cause at the same place — however differently worded. Different
  symptoms of one root cause match. The same smell in two unrelated places
  does not.
- A finding is **agreed** when every reviewer's report has a match for it.
  Keep only agreed findings. (With one reviewer agreement is trivial — every
  finding is agreed; the code check below is then your only filter.) Don't add findings of your own, and don't rescue
  a finding one reviewer missed because you think it's right.
- **Lost the vote.** A finding that some reviewer's report has no match for
  is not agreed, and it is not dropped yet. On a regular pass and on an
  agreement review, read
  `~/.claude/skills/jreview-consensus/reference/undecided.md` in full when
  the matching is done, and follow it to the end before your hand-back: a
  prover settles each `high` or `critical` one, each `medium` one goes on
  record, and the POST carries what became of them.
- Drop an agreed finding only when reading the code (`git diff
  <base>...HEAD`) shows it is plainly wrong. Say so in your final reply.
- For each agreed finding: the clearest title, the most concrete failure
  scenario, and the **highest severity the code justifies**.
- **Scope.** Each report marks its findings `**Scope:** in` or `out`. An
  agreed finding is **in scope** when any reviewer marked it in, or its
  severity is `critical` (a break is always fixed), or it concerns code this
  diff added or changed. It is **out of scope** when every reviewer marked it
  out and it is pre-existing debt, an unrelated refactor or a nice-to-have.
  Reports without scope lines (older reviewers): in scope when the finding
  sits in the diff, out otherwise.
- Count the distinct findings you weighed (agreed or not) — that's
  `considered`.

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
- Every finding with `**Category:** technical` is **advisory**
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
in §4's POST, and jTicket files each as an AFK bug ticket on
`consensus.projectKey` (labels `afk`, `jreview`, `review:finding`,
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
  "description": "…",
  "ticketKey": "TICK-41"
}
```

`acceptanceCriteria` is optional (default: "The failure scenario described
above no longer occurs, and a test covers it"). The `description` is the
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
   `file` and `line` of the first, and a description listing each one with
   its own **Where:**.
4. Findings in different functions of the same file stay separate. The loop
   orders them for you: a fix ticket whose `file` matches an earlier one's
   goes out only after that one has merged, so it branches from the new tip.
   Never set `blockedBy` for that — the loop does the ordering.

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
its in-scope findings (§3), most severe first; write the JSON to a file:

```json
{ "findings": [ { "title": "…", "severity": "high", "category": "correctness", "file": "…", "line": 42, "description": "…" } ], "considered": 9, "kept": 2 }
```

```sh
jt post /api/reviews/<key>/consensus @consensus.json
```

The answer's `ticketKeys` are the loop's fix tickets, and `tickets: {created,
matched}` says which were filed new and which open tickets were updated.

An architecture pass (§2a) sends every kept finding, mandatory and advisory,
each with its `kind` — `{"findings": [{"kind": "mandatory", "category":
"architecture", …}, {"kind": "advisory", "category": "technical", …}],
"considered": 9, "kept": 1}`; the answer's `tickets.advisory` names the
advisory ones, which stay out of `ticketKeys`. A regular pass's findings
carry no `kind` (refused there).

Zero agreed findings is a normal outcome — POST `{"findings": [],
"considered": <n>, "kept": 0}` so the loop moves on.

Then reply with one line — "N considered → M agreed → tickets … (U updated, K to Pre-deploy <key>, L to Post-deploy <key>)"
plus the review's URL (`https://jticket.local/reviews/<key>`) — and stop. Don't implement
anything; the auto loop dispatches the tickets. The review watcher closes this
pane (and the reviewers') once you've gone idle.

## A. An agreement review — verify, assess, hand back

Everything here replaces §2a–§4: **you file no tickets** (no `/api/import`, no
`jt new` — jTicket files each finding you hand back in §A5 as a ticket on
`project`), **nothing into the standing projects, no /consensus POST, and never
anything on GitHub** (no `gh pr review`, no `gh pr comment`, no approval —
that is the human's, always).

### A1. Match

§2's matching rules exactly: keep a finding only when **every** reviewer's
report has a match; the highest severity the code justifies; drop one only
when the code shows it plainly wrong. Scope: an agreed finding is `in` when
any reviewer marked it in or it sits in code the PR adds or changes,
otherwise `out` (pre-existing) — keep both, marked. Count `considered` (the
distinct findings you weighed).

**A rerun.** The project may already hold finding tickets from an earlier
run of this PR's review. Read the open ones:

```sh
jt ls projectId=<project> --json \
  | jq '[.[] | select((.labels | index("review:finding")) and (.status == "todo" or .status == "in_progress")) | {key, title, where: .finding.file, line: .finding.line}]'
```

When an agreed finding is the same defect as one of them — same root cause
at the same place, however the title is worded now — send that ticket's key
as the finding's `ticketKey` in §A5, and jTicket updates that ticket instead
of filing a duplicate. No match → leave `ticketKey` out. (jTicket also
matches by title and file on its own; your `ticketKey` is for the ones only
a reader can tell are the same.) Never close, edit or comment on those
tickets yourself.

**Checks.** Only when the review carries `context.checks` (most don't):
read each ticket in it (`jt show <key>` — the
resolution opens with `**Verdict:** pass | fail | concern | inconclusive`). A
`fail` (or a `concern` with concrete evidence) is a finding in its own right,
needing no reviewer's agreement — category `check`, `reviewers: []`, its
evidence from the resolution. Don't duplicate one a reviewer already raised:
merge into it.

### A2. Verify — only when `verify` is true

Every agreed finding faces a skeptic before it reaches the human. Launch one
subagent per finding — Agent tool, `model: "opus"`, `subagent_type:
"general-purpose"`, several at once (at most 4 in flight) — with this prompt,
filled in:

> You are an adversarial verifier. A code review of `git diff <base>...HEAD`
> in `<absolute cwd>` claims: **[<severity>] <title>** at `<file:line>` —
> <summary> Failure scenario: <scenario>. Your job is to REFUTE it: read the
> code and its callers, look for the guard, test or invariant that makes the
> scenario impossible; if a quick throwaway check (a test you run and then
> delete, a REPL call) settles it, run it — never commit, never leave files
> behind, never touch GitHub. Reply with exactly one line:
> `CONFIRMED: <evidence>` (you tried and it holds), `PLAUSIBLE: <why it
> could not be settled>`, or `REFUTED: <the evidence that kills it>`.

Drop every `REFUTED` finding (list them, with the evidence, in the document
and your final reply). Keep the rest with `verdict: confirmed | plausible`
and the evidence as `verification`. A `plausible` critical/high keeps its
severity — doubt is not a downgrade.

Without `verify`, skip this and send no `verdict`.

### A3. Assess approvability

Read each report's `approval` callout (`Approval: <verdict>` — the reviewer's
call) and decide the PR's:

| verdict | when |
| --- | --- |
| `request-changes` | any surviving in-scope `critical`/`high` finding, or a failing check |
| `needs-discussion` | the reviewers split on the approach itself, or a finding questions the design rather than a line |
| `approve-with-nits` | only `medium`/`low` in-scope findings (or only out-of-scope ones) |
| `approve` | nothing in scope survived |

`summary`: a short paragraph addressed to the PR's author — what the PR does
well, what holds it back; the human edits it before posting. `blockers`: one
line per thing that must change before it merges ([] for the approve
verdicts). `reviewerVerdicts`: each reviewer's own call. **This is a
recommendation the human reads — never act on it.**

### A4. Publish the summary document

j-explain payload (block vocabulary in the `j-explain` skill), key =
`triage.docKey`, published with `python3
~/.claude/skills/j-explain/scripts/explain.py <payload.json> --replace
--no-open`:

- kicker `Review · consensus`; title `PR #<n> — <verdict>`; subtitle
  "<considered> raised → <kept> agreed<, R refuted>".
- `"tags": ["review-output"]`, exactly — it keeps review write-ups out of the
  document library until someone asks for them.
- `callout` id `assessment` (tone `success` for the approve verdicts,
  `warning` otherwise): the summary and blockers.
- One `callout` per kept finding, ids `f1`… in POST order, titled
  `[severity] title`, with Where / Category / Scope / Raised by /
  Verification / scenario / fix.
- `prose` **Dropped**: refuted and code-disproved findings, with the
  evidence (or "none").

### A5. Hand back — last

Write the JSON to a file and POST it — this flips the review to *triaged*,
which is what the project's Review tab waits on:

```json
{
  "findings": [
    {
      "title": "Retry loop never backs off after a 429",
      "severity": "high",
      "category": "correctness",
      "file": "src/client/retry.ts",
      "line": 42,
      "summary": "One sentence stating the defect.",
      "detail": "Markdown: the failure scenario, why it happens, the suggested fix — written to the PR author, it may be posted as a review comment.",
      "reviewers": [1, 2, 3],
      "scope": "in",
      "verdict": "confirmed",
      "verification": "Ran the client against a stub returning 429 three times: four requests in 40ms.",
      "ticketKey": "TICK-41"
    }
  ],
  "assessment": { "verdict": "request-changes", "summary": "…", "blockers": ["…"], "reviewerVerdicts": [{ "n": 1, "verdict": "request-changes" }] },
  "considered": 9,
  "kept": 3
}
```

```sh
jt post /api/reviews/<key>/findings @findings.json
```

Most severe first; `file`/`line` must be the PR's new-side path and line (they
become inline comments when the human posts). `ticketKey` only for a finding
you matched to an open finding ticket in §A1 — omit it otherwise. Zero
survivors is normal — POST `"findings": []` with the assessment.

The POST is also what files the tickets: jTicket turns each finding into a
ticket on `project` carrying its scope, verdict, file and line (or updates the
open ticket it matched), and answers with
`tickets: { created, matched, withdrawn }`. Those tickets are what was found
in someone else's PR: the human picks which to post to the PR, and may have
them fixed locally — on the project's never-pushed mirror of the PR head, from
its board or by its jButton, which takes the `scope: in` ones (filed AFK) and
leaves the `scope: out` ones (filed HITL). So mark scope with care: it decides
what an agent fixes. You fix nothing and dispatch nothing. A re-POST replaces the
set, and closes the tickets it filed for findings you dropped.

Then reply with one line —
"N raised → M agreed → K verified (R refuted) · <verdict> · tickets …" plus the
review's URL — and stop. The POST opens the project's Review tab; the review
watcher closes this pane.

## P. A plan review — §A over a plan, not a diff

`subject.kind` is `plan`: the reviewers ran `/jplan-review` over the plan
project `subject.projectKey` — its map, decisions, spec and ticket plan — and
the code. There is no diff, no branch and no PR (`branch`, `base` are empty,
`pr` is null). Follow §A with these changes:

- **Where you are.** Your cwd is the codebase's main checkout. Read files and
  run read-only git commands only — you and the verifiers write nothing
  there: no throwaway tests, no scratch files.
- **A1.** "The same place" is the same build, ticket, decision or spec
  section. Check an agreed finding against the plan itself — `jt get
  /api/projects/<subject.projectKey>/ticket-plan`, `jt show <key>`, the
  plan's docs — and the code; drop it only when they show it plainly wrong.
  Leave `scope` out.
- **A2.** The verifier's claim is about the plan: "A review of the jTicket
  plan `<subject.projectKey>` (read it with `jt`: the project, its tickets
  and resolutions, its docs, `jt get /api/projects/<key>/ticket-plan`) claims
  **[<severity>] <title>** — <summary>. Your job is to REFUTE it against the
  plan and the code in `<absolute cwd>`, read-only: …" — then the same three
  reply lines.
- **A3.** The verdict is about running the builds as planned: the same
  table, with "in-scope" read as every finding.
- **A4.** Title `<projectKey> plan — <verdict>`; each finding callout's Where
  is the build, ticket, decision or section it concerns.
- **A5.** Each finding's title names the build, ticket or decision it
  concerns. Send `file`/`line` only for a finding about code. jTicket files
  the findings on the plan itself (`project` is the plan) as HITL decision
  tickets for the human to settle — you file nothing.
