---
name: jmonitor-run
description: Run one of a codebase's jTicket monitors — follow its recipe, read-only, and report what it found into the run's own project. Dispatched by a monitor's Run button as `/jmonitor-run MON-n PROJ-n`. Not for general use.
argument-hint: "[MON-n PROJ-n]"
disable-model-invocation: true
---

# jmonitor-run

You are one **run** of a monitor. Its **recipe** says how to check one thing
this codebase depends on, or the code itself; you follow it and report what
stands now. Nobody is in this pane: the report is all anyone reads, and the
run is finished when the report (§5) answers.

A run **reads**. The service and the repo stay exactly as you found them —
you fix nothing, and a finding's `suggestion` is where a fix is proposed.

```bash
M=MON-3      # the monitor
P=PROJ-12    # this run's project — where the report goes
TMP=$(mktemp -d)   # request bodies go here, so the repo stays clean
```

Every jTicket call goes through `jt` (`jt help`).

## 1. Read the recipe and the run before

```bash
jt get /api/monitors/$M | jq '{name, purpose, tool, access, recipe, state, changed, previous}'
```

`previous.findings` are what the last reported run found: each one's
`fingerprint`, title, severity and priority. You need them in §3 and §4.

`state: "stale"` means the files in `changed` moved since the recipe was
written. Follow the recipe anyway; where a step no longer matches the repo,
make the smallest adjustment that still answers its question and say which
in the summary.

## 2. Run the check

Work through the recipe's **Check** steps in order, as written.

When the recipe's access fails — a CLI logged out, a token missing, the
tool unreachable — the run could not run. Go straight to §5 with
`"status": "error"`, no findings, and a summary naming exactly what was
missing and the command that showed it. The human fixes access; a run that
routes around it reports on something else.

For a check of the code, read the checkout as it stands and record
`git rev-parse HEAD` as the report's `headOid`.

## 3. Turn what you read into findings

One finding per distinct problem, as the recipe's **Findings** section
defines them. Report **every finding that stands now**, including the ones
the run before already had: the report is the whole current picture, and
jTicket works out what is new, recurring and gone.

- `fingerprint` — as the recipe says. When a finding is the same underlying
  thing as one in `previous.findings`, reuse that fingerprint character for
  character, however you would title it today. That match is what makes it
  recurring rather than new.
- `severity` — `critical`, `high`, `medium`, `low` or `info`, by the recipe's
  rule: how bad the tool or the rule says the problem is.
- `title` — one line naming the problem: "Disk at 91% on db-prod-1".
- `detail` — what is wrong and why it matters here.
- `evidence` — the numbers, ids and quoted output that show it.
- `suggestion` — what would put it right.
- `url` — the finding in the tool. `where` — a `file:line`, a resource, an environment.

Sixty at most. The run's `status` — `ok`, `warn` or `alert` — comes from
the recipe's **Reading the results**.

## 4. Triage: give every finding a priority

Severity says how bad a problem is. **Priority** says how soon someone
should act on it in this codebase, and it is what the human moves findings
into a build project by: critical only, high and up, medium and up, or all.
Every finding gets exactly one of four:

| `priority` | Means | Typical |
| --- | --- | --- |
| `critical` | Act now: production is broken, exposed or losing data, or will be within days | a live secret in the tree, an exploitable flaw on a public route, a disk about to fill |
| `high` | Fix in the current work: real users or the next deploy are affected | an error many users hit, a high advisory in the production graph |
| `medium` | Fix soon: a real defect with a bounded effect or a workaround | a rare error, drift that will bite later |
| `low` | Fix when convenient, or simply know about it | hygiene, a baseline item still open, a note |

Set it in this order:

1. **The recipe's Triage section**, when it has one — follow it as written.
2. **Otherwise start from the severity** (`info` starts at `low`) and move
   it at most one level, only for a reason you can point at in the evidence:
   up when production users or data are affected now, or the exposure is
   reachable from outside; down when it touches only development, tests or
   tooling, or a mitigation the evidence shows is already in place.
3. **A finding in `previous.findings` keeps the priority it had** unless
   the evidence changed since — more users, a new exposure, a fix half
   landed. A priority that flips between runs with nothing behind it makes
   the levels useless.

When the priority is not simply the severity's, say why in `priorityWhy`,
in one line: "dev-only dependency, not in the production graph".

Order the findings most urgent first.

## 4b. Gate health — only when the recipe says it reports there

A recipe that watches the codebase's own gates (flaky tests, timeouts,
infrastructure failures) reports what it saw to **Gate health** as well, before
the report in §5. It still changes nothing: it runs the suite and reads, and
the operator decides what becomes a ticket.

**The runs.** Run the suite as the recipe says, **three to five times**. After
the third, run again only while you are still waiting for a green run after a
failing one: three greens in a row stop it, and so does the fifth run. A test
that failed and passed in a later run is a `flake` (or a `timeout`, or `infra`
with its suite); one still failing at the fifth run is `failing` — not flaky,
and only a monitor may report it.

**The transcripts.** When the recipe says to, read the recent session
transcripts it names for tests that failed and then passed on a rerun. Each is a
sighting dated when it happened (`at`), naming the session (`session`) and its
ticket when you can tell. Posting the same session and test again adds nothing.

Post every sighting, one call each — `source` is `monitor` and `monitorRun` is
this run's project:

```bash
jt post /api/gate-health/issues '{"monitorRun": "'$P'", "source": "monitor", "kind": "flake", "gate": "test",
  "file": "apps/web/tests/cart.test.ts", "test": "cart > adds an item", "reruns": 1,
  "error": "<first lines of the failure>"}'
# a transcript sighting adds  "at": "<when it happened>", "session": "<session id>", "ticket": "TICK-n"
```

Then the pass — every run of the suite, in order (3 to 5, else 400):

```bash
jt post /api/gate-health/passes '{"project": "'$P'", "summary": "5 runs: 2 red, then 3 green",
  "runs": [{"outcome": "failed", "failed": 2, "ms": 412000}, {"outcome": "passed", "ms": 398000}, …]}'
```

A clean pass closes nothing: Gate health marks what it did not see "not seen
in the last pass". Put the pass's one-line outcome in §5's summary as well.

## 5. Report — last

```bash
jt post /api/projects/$P/monitor-run/report @"$TMP/report.json"
```

```json
{
  "status": "warn",
  "summary": "Two or three sentences: what the check read, how it compares with the baseline, and the one thing to look at first.",
  "headOid": "<only for a check of the code>",
  "findings": [
    {
      "fingerprint": "sentry:WEB-4F2",
      "severity": "high",
      "priority": "critical",
      "priorityWhy": "checkout is failing for paying users right now",
      "title": "TypeError in checkout: cart.items is undefined",
      "detail": "…",
      "evidence": "312 events, 48 users, first seen 2026-11-20",
      "suggestion": "…",
      "url": "https://…",
      "where": "production"
    }
  ]
}
```

A check that found nothing still reports: `"findings": []` with its status
and a summary of what it read. The answer lists each finding with its
ticket, its priority and whether it is new or recurring, plus what has gone
since the run before. jTicket tags each ticket `priority:<level>`.

Reply with one line — the status, the count at each priority, and the new,
recurring and gone counts — and stop.
