# jTicket HTTP API

Base URL `${JTICKET_URL:-http://localhost:43000}` — `jt` reads the same variable, so
every example here is a `jt` call (`jt get|post|patch|put|delete PATH [JSON|@file.json|-]`;
`-` = stdin). The running app also serves a live reference at `/api-guide`.

## Contents

- Endpoints — the table below, one row per route
- Query params
- Payloads
  - Project
  - TODO project (per codebase)
  - Pre-deploy and Post-deploy — a codebase's two standing projects
  - Deploys — the record of each audited deploy
  - Ticket
  - Ticket comments
  - Local PRs
  - Codebase worktrees
  - Doc
  - Attachments (images in ticket markdown)
  - Images in docs (`image` blocks)
- Bulk import
- Storage

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET / POST | `/api/projects` | List / create projects |
| POST | `/api/projects/todo` | Get-or-create a codebase's TODO project (idempotent; the only way to make a `todo`-mode project) |
| GET / PATCH / DELETE | `/api/projects/:id` | One project (id **or** key) |
| POST | `/api/projects/:id/promote` | Promote a **backlog item** `{mode: 'research'\|'plan'\|'standard', title, description, research?: {outcome}}` (the `jpromote` skill): makes a NEW project in its codebase and marks the item done with `promotedTo`, its own words kept → 201 `{project, item}`. Starts nothing. 400 without a mode, title or description; 409 for a project that isn't a backlog item, or one promoted already |
| GET / POST / PATCH / DELETE | `/api/repos` | Known repos = **codebases** (POST remembers a path after probing it; PATCH `?path=` `{prompts}` sets the codebase's prompt overrides; DELETE `?path=` forgets it and its settings) |
| GET / PUT / DELETE | `/api/repos/worktree?repo=` | The codebase's **worktree guide** — how it creates, sets up, runs and tears down worktrees. Read it before making any worktree |
| GET / POST / DELETE | `/api/projects/:id/worktree` | The integration branch's **worktree link** (status re-checked against git; POST `{path, notes, author}` records it, `{blocked, slot}` reports why it can't be connected) |
| GET | `/api/repos/probe?path=` | Is this path a usable git clone? (answers, never errors) |
| GET / POST | `/api/tickets` | List / create tickets |
| GET / PATCH / DELETE | `/api/tickets/:id` | One ticket (id or key) |
| POST | `/api/tickets/:id/comments` | Add a comment to a ticket |
| DELETE | `/api/tickets/:id/comments/:commentId` | Delete one comment |
| POST | `/api/tickets/:id/herdr` | Dispatch the ticket's hand-off `{prompt, ownTab?}` into a herdr pane (409 for an AFK ticket while its project runs auto) |
| POST | `/api/import` | Bulk-author a whole breakdown |
| POST | `/api/tickets/:id/branch` | Cut the ticket's local work branch off the integration branch |
| GET / POST | `/api/prs` | List / open **local PRs** (ticket branch → integration branch, merged by jTicket) |
| GET / PATCH / DELETE | `/api/prs/:id` | One local PR (id or `PR-n`); PATCH status only to `closed` / `open` |
| POST | `/api/prs/:id/merge` | Squash-merge locally (a real merge when the PR brings upstream history); deletes the branch, ticket → `merged`; 409 on conflict |
| PATCH | `/api/projects/:id` `{vars}` | Set the project's own **variables** — free-form name → value, e.g. `{"vars": {"slot_environment": "1"}}` (also accepted by `POST /api/projects`). Merged per name; `''` drops one. Named at the end of every hand-off of the project; the codebase's worktree guide says what each means |
| POST | `/api/projects/:id/integration-branch` | Cut (or adopt) the project's empty integration branch `{branch?, base?, connect?}` off its base — the default branch, or another build's integration branch to stack on (recorded as `integrationBase`) — and push it; a codebase with no `origin` remote gets it locally only (`pushed: false`, `pushWhy` says why). `connect` also dispatches the session that checks it out where the codebase's worktree guide and the project's variables say (left out: only for a project with `vars`); the answer's `connect` is `{dispatched, why, agent}` |
| GET | `/api/projects/:id/integration-branch` | The integration branch against its base: base, ahead/behind, unpushed, whether the upstream looks merged, what Sync would do, `slice: {files, additions, deletions}` (`?force=1` re-asks origin and gh) |
| POST | `/api/projects/:id/integration-branch/sync` | **Sync from upstream**: fetch, merge the base in locally (never rebase, never push); upstream squash-merged → what it merged into becomes the base and the open roll-up PR is retargeted. `{ok, case, …}` — a conflict is `ok: false`, nothing moved |
| GET | `/api/projects/:id/branches?q=&fetch=1` | Branches in the project's repo, local + origin, for adopting an integration branch |
| GET | `/api/projects/:id/github` | The project's GitHub side: repo, integration-branch state, its open PRs with Diff tab (`diffUrl`) + github.com links |
| GET | `/api/projects/:id/diff` | The Diff tab's rows for a target: none = the project's branch against its base (a stacked build shows only its own work), `?pr=PR-n`, `?gh=<n>`, or `?head=&base=` → `{ target, files }` |
| GET | `/api/projects/:id/diff/file` | One file at a commit, highlighted (`?oid=<headOid>&path=`) → `{ lines }` |
| GET / POST / DELETE | `/api/projects/:id/diff/tour` | A target's guided tour (same target params; POST body = the target) — read `{ key, tour, createdAt, headOid, job, failure }`, Build tour (one Opus `/jdiff-tour` session, no focus), cancel |
| POST | `/api/projects/:id/diff/tour/artifact` · `…/complete` | The `/jdiff-tour` session hands back `{ ...target, artifact: { overview, stops } }`, then signs off `{ ...target, failures? }` |
| POST | `/api/projects/:id/integration-pr` | Push + open (or find) the GitHub roll-up PR, integration branch → its base, via `gh` (the only remote write); its description's **Still to walk** section — the build's open HITL tickets — is written again on every call |
| POST | `/api/projects/:id/auto` | The jButton: `{enabled, once?, tickets?, plan?, continue?, stopRequested?, retry?}` — auto mode / run plan on or off |
| GET | `/api/projects/:id/auto/queue?orchestrator=n` | An orchestrated loop's phase as the orchestrator sees it (409 unless orchestrated) |
| POST | `/api/projects/:id/auto/claim` | Orchestrator claims `{ticket, orchestrator?}` for a subagent; refused past the budget |
| POST | `/api/projects/:id/auto/hitl` | The human launches the HITL tickets the run is waiting on, `{tickets?}` (none = all) — each in its own herdr tab on the run's hand-off → `{launched, failed}`; 409 when it isn't waiting on a named ticket |
| POST | `/api/projects/:id/research-run` | **Run research** on a research project: no body = start a run over every ticket open now (each in its own `/jresearch` session, 4 at once, the rest queued in key order; the set is frozen — a ticket filed mid-run waits for the next); `{stop: true\|false}` = start no further ticket and let the sessions in flight finish (or carry on); `{retry: true}` clears a failed dispatch; `{dismiss: true}` clears the ended run's follow-ups flag. Any other body is a 400 (it never starts a run). 409 for any other project type, a run already on, no open ticket |
| GET | `/api/projects/:id/research-run` | The run counted: `{run: {tickets, finished, inFlight, queued, held, waiting, standingStill, needsYou, stopping, paused}, last, blocked, wouldRun}` |
| POST | `/api/projects/:id/figure-out-run` | **Grill Figure-outs** on a plan project: no body = start a queue over the plan's open Figure-out tickets, grilled ONE at a time in key order, each in its own `/jplan` session (the set is frozen); `{stop: true\|false}` = start no further one, the grilling in flight finishes; `{retry: true}` = clear a failed dispatch's pause. 409 for any other project type, a run already on, no open Figure-out |
| GET | `/api/projects/:id/figure-out-run` | The queue counted: `{run: {tickets, finished, current: {key, agent, since, asking, askingSince}, byHand, queued, held, standingStill, needsYou, stopping, paused}, blocked, wouldRun}` |
| GET | `/api/projects/:id/outcome` | **Produce outcome**'s confirmation, read only: `{instruction, findings: [{docKey, title, documentKey, url, tickets}], missing: [{key, title, why: open\|never-run\|no-findings}], sources: [{ticketKey, title, buildKey, copy, doc}], model, effort, blocker, running, records}` — `sources` are the build tickets still open (on a build not marked done) its questions were copied up from, each with the copy's findings document |
| POST | `/api/projects/:id/outcome` | `{confirm: true}` (400 without it) dispatches the outcome session (prompt kind `research:outcome`, Opus 5.6 high); 409 for another project type, a research run on, an outcome session out, no outcome instruction, no findings document |
| POST | `/api/projects/:id/outcome/report` | The outcome session's report `{session?, summary?, documents?: [DOC-n], projects?: [PROJ-n]}` — appended to `project.researchOutcomes.records`. Only when `session` (the id the outcome prompt hands over) is the running mark's: mark off, and a plan or build project it made since it started joins the research's graph directly after it (research in no graph has one made around it)  → `linked`; any other report (a cancelled session, none out) is kept but leaves the mark alone and links nothing (`wasRunning: false`); 400 for an unknown ref, 409 when a project the live session made has auto mode on, its integration branch cut, or a ticket in progress or picked up |
| POST | `/api/projects/:id/outcome/amend` | `{ticket, comment, description?, acceptanceCriteria?}` — amend one of the outcome's `sources` from the findings: a comment linking the copy's findings document, description / criteria replaced only when sent; status, labels and blockers untouched. 400 for a ticket none of its questions was copied from, 409 for a finished one or one on a build marked done |
| DELETE | `/api/projects/:id/outcome` | Cancel the outcome session: mark off, pane closed; reports stay → `{cancelled}` |
| POST | `/api/projects/:id/auto/slice-report` | `/jslice-report` reports its slice doc back to the engine (`{doc, job?}`; a doc with no project is linked to this one; another project's is a 400; a replaced session's `job` is a 409) |
| POST | `/api/projects/:id/auto/merge-report` | The merge sweep reports what landed / couldn't, and its check of the merged tip (light, only the failed suites, or the codebase's full gate — as its hand-off says): `{unmerged: [{pr, reason}], verify: {status: green\|red\|skipped, summary, tickets}}` |
| POST | `/api/projects/:id/auto/outcome-report` | The outcome-report session reports its doc back (`{doc, job?}`; a replaced session's `job` is a 409); auto then turns off |
| PUT | `/api/projects/:id/run-plan` | Save the Run setup tab's plan `{steps}` (409 while it runs) |
| POST / DELETE | `/api/projects/:id/run-plan/build` | Dispatch / cancel the Fable `/jrunplan` session that writes the plan |
| POST | `/api/projects/:id/run-plan/built` | `/jrunplan` reports the plan written `{summary?}` → `{plan, problems}` |
| POST | `/api/projects/:id/run-plan/split` | Apply a split the human accepted: `{builds: [{title, note, reason, why?, tickets: ["TICK-n"]}]}` — the later builds in order, each with the `reason` it is cut from the one before it (`depends`, `improvement`, `verify`, `risk`; none is a 400 problem); tickets left out stay. Makes the graph when the project is in none; starts and enters nothing |
| GET / POST | `/api/projects/:id/reviews` | The project's reviews / start one `{branch?, base?, reviewers?}` (a PR review project or a plan takes only `{reviewers?}`: 2–4, default 3 — on a plan, the review of its own spec and ticket plan, its findings filed on the plan as HITL `decision` tickets) |
| GET | `/api/projects/:id/reviews/:key` | One review, whole (polled while reviewers work) |
| POST | `/api/projects/:id/reviews/:key/action` | `{action: 'retry-reviewer' \| 'skip-reviewer', n}` or `{action: 'retry-triage'}` |
| POST | `/api/projects/:id/reviews/:key/tickets` | File a triage review's findings `{findingIds}` into this project as tickets (a PR review project's agreement findings are filed as tickets when they land — no call; in-scope ones AFK, fixable locally by its jButton) |
| GET / PATCH | `/api/prompts` | Suite-wide hand-off prompt overrides `{prompts: {kind: text}}` (`''` drops one back to the built-in) |
| GET / POST | `/api/graphs` | Stored graphs of research, plan and build nodes — a save adding a review or plan-review node is a 400; an older graph's still load (`?repo=`) / create one `{title, repo, description?, nodes?, edges?}` |
| GET / PATCH / PUT / DELETE | `/api/graphs/:id` | One graph — `:id` is its id, `G-n`, or a member project's key. PATCH `{title?, description?}`; PUT the whole shape `{nodes, edges}` → `{graph, problems}`; DELETE leaves its projects alone |
| POST | `/api/graphs/:id/nodes` | Add a node: `{projectId}` or a proposed `{mode, title, note?}`, plus `after?: [nodeId]`, `stackOn?` and `cut?: {reason, why?}` — why it is a build of its own, kept on its `after` edges (`reason`: `depends`, `improvement`, `verify`, `risk`; anything else is a 400). Edges are `{from, to, reason, why}`; a PUT edge sent without `reason`/`why` keeps the ones it has |
| GET | `/api/graphs/:id/run` | The graph's run: `{on, run, nodes, summary, plannedStops, blocked, slotVar}` — each build's `state` (`shipped`, `running`, `starting`, `waiting`, `stopped`, `held`, `unshipped`, `queued`), `why`, and `action` (`continue`, `retry` or null); `/api/graphs/:id/slots` lists the slots its run can use |
| POST | `/api/graphs/:id/run` | Drive it, one of: `{}` or `{planner: 'runplan' \| 'loop'}` starts (each build when the one before it has shipped; 409 with why), `{stop: true}`, `{continue: nodeId}` past a stop (a `verify` or `risk` cut, an upstream that ended without a push, left an AFK ticket open, or left a HITL ticket open that a later build's AFK ticket is blocked by), `{retry: nodeId}` on a hold, `{mergeDown: nodeId}` (every build below takes it in, is gated in full, pushed once green). Any other field is a 400 |
| GET / POST | `/api/graphs/:id/questions` | The questions a graph's run asks before its first build: `{graph, open, tickets}`, the open HITL tickets of every build it will still start / its session's report `{answered, skipped, handsOn, summary?}` (ticket keys), on which the first build starts |
| GET | `/api/graph-runs` | The graphs whose run is on or merging down (`?repo=`) |
| GET / POST | `/api/projects/:id/register` | The decision register of the project's codebase — what the operator decided about risk, scoping and stops: `{entries, markdown}` / record one `{kind?: risk \| scoping \| gate \| other, statement, why?, source?}` (source defaults to the project; the same words again answer `existing: true`). Read it before asking about risk; record only what the operator decided |
| GET / POST / PATCH / DELETE | `/api/repos/register?repo=` | The same register by codebase; PATCH and DELETE take `&key=REG-n` |
| GET | `/api/graphs/:id/nodes/:nodeId/briefing` | What stands before a node — every upstream's state (a research upstream's `project.research`: instruction, findings, outcomes, missing tickets, run/outcome still out) and `flags` (warnings only, never a gate); before a build with no slot variable in a codebase with slots, `slot` — the one its run would take now with why, and the taken ones with who holds them; `?stackOn=` previews a base |
| POST | `/api/graphs/:id/nodes/:nodeId/enter` | **Move on** `{note?, stackOn?, slot?}`: starts nothing — creates a proposed node's project, records the base, sets a build's `slot` when one is picked (`''` = its run takes one when it starts; never refused for it), keeps the briefing; 409 only for a proposed review or plan-review node an older graph still holds |
| GET | `/api/projects/:id/graph` | The graph and node a project sits in, with the projects before and after it (`{graph: null}` when none) |
| GET | `/api/projects/:id/ticket-plan` | A plan project's ticket plan: its graph, proposed builds with their drafts (each with the decision docs it names, `decisions`), any review nodes an older graph holds after them, the plan's `decisions` (each Figure-out with its decision doc or none yet), problems, and `review` — the plan's review of its spec and ticket plan: `status` (`none`, `running`, `stale` — read an older draft — or `current`), `run`, `warning`, `findings: {open, total}` |
| POST | `/api/projects/:id/ticket-plan/graph` | Get-or-create the plan's graph → `{graph, planNodeId, created}` |
| POST / DELETE | `/api/projects/:id/ticket-plan/build` | Dispatch / cancel the Fable `/jplan-to-jtickets` session that drafts the ticket plan |
| POST | `/api/projects/:id/ticket-plan/built` | That session reports back `{summary?}` |
| POST | `/api/projects/:id/ticket-plan/approve` | `{nodes?, ready?}` — give each build node with drafts its project and move the drafts in; starts no build. Answers `warning` when the plan's review hasn't run, is still out, or read an older draft — it never refuses for it. Then readies the builds unless `ready: false` (answer's `ready: {started, why, issues}`) |
| GET / POST / DELETE | `/api/projects/:id/ticket-plan/ready` | The plan's readied builds → `{plan, ready, decisions, adrBuilds, sources, issues}` (each build's branch, base, slot, connect and ADRs; `sources` = the build tickets to amend) / ready again (cut every approved build's integration branch, upstream first, stacked on its upstream, then dispatch the `ticketplan:ready` session) / cancel that session |
| POST | `/api/projects/:id/ticket-plan/ready/adrs` | `{files: [{doc, path, content}], register?: {path, content}}` — one ADR per decision doc, each linking back to it, and optionally the codebase's ADR index, whole, with their rows added (same commit; one that loses a line a branch holds is a 409); committed onto every build that starts now and each pushed (each build's commit and push recorded; a decision already committed by an earlier round keeps that ADR's path and content, named in `reused`; any other clash on a branch is a 409 and commits nothing) |
| POST | `/api/projects/:id/ticket-plan/ready/slot` | `{project, slotVar, value, why?}` — set a starting build's slot variable and connect its worktree; `slotVar` is the one the worktree guide names, `value` one of the codebase's slots (never its main checkout; 400 otherwise, 409 when it has no slots) (`value: ""` = no slot yet, why recorded) |
| POST | `/api/projects/:id/ticket-plan/ready/amend` | `{ticket, comment, description?, acceptanceCriteria?}` — amend a build ticket still open that the plan was copied up from (one of the GET's `sources`) with the decision that covers it: the comment gets a link to the decision doc; description and criteria replace the whole, sent only where the decision changes the work. Never status, labels or blockers. 400 not a listed source, 409 finished |
| POST | `/api/projects/:id/ticket-plan/ready/report` | The readying session reports back `{summary?}` |
| POST / DELETE | `/api/projects/:id/done` | Mark done `{retro?}` — stamps `project.doneAt` and launches the retro (one `/retro` session over the project's sessions) unless `retro: false` / reopen |
| POST / DELETE | `/api/projects/:id/retro` | Run (or rerun) the retro / cancel it |
| POST | `/api/projects/:id/retro/findings` | The retro reports back `{summary?, findings: [{category, severity, title, detail?, evidence?, suggestion?, owner?, fingerprint?, matches?, session?}]}` — each finding matched into the retro backlog of its `owner`, the codebase that must make the fix (path or slug; default the project's own; a remembered repo or one a project points at, else 400); a repeat adds a sighting, and a fixed finding opens again only when `session` names a ledgered session that started after its ticket finished |
| GET | `/api/retros?repo=\|project=\|ticket=\|findings=` | `ticket=`: the findings a ticket lists, every status; `findings=RF-n,…`: those named; `repo=`: the findings that codebase must fix, plus `reportedForOthers`, what its own retros reported that another codebase owns; `project=`: every codebase's, plus `codebases`, the owners its retro can name — open findings, with `project=` the fixed ones too (`&all=1`, `&status=`), most-seen first. Each is a short row (`key`, `owner`, `status`, `category`, `fingerprint`, `title`, `projects`, `ticketNow` with `finishedAt`); `&full=1` answers it whole, with `detail`, `suggestion`, `sightings` and `cameBack`, each time a fixed one was seen again on code that had the fix |
| POST | `/api/retros/:id/ticket` | File as ticket `{project, agency?}` — a `retro:finding` task with the finding in its `retroFindings`; finishing it marks the finding fixed. One that came back can be filed again |
| POST | `/api/retros/ticket` | File several findings as ONE ticket `{findings: ["RF-n", …], project, agency?}` — a section and an acceptance criterion each, all in its `retroFindings`. 400 for an unknown finding, different owners, or a project of another codebase than theirs; 409 naming each that is filed or fixed; refused, no ticket is made |
| PATCH | `/api/retros/:id` | `{dismissed: bool}` — dismiss or restore (409 while filed); or `{owner}` — the codebase that must fix it (path or slug; a remembered repo or one a project points at, else 400), 409 while its ticket is open or when that codebase has the same finding unfixed |
| GET | `/api/gate-health?repo=\|project=` | **Gate health** — the codebase's gate issues (`GI-n`), unsolved first (`&all=1`, `&status=open\|filed\|fixed\|dismissed`, `&counts=1`), with `counts.unsolved`, `lastPass`, `thresholds`; and the figures unless `&figures=0` (`&days=7\|14\|30`) |
| GET | `/api/gate-health/figures?repo=&days=` | The figures alone: a row per gate and the last 50 gate runs |
| POST | `/api/gate-health/issues` | Report a flake `{ticket\|project\|repo, file, test?, reruns?, gate?, kind?: flake\|timeout\|infra, suite?, error?, command?, scope?}` → `{issue, sighting, existed}` — `jt flake TICK-n file=… test="…" reruns=n` |
| POST | `/api/gate-health/issues/fixed` | A listed issue fixed inline `{issue: GI-n}` or `{ticket, file, test?}`, `pr?` — `jt flake fixed TICK-n GI-n` |
| PATCH | `/api/gate-health/issues/:id` | `{dismissed: bool}` — dismiss or restore |
| POST | `/api/gate-health/issues/:id/ticket` | File as ticket `{project, agency?}` — a `gate:issue` bug; finishing it marks the issue fixed |
| POST | `/api/gate-health/passes` | A monitor run's pass `{project, runs: [{outcome, failed?, ms?}] (3–5), summary?}` |
| POST | `/api/projects/:id/planning/copy` | **Copy up** a build's tickets `{to?: 'plan'\|'research', project?, ticketKeys?, title?, outcome?}` — `project` an existing plan or research project in the build's codebase, else `to` makes a new one (`title`, `outcome` for it only); `ticketKeys` left out = every open research, decision or Figure-out ticket not copied yet. The build is not written; nothing starts → `{project \| null, sent: [{key, ticketKey}], already, refused: [{key, why}]}` (201 when something was copied). 400 bad body; 404 unknown build or `project`; 409 a source that isn't a build, is shared or has no codebase, or a `project` of the wrong type or codebase, shared or marked done |
| GET / POST | `/api/monitors` | The codebase's **monitors** (`?repo=`) — read-only checks of its services or its code, each with its state and runs / create one `{repo, purpose, name?}` (a draft) or whole, with `recipe` |
| GET / PUT / DELETE | `/api/monitors/:key` | One monitor (`MON-n`) plus `previous`, the last reported run's findings / write its recipe `{name?, tool?, purpose?, recipe, access?, sources?, verified?, author?}` / delete it with its runs |
| POST / DELETE | `/api/monitors/:key/setup` | Dispatch / cancel the Fable `/jmonitor-setup` session that writes the recipe. `POST /api/monitors/discover {repo}` has it propose monitors instead |
| POST | `/api/monitors/:key/runs` | Run it: a new project of mode `monitor` and one Opus `/jmonitor-run` session (409 for a draft or while one is out) |
| POST | `/api/projects/:id/monitor-run/report` | The run reports back `{status?, summary?, headOid?, findings: [{fingerprint?, severity?, priority?, priorityWhy?, title, detail?, evidence?, suggestion?, url?, where?}]}` — each finding a record-only ticket, new or recurring, tagged `priority:critical\|high\|medium\|low` (the run's triage; read off the severity when left out). `DELETE /api/projects/:id/monitor-run` cancels the run |
| GET / POST | `/api/projects/:id/monitor-run/promote` | **Move to build**: what a move would work with (`findings` with `movable`, `counts` and the new project's `titles` per level) / make a NEW build project and file the findings at a priority and up on it as `bug` tickets `{level: critical\|high\|medium\|low\|all, ticketKeys?, title?, agency?: afk\|hitl}` → `{project, sent, already, refused}` — never into an existing project, and copies: the findings stay on the run and record the ticket they became; one whose work ticket is still open files nothing |
| GET | `/api/today/github?repo=` | My open PRs with CI rolled up + PRs waiting on my review, via `gh` (drafts left out unless `&drafts=1`; cached — `&force=1` reads GitHub now) |
| GET / POST | `/api/docs` | List / create docs |
| GET / PATCH / DELETE | `/api/docs/:id` | One doc record (id or key) — metadata only; content is at `/api/documents/<documentKey>` |
| GET / POST | `/api/documents` | The shared document pool (`@jsuite/documents`; read at `/e/<key>`). `GET ?q=` is a full-text search — every word must appear in the title, subtitle, kicker, key, tags or block text; a body-only hit carries a `snippet`. POST takes `tags` |
| GET / PATCH / DELETE | `/api/documents/:key` | One block document (title page, blocks, glossary, `tags`). PATCH `{tags: [...]}` re-tags it in place — content and `updatedAt` untouched |
| GET | `/api/document-tags` | The tag vocabulary: every tag in use with its document count, most used first. Pick from it before coining a tag |
| GET / PUT | `/api/documents/:key/notes` | The reader's per-block review notes |
| POST | `/api/documents/:key/media` | Upload a picture for a note (returns its URL) |
| GET | `/api/media/:key/:file` | Serve a doc's image-block media (and `/api/media/:key/notes/:file` for note pictures) |
| GET / POST | `/api/attachments` | List / upload attachments (images for ticket markdown) |
| GET | `/attachments/:name` | Serve an uploaded file |

`:id` accepts the internal id or the human key (`PROJ-1`, `TICK-7`, `DOC-3`, `G-2`). Ids are
bare UUIDv7s (`0196f3c2-…`); an id from before the UUID migration (`tick_…`) still
resolves. Refer to things by key.

## Query params

```
GET /api/tickets?projectId=PROJ-2   # project id or key
                &repo=<path|slug>   # codebase scope: tickets in that repo's projects
                &status=todo|in_progress|done|merged
                &assignee=<exact name>
                &label=<exact label>
                &frontier=true      # todo + unblocked + unassigned + yours, key-ordered
                &finished=true      # done + merged tickets, newest completedAt first
                &since=<ISO>        # completedAt >= this (pairs with finished=true)
GET /api/projects?repo=<path|slug>
GET /api/docs?projectId=PROJ-1&repo=<path|slug>&status=draft|ready&label=<label>
GET /api/prs?projectId=PROJ-2&repo=<path|slug>&ticket=TICK-7&status=open|conflicted|merged|closed
```

`repo` accepts an absolute path, `~/…`, or a known repo's `owner/name` slug; a project
belongs to the codebase its `repo` field resolves to. Tickets and docs with no
project belong to no codebase, so `?repo=` excludes them. Every project in a GET response
carries a derived read-only `repoPath` (its `repo` with `~` resolved).

Filters combine with AND. `frontier=true` is applied last and sorts by key number
(`TICK-9` before `TICK-10`).

Every ticket in a GET response is augmented with three **read-only derived** booleans:

- `blocked` — some ticket in `blockedBy` is not finished (`done` or `merged`)
- `claimed` — `assignee` is non-empty
- `frontier` — `status === "todo"` && !claimed && !blocked && takeable on this machine:
  a ticket mid-ownership-transfer, or one owned by the peer of a shared project, is
  read-only and undispatchable here, so it never reads as frontier

`completedAt` is also read-only, but it **is** persisted: the server stamps it when a
ticket moves into `done` or `merged` and clears it when it moves out. Sending it in a
POST/PATCH body is ignored. Editing an already-finished ticket keeps the original stamp,
so a resolution fix doesn't reorder `?finished=true`.

Ticket statuses: `todo → in_progress → done → merged`. `done` means built and recorded;
`merged` means its **local PR** landed on the integration branch — normally set by
`POST /api/prs/:id/merge`, not by hand. Both count as finished everywhere (blocking, the
frontier, `?finished=true`).

## Payloads

### Project

```jsonc
POST /api/projects
{ "title": "Checkout",                  // required
  "description": "Everything payments-related",
  "repo": "~/code/my-repo",             // the codebase this project belongs to
  "mode": "standard" }                  // required: "standard" (a build) or "plan" / "research" (below);
                                        // no mode, or one jTicket doesn't know, → 400 naming the valid modes
                                        // ("todo" has its own endpoint below — don't POST it here)
```

A **research** project (mode `research`) is a brief (the `description`), one research
question per ticket and a free-form **outcome instruction**:
`POST /api/projects {"mode": "research", "repo": "~/code/my-repo", "title": "…", "description": "the brief", "research": {"outcome": "what it should end in"}}`
— the repo is required (400 without it); `PATCH /api/projects/:id {"research": {"outcome": "…"}}`
changes the instruction, and a project can't be PATCHed into or out of the mode. Its
tickets default to type `research` and dispatch `/jresearch` (read-only, no branch or PR);
auto mode and a `/jimplement` dispatch are 409 there. Run them with
`POST /api/projects/:id/research-run`, turn the findings into the outcome with
`POST /api/projects/:id/outcome {confirm: true}` (both in the table above; see
**Research tickets** below for the findings document, follow-ups and the done-gate).

A **backlog item** (mode `backlog`) is something to do that has no type yet:
`POST /api/projects {"mode": "backlog", "repo": "~/code/my-repo", "title": "…", "description": "…"}`
(repo required). It holds a title and an overview and nothing else: a ticket, doc or graph
node on one, and every write under `/api/projects/:id/` but `promote`, is a 409. It can't be
PATCHed into or out of the mode, and once promoted its title and description are fixed.
The open ones are `jt projects repo=$PWD --json | jq '.[] | select(.mode == "backlog" and .doneAt == null)'`.

Mode `planreview` (a plan review project) is retired: `POST /api/projects {"mode": "planreview"}`
is a 400. A plan reviews its own spec and ticket plan instead — `POST /api/projects/:id/reviews`
on the plan (its Ticket plan tab's **Start review**). A project can't be PATCHed into or out of
that mode.

`PATCH /api/projects/:id` accepts the same fields; omitted fields are untouched. It also
takes `integrationBase` — the branch the integration branch was cut from and the roll-up
PR targets (`""` = the repo's default branch; another build's integration branch stacks
this project on it, so its diff, slice size and review show only its own work).

### TODO project (per codebase)

Every codebase gets exactly one `todo`-mode project — its human-written todo list,
whose one-liner tickets the UI exercises with a Grill button (a `/grilling` session dispatched into herdr).
Never POST one directly; use the idempotent get-or-create:

```jsonc
POST /api/projects/todo
{ "repo": "~/code/my-repo" }            // must be a real git clone (probed)
→ 201 { "key": "PROJ-7", "mode": "todo", "created": true, ... }   // first call
→ 200 { "key": "PROJ-7", "mode": "todo", "created": false, ... }  // every later call
```

A todo is then a title-only ticket POSTed with that project's key.

### Pre-deploy and Post-deploy — a codebase's two standing projects

Every codebase has one **Pre-deploy** project (what must be settled before the
next deploy) and one **Post-deploy** project (what waits until after it, or can
only be done once it is live). They are the one static place such tickets go —
an audit's findings, a review's out-of-scope findings, anything a session
would once have filed into a "follow ups" project. Get-or-create, like the
TODO project:

```jsonc
POST /api/projects/standing
{ "repo": "~/code/my-repo" }
→ 201 { "predeploy": { "key": "PROJ-8", "standing": "predeploy", "mode": "standard", ... },
        "postdeploy": { "key": "PROJ-9", "standing": "postdeploy", "mode": "standard", ... },
        "created": ["predeploy", "postdeploy"] }      // 200 with created: [] on every later call
```

Both are build projects (`mode: standard`) marked `standing`: their tickets are
ordinary build tickets, they are never marked done (409) and their type never
changes. `"mode": "predeploy"` on `POST /api/projects` is **retired** (400): a
project per audit run is no longer made. One stored before still loads, as an
**audit board**.

**Which of the two** is the filing session's call: would it be wrong to deploy
again without settling this? Yes → Pre-deploy. No, or it can only be done once
live → Post-deploy. A ticket moves between them with `PATCH /api/tickets/:id
{"projectId": "PROJ-9"}`.

**A `reproduce` ticket** is a suspected bug nobody has proved: label it
`reproduce` (in a standing project or any build) and its herdr hand-off fires
**`/jreproduce TICK-n`** instead of `/jimplement`. A run never takes it; it is
launched by hand. `/jreproduce` reproduces the bug in a throwaway worktree as a
**failing test** and never fixes it:

| Verdict | What happens to the ticket |
| --- | --- |
| `reproduced` · `flaky` | Stays open as the **fix ticket**: `reproduce` comes off, `predeploy:<verdict>` goes on, the reproduction (the failing test verbatim, its run command, the failure output) is a comment, and "the failing test passes" joins the acceptance criteria. `/jimplement` or the project's run picks it up |
| `not-reproduced` · `already-fixed` · `invalid` | `done`, the finding as its `resolution`, `predeploy:<verdict>` appended |
| `unclear` · `blocked` | Stays `in_progress`, waiting on the human |

```bash
jt ls projectId=PROJ-8 label=reproduce            # suspected bugs still to prove
jt ls label=predeploy:reproduced --json | jq '.[].key'
```

### Deploys — the record of each audited deploy

A **deploy** (`DEP-n`) is one window of commits a codebase's pre-deploy audit
swept: `base` (what was live) to `head` (what is being released). The audit
opens it; the human answers it.

```jsonc
POST /api/deploys                      // the audit's door — call it BEFORE sweeping
{ "repo": "~/code/my-repo", "head": "<sha>", "base": "<sha>" }   // base defaults to the last deploy that went out;
                                                                  // required for a codebase with none on record
→ 201 { "deploy": { "key": "DEP-4", "status": "pending", "base": "…", "head": "…", ... },
        "projects": { "predeploy": {...}, "postdeploy": {...} } }
→ 409 { data: { failed: "unanswered", deploy: "DEP-3" } }         // the last audit's deploy has no answer yet
→ 409 { data: { failed: "due", deploy: "DEP-3", tickets: ["TICK-812"] } }   // post-deploy tickets from a deploy that
                                                                  // went out are still open
```

File what the audit finds into the two projects, then write the verdict onto
the deploy:

```jsonc
PATCH /api/deploys/DEP-4
{ "verdict": "ship" | "no-ship", "summary": "…", "reportDoc": "DOC-31", "gateUrl": "https://…",
  "tickets": ["TICK-820", "TICK-821"] }      // the pre-deploy tickets this audit filed; addTickets appends
```

The human then answers it on the Deploys page (`/deploys`), or:

```jsonc
POST /api/deploys/DEP-4/mark
{ "deployed": true,                    // it went out — false: it did not ship
  "head": "<sha>",                     // only when another commit went out than the audited one
  "note": "…", "inspect": true, "notes": true }
→ { "deploy": {...}, "due": [ {key, title, ...} ], "openPredeploy": [...],
    "inspection": { "started": true, "why": "" }, "releaseNotes": { "started": true, "why": "" } }
```

Marked as gone out: every ticket open in Post-deploy at that moment becomes
**due** for this deploy — the next audit cannot start until they are closed
(or moved out of Post-deploy). A ticket filed into Post-deploy after the mark
is not due: it waits for the next deploy. Two sessions start, and the mark
never waits on either: an **inspection** (`/jdeploy-inspect DEP-n` — reads
what production runs, works the due tickets, read-only; `POST
/api/deploys/DEP-n/inspection/report {status, live?, summary, checks: [{ticket,
result: held|failed|skipped, note}]}`) and the **release notes**
(`/jrelease-notes DEP-n` — one doc tagged `release-notes` on the Post-deploy
project, from `GET /api/deploys/DEP-n/changes`; `POST
/api/deploys/DEP-n/release-notes/report {doc, summary}`). `POST` /
`DELETE /api/deploys/DEP-n/inspection` and `…/release-notes` re-run or cancel
them.

```bash
jt get "/api/deploys?repo=<path>" | jq '{pending, live, gate, projects}'   # where the codebase stands
jt get /api/deploys/DEP-4 | jq '{status, verdict, counts, dueTickets}'
```


### Ticket

```jsonc
POST /api/tickets
{ "title": "Persist the cart",          // required
  "description": "What to build, from the user's perspective",
  "acceptanceCriteria": ["Survives refresh"],
  "type": "story",                      // story | task | bug | review | verification | research | decision | docs
                                        // omitted → implied by labels / project mode, else "task"
  "status": "todo",                     // todo | in_progress | done | merged (merged is set by the PR merge, not by hand)
  "projectId": "PROJ-2",                // id or KEY only — 400 if unknown. "project" is an alias; both naming different projects is a 400
  "assignee": "",                       // free-form name; "" = unassigned
  "labels": ["afk"],                    // tags: exactly one of "afk" | "hitl" (+ optional "prototype"); rest free-form
  "resolution": "",                     // the answer, GFM markdown
  "blockedBy": ["TICK-3"],              // ids or KEYS only — unknown refs DROPPED silently
  "plannedFor": null,                   // ticket-plan drafts only: a build node id in the plan's graph
  "followUpOf": null,                   // research follow-ups only: the research ticket (id or KEY) it came from
  "findingsDoc": null,                  // PATCH only, research tickets: the findings doc (DOC-n) on its project
  "decisionDoc": null,                  // PATCH only, a plan's Figure-out tickets: the decision doc (DOC-n) on the plan
  "retroFindings": [] }                 // PATCH only: the retro findings (RF-n) this ticket fixes
```

`PATCH /api/tickets/:id` — same fields, all optional.

**Drafts.** A ticket with `plannedFor` set is a **ticket-plan draft**: it lives on a Plan
project, `plannedFor` names a build node of that plan's graph (400 otherwise — make the
graph first with `POST /api/projects/:id/ticket-plan/graph`), and it is off the frontier and
never dispatched. Approve (`POST /api/projects/:id/ticket-plan/approve`) moves it into its
build project and clears `plannedFor`; PATCHing `plannedFor: null` makes it a plain ticket.
`/api/import` takes `plannedFor` per ticket too.

**Sent back.** Send back is retired. A review finding sent back while it was offered
carries read-only `sentBack: {ticketId, ticketKey, projectId, at}` — the ticket it became,
labelled `review:sent-back`: a HITL `decision` on the plan a plan review read, or an AFK
`bug` on a build for older PR review findings.

**Research tickets.** On a research project, `PATCH {findingsDoc: "DOC-n"}` records the
ticket's findings document — a doc on the same project whose pool document is tagged
`research` (400 otherwise; `null` clears) — and the ticket then carries `findingsDoc:
{docId, docKey, documentKey, url, at}`. `POST {title, followUpOf: "TICK-n"}` files a
**follow-up**: a `research` ticket on the parent's research project (the project may be
left out; 400 when it isn't the parent's), labelled `research:follow-up`, carrying
`followUpOf: {ticketId, ticketKey}`. The `/jresearch` skill does both. Finishing a research
project's ticket — PATCH to `done` or `merged`, POST or import straight into a finished
status, or a local-PR merge — is **409** unless its findings
document exists and passes the sources check — at least one well-formed source, or a real
`noSourcesReason` — with `data: {failed: "no-findings-doc" | "document-missing" | "sources",
why}`. Recording `findingsDoc` and `status: "done"` in one PATCH is fine. The skill's
`scripts/check-findings.ts TICK-n` runs the same check first.

**Figure-out tickets on a plan.** A plan's Figure-out ticket — titled `Figure out: …`, or a
HITL `decision` — ends in a **decision doc**: `PATCH {decisionDoc: "DOC-n"}` records a doc
on the same plan whose pool document is tagged `decision` (400 otherwise; `null` clears),
and the ticket then carries `decisionDoc: {docId, docKey, documentKey, url, at}`. Finishing
one — PATCH to `done`/`merged`, POST or import straight into a finished status, a local-PR
merge — is **409** without it (`data: {failed: "no-decision-doc" | "document-missing", why}`);
recording it and `status: "done"` in one PATCH is fine. A ticket labelled
`plan:out-of-scope`, a ticket-plan draft and a supporting ticket (research, task) are exempt.
The `/jplan` skill does this.

**Retro findings a ticket fixes.** `PATCH {retroFindings: ["RF-1", "RF-16"]}` links retro
findings to any ticket that exists (`jt set TICK-7 retroFindings=RF-1,RF-16`), and all of
them read `fixed` once the ticket is `done` or `merged`. It replaces the whole list — read
it first to add one, `[]` removes every link — and a key that names no finding is a 400
naming it, with nothing changed. A finding is in the list of one ticket at a time: linking
it to a second takes it off the first. A ticket that is deleted or has no project holds no
finding, so its findings read `open` again. Only the field links: an `RF-n` in a ticket's
text does nothing. **A session that merges one ticket into another moves the links**: PATCH
the ticket that stays with its own list plus the other's, before the other loses its project
or is closed.

**Type vs tags.** `type` is what kind of work the ticket is:

| `type` | For |
| --- | --- |
| `story` | a user-facing slice of value |
| `task` | a unit of technical work (the default) |
| `bug` | something broken |
| `review` | reviewing code, a PR or a doc |
| `verification` | confirming something works — QA, acceptance, a post-deploy check |
| `research` | investigating a question; the output is knowledge |
| `decision` | a choice to make or grill out |
| `docs` | writing or refreshing documentation |

Agency is a **tag** in `labels`: every ticket carries exactly one of `afk` (an agent can
take it cold) or `hitl` (needs a human; gets its own herdr tab) — the server adds `afk`
when neither is sent. `prototype` marks throwaway work that must never ship and
combines with any type (a plan prototype is `research` + `prototype`). With no
`type`, the server infers one: `review:finding` or `reproduce` → `bug`,
else `task`. Legacy input — `"type": "AFK" | "HITL"`, `wayfinder:<sub-type>` labels —
is still accepted and folded into this shape; don't send it.

- `description`, `resolution` and comment bodies are GFM markdown and render images:
  upload with [`POST /api/attachments`](#attachments) and embed the returned `markdown`
  (`![name](/attachments/<name>)`). The UI's paste / drop / **Attach image** does the same.

- Array fields (`acceptanceCriteria`, `labels`, `blockedBy`) are **replaced wholesale**;
  one sent as anything but an array is a 400 naming it, on POST too.
  Read-modify-write to append. `retroFindings` is the same on PATCH; POST and import ignore it,
  so link a new ticket's findings with a PATCH after it exists.
- `assignee: ""` unassigns. `resolution: ""` clears.
- `projectId: null` detaches (→ no project). A self-blocking edge is dropped.
- Labels are trimmed, emptied-out, and de-duplicated on the way in. A PATCHed `labels`
  with no `afk`/`hitl` keeps the ticket's current agency tag.
- `comments` is **not PATCHable** — use the comments endpoint below.

### Ticket comments

A discussion thread on the ticket, returned inline on every ticket GET as
`comments: [{ id, author, body, createdAt, origin, owner }]` (`origin`/`owner` name the
shared-project side that wrote it; `""` on local-only projects). The human leaves direction here before
handing a ticket to an LLM — **read them before working a ticket**. LLMs post their own
comments (questions, progress notes) under their own name; the final answer still
belongs in `resolution`.

```jsonc
POST /api/tickets/:id/comments
{ "author": "claude",                   // free-form name; omitted → "anonymous"
  "body": "Started on this — the schema needs a migration first." }  // required, GFM markdown
→ 201 { "id": "0196f3c2-…", "author": "claude", "body": "…", "createdAt": "…" }
```

`DELETE /api/tickets/:id/comments/:commentId` removes one comment (`:commentId` is the
comment's `id`, not an index). There is no comment edit — delete and re-post.

### Local PRs

GitHub for the local repo: a local PR is one **ticket branch** squash-merged onto the
project's **integration branch** by jTicket itself — no push, no GitHub; the diff is on the project's Diff tab
(`/projects/PROJ-n?tab=diff&pr=PR-n`, the PR's `diffUrl`). Exactly one ticket per PR, one open PR per ticket. The flow:

```bash
# 1. Cut the ticket's branch (off the integration branch, local only, recorded on the ticket)
jt branch TICK-7          # = jt post /api/tickets/TICK-7/branch '{}'
# → { "branch": "tick/TICK-7-persist-cart", "base": "proj/PROJ-2-checkout", "created": true }

# 2. ...commit work on that branch, then open the PR
jt post /api/prs '{ "ticket": "TICK-7", "description": "Persists the cart via localStorage." }'
# → 201 { "key": "PR-4", "title": "TICK-7 Persist the cart", "status": "open",
#         "headBranch": "tick/TICK-7-persist-cart", "baseBranch": "proj/PROJ-2-checkout",
#         "commits": [...] }
# title defaults to "<TICK-n> <ticket title>"; description becomes the squash commit body.

# 3. Only once the PR exists (and the work is complete) mark the ticket done.
#    The order is fixed: commit → open the PR → done. Never done before the PR.
jt set TICK-7 status=done

# 4. The human merges from the UI — or:
jt post /api/prs/PR-4/merge
# Success: squash commit on the integration branch, ticket branch deleted, ticket → merged.
#   A PR that brings upstream (origin/HEAD) commits the base lacks lands as a real
#   two-parent merge instead, so upstream stays an ancestor; mergedAs says which.
# Conflict: 409, PR status → "conflicted" with conflictFiles, the repo left untouched.
#   Fix = rebase the ticket branch onto the integration branch, then POST the merge again.
# The merge never touches the working tree (plumbing merge) — a dirty checkout is fine
# unless the *integration branch itself* is checked out dirty (409, says so).
```

Everything stays on the machine until `POST /api/projects/:id/integration-pr` pushes
the integration branch and opens (or finds) the one real GitHub roll-up PR
(integration → default branch) via `gh`.

### Codebase worktrees

Every codebase does worktrees differently, so jTicket asks the codebase and keeps the
answer: the **worktree guide**. Anything that makes a worktree reads it first.
`?repo=` takes a path, `~/…` or an `owner/name` slug.

```bash
jt get "/api/repos/worktree?repo=$(jq -rn --arg r ~/code/checkout '$r|@uri')"
# → { "repo": "/Users/you/code/checkout", "state": "ready" | "stale" | "missing",
#     "changed": [],            # stale: source files that changed since it was written
#     "guide": { "body": "<markdown>", "root": "/abs/dir/worktrees/go/under or ''",
#                "sources": [{ "path": "pnpm-lock.yaml", "hash": "…" }],
#                "verified": true, "author": "claude", "updatedAt": "…" } | null }

# The kickoff agent writes it (replaces the whole guide; sources are hashed now):
jt put "/api/repos/worktree?repo=$(jq -rn --arg r "$REPO" '$r|@uri')" \
  '{ "body": "## Create\n…", "root": "../checkout-worktrees",
     "sources": ["pnpm-lock.yaml", "CLAUDE.md", ".env.example"], "verified": true, "author": "claude" }'
# (a long guide: write the JSON to a file and pass @guide.json)
```

A project's integration branch can be **connected** to a worktree made from the guide
(the GitHub panel's Connect worktree button dispatches an agent to do it). The link is
one per branch, stored on the codebase, and always re-checked against `git worktree list`:

```bash
jt get /api/projects/PROJ-2/worktree
# → { "state": "linked" | "broken" | "unlinked-checked-out" | "unlinked" | "no-branch" | "no-repo",
#     "branch": "proj/PROJ-2-checkout", "checkedOutAt": "/abs/path" | null,
#     "link": { "path": "…", "notes": "<markdown: how to run it>", … } | null,
#     "guide": { "state": "ready", … } }

# Record it — 409 unless path is a worktree of the repo (not its main checkout)
# with the integration branch checked out:
jt post /api/projects/PROJ-2/worktree \
  '{ "path": "/Users/you/code/checkout-worktrees/proj-2", "notes": "pnpm dev --port 3102", "author": "claude" }'
# → { "state": "linked", "link": {…}, "slot": null }
# "slot" is { slotVar, was, value, note } when the path is in another slot than the
# project's slot variable said: jTicket has set the variable to that slot.

# It can't be connected — say why, in one sentence, instead of a path. "slot" is the
# slot variable's value you were sent to. 400 when "blocked" is empty.
jt post /api/projects/PROJ-2/worktree '{ "blocked": "a merge is half done in it", "slot": "2" }'
# → { "state": "blocked", "blocked": "…", "report": "refused" | "late" | "none", "note": "…" }
# refused: a run was waiting for that slot. Set by hand, the run stays paused and its
#          pause gives your reason; chosen by jTicket, the run takes another slot.
# late:    the run has moved on from that slot; nothing changed.
# none:    no run of the project is waiting for its slot; nothing changed, and the operator is told.
```

After a report on a slot set by hand the run still starts by itself once that slot holds
the branch, and **Start anyway** starts it at once. No second connect session is started
for a slot that was reported.

jTicket squash-merges local PRs into the integration branch and resets a checked-out
integration worktree to each merge — it refuses while that worktree is dirty, so keep
set-up artefacts gitignored.

### Doc

```jsonc
POST /api/docs
{ "title": "Checkout spec",             // required
  "blocks": [                           // block document — see to-jdoc / j-explain
    { "type": "prose", "md": "## Problem Statement\n…" },
    { "type": "image", "file": "/abs/path/shot.png", "alt": "…" }   // or "base64": "…" — see Images
  ],
  "subtitle": "One-line standfirst.",   // optional document header extras
  "kicker": "SPEC",
  "glossary": { "TTL": "time-to-live" },
  "documentKey": "existing-key",        // OR link an existing shared document instead of blocks
  "project": "Checkout",                // id, KEY, or exact TITLE — 400 if unknown
  "labels": ["spec"],
  "status": "draft" }                   // draft | ready; anything else → "draft"
```

`PATCH /api/docs/:id` — same fields. Metadata updates the record; `blocks` /
`glossary` / `subtitle` / `kicker` rewrite the backing shared document wholesale
(notes and unchanged charts survive). `project: null` or `""` detaches.
`projectId` is accepted as a synonym for `project` and resolves the same three ways.
DELETE removes the record but leaves the shared document in the pool.

Docs render at `http://localhost:43000/docs/DOC-n` and are listed at the top of the board. The
shared pool itself is at `GET /api/documents`, and any document in it reads at
`/e/<key>` (the library is `/e`).

### Attachments (images in ticket markdown)

The attachment store is for anything that renders **markdown** — ticket `description`,
`resolution`, comments, project descriptions. Upload, then embed the `markdown` the
response hands back. Doc content does **not** use this: a doc carries pictures as
`image` blocks (below), served from the document pool.

```jsonc
POST /api/attachments
{ "name": "checkout-flow.png",
  "base64": "iVBORw0KGgo…" }            // bare base64 or a full data: URL (`dataUrl` is a synonym)
// — or, when the file is on this machine —
{ "file": "/abs/path/checkout-flow.png",
  "name": "flow.png" }                  // optional; defaults to the file's own name
→ 201 { "name": "checkout-flow.png", "url": "/attachments/checkout-flow.png", "size": 20480,
        "markdown": "![checkout-flow.png](/attachments/checkout-flow.png)" }
```

- Images (png/jpg/gif/webp/svg) get `![…](…)` markdown; anything else (pdf, csv, txt,
  json) gets a plain link. Max 12MB.
- Names are sanitised to `[\w.-]` and stripped of directories. **Same name overwrites** —
  no versioning, no warning — so prefix names to keep them unique.
- `GET /api/attachments` lists what's stored; files serve from `/attachments/<name>`
  (outside the document pool — a document's media paths can't reach it, which is why docs use image blocks).

```bash
# a screenshot already on disk → into a ticket description
MD=$(jt post /api/attachments '{"file":"/tmp/flow.png","name":"tick-7-flow.png"}' | jq -r .markdown)
printf 'What to build…\n\n%s\n' "$MD" > desc.md
jt set TICK-7 description=@desc.md

# from bytes you hold (e.g. a remote client)
jq -n --arg n 'checkout-flow.png' --arg b "$(base64 -i ./flow.png)" '{name:$n, base64:$b}' \
  | jt post /api/attachments -
```

### Images in docs (`image` blocks)

A doc's pictures are **`image` blocks**, stored beside the document in
`.data/jexplain/media/<documentKey>/` and served at `/api/media/<documentKey>/<file>`
Give the block its bytes one of three ways:

```jsonc
{ "type": "image", "file": "/abs/path/shot.png", "alt": "…", "caption": "…" }   // local path — copied in
{ "type": "image", "base64": "iVBOR…", "name": "shot.png", "alt": "…" }         // inline; `dataUrl` also works
{ "type": "image", "src": "/api/media/<key>/shot.png" }                          // already stored (a republish)
```

Optional `title`, `caption` (markdown), `width` (px), `framed` (default true). The full
block reference is the `j-explain` skill. Republishing (`PATCH /api/docs/:id` with `blocks`)
prunes media the new blocks no longer reference — so a republish must send existing
image blocks back with their `src`, which GET `/api/documents/<key>` gives you.
The doc page's **Add image** button (and paste / drop onto the page) appends an image
block the same way.

## Bulk import

`POST /api/import` authors a whole breakdown in one call. This is the **only** endpoint
that resolves references by **title**, which is what makes it usable before any id exists.

```jsonc
{
  "projects": [{ "title": "Checkout", "description": "…", "mode": "standard" }],
  "tickets":  [
    { "title": "Add cart schema", "description": "Persist a cart.", "type": "task",
      "labels": ["afk"],
      "project": "Checkout",                      // project title or key
      "acceptanceCriteria": ["Survives refresh"] },
    { "title": "Cart UI", "description": "Edit quantities.", "type": "story",
      "labels": ["hitl"],
      "project": "Checkout",
      "blockedBy": ["Add cart schema"] }          // ticket TITLES or keys
  ]
}
→ 201 { "projects": [...], "tickets": [...] }   // with generated keys
```

- Every project entry names its `mode`, as `POST /api/projects` does: one with no mode
  or an unknown one refuses the whole import (400) and creates nothing.
- So does a ticket whose `acceptanceCriteria`, `labels` or `blockedBy` is not an array:
  the 400 names the ticket and the field.
- Both arrays are optional. Order within the call does not matter: projects are
  created, then tickets, then `blockedBy` edges are wired in a second pass — so a
  ticket may block-reference one declared later in the same array.
- Tickets take the same `type` + `labels` tags as `POST /api/tickets`. (A legacy
  `wayfinderType` shorthand is still accepted here and folded into type + tags — don't
  write it; set `type` instead.)
- **It always creates.** There is no upsert. Re-running the same import duplicates
  everything. To extend an existing project, send only `tickets` and reference the
  project by key.
- Unresolvable `project` / `blockedBy` refs are **dropped silently** — the
  ticket is still created, just unparented or unblocked. Always verify:

```bash
jt ls projectId=PROJ-2 --json | jq '.[] | {key, title, blockedBy, blocked}'
```

The payload itself is best kept in a file: `jt post /api/import @tickets.json`.

## Storage

One human-editable JSON file at `<jSuite root>/.data/jticket/jticket.json`. Deletes are
immediate and unrecoverable — there is no trash and no undo.
