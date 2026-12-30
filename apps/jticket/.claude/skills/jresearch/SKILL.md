---
name: jresearch
description: Research one question from a jTicket research project — read-only, in the codebase's main checkout — and publish one findings document with its sources, recorded on the ticket; file follow-up research tickets for other subjects the findings depend on. Use when a hand-off or message begins with /jresearch TICK-n (jTicket dispatches these from a research project's board), or the user asks to work a research ticket.
argument-hint: "[TICK-n]"
---

# jResearch — answer the question, publish the findings

You were dispatched from a **research project** in jTicket: a ticketed project
whose tickets are research questions. Your ticket is one question. Your job is
to answer it from real sources and publish what you found as **one findings
document**, linked to the ticket.

**Read-only.** You run in the codebase's main checkout, which other sessions
and the live app share. No branch, no worktree, no commits, no PR, no edits to
any file in the repo. Scratch files go in your scratchpad or `$TMPDIR`, never
the checkout.

Every call goes through `jt` (`jt help`; on PATH after `./jsuite setup`, else
`bin/jt` in the jSuite checkout): `jt show TICK-n` prints a ticket, `jt set`
patches one, `jt get|post|patch PATH [JSON|@file.json]` reaches any endpoint.
If `jt projects` fails, jTicket is down: say so and stop.

## 1. Load the question

```bash
jt show TICK-7 | jq '{key, title, description, acceptanceCriteria, comments, projectId, followUpOf, labels}'
jt project "$(jt show TICK-7 | jq -r .projectId)" | jq '{key, title, description, research, repo}'
```

- The ticket's **description** is the question and says **where to look** —
  the web, the codebase, vendor documentation. Its **comments** can narrow or
  redirect it; the newest comment wins.
- The project's **description** is the brief: why this research exists. Its
  **`research.outcome`** is what the whole project ends in (a summary, a PRD,
  a plan…) — write findings that serve it, but answer only your ticket.
- A **follow-up** ticket (`followUpOf` set) came out of another ticket's
  findings: read that ticket's findings document first
  (`jt show <parent> | jq .findingsDoc`) so you build on it, not repeat it.
- Other findings already published on the project are worth a look
  (`jt get "/api/docs?projectId=PROJ-2"`, then `jt get /api/documents/DOC-n`).

Claim it: `jt set TICK-7 assignee=claude status=in_progress`.

## 2. Research it

Go where the ticket says. Check every claim against a real source in this
session — that is your job, not someone else's later:

- **The web / vendor docs** — read the primary source (the vendor's docs, the
  spec, the changelog, the code of the library) over a summary of it.
- **The codebase** — read the files; cite them at the commit you read them at
  (`git -C <repo> rev-parse HEAD`). Reading is fine; running a read-only
  command (`git log`, `grep`, a test that changes nothing) is fine; changing
  anything is not.

Where sources disagree, say so and say which you trust and why. Where you
cannot establish something, keep going with the rest — the gap goes in the
document, it does not stop it.

## 3. Publish ONE findings document

One doc on the ticket's project, tagged **`research`**, with its sources in
the document's **sources fields** — structured, not a list in the prose.

```bash
jt post /api/docs - <<'JSON'     # → { "key": "DOC-31", ... }
{
  "title": "TICK-7 findings — <the question, short>",
  "project": "PROJ-2",
  "tags": ["research"],
  "kicker": "FINDINGS · TICK-7",
  "subtitle": "<the answer in one sentence>",
  "blocks": [
    { "id": "answer", "type": "prose", "md": "## Answer\n\n<the answer, plainly, first>" },
    { "id": "evidence", "type": "prose", "md": "## What the evidence says\n\n<the findings, each tied to its source>" },
    { "id": "gaps", "type": "callout", "tone": "warning", "title": "What I could not establish", "md": "<each gap, and what would settle it>" }
  ],
  "sources": [
    { "url": "https://vendor.example/docs/limits", "title": "Vendor — rate limits", "note": "the 600/min ceiling" },
    { "path": "apps/api/src/client.ts", "line": 42, "endLine": 58, "commit": "<sha>", "note": "where retries are set" }
  ]
}
JSON
```

- **Answer first**, then the evidence, then the gaps. The block vocabulary
  (compare tables, timelines, callouts, charts) is the `to-jdoc` skill's.
- **Sources are not optional.** Every web page you relied on and every code
  location you read goes in `sources` (a web source needs `url` + `title`; a
  code source needs `path`, `line` and the `commit`). Only when the findings
  genuinely rest on nothing citable, send `noSourcesReason` — one real
  sentence why — instead.
- **Publish even when it is incomplete.** A document that says what it found
  and what it could not establish is the result; no document is not. Never
  hold it back to ask for more time or more access.

