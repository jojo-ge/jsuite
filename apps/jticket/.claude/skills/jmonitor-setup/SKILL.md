---
name: jmonitor-setup
description: Set up a codebase's monitor in jTicket — work out how the codebase reaches a service it depends on (or what in its own code to check), prove the check once, and record the recipe every later run follows. Dispatched by jTicket's Monitors page as `/jmonitor-setup MON-n` or `/jmonitor-setup discover`. Not for general use.
argument-hint: "[MON-n | discover]"
disable-model-invocation: true
---

# jmonitor-setup

A **monitor** is one check a codebase can repeat: of a service it depends on
(hosting, error tracking, security scanning, CI, a queue, a database) or of
its own code (a hygiene sweep). jTicket knows none of those tools by name.
You write the monitor's **recipe** — the instructions a later **run** follows.

A run is one session, alone, with nobody in its pane: it follows the recipe
and reports. You are the only session that explores, and the only one with a
human to ask. So the recipe is done when a session that has never seen this
codebase could run it start to finish without a question.

Every check **reads**. A recipe holds only commands and tool calls that
list, get, describe or query; the service and the repo stay exactly as they
were. A question that can only be answered by changing something (triggering
a scan, acknowledging an issue, restarting a service) is left out of the
recipe — tell the human which one, and why.

Every jTicket call goes through `jt` (`jt help`). Write request bodies to a
directory from `mktemp -d`, so the repo stays clean.

## Which entry

- `/jmonitor-setup MON-n` — one monitor. Steps 1–4.
- `/jmonitor-setup discover` — step 0, then steps 1–4 for each monitor the
  human picks, creating each with `POST /api/monitors` in step 4.

```bash
M=MON-3
jt get /api/monitors/$M     # purpose (what to watch), any earlier recipe, its sources, its runs
```

A monitor that already has a recipe is being brought up to date: start from
it, re-prove every step, and change what no longer holds. A recipe with no
**Triage** section predates priorities — add one (step 2).

## 0. Propose (discover only)

Find what this codebase depends on that is worth watching. Read where a
codebase says so: deploy scripts and CI workflows, IaC and compose files,
env examples (a variable's *name* tells you the service), package manifests
(SDKs for error tracking, analytics, queues), MCP and CLI config, the README
and CLAUDE.md. Then consider checks of the code itself that nothing in its
CI already makes.

`jt get "/api/monitors?repo=<repo>"` lists the monitors it has. Propose
only what is missing.

Put the proposal to the human in this pane as a numbered list, one line
each: the name, what it watches, how you would reach it, and what you would
need from them. Done when the human has named which to set up.

## 1. Find the way in

For a service, find how **this codebase on this machine** reaches it, taking
the first that works:

1. a tool this session already has — an MCP server, or a CLI that is
   installed and logged in (`which <cli>`, its `auth status` or `whoami`)
2. an API, with a token the codebase's environment already names
3. the human: a login only they can do (they run `! <cli> login` in this
   pane), or where a token lives

Then pin the scope from the repo — which org, project, app, environment or
resource ids are this codebase's (config files, IaC, CI and deploy scripts).
Ask the human for what the repo cannot say, such as which environment is
production.

For a check of the code, the way in is what to read: which paths and
patterns, and what the repo's linters and CI already cover. The monitor
checks what they do not.

Done when one read returns real data from the right scope.

## 2. Decide what a run reads

Work out, with the human where it is a judgement:

- **The questions** — three to seven, each answered by a read.
- **The baseline** — what normal looks like here, measured now ("about 40
  events a day in production", "12 open findings, none above low"). A run
  tells drift from the usual by it.
- **The thresholds** — what makes a run `ok`, `warn` or `alert`, in terms a
  run can observe.
- **The triage rule** — how a run sets each finding's **priority**, the one
  of four levels the human moves findings into a build project by:
  `critical` (act now), `high` (fix in the current work), `medium` (fix
  soon), `low` (fix when convenient, or simply know about it). Severity is
  how bad the tool or the rule says a problem is; priority is how soon to
  act on it *here*. State the rule in terms a run can observe — which
  environment, whether production users or data are affected, whether the
  code is shipped or only tooling — so two runs give the same finding the
  same priority. Where the two never differ for this monitor, say so.
- **The fingerprint** of each kind of finding — what makes it the same
  finding next run: the tool's own stable id (an issue id, a resource id
  plus the check's name), or `rule:path` for the code. Stable fingerprints
  are how jTicket tells a recurring finding from a new one.
- **What to leave out** — noise the human accepts.

## 3. Prove it

Run the whole check once, exactly as the recipe will say it, from the
codebase's main checkout. Done when every command in the recipe has run and
returned what the recipe says it returns. Only then is it `verified`.

## 4. Record it

The recipe is markdown with these sections, in this order:

```
## What this watches
## Access
How the check authenticates, by name: the CLI and account, the env var, the
MCP server. What a failed login looks like — a run reports that as `error`.
## Check
Numbered steps: the exact command or tool call, and what it returns.
## Reading the results
The baseline, and what makes the run ok, warn or alert.
## Findings
What counts as a finding, how its severity is set (critical, high, medium,
low, info), its fingerprint, and what goes in its `where` and `url`.
## Triage
How a finding's priority is set (critical, high, medium, low — never info):
per kind of finding, or as rules over what the run observes. "Priority is
the severity" is a complete rule when that is true here.
## Leave out
```

A secret's name and where it lives belong in **Access**; its value belongs
nowhere in jTicket.

```bash
jt put /api/monitors/$M @"$TMP/monitor.json"
```

```json
{
  "name": "Production errors",
  "tool": "Sentry",
  "purpose": "New and regressed production errors since the last run",
  "recipe": "<the markdown above>",
  "access": "sentry-cli, logged in; org acme, project web",
  "sources": ["sentry.properties", ".github/workflows/deploy.yml"],
  "verified": true,
  "author": "claude"
}
```

`sources` are the repo files the recipe rests on, repo-relative. When one
changes, jTicket marks the monitor stale. For a monitor picked in step 0,
`jt post /api/monitors` takes the same body plus `"repo": "<repo>"`.

Done when the answer's `state` is `ready`. Then tell the human, in a line or
two, what the monitor watches and what the proving run found.
