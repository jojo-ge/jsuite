---
name: jrelease-notes
description: Write the release notes of one deploy that went out — every feature, bug fix and other change in its window, joined to the jTicket projects and tickets it came from — as one doc on the codebase's Post-deploy project. Dispatched by jTicket as `/jrelease-notes DEP-n` when a deploy is marked deployed, or from the Deploys page. Not for general use.
argument-hint: "[DEP-n]"
disable-model-invocation: true
---

# jrelease-notes

A deploy of this codebase went out. You write its **release notes**: the full
record of what went out and what changed. Every change in the window is
accounted for; nothing is left out because it is small. Nobody is in this
pane. You are finished when the report (§5) answers 200.

You change no file, cut no branch and open no PR. The only things you write
are one doc and the report.

```bash
D=DEP-4
TMP=$(mktemp -d)   # request bodies go here, so the repo stays clean
```

Every jTicket call goes through `jt` (`jt help`).

## 1. Read the deploy and what it changed

```bash
jt get /api/deploys/$D | jq '{key, repo, base, head, answeredAt, verdict, summary, reportDoc, note, filed, dueTickets}'
jt get /api/deploys/$D/changes > "$TMP/changes.json"
jq '{problem, ghError, commitCount, stat, prs: (.prs | length), direct: (.direct | length)}' "$TMP/changes.json"
```

`changes` is the raw material, read off git and GitHub:

- `prs` — every pull request merged in the window, newest first. Each has
  its `title`, `url`, `branch`, and what jTicket knows it carried: `project`
  (the build whose integration branch it was) and `tickets` (that build's
  tickets finished by this merge, or the one ticket whose own branch it was).
- `direct` — commits on the deployed line that merged no pull request.
- `commits` — the whole line, for anything the two lists above do not explain.
- `problem` non-empty means git does not have the window's commits here: run
  `git fetch` in the repo once and ask again. Still set: report it (§5) with
  what it says, and write no doc.
- `ghError` non-empty means GitHub did not answer, so PRs are read off commit
  subjects alone. Write the notes anyway and say so in them.

## 2. Find out what each change is

The titles are not enough. For each PR and each direct commit, find out what
it changes for someone using or running the product:

- A PR with a `project`: read the project's outcome report when it has one
  (`jt get /api/projects/PROJ-n` then its `outcome`-labelled doc on
  `jt get "/api/docs?projectId=PROJ-n"`), and each listed ticket's title,
  type and resolution (`jt show TICK-n`). The tickets are the unit: one line
  of notes per ticket that changed something a reader would notice.
- A PR with no project, and every direct commit: read the commit itself
  (`git show --stat <sha>`, then the diff where the stat is not enough).
- A ticket of type `bug`, or labelled `review:finding`, `monitor:promoted`,
  `gate:issue` or `auto-loop:tip-red`, is a fix. Say what was wrong, not
  only that it was fixed.
- A fix for something that never shipped (a review finding on the same build
  that introduced it) is part of that feature, not a bug fix in the notes.

Count as you go. Every PR number in `prs` and every sha in `direct` ends up
in exactly one section of §3. Before publishing, check the counts add up.

## 3. Write the notes

One doc, in this order. Leave a section out only when it is empty.

1. **Summary** — three or four sentences: what this release is mostly about,
   the window (`base..head`, both as 7-character shas), when it went out, how
   many PRs and commits, and the audit's verdict in a clause.
2. **New** — features and capabilities that did not exist before. One entry
   each: what a person can now do, in a sentence, then the project and
   tickets (`PROJ-n`, `TICK-n`) and the PR (`#n`).
3. **Improved** — changes to what already existed.
4. **Fixed** — every bug fix: what was wrong, for whom, and that it is fixed.
5. **Under the hood** — refactors, dependencies, tests, tooling, docs:
   changes nobody using the product sees. Short lines, but all of them.
6. **Data and operations** — migrations, config or environment changes, new
   jobs, anything the person running production has to know. Say plainly
   when there are none.
7. **Went out unsettled** — pre-deploy tickets from `filed` that were still
   open when it shipped, and the post-deploy tickets now due (`dueTickets`).
8. **Everything in this release** — the complete list: every PR (`#n`, title,
   project) and every direct commit (sha, subject), newest first. This is
   the section that makes the notes full; it is never trimmed.

Write for someone who was not there: plain words, what changed for them, no
internal shorthand without its meaning. No claim the diff or a ticket does
not support.

## 4. Publish

Find the codebase's Post-deploy project, then publish with `to-jdoc`'s
format (block document, prose from `##`):

```bash
jt post /api/projects/standing '{"repo": "<repo>"}' | jq -r '.postdeploy.key'
jt post /api/docs @"$TMP/doc.json" | jq '{key, documentKey}'
```

```json
{
  "title": "Release notes — DEP-4 (3f2a91c..b7d04e2)",
  "project": "<the Post-deploy key>",
  "labels": ["release-notes"],
  "tags": ["release-notes"],
  "status": "ready",
  "blocks": [ … ]
}
```

One doc per deploy. When this deploy already has notes (`jt get
/api/deploys/$D | jq .notes.docKey`), revise that doc in place
(`jt patch /api/docs/DOC-n`) instead of posting a second.

## 5. Report — last

```bash
jt post /api/deploys/$D/release-notes/report '{"doc": "DOC-n", "summary": "<one or two sentences: the release in brief, with the counts — n features, n fixes, n other changes across n PRs>"}'
```

Reply with one line — the doc's key and the counts — and stop.
