---
name: jsuite
description: Map of jSuite — one local app, jTicket, whose features are project boards and local PRs, auto mode and run plans, Running, Graphs, Analytics, documents (/e), charts (/charts), multi-reviewer code review and PR review projects (/reviews), and the Diff tab with guided tours — and which feature, skill or endpoint a request should route to (the same routing table as the repo's CLAUDE.md, for sessions outside it). Use when the user mentions jTicket or a j-feature you need context on (including the retired names jExplain, jChart, jReview, jDiff), asks which part of jSuite fits a task, how to drive jTicket (the `jt` CLI, auto mode, run plans, reviews, the Diff tab), or how to start/stop/manage the suite. API and engine detail lives in reference/api.md.
---

# jSuite — jTicket and its features

A pnpm-workspace monorepo (`jsuite root` prints where it is checked out) of one
local Nuxt app, **jTicket**, behind a Caddy edge. OrbStack resolves the
`.local` names and terminates HTTPS.

```sh
jsuite start    # jTicket + Caddy edge
jsuite status | stop | restart | logs [jticket|edge] | open | setup | sandbox | root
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

| The user wants… | Use |
| --- | --- |
| new work — "build X", "we should…", "look into Y", turning a conversation into a project; which project type it gets — **the first question** | `jintake`, asked in order, stopping at the first yes: outcome unknown → a **Research** project (`/to-jresearch`; then **Run research** and **Produce outcome**); outcome known but decisions open → a **Plan** project (`/jplan`; **Grill Figure-outs** works its Figure-outs into decision docs, then the **Ticket plan** tab drafts, reviews, approves and readies its builds); acceptance criteria writable now → a **Build** (mode `standard`; `/to-jticket`, then `/jimplement`, the board's run buttons or the **jButton**). A build whose open tickets turn out to be planning or research warns, and can copy them up into a plan or research project — the build's own tickets are left as they are |
| make a new app, or start a new codebase — "make me an app called brain", "a new repo for X" | **jStub's wizard**, not a jTicket feature: `jsuite stub new <name>` in the jSuite checkout (`bin/stub.mjs`; `./jsuite stub` alone lists its flags). An agent may run it. It confirms the name, the folder and the Nuxt UI answer in conversation first, and never picks a name itself: a request with no name is answered with a question. Then it runs the wizard with those answers as flags — `./jsuite stub new --name <name> --dir <folder> --nuxt-ui\|--no-nuxt-ui --base first`, which asks nothing — taking the first free port block the wizard proposes (it asks about the block only when the person brought one up; when jTicket is down the wizard can't check duplicate names, so it asks before passing `--without-jticket`). It never passes `--smoke` or `--start-app-only`: they are for jStub's own test, and without them the app's first commit follows its whole gate. Its report says what the wizard made and names the port block it took (the wizard's `port block …` line). Making an app is not a jTicket project: nothing goes on a board for it, and the wizard runs the app's own `./<app> jticket-setup` as its last step. What is built in the new app afterwards goes through intake (`jintake`, the row above) like any new work. `./jsuite stub test` checks that the stub still makes a working app. The wizard has no skill of its own |
| write something down to do later, or promote it — "put this in my backlog", "promote this to a build project" | the **Backlog** page (`/backlog`): each item is a project of mode `backlog`, a title and an overview only (`POST /api/projects {mode: "backlog", repo, title, description}`); **Copy** takes one to a chat anywhere, nothing starts from the page. `jpromote` makes the real project — new title and overview from what was settled (`POST /api/projects/:id/promote {mode, title, description}`) — and the item moves to Done as first written |
| break a plan/spec into tickets, query or update the board | `to-jticket` (drives :43000 through the `jt` CLI). A build whose open tickets are mostly research, decision or Figure-out work warns on its page (it holds nothing; `planningWarning`, `app/utils/planningWork.ts`, `PlanningWarning.vue`); **Copy up** — on the warning or on ticked board cards (`CopyUpModal.vue`) — copies tickets into a new or existing plan or research project, the build unwritten (`POST /api/projects/:id/planning/copy`, `server/utils/planningCopy.ts`) |
| write a spec, design doc or any page onto the board for review (block document); the format every ticket and project field takes | `to-jdoc` (it absorbed `to-jspec`) |
| chart or work a plan — the outcome is known but decisions are open | `jplan` (a **Plan** project — mode `plan`; called wayfinder / `jwayfinder` before the rename): Figure-out tickets, each grilled in one sitting into a `decision` doc recorded on it (`decisionDoc`; closing one without it is 409) |
| execute already-ticketed work | `jimplement` (claim, build, local PR, record the outcome) |
| a rich explainer / walkthrough / post-mortem | `j-explain` → read at `https://jticket.local/e/<key>`; every document is listed at `/e` |
| a project's own documents — read one beside the board, its notes, a new one | the project's **Docs** tab (every project but a monitor run): a sidebar of its docs grouped by kind, narrowed by a kind select and a text filter, beside the selected doc read inline with the reader's own article and notes rail — a note there is the reader's note; `/projects/KEY?tab=docs&doc=DOC-n`; **Open in reader**, **Edit**, **New doc** |
| a diagram the human can edit and annotate | `j-chart` → the editor at `https://jticket.local/charts/<key>` |
| be grilled about a plan | `grilling` in the terminal — always; a todo's **Grill** button, and the herdr button on a HITL `decision` ticket of a standard project, dispatch it into its own tab (prompt kinds `todo`, `standard:decision`; no branch, no PR) |
| a thorough multi-reviewer review of a project's branch, findings → tickets | the project's **Review** tab (`POST /api/projects/:id/reviews`): 4 Opus 5.5 reviewers on the global `/code-review` (`jreview-report`), then `jreview-triage`; the human files the picked findings as tickets in that project. The room is `/reviews/<key>`. On a build it is the on-demand extra review — the build's recorded verdict is its run's own **final review**; on a plan the Review tab is the plan's own review |
| review someone's GitHub PR with several reviewers, findings → post to the PR | the **Reviews** board (`/reviews`): its **Open PRs** list's **Make review project** (makes the project only — the human presses **Start review** on its Review tab), or the create modal's **Review** type (a review project with no PR yet — its page is a picker of the repo's open PRs until one is picked: `POST /api/projects/:id/pr-review {pr}`) → a **PR review project** (mode `prreview`): Start review re-fetches the PR head and runs one agreement review — 2–4 reviewers, then consensus + adversarial verification + approvability + a summary — which files each finding as a ticket on the project; the Review tab's **Post to PR** sends the picked finding tickets, with the summary, as a COMMENT review under your gh auth (never an approval) and **Rerun review** reviews the new head. The findings can be fixed **locally**: the project's **jButton** (or the board's cards / Run selected / Loop selected) fixes them as local PRs merged into `jreview/pr-<n>`, the mirror of the PR head — nothing is pushed, the PR is never touched |
| read a diff — integration branch, a local PR, a GitHub PR, two refs — or a guided tour of it | the project's **Diff** tab (`/projects/KEY?tab=diff` — the integration branch against its base, so a stacked build shows only its own work; `&pr=PR-n` / `&gh=N` / `&head=&base=`); **Build tour** dispatches one Opus `/jdiff-tour` session. Tours are for humans, never handed to reviewers |
| a few small tasks/decision tickets in ONE session ("run these together") | jTicket board: tick 2+ frontier cards → **One session** — one claude session, tickets in key order, each on its own hand-off; prompt kind `batch` (overridable per project/codebase/global); no claims, budget or subagents; HITL asks in that pane; 409 under auto mode unless every ticket is HITL (`POST /api/projects/:id/herdr-batch`) |
| a project's integration branch — cut/set it, stack a build on another, sync from upstream, connect a worktree, open the roll-up PR | the **Overview** tab (integration-branch card: base picker, **Sync from upstream** — `POST /api/projects/:id/integration-branch/sync`, a local merge, never a rebase or push — Connect worktree) and the **Pull requests** tab (roll-up PR to the project's base, `POST …/integration-pr`) |
| per-project settings an agent must know — which environment/slot a project's integration branch lives in | **project variables**: free-form name → value on the project (`vars`, e.g. `{"slot_environment": "1"}`) — the create/edit modal's **Variables** section, `POST /api/projects {…, vars}`, `PATCH /api/projects/:id {vars}` (per name; `''` drops one). jTicket gives them no meaning: `{name}` renders in any hand-off template and every hand-off of the project ends by naming them; the codebase's worktree guide says what each means. Cutting the integration branch (`POST …/integration-branch {connect?}`) also dispatches the connect session that checks it out where the guide and the variables say — by default only for a project with variables |
| the TODO inbox; my PRs' CI and review requests | no page of their own (the Board and Today pages are retired; the homepage is All projects): the TODO inbox is the codebase's todo-mode project (`POST /api/projects/todo`), read on its own page `/projects/KEY`; `GET /api/today/github?repo=` rolls up my PRs' CI and review requests |
| everything running now, every project type — how far each run has got, which is waiting on me | jTicket's **Running** page (`/running`; the sidebar entry is badged with the runs waiting on you): a card per run, the project's type named — auto mode on (at a gate or paused too, a PR review's jButton included, a research project's **Run research** too), a research outcome session out (**Producing outcome**), a research run that ended with tickets filed during it (waiting on you until dismissed or run), a review out (a PR review project's, or a plan's own review), a plan-build / ticket-plan / retro session out, or tickets launched by hand; never a monitor or the TODO list (`runSource`) — with its phase, tickets in flight and, when it stands still for the human, **Continue** / **Retry step** / the HITL **Launch** buttons; the ones waiting on you first |
| every project at once, or a project type's projects — what is up next, what each needs to start | jTicket's sidebar page per type — **Research** (`/research`), **Plans** (`/plans`), **Builds** (`/builds`); one layout: **Up next** rows in the manual order (drag, `PUT /api/projects/order {ids}`; a page reorders only its own type) with what each needs to start and a **Running** mark on one with a run on, **Recently finished** (every ticket finished, not marked done yet — each row has **Mark done**), **Hidden** and **Done** (marked done only). **All projects** (`/`, the homepage) is the same layout over all three types at once, each row naming its type; `/projects` redirects to it; a project's page stays `/projects/KEY` |
| run a project hands-off: implement → merge → review → fix loops, then one whole-build review before it pushes | the project's **jButton** (auto mode; `POST /api/projects/:id/auto`) — see below |
| run exactly one loop, or one loop over ticked tickets | board **Loop frontier / Loop selected** (`{enabled: true, once: true, tickets?: [keys]}`) |
| a hand-built sequence — which tickets go together, who runs each, where merges/reviews/gates sit | the project's **Run setup** tab (run plan: every step listed on the left, one step in full on the right, or the graph view) — **Build with Fable** drafts it, **Start plan** runs it; see below |
| run a research project's tickets; stop the run; why a follow-up wasn't picked up | the research project's **Run research** button (`POST /api/projects/:id/research-run`, no body): every ticket open at that moment, each in its own `/jresearch` session (Opus 5.5 high; `JTICKET_RESEARCH_MODEL`/`_EFFORT`), 4 at once, the rest queued in key order — auto mode with `queue: 'research'` (its behaviour the `research` row of `QUEUE_POLICY`), so the loop's queue and watchdog drive it (a gone session's ticket whose findings fail the sources check is left open and waited on, never closed — `auto.gated`). The set is frozen: a ticket filed mid-run waits for the next press. It ends when its tickets are finished and nothing follows (no merge, review, outcome or push). `{stop: true}` starts no further ticket and lets the sessions in flight finish; `{retry: true}` clears a failed dispatch; `{dismiss: true}` clears the ended run's follow-ups flag; `GET` reads it counted; anything else in the body is a 400. A run left with only tickets blocked by ones it doesn't run is flagged as standing still — Stop it. 409 for other project types, a run already on, or no open ticket. Shown on the project's strip and on **Running** |
| grill a plan's Figure-out tickets one after another; how far the queue has got; stop it | a plan project's **Grill Figure-outs** button (`POST /api/projects/:id/figure-out-run`, no body): the plan's open Figure-outs, one grilling session at a time in key order on `/jplan TICK-n` — auto mode with `queue: 'figure-out'` (the `figure-out` row of `QUEUE_POLICY`); a stopped session is the grilling asking you (the Running card flags it), a gone one's ticket is held for you and the queue moves on; `{stop: true}` ends it after the grilling in flight; 409 on every other project type. `GET …/figure-out-run` reads it |
| produce a research project's outcome — the summary, PRD, plan or build its outcome instruction asks for | the research project's **Produce outcome** button: a confirmation first (`GET /api/projects/:id/outcome` — the instruction verbatim, the findings documents it reads, the tickets still open or never run, the build tickets still open its questions were copied up from with each copy's findings document, the model), then `POST /api/projects/:id/outcome {confirm: true}` dispatches one Opus 5.5 high session (prompt kind `research:outcome`, role `research-outcome`) that makes what the instruction asks for, amends each of those build tickets (`POST …/outcome/amend {ticket, comment, description?, acceptanceCriteria?}` — a comment linking the findings, description/criteria only when sent, never status, labels or blockers; not on a build marked done) and reports `POST …/outcome/report {session?, summary, documents, projects}` (only a report naming the session out clears its mark and links projects into a graph); each report is kept on the project and listed on its Overview tab — a later outcome adds to them. Whatever it creates is created and nothing more. 409 while a research run is on, while an outcome session is out, with no outcome instruction or no findings document; `DELETE …/outcome` cancels. A card on **Running** while it is out |
| run a whole graph hands-off — each build started when the one before it has shipped; where it stops; a fix that must go into the builds below | the graph page's **Run graph** (`POST /api/graphs/:id/run` — `{}` or `{planner: 'runplan' \| 'loop'}` starts, `{stop: true}`, `{continue: nodeId}` past a stop, `{retry: nodeId}` on a hold, `{mergeDown: nodeId}`; `GET` reads it): each build is entered, cut or synced from its upstream, given the upstream's slot, planned by one `/jrunplan` session and started, then runs as its own run — final review, push, stacked PR; nothing merges to the default branch. It stops before a `verify` or `risk` cut, after a build that ended without a push, or one that left non-advisory tickets open. A fork takes a free or idle slot or is left unstarted; a build with two upstream builds is never started. Merge-down: a build that ships again is merged into every build below, each gated in full and pushed once green. See reference/api.md → Graph runs |
| what counts as high risk here, how work is cut into builds — decisions the operator already made | the codebase's **decision register** (Codebase settings; `GET`/`POST /api/projects/:id/register`, `GET`/`POST`/`PATCH`/`DELETE /api/repos/register?repo=[&key=REG-n]`): planning sessions read it before they ask and record what the operator newly decides. It informs the question, never answers it — risk is always asked |
| cut large work into builds, one per capability, handed research → plan → builds; how projects lead into each other and what each delivered; why a build is its own; **Move on** to the next one | jTicket **Graphs** (`/graphs` menu, one graph at `/graphs/G-n`): stored, hand-built graphs of research/plan/build nodes (proposed ones have no project yet; a research outcome's plan or build joins after its research node, a graph made around the research if it sat in none). A graph takes no new review or plan-review node (a save adding one is a 400; an older graph's, G-2's among them, still load) — a build is reviewed whole by its own run's final review, which the briefing after it reads as its verdict. `GET /api/graphs?repo=`, `GET /api/graphs/G-n` (a member project key works too); no hard gates — a briefing with warning `flags` before each node, and Move on (`POST /api/graphs/:id/nodes/:nodeId/enter`) starts nothing and no upstream holds it back; its one refusal is a proposed review node an older graph still holds (409) |
| turn a finished plan into build tickets and a proposed graph; ready the builds to start | a Plan project's **Ticket plan** tab: **Draft ticket plan** dispatches `jplan-to-jtickets` (spec doc citing the plan's decision docs, draft tickets with `plannedFor` each naming the decision docs it implements, proposed build nodes only — one per capability, each cut recorded with its reason (`depends`, `improvement`, `verify`, `risk`) after asking the operator which changes are high risk, no Review or Plan review node; a Figure-out still open is left out and named in the report back); the plan's own review (the plan review row) runs before **Approve**, which warns — never refuses — when it is missing, out or stale, then makes the build projects, moves the drafts in and readies them — branches cut, an ADR per decision doc on each build that starts now, a slot asked for each build that can start now (`POST /api/projects/:id/ticket-plan/approve`; `…/ticket-plan/ready`) |
| research projects — a brief, research questions as tickets, an outcome the operator chose | a **Research** project (mode `research`; made from a primed conversation with skill `to-jresearch` — user-invoked: outcome instruction, one `research` ticket per independent question, created on the operator's approval, nothing started — or `POST /api/projects {mode: "research", repo, title, research: {outcome}}` — the repo is required; `PATCH … {research: {outcome}}` changes the outcome instruction; nothing moves into or out of the mode). Listed on the **Research** page (`/research`); its findings documents read on its **Docs** tab; no branch, Diff, Pull requests or Review tab. Its tickets' hand-off is `/jresearch TICK-n` (prompt kind `research`): read-only in the main checkout, one findings document on the project tagged `research` and recorded on the ticket (`PATCH /api/tickets/:id {findingsDoc: "DOC-n"}`) — done is 409 until that document passes the sources check (the skill's `scripts/check-findings.ts` runs it first; a gone session's ticket that fails it is left open, not closed), follow-ups filed with `POST /api/tickets {title, followUpOf: "TICK-n"}` (labelled `research:follow-up`); never `/jimplement`, no auto mode (409); ledger role `research` |
| review a plan before it is built — spec against the code, missing decisions, each build one capability cut for a named reason | the plan's **Ticket plan** tab (or its Review tab) → **Start review** (`POST /api/projects/:id/reviews` on the plan): one agreement review of the plan — no diff — with each reviewer on `jplan-review`; agreed findings are HITL `decision` tickets on the plan; `GET /api/projects/:id/ticket-plan` carries the review's state and Approve warns (never refuses) when it is missing, out or stale. Plan review projects (mode `planreview`) are retired |
| send review findings back to where they get fixed | retired — **Send back** no longer exists; old `review:sent-back` tickets and `ticket.sentBack` links still show on the Review tab. Every review files its findings where they get fixed: a build's Review tab and its run's final review on the build, a PR review on its PR review project, a plan's own review on the plan (as HITL `decision` tickets) |
| how long tickets take / what they cost, per ticket, project or across projects; verification time, whole-suite vs filtered runs, orchestrator overhead | project **Analytics** tab (`GET /api/projects/:id/analytics`) and the **Analytics** page (`/analytics`; `GET /api/analytics?repo=&from=&to=&rows=1`) — passive, read off claude transcripts via the session ledger; `POST /api/analytics/backfill {project?}` adds older sessions |
| what is wrong with a codebase's gates — flaky tests, timeouts, broken environments; report a flake; how often each gate is red, how long it takes, wasted runs, late catches; the retry rule | the **Gate health** page (`/gate-health`; sidebar badge = unsolved issues): the gate issue register (`GI-n`; `GET /api/gate-health?repo=`, `POST /api/gate-health/issues` = `jt flake`, `POST /api/gate-health/issues/fixed` = `jt flake fixed`, `PATCH /api/gate-health/issues/:id {dismissed}`, `POST /api/gate-health/issues/:id/ticket {project}`), the figures per gate and the recent runs (`GET /api/gate-health/figures?repo=&days=`), the machine lock, and a monitor's pass (`POST /api/gate-health/passes`). Kinds flake, timeout, infra, failing, never-green, recurring-cause, caught-late; statuses open, filed, fixed, dismissed. The retry rule rides on every ticket hand-off. Detail in `reference/api.md` |
| how a run went and what got in the way — nudges, pauses, forced closes, tool errors, refused API calls, human interventions, which ticket a review finding came from | **harness capture** (no page yet; mechanical, kept in `.data/jticket/harness/`): the run journal `GET /api/harness/journal?project=&run=&kind=`, runs and their snapshots `GET /api/harness/runs` / `GET /api/harness/runs/:id`, session digests with friction `GET /api/harness/sessions?project=&repo=&role=&harness=&full=1`; `POST /api/harness/capture {force?}` freezes what is ready now |
| mark a project done / reopen it; a retro over how its sessions went | the project header's **Mark done** (`POST /api/projects/:id/done {retro?}`, `DELETE` reopens): stamps `project.doneAt` — done whatever its tickets say; the mark is the only way a project is done: an unmarked one whose tickets are all finished waits under its type page's **Recently finished**, each row with its own Mark done — and launches the **retro**, one Opus session on the global `/retro` skill (prompt kind `retro`) that reads the project's sessions via the harness capture and reports findings (`POST /api/projects/:id/retro/findings`), shown on the project's **Retro** tab. Rerun `POST /api/projects/:id/retro`, cancel with `DELETE`. Each finding is kept once in the codebase's **retro backlog** (`RF-n`; matched by fingerprint or the `matches` key the session sends, a repeat adding a sighting instead of a duplicate), listed on the **Retros** page (`/retros`; `GET /api/retros?repo=|project=`), filed as a ticket (`POST /api/retros/:id/ticket {project, agency?}` — finishing it marks the finding fixed) or dismissed (`PATCH /api/retros/:id {dismissed}`) |
| watch what a codebase runs on, or the code itself — "check Sentry / the droplets / the scanner", "run the monitors", a codebase hygiene check | the **Monitors** page (`/monitors`): a per-codebase **monitor** (`MON-n`) holds a recipe for one repeatable, read-only check. **New monitor** (`POST /api/monitors {repo, purpose, name?}`) + **Set up** (`POST /api/monitors/:key/setup`) dispatch a Fable 5.2 session on `jmonitor-setup` that explores the codebase, proves the check and PUTs the recipe (`PUT /api/monitors/:key`); **Discover** (`POST /api/monitors/discover {repo}`) proposes them. **Run** (`POST /api/monitors/:key/runs`) makes a **monitor project** (mode `monitor`) and dispatches an Opus 5.5 high session on `jmonitor-run`, which reports to `POST /api/projects/:id/monitor-run/report`; findings are record-only tickets there, marked new or recurring against the run before and tagged with the **priority** the run triaged them as (`priority:critical|high|medium|low`). **Move to build** (the run's banner; `POST /api/projects/:id/monitor-run/promote {level, title?}`) makes a new build project and files the findings at a level and up — critical only, high and up, medium and up, all — on it as tickets (never into a project that already exists); the findings stay on the run as its record. Manual runs only |
| see or drive a codebase's local dev environments — what's running where, restart a dev server, tail logs, which project lives in which environment, leftover worktrees; which test suite holds the machine lock, what waits, how long suites take | the **Fleet** page (`/fleet`): a codebase answers a small contract, its **fleet record** (`GET /api/fleet/contract`; `PUT /api/fleet/record?repo= {state, run?, locks?, notes?, sources?, verified?, author?}`, written by the `fleet:setup` session — Codebase settings → Fleet, `POST /api/fleet/setup?repo= {prompt}`): `state` prints the environments as JSON (children one level, free places, the actions valid now), `run` performs one action. `GET /api/fleet?repo=` is the fleet now, each environment joined to its project or ticket by branch, with `flags` for leftovers; with no record it is introspected from git worktrees and compose containers, read-only. `POST /api/fleet/run?repo= {env, action, params?}` runs an action (JSON body; one at a time per root environment; `DELETE /api/fleet/run?repo=&env=` stops it); `GET /api/fleet/logs?repo=&env=&source=&tail=` streams a log source (`&follow=0` for the tail as text; `source=job` is the last action's output). An optional `locks` command lists the codebase's verification locks — holder, its step, waiters — summed up on the page in one line that leads to Gate health's machine lock section (`/gate-health#locks`; `/fleet?locks=1` redirects there), and sampled every 5s into a history of runs: `GET /api/fleet/locks?repo=&days=` (per lock and command: typical, slow, spread, wait, per step). Detail in `reference/api.md` |
| herdr reflecting jTicket and back — what a pane or workspace works on, herdr's sidebar showing tickets, phases and what needs me, jump to what's waiting, make a hand-started claude session a project, the herdr plugin and theme | the **herdr bridge** (spec DOC-92, herdr ≥ 0.9.5): jTicket mirrors each watched herdr session live over its socket and writes its state back as pane/workspace metadata tokens and agent views; panes join the session ledger by claude session id, never by label. `GET /api/herdr` is the mirror (`sessions`, `untracked`, `bridge`); the `jticket` herdr plugin (`apps/jticket/herdr-plugin`) calls `POST /api/herdr/hello`, `GET /api/herdr/context`, `POST /api/herdr/open`, `POST /api/herdr/next-waiting`, `POST /api/herdr/view`, `GET /api/herdr/inbox` + `POST /api/herdr/inbox/act`, `GET`/`POST /api/herdr/track`. `./jsuite herdr` (also asked by `./jsuite setup`) links the plugin and applies the jTicket theme to herdr and Ghostty, each optional |
| be told when something happens — macOS notifications for tickets starting and finishing, a run waiting on a HITL ticket or a gate, a pause, a run ending, claude asking a question | the **Notifications** page (`/notifications`): switches per kind (`GET`/`PUT /api/notifications {enabled?, sound?, kinds?}`) and a test button (`POST /api/notifications/test`). The server sends them, tab open or not, from the store's own saves (`server/utils/notify.ts`, rules `app/utils/notifications.ts`) and from herdr agents that sit `blocked`; delivered by a small notifier app the server builds (`apps/jticket/notifier`, jTicket's name and logo, a click opens the ticket or the asking herdr pane), with `osascript` as the fallback. Live jTicket only — a sandbox sends none |
| never run a whole test suite in a codebase — how heavy the checks jTicket runs there may be | Codebase settings (`/codebase`) → Verification: `verifyCeiling` `light` (`PATCH /api/repos?path= {verifyCeiling: "light"}`) holds every merge sweep, gate sweep, merge-down and ticket hand-off to lint, typecheck and the changed tests; the worktree guide says what those commands are, and the worktree kickoff asks for both |
| worktrees — how a codebase makes/sets up/tears down worktrees; connect an integration branch to one | Codebase settings (`/codebase`) → Worktrees: kickoff dispatches `worktree:kickoff`, the agent PUTs the guide to `/api/repos/worktree?repo=`; Connect worktree dispatches `worktree:connect` → `POST /api/projects/:id/worktree` (re-checked against `git worktree list`). Every worktree consumer GETs the guide first |
| pre-deploy and post-deploy work, "did that deploy go out", what a deploy shipped, release notes, why an audit won't start; check whether a suspected bug is real before a deploy | jTicket's **Deploys** page (`/deploys`). Each codebase has two **standing projects** — **Pre-deploy** and **Post-deploy** (builds marked `standing`; `POST /api/projects/standing {repo}` get-or-creates them; never done) — where the codebase's audit and every run's out-of-scope review findings file, the filing session choosing which. A ticket labelled `reproduce` dispatches `jreproduce` (failing test + verdict, never a fix; a proved bug stays open as the fix ticket). A **deploy** (`DEP-n`) is one audited window: the audit opens it with `POST /api/deploys {repo, head, base?}` — 409 while the last one is unanswered or post-deploy tickets due from a deploy that went out are still open — and the human answers it, `POST /api/deploys/:key/mark {deployed}`. Gone out: Post-deploy's open tickets become due, and two sessions start — `jdeploy-inspect` (read-only; what production runs, the due tickets) and `jrelease-notes` (one `release-notes` doc from `GET /api/deploys/:key/changes`). `mode: predeploy` is retired (400); `POST /api/deploys/fold-in {repo}` folds old audit boards and `… follow ups` projects into the two. Endpoints in `reference/api.md` → Deploys |
| share/sync a jTicket project with a coworker | the project page's Share panel; one-time setup `packages/relay/wizard.sh` |

When a request spans features ("spec this, then diagram it"), do each part with
that feature's own skill rather than improvising one feature's job in another.
Endpoints, bodies, 409 rules and state fields: `reference/api.md`.

## jTicket

**jTicket** — the planning hub. Projects, tickets (acceptance criteria,
blocked-by edges; one `type` — `story` · `task` · `bug` · `review` ·
`verification` · `research` · `decision` · `docs` — and exactly one agency
label, `afk` or `hitl`; optional `prototype` = never ships) and docs that wrap
a **shared block document** (see Documents below). Deliberately NOT
Jira/Confluence: skills author breakdowns and documents here *locally first*.
Drive it through the **`jt` CLI** (`bin/jt`, installed to `~/.local/bin/jt`
by `./jsuite setup`; `jt help`) over the :43000 API — `jt ls/show/new/set/
comment/branch/projects/project/queue/claim/prs`, plus `jt get|post|patch|put|
delete PATH [JSON|@file.json|-]` for raw calls (body inline, from a file, or
stdin). Never hand-built `curl`, never edit `.data/jticket/jticket.json`.

- **Local PRs** — GitHub for the local repo: a ticket branch squash-merged onto
  the project's integration branch by jTicket (`POST /api/prs`, merge button;
  `POST /api/prs/:id/merge` answers `headWorktree` so the sweep can remove a
  worktree still holding the merged branch). No push; the **Diff** tab renders
  the diff. Only the integration branch reaches origin, through the roll-up PR
  on the **Pull requests** tab (`POST …/integration-pr` pushes, then opens or
  finds the integration → base PR) — and every auto-mode run that ends itself
  makes that same call as it ends (out of work, a one-loop run, a finished
  plan, a stop honoured; never a run turned off by hand, never a PR review
  project). `project.auto.shipped` says how it went. The Overview tab cuts or sets the
  integration branch and connects its worktree.
- **Stacked builds** — `project.integrationBase` is the branch a build was cut
  from and its roll-up PR targets (`''` = the default branch, else another
  build's integration branch; at most one upstream). A stacked build shows only
  its own work — Diff tab, slice size, Review tab measure from where it meets
  the upstream. **Sync from upstream** merges the base in locally (upstream
  squash-merged → what it merged into becomes the base and the roll-up PR is
  retargeted); a conflict answers `ok: false` with nothing moved.
- **No Board or Today page** — both are retired: the homepage (`/`) is **All
  projects**, a project's board is its own page (`/projects/KEY`), and the
  codebase's TODO inbox is its todo-mode project's page.
- **Auto mode (the jButton)** — on build projects and PR review projects.
  The server loops implement → merge → review →
  fix → merge (`server/plugins/autoLoop.ts`). Each loop dispatches the AFK
  frontier on Opus 5.5 high, each ticket in its own session, at most 4 at once
  (the rest queue in key order; `/jimplement`, local PRs) — or, **orchestrated**, one
  Fable 5.2 `/jorchestrate` session per phase working tickets through Opus 5.5
  subagents in pooled worktrees, claiming each via `POST …/auto/claim` (budget
  2–4 in flight, never 1, enforced server-side) and spec-checking it before marking it
  done; an orchestrator that is gone is replaced — waits for every ticket, runs the
  merge sweep on Sonnet 5.5 high (only the PRs it was handed; it then runs the
  codebase's full gate once on the merged tip and reports back via
  `…/auto/merge-report {unmerged, verify}` — `verify.flakes` lists what passed
  only when rerun alone, Gate health sightings; the sweep fixes nothing; an unlandable PR pauses the loop, a
  red tip's fix tickets are worked before the run builds on it), starts a 2-reviewer **consensus review** on Opus 5.5 high
  (Sonnet 5.5 high `/jreview-consensus` files only findings BOTH raised — in-scope, or
  any critical break, as tickets in the project (handed back to jTicket, which
  updates the open finding ticket a finding matches instead of filing a duplicate); out-of-scope into a
  `<PROJ-key> follow ups` project; reviewers mark `scope: in|out`), implements
  + merges those, loops again. HITL is never auto-dispatched. Watchdog: a
  session stopped with its ticket open 10m is checked in with — it chooses:
  keep waiting on a running check, finish, or close out as stuck — and again
  every 10m; only a session that is gone (1m) has its ticket marked done by
  the loop and the rest filed as `auto-loop:carryover` (inherits blocks; a
  second carryover is HITL). Loop tickets run only the checks their own change
  needs; the full gate is the merge sweep's (a run plan's merge step may ask
  for a light check instead — next bullet). Pane cleanup after each phase never
  closes a working/blocked agent, an open ticket's pane or an unlabelled pane;
  a review's tabs are the review watcher's to close.
  **The final review**: a build whose run is about to end with nothing left
  to do (the jButton out of work; a run plan past its last step with no open
  AFK ticket) is reviewed whole first — the integration branch against its
  base (the slice base for a stacked build), architecture pass first, then 2
  reviewers; its AFK findings are fixed and merged, a HITL finding stays open
  and holds nothing — and only then does the run end and push (it pushes
  nothing while the tip's last merge report is not green, or a sweep never
  reported: `shipBlocker`, journal `ship-refused`). A one-loop
  run, a run asked to stop and a PR review project end without it. Kept on
  `project.auto.finalReview`; `project.auto.final` is set while it runs.
  With nothing open left, a last Opus 5.5 session writes the ≤500-word
  `outcome` doc (`…/auto/outcome-report`). "Stop at the end of next loop"
  finishes the loop in progress. **Strays** — AFK tickets filed into the
  project during a run (a session's follow-up) that none of its lists holds —
  are picked up as fixing work at the end of each fixing round, before a loop
  or final review ends and before a run plan ends, so a run never ships with
  them todo (`strayTickets`, journal `strays-picked-up`). State `project.auto`.
- **Run setup / run plans** — `project.runPlan` (`PUT …/run-plan`; 409 while
  running — **Unlock & stop** / **Stop after this step**). Steps: **implement**
  (each ticket its own `/jimplement` agent, Opus 5.5 high by default, or a
  Fable 5.2 `/jorchestrate` group with its own model/effort and budget;
  `GET …/auto/queue?orchestrator=n`, a solo ticket's claim is refused),
  **merge** (its tip check is `step.verify`: `full`, the codebase's whole
  gate, or `light` — lint, typecheck and the merged PRs' own tests, no whole
  suite; the merge a review reads is light and the plan's last merge is
  full whatever they say, a review that files no fix tickets gets one full
  gate sweep on its tip before the run ships, a tip-red fix merge runs only
  the failed suites plus check while a full sweep is still to come, and the
  PRs light merges landed are named to the next full sweep; `/jrunplan`
  chooses per merge; a codebase whose `verifyCeiling` is `light` — Codebase
  settings → Verification — runs every merge light, the last included, owes
  no gate sweep, and ships on a green light check), **review** from a checkpoint (optional `/jarch-review` pass first:
  `arch-reviewing` → `arch-fixing` → `arch-merging`; then a 2–4 reviewer
  consensus review, Opus 5.5 medium by default — placed between slices only:
  the engine's final review closes a finished build, and the tab draws it
  after the last step), **gate** (`{continue: true}`).
  Before every implement step after the first, when the tip moved, a
  `/jslice-report` session writes a ≤300-word `slice` doc (`…/auto/slice-report`)
  that the step's agents read first. Strict ordering: open blockers must sit in
  an earlier implement step with a merge between. **Start plan** =
  `POST …/auto {enabled: true, plan: true}` (409 if auto is on or a build is in
  progress). A run stopped early leaves `project.auto.resume` (where it got
  to); **Continue plan** = `{enabled: true, plan: true, resume: true}` picks the
  saved plan up at that step (matched by step id, so edits since are allowed
  for), keeps the finished steps' records and checkpoints, and validates only
  the steps from there on — finished tickets in a step are never a problem,
  they're skipped. **Build with Fable** = `POST …/run-plan/build` (`DELETE` cancels):
  one Fable 5.2 high `/jrunplan` session (prompt kind `runplan:build`) PUTs the
  plan until `problems` is `[]` and reports via `…/run-plan/built`. When the
  project holds a second capability with a named reason to be a build of its
  own (never for size, a feature flag or "safe to ship"), it first
  **proposes a split** with the question tool (its pane is flagged in herdr)
  and, only on a yes, `POST …/run-plan/split {builds: [{title, note, reason, why?, tickets}]}`
  chains a build project per later capability after this one in a graph, the
  reason on the edge, and moves the tickets — nothing is started or entered. Every
  implement step keeps to the **concurrency rule**: at most 4 sessions at
  once (an orchestrator counts as one) — own agents only (4 at once), mixed
  (1 orchestrator + 3 own agents at once), or 2 orchestrators alone with no
  solo ticket; each orchestrator 2 in flight (never 1) and 4+ tickets in its
  group — fewer is a `problems` entry, and a group that has shrunk under 4 by
  step time runs as own agents. A step may hold more tickets
  than that: its ticket list is a **queue** in the builder's order, and the
  engine starts the next own-agent ticket as a session frees. A review's fix
  tickets go out 3 at a time; a merge sweep, review or report that goes
  silent (45 min; reviews and sweeps 90) pauses the run — Retry step re-runs
  it; a sweep's report that landed during the pause is applied instead, and
  with none the sweep runs again even when its PRs all landed.
- **Graphs** (`/graphs`) — how a large piece of work is cut into builds, one
  per capability (a capability stands alone: one sentence with no "and", one
  walkthrough; line count never decides a cut), and handed along. Every cut
  between two builds has a reason on its edge — `depends`, `improvement`,
  `verify` (production verifies the earlier build first) or `risk` (a step of a
  high-risk change, the operator's call) — and a graph's run stops on the last
  two. A stored graph (`G-n`) of
  research, plan and build nodes joined by directed edges, any mix, a project in
  at most one node; a **proposed** node has no project yet. A graph takes no
  new review or plan-review node (a save that adds one is a 400) — a build is
  reviewed whole by its own run's final review; an older graph's review nodes
  (G-2's) still load, draw and save. Each node shows its
  project's progress and outcome report, and each build its slice size
  (a fact; no size is flagged). **No
  hard gates**: before each node is a briefing over all its upstreams (tickets,
  running work, roll-up PRs and CI, each upstream build's final review — its
  verdict, open findings, and whether the branch moved since — the base) whose
  `flags` only warn; **Move on** creates a proposed node's project and starts
  nothing; its one refusal is a proposed review node an older graph still
  holds (409).
  The briefing after a research node shows its findings, outcomes and the
  tickets an outcome misses; a plan or build its outcome makes joins the graph
  right after it.
  The project page shows the graph strip, and the briefing as a banner until
  its node is entered. Machine-local; cross-project blockers make no graph.
- **Ticket plan** (Plan projects' tab) — **Draft ticket plan** runs one Fable
  5.2 `/jplan-to-jtickets` session: the spec as a doc, draft build tickets on
  the plan (`plannedFor` = a proposed build node; record-only, off the
  frontier), and the proposed builds — builds only, no review nodes — in the
  plan's graph. The plan then reviews its own spec and ticket plan (below).
  **Approve** warns, never refuses, when that review is missing, out or
  stale; it creates the build projects and moves the drafts in, then readies
  them (branches cut, ADRs committed, a slot asked for each build that can
  start now); it starts no build and enters nothing.
- **Send back** — retired. Every review files its findings where they get
  fixed: a build's Review tab and its run's final review on the build, a PR
  review on its PR review project, a plan's own review on the plan. What was
  sent before keeps its `review:sent-back` label and `ticket.sentBack` link.
- **Analytics** (`/analytics`, and a project's Analytics tab) — session
  timing and cost per ticket, measured passively: dispatches run claude with
  `--session-id` and log it to `.data/jticket/sessions.json`; the transcript
  under `~/.claude/projects/` is parsed for duration, research → first edit,
  verification runs (category + whole/filtered scope), PR time and token
  cost. Orchestrations are measured whole and per inner ticket. Agents report
  nothing; `POST /api/analytics/backfill` matches older transcripts to tickets.
  The verification figures link to Gate health, which reads the same runs per gate.
- **Research projects** (`/research`) — mode `research`: a brief, one research
  question per `research` ticket, and a free-form outcome instruction
  (`project.research.outcome`). `/to-jresearch` makes one from a primed
  conversation; **Run research** runs every open ticket on `/jresearch`
  (read-only, 4 at once, a frozen set; auto mode with `queue: 'research'`), each
  publishing one findings document with sources — a ticket can't finish
  without one that passes the sources check (`findingsGate`; the skill's
  `check-findings.ts`); follow-ups (`followUpOf`) wait for the next run;
  **Produce outcome** runs one session only on the operator's confirmation and
  keeps what it made on `project.researchOutcomes`. A research node in a graph
  briefs what comes after it. Endpoints in `reference/api.md` → Research
  projects.
- **Deploys** (`/deploys`) — a codebase's standing **Pre-deploy** and
  **Post-deploy** projects, its deploy records (`DEP-n`), the audit's door,
  the inspection and the release notes; `reproduce` tickets (`/jreproduce`:
  failing test + verdict `reproduced`/`flaky`/`not-reproduced`/
  `already-fixed`/`invalid`, no fix). Endpoints in `reference/api.md` →
  Deploys.
- **Codebase settings** (`/codebase`) — prompt overrides (ticket → project →
  codebase → global → built-in), the **worktree guide** (agents take its
  cheapest fitting form, slim/test-only, and tear down once the PR is open),
  and **Verification**: the most any check may run there (`verifyCeiling`,
  `full` or `light` — `light` = lint, typecheck and the changed tests, never
  a whole suite, in every sweep, gate and hand-off).
- **Monitors** (`/monitors`) — per-codebase, read-only checks of a service
  the codebase depends on or of its own code. A setup session writes each
  one's recipe; every run is its own record-only monitor project whose
  findings are tickets marked new or recurring. Detail in `reference/api.md`.
- **Fleet** (`/fleet`) — the codebase's local dev environments, live: what
  runs where, the project or ticket each belongs to, their logs as streams,
  and the codebase's own commands as buttons. Driven by the codebase's
  **fleet record** (two commands it answers, and an optional third, `locks`:
  who holds the machine's suite lock, who waits, how long suites take — shown
  on Gate health's machine lock section); with none, a read-only view of git
  worktrees and compose containers. Detail in `reference/api.md`.
- **Gate health** (`/gate-health`) — what is wrong with a codebase's gates and
  how each runs. A register of gate issues (`GI-n`: flaky tests, timeouts,
  broken environments, tests a monitor found failing, and derived ones — a
  gate never green, a recurring lint rule or type error, a gate caught late
  at merge sweeps), each kept once by fingerprint with a sighting per
  occurrence; statuses open, filed, fixed, dismissed, read never stored; the
  sidebar's number is the unsolved ones. Sessions report with `jt flake` and
  `jt flake fixed`, merge sweeps in `verify.flakes`. Every ticket hand-off
  carries **the retry rule** — rerun the failing test's file alone up to three
  times; a pass is a flake to report, still failing is a real failure to fix
  inline (a sweep fixes nothing) — and names the known flakes. Above the
  issues, a row per gate (red rate, durations, wasted runs, late catches, top
  causes), then the last 50 runs joined to the machine lock, and the lock.
  Detail in `reference/api.md`.
- **Share/sync** — pull-only snapshots over Supabase Realtime Broadcast,
  sealed end-to-end; 2-hour capability links; every pull approved in the
  serving side's UI; peer-owned entities read-only, never dispatchable.

- **Documents** — every doc, spec, review report and explainer is a block
  document (the format `j-explain` documents: prose, code, diff, chart, image,
  steps, compare, timeline, takeaway, glossary) in one pool,
  `.data/jexplain/`, served at `/api/documents`. A doc record
  (`/api/docs/DOC-n`) wraps one by its `documentKey`. The reader is
  `/e/<key>` (per-block notes rail, "Copy notes for Claude", tags, **Export
  PDF**), the library `/e` (full-text search, kind chips). Every document is
  published with one tag, its kind; the library lists and searches only
  `explainer`, `research`, `decision`, `spec` and `proposal` — reports and
  review outputs wait for its **Other kinds** switch.
- **Charts** — Claude pushes Mermaid (`j-chart`, `chart.py`); jTicket lays it
  out as an Excalidraw scene; the human redraws and pins shape notes in the
  editor (`/charts/<key>`, list `/charts`); Claude reads scene + notes back off
  `.data/jchart/`. After first import the canvas is the source of truth. A
  chart block in a document IS the chart the editor opens.
- **Reviews** — every review belongs to a project. A project's **Review** tab
  runs **four Opus 5.5 reviewers** (global `/code-review`, never the repo's
  own), each publishing a report document via `/jreview-report` at a
  pre-assigned key; the review watcher (`server/plugins/reviewWatcher.ts`) sees
  every report land, dispatches the Opus 5.5 triager (`/jreview-triage` →
  deduped findings), closes the review's panes (never a busy one) and removes
  its worktree. **Filing findings as tickets is the human's button**, into
  that project. The auto loop's and run plan's **consensus reviews**
  (`reviewers: 2`, `consensus: {projectKey, loop}`) skip triage: a Sonnet 5.5 high
  `/jreview-consensus` session files only agreed findings (in-scope → the
  project; out-of-scope → `<PROJ-key> follow ups`); `pass: 'architecture'`
  runs one reviewer on `/jarch-review`. The room `/reviews/<key>` shows any
  review live. State `.data/jreview/`.
- **PR review projects and the Reviews board** — mode `prreview`, one GitHub
  PR, reviewed and never changed. They leave the type pages for
  the **Reviews** board (`/reviews`; they join no new graph — one an older
  graph already holds still shows there as a Review node), which also lists the
  codebase's open PRs a page at a time (`GET /api/repos/prs?repo=`; drafts left
  out unless `&drafts=1`). The project's Review tab's **Start review**
  (`POST /api/projects/:id/reviews {reviewers?}`, 2–4) re-fetches the PR head
  and runs an **agreement review**: reviewers
  use the codebase's own `code-review` skill when it has one (a skill named exactly that; else the global /code-review), an Opus 5.5
  `/jreview-consensus` keeps what every reviewer raised, adversarially verifies
  each (`verify`), judges approvability and hands findings + `assessment`
  back; jTicket files each finding as a `bug` ticket (`review:finding`; AFK
  when the PR introduced it, HITL when it was there before — `scope: out`;
  reruns update the matching ticket). Post to PR (human-only) posts the picked
  finding tickets as one COMMENT review — never an approval. **Fixing
  locally**: the tickets are ordinary frontier tickets (prompt kind
  `review:fix` — always a local PR onto `jreview/pr-<n>`, never pushed), and
  the project's **jButton** runs the loop over them: it makes open in-scope
  findings still labelled HITL AFK as it starts, turns off when no AFK ticket
  is left on the frontier (it never waits on HITL findings) and writes no
  outcome report; 409 with no PR yet or while a review is out, and Start /
  Rerun review is 409 while it runs. Once the branch carries merged fixes a
  re-fetch MERGES the PR head into it instead of fetching over it (409 on a
  conflict), and Post to PR anchors to the PR's own head (`review.prHeadSha`).
- **A plan's own review** — a plan reviews its own spec and ticket plan
  before Approve (`project.planReview = {planProjectId (the plan itself),
  runs}`), never changing either. Start review on its Ticket plan (or Review)
  tab runs the same agreement review with the plan as its subject (no branch,
  worktree or diff): reviewers run `/jplan-review` in the main checkout over
  the plan's resolutions, docs and ticket plan and the code, then
  `/jreview-consensus`; agreed findings are HITL `decision` tickets on the
  plan. Refused (409) while the ticket plan is being drafted, or for a plan
  with no ticket plan and no docs. Approve warns, never refuses, when the
  review is missing, out or stale. Plan review projects (mode `planreview`)
  are retired: new ones are a 400; stored ones still load on the Reviews board.
- **Diff tab and tours** — side-by-side, server-highlighted rows, expandable
  context, full-file view, for the project's own branch or a `?pr=` / `?gh=` /
  `?head=&base=` target. The file list's chips show only some kinds of file
  (source, tests, docs, config, generated, assets) and its order menu sorts by
  path or line churn. **Build tour** dispatches one Opus `/jdiff-tour`
  session that posts its stops back; the floating tour bar walks them
  (`?stop=i` deep links). Tours live in `.data/jdiff/tours.json`.

Skills (all in `apps/jticket/.claude/skills`): `to-jticket`,
`to-jdoc`, `jplan`, `jplan-to-jtickets`, `jimplement`, `jorchestrate`, `jreproduce`, `to-jresearch`, `jresearch`, `jslice-report`, `jrunplan`, `j-explain`,
`j-chart`, `jdiff-tour`, `jreview-report`, `jreview-triage`,
`jreview-consensus`, `jarch-review`, `jplan-review`, `jmonitor-setup`,
`jmonitor-run`, `jintake`, `jpromote`, `jdeploy-inspect`, `jrelease-notes`.

## How it fits together

- **One edge**: Caddy routes `jticket.local` to :43000, serves `jsuite.local`
  from `www/`, and answers the redirect-only hosts itself. Only Caddy is
  Dockerised; jTicket runs natively (it needs host `git`/`gh`/`herdr`/`claude`).
- **One state directory**: `$(jsuite root)/.data/` (gitignored) via
  `@jsuite/data` (`appDataDir`/`appDataFile`); the subdirectories keep the
  retired apps' names (`jticket`, `jexplain`, `jchart`, `jreview`, `jdiff`).
  Entity ids are UUIDv7s; keys (`TICK-n`, `PROJ-n`, `G-n`) are what you use. A
  pre-UUID id (`tick_…`) still resolves, through the one-off migration's map
  `.data/jticket/id-migration.json`.
- **One document pool and one chart pool**: `@jsuite/documents` (extends
  `@jsuite/charting`) serves `/api/documents` over `.data/jexplain/` and
  `/api/charts` over `.data/jchart/`.
- **One herdr adapter**: `@jsuite/herdr` (`ensureHerdrWorkspace`,
  `acquirePackedPane`, `startClaudeIn`) dispatches whole terminal claude
  sessions — panes packed 2×2 per tab, model/effort via agent args — for
  everything jTicket runs: ticket work, loops, batches, merges, worktree
  prompts, slice/outcome reports, reviewers, triage and consensus, tours. Nothing runs a headless claude. Every pane
  lives in the herdr session `jticket` (never herdr's default session;
  `HERDR_SESSION` overrides, the sandbox uses `jsuite-sandbox`) — watch it
  with `herdr session attach jticket`.
- **Notes loop**: documents and charts keep human feedback in
  `<key>.notes.json` sidecars — annotate in the browser, Claude reads it back.
- **Skills are jTicket's** in `apps/jticket/.claude/skills` (plus this one at
  the repo root); `./jsuite setup` installs them all globally from
  `SKILLS_MANIFEST`, prunes dangling links, and shims `jsuite` + `jt` into
  `~/.local/bin`.
- **Sandbox**: from a worktree, never `jsuite start|stop|restart|setup`; run
  `./jsuite sandbox` instead (a copy of the live `.data`, engines off, git/gh
  writes and herdr sessions refused outside `--repos`).

If jTicket isn't responding: `jsuite status`, then `jsuite start` (it refuses
a port held by a process it didn't launch — kill a stale dev server first).
Log: `jsuite logs jticket`.
