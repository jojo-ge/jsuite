---
name: jpromote
description: Promote a jTicket backlog item into a real project — a new build, plan or research project, named and described from what this conversation settled, with the item moved to Done. Use when the user says to promote something ("promote this to a build project", "make this a plan", "promote PROJ-12") or to turn a backlog item into a project.
argument-hint: "[PROJ-n] [build | plan | research]"
---

# jPromote

A **backlog item** is a brain dump: a jTicket project of mode `backlog` with a title and
an overview, usually pasted into this conversation from the Backlog page. Promoting one
makes a **new** project that says what the dump turned out to mean. The item moves to
Done with its first wording untouched, as the record of the original brief.

The user's "promote this" is the go-ahead: choose the name and write the overview
yourself, and make the call. Every call goes through `jt` (on PATH after `./jsuite
setup`, else `bin/jt` in the jSuite checkout).

## 1. Find the item

What this invocation was given (an item's key, a type, both or nothing):

> $ARGUMENTS

The item's key is there, in what was pasted (`# PROJ-n: …`) or in what the user said. With neither,
list the open ones for this codebase and match by subject; ask only if two could be it:

```bash
REPO="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
jt projects repo="$REPO" --json | jq '.[] | select(.mode == "backlog" and .doneAt == null) | {key, title, description}'
```

Read it as it stands now, since it may have been edited after the paste: `jt project PROJ-n`.

- jTicket unreachable → say so, name `jsuite start`, and stop.
- This conversation has no backlog item behind it → this is new work: use `jintake`.

## 2. Settle the type

| The user said | `mode` |
| --- | --- |
| build | `standard` |
| plan | `plan` |
| research | `research` |
| no type | the one `jintake`'s rule gives for what is known now |

A type the user named stands. If `jintake`'s rule points elsewhere, promote as asked and
say so in the report.

**Research** also needs an outcome instruction: what the research should end in, in the
user's words. Take it from the conversation; if they never said, ask that one question.

## 3. Write the title and overview

Write both fresh, from the item **and** everything this conversation settled. The next
session to open the project has only these.

- **Title**: what the project delivers, in a few plain words, as it should read in a list
  of projects.
- **Overview** (markdown, starting at `##`): what it is for and why now; what was
  decided, with the reason; what is in and out of scope; what is still open; the files,
  links and constraints that came up. For a plan it states the destination, for research
  it is the brief.

Done when every decision, constraint and open question from the conversation is in the
overview, and what was only assumed is marked as an assumption.

## 4. Promote

Write the overview to a file in your scratchpad, then:

```bash
jq -n --arg mode standard --arg title "<title>" --rawfile description overview.md \
  '{mode: $mode, title: $title, description: $description}' > promote.json
# research: add  --rawfile outcome outcome.md  and  research: {outcome: $outcome}
jt post /api/projects/PROJ-n/promote @promote.json | jq '{project: .project.key, mode: .project.mode, item: .item.key, done: .item.doneAt}'
```

This creates the project and closes the item in one write, and starts nothing. A 409
saying it was already promoted names the project it became: give the user that one.

## 5. Report

In a few lines: the new project as `PROJ-n — <title>`, its type, and its link
(`https://jticket.local/projects/PROJ-n`); that the item is in the backlog's Done; and
the command that fills the project, which is the user's to type:

| Type | Next |
| --- | --- |
| build | `/to-jticket tickets for PROJ-n` |
| plan | `/jplan PROJ-n` |
| research | `/to-jresearch PROJ-n` |
