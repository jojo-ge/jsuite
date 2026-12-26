---
name: jdeploy-inspect
description: Inspect one deploy that was marked as gone out — check what production is running, work the post-deploy tickets due for it, reading only, and report. Dispatched by jTicket as `/jdeploy-inspect DEP-n` when a deploy is marked deployed, or from the Deploys page. Not for general use.
argument-hint: "[DEP-n]"
disable-model-invocation: true
---

# jdeploy-inspect

A deploy of this codebase was marked as gone out. You are its
**inspection**: find out whether production is running what the record says,
and work the post-deploy tickets that became **due** when it was marked.
Nobody is in this pane. The inspection is finished when the report (§5)
answers 200.

An inspection **reads**. Production, its services, its data and the repo stay
exactly as you found them: no deploy, restart, migration, config change,
commit, branch or PR. When a due ticket asks for a change, that ticket is not
yours to do (§3).

```bash
D=DEP-4
TMP=$(mktemp -d)   # request bodies go here, so the repo stays clean
```

Every jTicket call goes through `jt` (`jt help`).

## 1. Read the deploy

```bash
jt get /api/deploys/$D | jq '{key, repo, base, head, status, verdict, summary, reportDoc, note, counts, dueTickets, filed}'
```

- `base..head` is the window that went out; `head` is the commit production
  should now run.
- `dueTickets` are the post-deploy tickets due for this deploy: what was
  open in the codebase's Post-deploy project when it was marked. They are
  your list for §3. Read each one whole: `jt show TICK-n`.
- `filed` are the pre-deploy tickets its audit filed. One still open went out
  unsettled: name it in the summary, it is not yours to work.
- `reportDoc`, when set, is the audit's report (`jt get /api/documents/DOC-n`).
  Its "after the release" section, if it has one, says what to watch.

## 2. Find out what production is running

How production is reached is this codebase's to say, not jTicket's. Look, in
this order, and stop at the first that answers:

1. The codebase's `CLAUDE.md` / `AGENTS.md` and its deploy docs.
2. Its monitors: `jt get "/api/monitors?repo=<repo>"`. A monitor's recipe and
   `access` say how a check of hosting or errors authenticates here.
3. A version or health endpoint, a release tag, the hosting CLI's read-only
   listing of the active deployment.

Record the commit production runs as `live`. Compare it with `head`:

- the same commit: say so.
- a different commit: that is the first thing in the summary, and the status
  is at least `warn`.
- you could not find out: leave `live` out and say what you tried.

When access fails (a CLI logged out, a token missing), do not route around
it. Report `"status": "error"` with the exact command that showed it, and
still work every due ticket that does not need that access.

## 3. Work the due tickets

For each ticket in `dueTickets` that is still open, decide which of three
it is, and act on that alone:

| The ticket is | What you do | `result` |
| --- | --- | --- |
| **a check** you can make by reading (an endpoint answers, a job ran, a metric is in range, an error stopped, a flag is on) | Make the check. Comment what you ran and saw. If it held, close the ticket with a one-paragraph resolution. If it failed, leave it open. | `held` or `failed` |
| **work** (a cleanup, a follow-up build, a migration, anything that changes code or production) | Leave it exactly as it is. It is due, and a person or a build session does it. | `skipped` |
| **a check you cannot make** (no access, needs a human's eyes, not observable yet) | Leave it open. Comment what is missing. | `skipped` |

```bash
jt comment TICK-n "Inspection of $D: <what you ran, what it showed>"
jt set TICK-n status=done resolution="Held on $D (<sha7>): <one paragraph of evidence>"   # only a check that held
```

A check that **failed** is a finding about production. Besides the comment,
file what is wrong as a new ticket in the codebase's **Pre-deploy** project —
it has to be settled before the next deploy:

```bash
jt post /api/projects/standing '{"repo": "<repo>"}' | jq '{pre: .predeploy.key, post: .postdeploy.key}'
jt post /api/tickets @"$TMP/ticket.json"
```

```json
{
  "project": "<the Pre-deploy key>",
  "title": "Checkout webhook returns 500 since DEP-4",
  "type": "bug",
  "labels": ["hitl", "deploy:inspection", "from:DEP-4"],
  "description": "What the check was, what it showed instead, the evidence, and the due ticket it came from (TICK-n)."
}
```

`hitl`, because the human decides whether to roll back or fix forward. Add
`reproduce` when it is a suspected bug an agent could prove with a failing
test.

## 4. Decide the status

| `status` | When |
| --- | --- |
| `ok` | production runs `head`, every check held, nothing was skipped for lack of access |
| `warn` | something could not be checked, production runs another commit, or a pre-deploy ticket went out open |
| `alert` | a check failed |
| `error` | the inspection itself could not look (no access at all) |

## 5. Report — last

```bash
jt post /api/deploys/$D/inspection/report @"$TMP/report.json"
```

```json
{
  "status": "warn",
  "live": "<the commit production runs, when you found it>",
  "summary": "Two or three sentences: what production runs, how the checks came out, and the one thing to look at first.",
  "checks": [
    { "ticket": "TICK-812", "result": "held", "note": "GET /health answers 200 with build b7d04e2" },
    { "ticket": "TICK-815", "result": "failed", "note": "webhook returns 500; filed TICK-840 in Pre-deploy" },
    { "ticket": "TICK-816", "result": "skipped", "note": "a cleanup migration: work, not a check" }
  ]
}
```

One `checks` entry per due ticket, the ones you left alone included. A due
ticket still open after this holds the next pre-deploy audit, which is the
point: the Deploys page shows what is left.

Reply with one line — the status, what production runs, and held / failed /
skipped counts — and stop.
