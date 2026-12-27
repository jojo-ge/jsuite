---
name: to-jresearch
description: Turn the topic this conversation talked through into a jTicket research project — a brief, an outcome instruction and one ticket per question — created only once the operator approves. /to-jresearch [topic], or a PROJ-n to fill an existing one.
argument-hint: "[what to research | PROJ-n]"
disable-model-invocation: true
---

# To jResearch

The operator has talked a topic through with you in this session. Your job is to
turn that conversation into a **research project** in
[jTicket](https://jticket.local): a **brief** (why the research exists), an
**outcome instruction** (what it should end in), and one **research ticket** per
independent question. Each ticket is later worked by a `/jresearch` agent that
has none of this conversation — only the ticket and the brief.

You **create** the project; you **start** nothing. Running the research is the
operator's button (**Run research**, on the project's page in jTicket).

Every call goes through `jt` (on PATH after `./jsuite setup`, else `bin/jt` in
the jSuite checkout; `jt help`): `jt get|post|patch PATH [JSON|@file.json|-]`
reaches any endpoint, `jt project PROJ-n` prints a project, `jt ls … --json`
lists tickets. Payloads go in files in your scratchpad, never in the repo.

## 1. Connect, and resolve the codebase

Research always sits inside a codebase: the repo this session runs in.

```bash
jt projects >/dev/null && echo up || echo down
# the main clone, even when this session is in a worktree of it
REPO="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
jt get /api/repos | jq -r --arg r "$REPO" '.repos[] | select(.path == $r) | .path'
```

- **down** → tell the operator jTicket is not running (`jsuite status`, then
  `jsuite start` from the jSuite checkout) and stop. Write no files as a
  fallback.
- **not a git repo**, or the `jq` prints nothing → jTicket has no such
  codebase. Say so, name the path you resolved, and stop: the operator opens
  that repo in jTicket's codebase switcher, which adds it, and runs
  `/to-jresearch` again.

Done when `$REPO` is a path `/api/repos` lists.

What this invocation was given — everything after `/to-jresearch`, empty when
nothing was (then the topic is what this conversation talked through):

> $ARGUMENTS

**Given a `PROJ-n`**, the project already exists (promoted from the backlog, or made by
Move on in a graph). Read it with `jt project PROJ-n`: its description is the brief so
far, `research.outcome` the instruction when there is one. In step 5 skip the project
call, save what changed with `jt patch /api/projects/PROJ-n` (`description`,
`research: {outcome}`), and import the tickets onto that key.

## 2. Settle the outcome instruction

The **outcome instruction** is what the research should end in, in the
operator's words — free-form: "a summary document", "a PRD for the import
flow", "a plan project for the migration", "a build project with tickets",
anything. It is followed later, by one session, after the findings are in.

- The conversation (or the skill's argument) states it → quote it back in step 4.
- It doesn't → **ask** the operator what the research should end in, and wait
  for the answer. The outcome is theirs to choose; take it verbatim.

Done when you hold an outcome instruction the operator said.

## 3. Cut the topic into questions

Draft the **brief** — the project's description: the topic, why it is being
researched now, what is already known from this conversation, and what is out
of scope. Two to five short paragraphs of markdown (the dialect is the
`to-jdoc` skill's).

Then cut the topic into **independent research questions**. Each is one ticket,
type `research`, sized for one agent in one session: a question with an answer,
narrow enough to chase to real sources. Every question the outcome needs is
covered; no two overlap.

Each ticket's description is a **standalone brief** for an agent that has never
seen this conversation. Use this template, every heading filled:

```markdown
## Question

<the question, as one sentence ending in a question mark; then any precise
terms it uses, defined>

## Why it matters

<what the outcome needs from this answer — which decision, section or
artefact it feeds>

## Where to look

<concrete starting points: the web (named sites, standards, search terms), this
codebase (named paths, modules, commands), a vendor's documentation (the
product and the pages) — whichever apply, named specifically>

## What a good answer contains

- <each thing the findings must establish, as a checkable item>
- <the comparisons, numbers, versions or code locations it must name>
```

The brief carries where to look; tickets carry no source tags or labels beyond
`afk`. Questions are independent: add a `blockedBy` edge only when one question
truly cannot be asked before another is answered (its wording depends on that
answer), and name the reason in the later ticket's "Why it matters".

Done when every question the outcome depends on has a ticket and every ticket
fills all four headings.

## 4. Present it and iterate until approved

Show the operator, in this order:

1. the project **title**
2. the **brief**
3. the **outcome instruction**, verbatim
4. the **tickets**, numbered — each with its title, its four sections, and any
   `blockedBy` (by number)

Then ask for approval. Apply every change they ask for — add, drop, merge,
split, reword, re-scope — and present the changed parts again. Repeat until the
operator says to create it.

Done when the operator has approved this exact breakdown. Create nothing before
that.

## 5. Create the project and its tickets

**The project** — one call, mode `research`, in the codebase from step 1:

```bash
jq -n --arg repo "$REPO" --arg title "<title>" \
      --rawfile brief brief.md --rawfile outcome outcome.md \
  '{mode: "research", repo: $repo, title: $title, description: $brief, research: {outcome: $outcome}}' \
  > project.json
jt post /api/projects @project.json | jq '{key, mode, repo, research}'
```

Check the answer: a `key`, `mode` = `research`, and `research.outcome` the
instruction. A 400 names what is wrong; fix that and send it again.

**The tickets** — one import, referencing the new project by key and sending
only `tickets` (import always creates: sending the project again makes a
duplicate). `blockedBy` takes ticket titles here:

```jsonc
// tickets.json
{ "tickets": [
  { "title": "<question, short>", "project": "PROJ-n", "type": "research",
    "labels": ["afk"], "description": "## Question\n\n…" },
  { "title": "…", "project": "PROJ-n", "type": "research", "labels": ["afk"],
    "description": "…", "blockedBy": ["<the earlier ticket's title>"] }
] }
```

```bash
jt post /api/import @tickets.json | jq '[.tickets[] | {key, title}]'
```

**Verify** — the import drops a ref it cannot resolve without an error:

```bash
jt ls projectId=PROJ-n --json | jq '.[] | {key, title, type, blockedBy, frontier}'
```

Every approved ticket is there once, each `type` is `research`, and each
intended `blockedBy` is set. Patch what is off (`jt set TICK-n …`, or
`jt patch /api/tickets/TICK-n '{"blockedBy": ["<id>"]}'`); if the import
failed outright, send it again with the same project key — the project already
exists. If the project call itself failed, nothing exists yet: fix it and start
step 5 over.

Done when the project and every approved ticket are in jTicket as approved.

## 6. Report

Tell the operator, in a few lines:

- the project — `PROJ-n — <title>` — and its URL, `https://jticket.local/projects/PROJ-n`
  (it is listed on the **Research** page, `https://jticket.local/research`)
- the tickets by key and title
- that nothing is running: they press **Run research** on the project's page
  when they want the questions worked, and review the findings documents as
  they land.
