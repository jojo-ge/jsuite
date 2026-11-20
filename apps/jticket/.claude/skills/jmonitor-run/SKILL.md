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
run is finished when the report (§4) answers.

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
`fingerprint`, title and severity. You need them in §3.

`state: "stale"` means the files in `changed` moved since the recipe was
written. Follow the recipe anyway; where a step no longer matches the repo,
make the smallest adjustment that still answers its question and say which
in the summary.

## 2. Run the check

Work through the recipe's **Check** steps in order, as written.

When the recipe's access fails — a CLI logged out, a token missing, the
tool unreachable — the run could not run. Go straight to §4 with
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
- `severity` — `critical`, `high`, `medium`, `low` or `info`, by the recipe's rule.
- `title` — one line naming the problem: "Disk at 91% on db-prod-1".
- `detail` — what is wrong and why it matters here.
- `evidence` — the numbers, ids and quoted output that show it.
- `suggestion` — what would put it right.
- `url` — the finding in the tool. `where` — a `file:line`, a resource, an environment.

Most severe first, sixty at most. The run's `status` — `ok`, `warn` or
`alert` — comes from the recipe's **Reading the results**.

## 4. Report — last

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
ticket and whether it is new or recurring, plus what has gone since the run
before.

Reply with one line — the status and the new, recurring and gone counts —
and stop.
