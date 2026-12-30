---
name: jsuite
description: Map of jSuite — one local app, jTicket — and which feature, skill, page or endpoint a request should route to (the same routing table as the repo's CLAUDE.md, for sessions outside it). Use when the user mentions jTicket or a j-feature you need context on (boards and local PRs, auto mode and run plans, Running, Graphs, reviews, documents, charts, the Diff tab, Deploys, Monitors, Fleet; also the retired names jExplain, jChart, jReview, jDiff), asks which part of jSuite fits a task, how to drive jTicket (the `jt` CLI), or how to start, stop or manage the suite. Feature detail is in reference/features.md, the API in reference/api.md.
---

# jSuite — jTicket and its features

A pnpm-workspace monorepo (`jsuite root` prints where it is checked out) of one
local Nuxt app, **jTicket**, behind a Caddy edge. OrbStack resolves the
`.local` names and terminates HTTPS.

```sh
jsuite start    # jTicket + Caddy edge
jsuite status | stop | restart | logs [jticket|edge] | open | setup | sandbox | root
jsuite verify   # jSuite's one gate, from a worktree (--light [spec…]: the light form; --only <step,…>: named steps)
```

| URL | What |
| --- | --- |
| https://jticket.local (:43000) | jTicket |
| https://jsuite.local | static index page (no process) |
| https://jexplain.local, https://jreview.local, https://jchart.local | **redirect-only**: `/e/K` → `/e/K`, `/r/K` → `/reviews/K`, `/c/K` → `/charts/K`; anything else → that feature's index |

Documents, charts, reviews and diffs were once the apps jExplain, jChart,
jReview and jDiff. They are jTicket features now: there is no other app, no
other port, and no `jdiff` CLI. The old hostnames survive only so stored links
keep working — never hand out a new link through them.

Always include the scheme: `https://jticket.local`. The bare port :43000 works
too. Plain HTTP on a `.local` name returns a 400.

## Routing a request

**New work: ask which project type it gets first**, before any row below —
by what is known, not by its size:
**Outcome unknown → research; outcome known but decisions open → plan; acceptance criteria writable now → build.**
The model-invocable `jintake` skill states the rule and what to run for each
answer; read it before any `POST /api/projects`, which must name its `mode`
(400 without one). A huge piece of work whose criteria can be written today is
still a build — split it into stacked builds, not a plan.

The UI names a project's type, not its mode: a `standard` project reads
**Build** and a `prreview` (PR review) project reads **Review** — so "a build
project" means mode `standard` and "a review project" mode `prreview`. Only
the wording differs: the stored modes, the API and the prompt kinds keep
their names. A **Plan** project is mode `plan`: Figure-out tickets, each a
feature's decisions grilled in one sitting into a decision doc on the plan. A
plan reviews its own spec and ticket plan before Approve; **Plan review**
projects (mode `planreview`) are retired.

Each row names what to use; its **Section** is where `reference/features.md` says
how that feature works — read the section before driving a feature you have not
used in this session. A row with no section is complete as it stands.

| The user wants… | Use | Section |
| --- | --- | --- |
| new work — "build X", "we should…", "look into Y", turning a conversation into a project; which project type it gets — **the first question** | `jintake`, asked in order, stopping at the first yes: outcome unknown → a **Research** project (`/to-jresearch`); outcome known but decisions open → a **Plan** project (`/jplan`); acceptance criteria writable now → a **Build** (mode `standard`; `/to-jticket`, then `/jimplement`, the board's run buttons or the **jButton**) | Intake |
| make a new app, or start a new codebase — "make me an app called brain", "a new repo for X" | **jStub's wizard**, not a jTicket feature: `jsuite stub new <name>` in the jSuite checkout (`bin/stub.mjs`; `./jsuite stub` alone lists its flags). An agent may run it. It confirms the name, the folder and the Nuxt UI answer in conversation first, and never picks a name itself: a request with no name is answered with a question. Then it runs the wizard with those answers as flags — `./jsuite stub new --name <name> --dir <folder> --nuxt-ui\|--no-nuxt-ui --base first`, which asks nothing — taking the first free port block the wizard proposes (it asks about the block only when the person brought one up; when jTicket is down the wizard can't check duplicate names, so it asks before passing `--without-jticket`). It never passes `--smoke` or `--start-app-only`: they are for jStub's own test, and without them the app's first commit follows its whole gate. Its report says what the wizard made and names the port block it took (the wizard's `port block …` line). Making an app is not a jTicket project: nothing goes on a board for it, and the wizard runs the app's own `./<app> jticket-setup` as its last step. What is built in the new app afterwards goes through intake (`jintake`, the row above) like any new work. `./jsuite stub test` checks that the stub still makes a working app. The wizard has no skill of its own | — |
| write something down to do later, or promote it — "put this in my backlog", "promote this to a build project" | the **Backlog** page (`/backlog`): each item a project of mode `backlog`, a title and an overview only; `jpromote` makes the real project and the item moves to Done | Backlog |
| break a plan/spec into tickets, query or update the board | `to-jticket` (drives :43000 through the `jt` CLI); a build whose open tickets are mostly planning or research warns, and **Copy up** copies them into a plan or research project | The board and Copy up |
| write a spec, design doc or any page onto the board for review (block document); the format every ticket and project field takes | `to-jdoc` (it absorbed `to-jspec`) | — |
| chart or work a plan — the outcome is known but decisions are open | `jplan` (a **Plan** project — mode `plan`): Figure-out tickets, each grilled in one sitting into a `decision` doc recorded on it | Plans |
| execute already-ticketed work | `jimplement` (claim, build, local PR, record the outcome) | — |
| a rich explainer / walkthrough / post-mortem | `j-explain` → read at `https://jticket.local/e/<key>`; every document is listed at `/e` | Documents |
| a project's own documents — read one beside the board, its notes, a new one | the project's **Docs** tab (`/projects/KEY?tab=docs&doc=DOC-n`): its docs grouped by kind beside the selected one, read inline with the reader's notes rail | Docs tab |
| a diagram the human can edit and annotate | `j-chart` → the editor at `https://jticket.local/charts/<key>` | Charts |
| be grilled about a plan | `grilling` in the terminal — always; a todo's **Grill** button and a Figure-out ticket's herdr button dispatch it into its own tab | Grilling |
| a thorough multi-reviewer review of a project's branch, findings → tickets | the project's **Review** tab (`POST /api/projects/:id/reviews`): reviewers, then triage; the human files the picked findings as tickets on that project. The room is `/reviews/<key>` | Review tab |
| review someone's GitHub PR with several reviewers, findings → post to the PR | the **Reviews** board (`/reviews`) → a **PR review project** (mode `prreview`): **Start review** runs one agreement review, **Post to PR** posts picked findings as a COMMENT review (never an approval), and the **jButton** fixes findings locally on `jreview/pr-<n>` | PR review projects |
| read a diff — integration branch, a local PR, a GitHub PR, two refs — or a guided tour of it | the project's **Diff** tab (`/projects/KEY?tab=diff`, `&pr=PR-n` / `&gh=N` / `&head=&base=`); **Build tour** dispatches one `/jdiff-tour` session — tours are for humans, never handed to reviewers | Diff tab |
| a few small tasks/decision tickets in ONE session ("run these together") | the board: tick 2+ frontier cards → **One session** (`POST /api/projects/:id/herdr-batch`) — one claude session, tickets in key order | One session |
| a project's integration branch — cut/set it, stack a build on another, sync from upstream, connect a worktree, open the roll-up PR | the **Overview** tab (integration-branch card: cut or set, stack, **Sync from upstream**, Connect worktree) and the **Pull requests** tab (the roll-up PR) | Integration branch |
| per-project settings an agent must know — which environment/slot a project's integration branch lives in | **project variables**: free-form name → value on the project (`vars`; `PATCH /api/projects/:id {vars}`); the codebase's worktree guide says what each means | Project variables |
| the TODO inbox; my PRs' CI and review requests | no page of their own: the TODO inbox is the codebase's todo-mode project (`POST /api/projects/todo`); `GET /api/today/github?repo=` rolls up my PRs' CI and review requests | TODO inbox |
| everything running now, every project type — how far each run has got, which is waiting on me | the **Running** page (`/running`): a card per run of every project type, the ones waiting on you first, with **Continue** / **Retry step** / the HITL **Launch** buttons | Running |
| every project at once, or a project type's projects — what is up next, what each needs to start | **All projects** (`/`), **Research** (`/research`), **Plans** (`/plans`), **Builds** (`/builds`): Up next in the manual order, Recently finished, Hidden, Done; a project's own page is `/projects/KEY` | Project type pages |
| run a project hands-off: implement → merge → review → fix loops, then one whole-build review before it pushes | the project's **jButton** (auto mode; `POST /api/projects/:id/auto`) | Auto mode (the jButton) |
| run exactly one loop, or one loop over ticked tickets | board **Loop frontier / Loop selected** (`{enabled: true, once: true, tickets?: [keys]}`) | — |
| a hand-built sequence — which tickets go together, who runs each, where merges/reviews/gates sit | the project's **Run setup** tab (the run plan): **Build with Fable** drafts it (`/jrunplan`), **Start plan** runs it | Run setup / run plans |
| run a research project's tickets; stop the run; why a follow-up wasn't picked up | the research project's **Run research** button (`POST /api/projects/:id/research-run`, no body): every ticket open at that moment on `/jresearch`, 4 at once, a frozen set; `{stop: true}` stops it | Run research |
| grill a plan's Figure-out tickets one after another; how far the queue has got; stop it | a plan project's **Grill Figure-outs** button (`POST /api/projects/:id/figure-out-run`, no body): its open Figure-outs, one grilling session at a time on `/jplan TICK-n` | Grill Figure-outs |
| produce a research project's outcome — the summary, PRD, plan or build its outcome instruction asks for | the research project's **Produce outcome** button: a confirmation (`GET /api/projects/:id/outcome`), then `POST … {confirm: true}` dispatches one session that makes what the outcome instruction asks for | Produce outcome |
| run a whole graph hands-off — each build started when the one before it has shipped; where it stops; a fix that must go into the builds below | the graph page's **Run graph** (`POST /api/graphs/:id/run`): first a session asks what the open HITL tickets wait on, then each build started when the one before it has shipped; it stops before a `verify` or `risk` cut, and past an open HITL ticket it goes on unless later AFK work is blocked by it | Graph run |
| what counts as high risk here, how work is cut into builds — decisions the operator already made | the codebase's **decision register** (Codebase settings; `GET`/`POST /api/projects/:id/register`) — it informs the question, never answers it: risk is always asked | Decision register |
| settle or change what a contract build says; approve a contract | the build's **Contract** tab (`/projects/KEY?tab=contract`): an agent prepares the decisions when a run gets there, the operator settles them on the page, never in a terminal — [Contract](reference/features.md#contract) |
| cut large work into builds, one per capability, handed research → plan → builds; how projects lead into each other and what each delivered; why a build is its own; **Move on** to the next one | **Graphs** (`/graphs`, one graph at `/graphs/G-n`): research, plan and build nodes joined by edges, each cut between builds with a reason; a briefing before each node, and **Move on** starts nothing | Graphs |
| turn a finished plan into build tickets and a proposed graph; ready the builds to start | a Plan project's **Ticket plan** tab: **Draft ticket plan** dispatches `jplan-to-jtickets`; the plan reviews itself; **Approve** makes the build projects and readies them | Ticket plan |
| research projects — a brief, research questions as tickets, an outcome the operator chose | a **Research** project (mode `research`): `to-jresearch` makes one from a conversation; its tickets' hand-off is `/jresearch TICK-n`, each ending in a findings document with sources | Research projects |
| review a plan before it is built — spec against the code, missing decisions, each build one capability cut for a named reason | the plan's **Ticket plan** tab (or its Review tab) → **Start review**: one agreement review of the plan, each reviewer on `jplan-review`; agreed findings are HITL `decision` tickets on the plan | Plan review |
| send review findings back to where they get fixed | retired — every review files its findings where they get fixed | Send back (retired) |
| how long tickets take / what they cost, per ticket, project or across projects; verification time, whole-suite vs filtered runs, orchestrator overhead | the project's **Analytics** tab and the **Analytics** page (`/analytics`) — passive, read off claude transcripts via the session ledger | Analytics |
| what is wrong with a codebase's gates — flaky tests, timeouts, broken environments; report a flake; how often each gate is red, how long it takes, wasted runs, late catches; the retry rule | the **Gate health** page (`/gate-health`): the gate issue register (`GI-n`; `jt flake`, `jt flake fixed`), figures per gate, the machine lock; the retry rule rides on every ticket hand-off | Gate health |
| how a run went and what got in the way — nudges, pauses, forced closes, tool errors, refused API calls, human interventions, which ticket a review finding came from | **harness capture** (no page; `.data/jticket/harness/`): `GET /api/harness/journal`, `GET /api/harness/runs`, `GET /api/harness/sessions` | Harness capture |
| mark a project done / reopen it; a retro over how its sessions went | the project header's **Mark done** (`POST /api/projects/:id/done`; `DELETE` reopens), which launches the retro (the project's **Retro** tab); the codebase's **Retros** page (`/retros`) | Mark done and the retro |
| watch what a codebase runs on, or the code itself — "check Sentry / the droplets / the scanner", "run the monitors", a codebase hygiene check | the **Monitors** page (`/monitors`): a monitor (`MON-n`) holds a recipe for one read-only check — `jmonitor-setup` writes it, `jmonitor-run` runs it into a monitor project; **Move to build** files findings on a new build | Monitors |
| see or drive a codebase's local dev environments — what's running where, restart a dev server, tail logs, which project lives in which environment, leftover worktrees; which test suite holds the machine lock, what waits, how long suites take | the **Fleet** page (`/fleet`): the codebase's fleet record (`GET /api/fleet?repo=`), its actions (`POST /api/fleet/run`), logs and test locks | Fleet |
| herdr reflecting jTicket and back — what a pane or workspace works on, herdr's sidebar showing tickets, phases and what needs me, jump to what's waiting, make a hand-started claude session a project, the herdr plugin and theme | the **herdr bridge** and the `jticket` herdr plugin (`GET /api/herdr`; `./jsuite herdr` links the plugin and applies the theme) | herdr bridge |
| be told when something happens — macOS notifications for tickets starting and finishing, a run waiting on a HITL ticket or a gate, a pause, a run ending, claude asking a question | the **Notifications** page (`/notifications`; `GET`/`PUT /api/notifications`) — the server sends them, tab open or not | Notifications |
| never run a whole test suite in a codebase — how heavy the checks jTicket runs there may be | Codebase settings (`/codebase`) → Verification: `verifyCeiling` `light` holds every sweep, gate and hand-off to lint, typecheck and the changed tests | Verification ceiling |
| worktrees — how a codebase makes/sets up/tears down worktrees; connect an integration branch to one | Codebase settings (`/codebase`) → Worktrees: the **worktree guide** (`/api/repos/worktree?repo=`), which every worktree consumer GETs first | Worktrees |
| pre-deploy and post-deploy work, "did that deploy go out", what a deploy shipped, release notes, why an audit won't start; check whether a suspected bug is real before a deploy | the **Deploys** page (`/deploys`): the standing **Pre-deploy** and **Post-deploy** projects, deploy records (`DEP-n`), `jreproduce`, `jdeploy-inspect`, `jrelease-notes` | Deploys |
| share/sync a jTicket project with a coworker | the project page's Share panel; one-time setup `packages/relay/wizard.sh` | Share / sync |

When a request spans features ("spec this, then diagram it"), do each part with
that feature's own skill rather than improvising one feature's job in another.

## Where the detail is

- [reference/features.md](reference/features.md) — one section per feature named
  above: the request, what to use, how it works; and how the suite fits together
  (the edge, the state directory, the herdr adapter, the sandbox).
- [reference/api.md](reference/api.md) — the `jt` CLI, every route by job, auto
  mode and run plans, reviews, research, deploys, monitors, fleet, gate health:
  endpoints, bodies, 409 rules and state fields.

## jTicket

**jTicket** — the planning hub. Projects, tickets (acceptance criteria,
blocked-by edges; one `type` — `story` · `task` · `bug` · `review` ·
`verification` · `research` · `decision` · `docs` — and exactly one agency
label, `afk` or `hitl`; optional `prototype` = never ships) and docs that wrap
a **shared block document** (the Documents section of `reference/features.md`). Deliberately NOT
Jira/Confluence: skills author breakdowns and documents here *locally first*.
Drive it through the **`jt` CLI** (`bin/jt`, installed to `~/.local/bin/jt`
by `./jsuite setup`; `jt help`) over the :43000 API — `jt ls/show/new/set/
comment/branch/projects/project/queue/claim/prs`, plus `jt get|post|patch|put|
delete PATH [JSON|@file.json|-]` for raw calls (body inline, from a file, or
stdin). Never hand-built `curl`, never edit `.data/jticket/jticket.json`.

Skills (all in `apps/jticket/.claude/skills`): `to-jticket`,
`to-jdoc`, `jplan`, `jplan-to-jtickets`, `jimplement`, `jorchestrate`, `jreproduce`, `to-jresearch`, `jresearch`, `jslice-report`, `jrunplan`, `j-explain`,
`j-chart`, `jdiff-tour`, `jreview-report`, `jreview-triage`,
`jreview-consensus`, `jarch-review`, `jplan-review`, `jmonitor-setup`,
`jmonitor-run`, `jintake`, `jpromote`, `jdeploy-inspect`, `jrelease-notes`, `jgraph-questions`, `jcontract`.

If jTicket isn't responding: `jsuite status`, then `jsuite start` (it refuses
a port held by a process it didn't launch — kill a stale dev server first).
Log: `jsuite logs jticket`. From a worktree, never `jsuite start|stop|restart|setup`:
run `./jsuite sandbox` instead.
