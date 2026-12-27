# jreview-consensus — an agreement review (§A, §P)

The rest of the `jreview-consensus` skill for a run whose `agreement` is set: a
PR review project's review of someone else's pull request, or — with `subject`
(`kind: plan`) — a plan's review of its own spec and ticket plan. You have read
the run (`SKILL.md` §1) and know §2's matching rules. A consensus review does
not use this file — it follows `consensus.md`.

Contents: §A1 match (and a rerun, and checks) · §A2 verify · §A3 assess
approvability · §A4 publish the summary document · §A5 hand back, last · §P a
plan review — §A over a plan, not a diff.

## A. An agreement review — verify, assess, hand back

Everything here replaces §2a–§4: **you file no tickets** (no `/api/import`, no
`jt new` — jTicket files each finding you hand back in §A5 as a ticket on
`project`), **nothing into the standing projects, no /consensus POST, and never
anything on GitHub** (no `gh pr review`, no `gh pr comment`, no approval —
that is the human's, always).

### A1. Match

`SKILL.md` §2's matching rules exactly: keep a finding only when **every** reviewer's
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