Then record it on the ticket — the ticket links to its findings from then on:

```bash
jt patch /api/tickets/TICK-7 '{"findingsDoc": "DOC-31"}'
```

400 means the doc is not on the ticket's project or its document is not
tagged `research` — fix that (`jt patch /api/documents/<documentKey> '{"tags": ["research"]}'`)
and send it again.

## 4. Follow-ups

When the findings **depend on another subject that needs research of its
own** — a dependency you could not chase without leaving your question, a
vendor's behaviour the answer hinges on — file it as a new research ticket on
the same project. File as many as the findings truly need; the operator
prunes them.

```bash
jt post /api/tickets '{
  "title": "<the new question>",
  "followUpOf": "TICK-7",
  "labels": ["afk"],
  "description": "<the question, why TICK-7 depends on it, and where to look>"
}'
```

`followUpOf` puts it on TICK-7's project as a `research` ticket labelled
`research:follow-up`. Name it in your findings document's gaps.

**Never** file a ticket asking someone to confirm, verify or double-check your
information. Checking a claim against real sources is your job, in this
session: either you checked it (cite the source) or you could not (say so in
the gaps). A "verify X" ticket is not a follow-up.

## 5. Check the sources — required

Before you mark the ticket done, run the check script on it. It reads the
ticket and its findings document from jTicket and applies the documents
package's sources check — the same check jTicket applies when the ticket is
marked done:

```bash
node ~/.claude/skills/jresearch/scripts/check-findings.ts TICK-7
```

- **Exit 0** — the findings document passes: at least one well-formed source,
  or a no-sources reason that is real text. Go on to §6.
- **Exit 1** — the message names what is missing: no findings document
  recorded, a malformed source, no sources and no reason, or a placeholder
  reason (`n/a`, `none`, `todo`, one word…). Fix the document — `PATCH
  /api/documents/<documentKey> {sources}` or `{noSourcesReason}` — and run the
  script again until it exits 0.
- **Exit 2** — it couldn't check (jTicket unreachable, no argument): wait,
  run it again, and if it still can't, say so in a comment on the ticket.

`DOC-n` in place of the ticket key checks a document before it is recorded.
Skipping this step doesn't get you past the check: jTicket refuses `done` on a
research ticket whose findings fail it (409, naming what failed), and the
research run never closes such a ticket for you. A no-sources reason is shown
on the document and on the ticket for the operator to judge — make it the real
reason, in a sentence.

## 6. Close it

A short resolution — the answer in two or three lines and the findings doc —
then mark it done, in one call:

```bash
jt patch /api/tickets/TICK-7 - <<'JSON'
{ "status": "done", "resolution": "<the answer in two or three lines>\n\nFindings: DOC-31. Follow-ups: TICK-12, TICK-13 (or none)." }
JSON
```

A 409 here is the sources check: fix what it names and send it again (§5).

Nobody is watching the pane when jTicket dispatched you: never end with a
question for the human. If the research could not be finished, the document
says what is missing and the ticket is still marked done — its sources still
hold for what it did find.

**Dispatched by a research run** (the hand-off says so: "Dispatched by
PROJ-n's research run"): the run waits on this ticket, so it ends `done`.

- **Decide, record, do not ask.** At a choice nobody settled, take the option
  you would recommend, at once, and write it with the reason in a comment on
  the ticket that starts `**Decided during the run:**`. Three kinds are never
  yours: what is hard to undo; money, accounts and secrets; facts only the
  operator knows. For those, file a HITL ticket in the project with the
  question and your recommendation (`"labels": ["hitl", "review:question"]`),
  say in the findings what is not established without it, and do the rest.
- If the question can't be fully answered, publish what you found — what is
  established and what is not — record it on the ticket and still mark it done.
- Done is refused until the findings pass the sources check (§5): run the
  check script first, fix what a refusal names, and mark it done again.
- A follow-up ticket you file (§4) is **not** picked up by this run. It waits
  for the operator, so never wait on it.
- While a search, a fetch or a subagent you started is still running, wait for
  it — ending your turn to wait for its notification is fine. The run checks
  in with a stopped session every 10 minutes and leaves a waiting one alone;
  it never closes the ticket of a session that is still there.

If the hand-off ends with "This hand-off continues: run `jt get
/api/handoffs/…`", run that first: it is the rest of the same message.

## Gotchas

- **The Bash tool's shell is zsh on macOS**: quote globs and brackets; no
  `timeout`; a bare `sleep` is refused.
- **PATCH replaces arrays wholesale** (`labels`, `blockedBy`): read, append,
  write back.
- **Comments are append-only** — `POST /api/tickets/:id/comments {author, body}`.
- Never touch the repo: no `git checkout`, `git switch`, `git stash`,
  `git commit`, no file writes inside the checkout.
