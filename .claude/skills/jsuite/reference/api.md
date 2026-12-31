# jTicket — API and engine reference

Detail behind `SKILL.md`. Every path is verified against
`apps/jticket/server/api/**` and the layers' `packages/{documents,charting}/server/api/**`
(route files) — a path not listed there does not exist. jTicket is the only
app: base URL `https://jticket.local` or `http://localhost:43000`. Nothing
answers on 43001–43008, and the old `jexplain`/`jreview`/`jchart.local` names
only redirect into jTicket.

## Contents

Each entry is a heading (or, under "routes by job", the bold label that opens a
paragraph) — search for it to jump there.

- jTicket — the `jt` CLI
- jTicket — routes by job
  - Core records · Backlog · Ids · Local PRs · Integration branch · Stacking ·
    GitHub reads are cached · Diff tab · Tours ·
    My GitHub roll-up and the TODO inbox · Graphs ·
    Figure-out tickets and decision docs · Ticket plan · Send back ·
    Analytics · Done and the retro · The retro backlog · Harness capture ·
    Worktrees · Prompt kinds · Planning warning and Copy up ·
    Project variables · One session (batch) · Reviews from a project ·
    Share / sync
- jTicket — auto mode (the jButton), `server/plugins/autoLoop.ts` + `server/utils/autoLoop.ts`
- jTicket — run plans (Run setup tab)
- PR review projects and the Reviews board
- A plan's review of its own spec and ticket plan
- Research projects
- Deploys
- Monitors
- Notifications
- Fleet
- Gate health
- Review engine (`/api/reviews`)
- Documents and charts
- Shared packages

## jTicket — the `jt` CLI

`bin/jt` (repo root; `./jsuite setup` symlinks it to `~/.local/bin/jt`). Base
URL `$JTICKET_URL`, default `http://localhost:43000`. Never hand-build `curl`,
never edit `.data/jticket/jticket.json`.

```
jt ls [projectId= status= assignee= label= frontier=1 repo=]   list tickets (--json for raw)
jt show KEY                       one ticket as JSON
jt new PROJECT "title" [field=value ...]
jt set KEY field=value ...        patch (labels=a,b  blockedBy=T-1,T-2  description=@spec.md)
jt comment KEY "body" [author]    author defaults to $JT_AUTHOR or "claude"
jt branch KEY [branch]            cut / adopt the ticket's work branch
jt projects [repo=...] | jt project KEY
jt queue PROJECT [orchestrator=N]       auto-loop queue as orchestrator N sees it
jt claim PROJECT KEY [orchestrator=N]   orchestrator claim; exit 75 while the budget is full
jt prs [projectId= ticket= status= repo=]
jt flake REF file= test= reruns= [gate= kind= suite= error=@out.txt]   report a gate issue → GI-n
jt flake fixed REF GI-n|file= test= [pr=]                              a listed issue fixed inline
jt get|post|patch|put|delete PATH [JSON|@file.json|-]   raw call; body inline, from a file, or stdin
```

A doc record (`/api/docs/DOC-n`) has no body — its blocks are at
`/api/documents/<documentKey>` (the shared document pool).

## jTicket — routes by job

**Core records**: `/api/projects` (GET/POST; `[id]` GET/PATCH/DELETE; `order` PUT;
`todo` POST get-or-creates the
codebase's TODO project, idempotent), `/api/tickets` (GET/POST; `[id]`
GET/PATCH/DELETE; `[id]/branch` POST; `[id]/comments` POST, `[commentId]`
DELETE; `[id]/herdr` POST dispatches the ticket into herdr; `[id]/transfer`
+ `accept`/`decline`), `/api/docs` (GET/POST; `[id]` GET/PATCH/DELETE),
`/api/attachments`, `/api/prompts` (GET/PATCH — global prompt overrides),
`/api/repos` (GET/POST/PATCH/DELETE, `pick`, `probe`), `/api/stream` (SSE),
`/api/import`, `/api/projects/import`, `/api/projects/:id/export`.

**Backlog** (page `/backlog`; `app/utils/backlog.ts`, `server/utils/backlog.ts`):
an item is a project of mode `backlog` — `POST /api/projects {mode: "backlog",
repo, title, description}`, repo required — with no tickets, docs or runs: those,
and every write under `/api/projects/:id/` but `promote`, are 409
(`server/middleware/backlog.ts`). `POST /api/projects/:id/promote {mode:
research|plan|standard, title, description, research?: {outcome}}` makes a new
project in its codebase and marks the item done with `promotedTo: {projectId,
key, mode, at}` → 201 `{project, item}`; 400 without a mode, title or
description, 409 when it isn't a backlog item or was promoted already (unless
that project was deleted). The item's own title and description are fixed from
then on. The `jpromote` skill makes the call.

**Ids**: every entity's `id` is a bare UUIDv7 (`server/utils/ids.ts`); `:id`
takes the id, the key (`TICK-n`, `PROJ-n`, `G-n`) or a pre-UUID id (`tick_…`),
which resolves through `.data/jticket/id-migration.json` (`findByRef`). That
map was written by the one-off `POST /api/admin/migrate-ids {dryRun?}` (copies
`.data` to `.data.backup-ids-<stamp>` first; 409 while auto mode or a run-plan
build is on; a second run answers `noop: true`).

**Local PRs**: `/api/prs` (GET/POST), `/api/prs/:id` (GET/PATCH/DELETE),
`POST /api/prs/:id/merge` — squash-merges a ticket branch onto the project's
integration branch; the response carries `headWorktree` (a worktree still
holding the merged head branch) so the merge sweep can remove it. Only the
integration branch ever reaches origin, through the roll-up PR.

**Integration branch** (the Overview tab's card, `ProjectIntegrationBranch.vue`,
and the Pull requests tab): `POST /api/projects/:id/integration-branch
{branch?, base?, connect?}` cuts or sets it, recording `project.integrationBase` (the
branch it was cut from; `''` = the default branch, also settable with
`PATCH /api/projects/:id {integrationBase}`). The cut is git in the main clone
and checks the branch out nowhere; `connect` also dispatches the
`worktree:connect` session (Sonnet 5.6, `JTICKET_CONNECT_MODEL`) that puts it where the codebase's worktree guide and
the project's variables say (left out, it connects — only `connect: false`
skips it) — it never fails the cut, and the answer's `connect` is
`{dispatched, why, agent}`;
`GET /api/projects/:id/branches?q=&fetch=1` feeds the existing-branch
picker; `POST /api/projects/:id/integration-pr` is the roll-up PR — pushes the
branch, then opens or finds the integration → base PR via `gh` (409 when a
stacked base is gone from origin: sync first, or when the branch has nothing
ahead of its base). Each call writes the PR description's **Still to walk**
section again — the build's open HITL tickets, `review:advisory` ones left out;
no section with none — and touches nothing else of it; a write that fails
leaves the push standing and answers `sectionError`. Every auto-mode run that ends itself makes the same call
as it ends (`shipRun`, `server/utils/rollupPr.ts`) — reasons `complete`,
`stopped`, `plan-finished`; never `turned-off`, never a review project — and
records it on `project.auto.shipped` = `{at, ok, branch, base, url, created,
why, refused?}` (journal event `run-shipped`); a failed push never holds the run open;
it pushes nothing when the tip's last merge report (`project.auto.tipGate`) is
not green — red, skipped or no check — or a sweep went out and never reported,
or the branch still owes a full gate for PRs it landed without one
(`tipGate.owed`), wherever its tip is now (`shipBlocker`): `refused: true`, `why` names the check, the journal logs
`ship-refused`, and `POST …/integration-pr` (the Pull requests tab's roll-up
PR button) ships it anyway;
`GET /api/projects/:id/github` is the Pull requests tab's GitHub side (the repo, the integration branch, `integrationBase`/`baseBranch`, the open PRs that belong to the project, each with a Diff tab link).

**Stacking** (`app/utils/stacking.ts`, `server/utils/integrationBase.ts`): a
build may stack on one upstream build's integration branch; it then shows only
its own work — the Diff tab, its slice size and its Review tab measure from
the **slice base**, where its branch meets the upstream's (or, once the
upstream was squash-merged, the merged PR's head). `GET
/api/projects/:id/integration-branch` (`?force=1` re-asks origin and gh;
never fetches, never throws) → `{configured, branch, base, baseBranch,
defaultBranch, stacked, upstreamProject, upstreamPr, baseExists,
upstreamMerged, upstreamWhy, sync, comparedWith, ahead, behind, pushed,
unpushed, slice: {files, additions, deletions} | null, sliceBase, refreshing,
error}`. `POST /api/projects/:id/integration-branch/sync` is **Sync from
upstream**: fetch, then merge (never rebase, never push) — `sync: 'upstream-open'`
merges the upstream branch in; `'upstream-merged'` merges what it merged into
(usually the default branch), records that as the base and retargets the open
roll-up PR (`gh pr edit --base`); `'default'` (not stacked) merges the default
branch. Answers `{ok, case, from, outcome, base, baseChanged, retarget,
upstreamWhy}` (400 without an integration branch); a conflict or a dirty worktree holding the branch is `ok: false`
with nothing moved.

**GitHub reads are cached** (`server/utils/ghCache.ts`, in memory): this
route, `GET /api/repos/prs` and `GET /api/today/github` answer from what was
last read — at once when it is under a minute old (30s for `/api/today/github`), and at once
with `refreshing: true` while a fresher copy is fetched behind the response
when it is older (up to an hour). `fetchedAt` says how old the answer is; ask
again to get the refreshed one, or send `&force=1` to wait for GitHub.

**Diff tab** (`app/components/ProjectDiff.vue`, `server/utils/projectDiff.ts`):
`GET /api/projects/:id/diff` → `{target, files}` — no params: the project's own
branch (integration vs its base — the default branch, or a stacked build's
slice base, with `target.baseLabel` naming the upstream branch; a PR review
project's `jreview/pr-<n>` vs its base); `?pr=PR-n` a local PR (merged → its squash commit vs parent); `?gh=<n>`
a GitHub PR (head fetched into `refs/remotes/jticket/pr-<n>`); `?head=&base=`
any two refs. `GET …/diff/file` is one file's full view. Links are
`/projects/KEY?tab=diff&…` (`diffTabUrl`, `app/utils/diffTarget.ts`); API
fields that link here are named `diffUrl`.

**Tours**: `GET /api/projects/:id/diff/tour` (same target query as `…/diff`;
the target's tour, build state, last failure), `POST` with the target (`{pr}` | `{gh}` | `{head, base?}` | `{}`)
dispatches one Opus `/jdiff-tour` session into its own `PROJ-n · tour …` tab
(attaches to a live build), `DELETE` cancels; the session posts
`POST …/diff/tour/artifact` then `POST …/diff/tour/complete`. Store
`.data/jdiff/tours.json` (keys: GitHub PR number, `branch/<name>`, `PR-n`),
failures in `.data/jdiff/failures.json`. Tours are for humans only — never
handed to reviewers.

**My GitHub roll-up and the TODO inbox** — the Today page that showed them is
retired, and so is the board page: the homepage (`/`) is All projects, and
neither has a page of its own.
`GET /api/today/github?repo=<codebase path>` reads `gh pr list` in the clone:
`mine` (with `ci: {state, failed, pending, total}` rolled up from
`statusCheckRollup`, `reviewDecision`) and `reviewRequested` — drafts left out
of both unless `&drafts=1`; a `gh` failure returns `error`, not a 500. The TODO inbox is the codebase's todo-mode project, read on its own page `/projects/KEY`
(`POST /api/projects/todo {repo}` — 201 created / 200 existing; a todo's Grill button runs a herdr interview, no branches).

**Graphs** (menu `/graphs`, one graph `/graphs/G-n?node=<nodeId>`; logic `app/utils/graphs.ts`, server
`server/utils/graphs.ts`) — stored in `store.graphs`, machine-local (never
synced). A graph is `{id, key: 'G-n', title, description, repo, nodes, edges}`;
a node is `{id, mode, projectId (null = proposed), title, note, enteredAt,
enteredNote, enteredBriefing, stackOn}`, an edge `{from, to}` (node ids,
acyclic). A project sits in at most one node of one graph; deleting it turns
its node back into a proposed one. `:id` takes the graph's id, its key (any
case), a member project's key, or an old `G-PROJ-n`.
- `GET /api/graphs?repo=` — newest first; each node with its project, ticket
  counts, `running`, `outcomeDoc`, `state` (`proposed` · `waiting` · `ready` ·
  `entered` · `finished`), `layer` and, on a build, `hitlOpen` (the keys of its
  open HITL tickets, `review:advisory` ones left out). `GET /api/graphs/:id` adds each build
  node's `slice` (`ok` with files/additions/deletions, `none`, or `unknown`
  while git is slow) and the briefing each node was entered with.
- `POST /api/graphs {title, repo, description?, nodes?, edges?}` → 201
  `{graph, problems}`; `PATCH /api/graphs/:id {title?, description?, repo?}`;
  `DELETE /api/graphs/:id` (projects untouched).
- `PUT /api/graphs/:id {nodes, edges}` — the whole shape, saved as sent (a node
  without a known id is new; entered records are kept) → `{graph, problems:
  [{nodeId, message}]}`: a cycle, a project in two nodes or graphs, a `stackOn`
  that isn't a direct upstream build, a build whose several upstream builds
  share no build to be cut from. **No new review or plan-review node**:
  a save that adds one — a new node of mode `prreview` or `planreview`, or a
  proposed one given a project — is a 400 with nothing stored, whichever
  route made it (PUT, create, add a node, the ticket-plan graph, a run-plan
  split; `newReviewNodeRefusal` in `app/utils/graphs.ts`). A build is
  reviewed whole by its own run's final review instead. An older graph's
  review nodes (G-2's among them) load, draw and save unchanged.
- `POST /api/graphs/:id/nodes` — `{projectId}` or `{mode, title, note?}`, plus
  `after?: [nodeId]`, `stackOn?` and `cut?: {reason, why?}` → 201 `{node,
  graph, problems}`. `cut` is why the node is a build of its own, kept on its
  `after` edges: `reason` one of `depends`, `improvement`, `verify`, `risk`
  (anything else is a 400).
- **Edges** are `{from, to, reason, why}`. `reason` (`''` = not said) is why
  the later build is cut from the earlier one; `verify` and `risk` hold the
  later build's release, never the build. A `PUT` edge sent without `reason`/`why` keeps the ones
  it has. A build node's `role` is read off the graph: `contract` (it holds a
  `contract:approval` ticket), `lane`, `convergence` or `build`.
- **A contract build's page** (rules `app/utils/contractPage.ts`):
  `GET /api/projects/:id/contract` → `{project, ticket, page, summary, phase,
  facts, changes, work, blocked, tickets, branch, graph, lanes, earlier}` —
  `phase` one of `none`, `preparing`, `problem`, `deciding`, `writing`,
  `approve`, `approved`; `work` what a session has to do (`prepare`, `read` or
  `''`). The operator's: `POST …/contract/act {decision, do, …}` (`do` one of
  `say {text}`, `ask {text}` (a question or an objection beside the answer),
  `unsay`, `pick {pick}`, `choose`, `accept`, `gap {gap, value}`,
  `acceptGap {gap}`, `reopenGap {gap}`, `edit`, `settle {small?}`,
  `keepClash {clash}`, `leave` and `stay` (yes or no to leaving the question
  out), `bringBack`, `note {text}`), `POST …/contract/prepare`, `DELETE …/contract` (stops the
  session; the page stays). The `/jcontract` session's: `PUT …/contract
  {session, why, decisions, clashes, base}` (400 with `data.problems`; 409 from
  a session that is not the one out, or once the operator has begun on the
  page), `GET …/contract/asks`, `POST …/contract/reading {decision, ask, pick |
  own | gaps | unsure, clashes?, reply?, source?, change?: {decisions?,
  clashes?, drop?}}` → `{ok, late}`; a change to a decision settled elsewhere is
  a 400.
- **Graph runs** — `GET /api/graphs/:id/run` → `{graph, on, run, nodes,
  summary: {total, shipped, running, needsYou, complete}, plannedStops,
  contracts, releases, blocked, slotVar, forks, questions}` (`contracts` =
  `[{nodeId, name, title, tickets}]` still to approve; `releases` = the pull
  requests, each after what it is built on, `[{nodeId, name, carries, after, holds}]`; `questions` = `{tickets, text, held, agent}`: the
  open HITL tickets a start asks about, and, while the run asks, where that
  is); each node `{nodeId, projectKey, title, state, why, stops,
  step, action: 'continue' | 'retry' | null, needsYou, mergeDown}` with `state`
  one of `shipped`, `running`, `starting`, `waiting`, `stopped`, `held`,
  `unshipped`, `queued` (four builds are running, or no slot is free yet: it
  starts by itself), and `approve: {projectKey, tickets}` while it waits for a
  contract to be approved, `decide: true` while the operator settles its
  decisions. `stops` is `[{kind, detail}]`, `kind` one of
  `upstream-unshipped`, `upstream-open` (an AFK ticket left open),
  `hitl` (a HITL ticket left open that later AFK work is blocked by);
  `plannedStops` is `[{nodeId, name, reason, why}]`, the
  ones known before the run starts (`reason` one of those kinds but `upstream-unshipped`). `POST /api/graphs/:id/run` takes one of: `{planner?:
  'runplan' | 'loop', slot?, second?: 'auto' | 'none' | <slot>}` (start; 409
  with why), `{slot, second}` on a run that is on (from the next build on),
  `{stop: true}`, `{continue: nodeId, slot?}` (409 unless that build is
  `stopped`), `{retry: nodeId, slot?}` (a hold, a build that ended without a
  push),
  `{checked: nodeId}` (the `verify` and `risk` cuts into that build are
  checked: they hold its release no more; works with the run off),
  `{mergeDown: nodeId}` (every build below takes it in, is gated in full and
  pushed once green; works with the run off). Any other field is a 400.
  A slot is named by value, environment id or name; an unknown or reserved one
  is a 400. One another graph's run keeps may be named: the run that kept it
  first goes on there, and this one starts in it once that one lets go of it.
  `GET /api/graphs/:id/slots` → `{slotVar, why, slots, proposed,
  forks, ownSlots, chosen, lost}` — what the modal's pickers show: `ownSlots`
  (`[{nodeId, key, value, name, known}]`, with no run on) the builds to go that have a
  slot set, which a run replaces with one of its own, `chosen` what a run that is on
  keeps, `lost` why its slot can't be used now.
  `GET /api/graph-runs?repo=` lists the graphs whose run is on or merging down.
  **The questions before the first build** — `GET /api/graphs/:id/questions` →
  `{graph: {key, title, repo}, open, tickets: [{key, title, project}]}`: the
  open HITL tickets of every build the run will still start, `open` while it
  waits for the report. `POST` is the session's report, `{answered, skipped,
  handsOn, summary?}` (ticket keys), and starts the first build: 400 while an
  answered ticket reads HITL or has no comment written since the session went
  out, or a ticket still HITL is in neither other list; 409 when the run is off
  or asks nothing.
- **Decision register** — per codebase, key `REG-n`: `GET
  /api/repos/register?repo=` → `{repo, entries, markdown}`; `POST` `{kind?:
  risk | scoping | gate | other, statement, why?, source?}` → 201 `{entry,
  existing}` (a statement already there word for word → 200, `existing:
  true`); `PATCH` / `DELETE …?repo=&key=REG-n`. Sessions use `GET` / `POST
  /api/projects/:id/register` (source defaults to the project's key).
- `GET /api/graphs/:id/nodes/:nodeId/briefing` (`?stackOn=<nodeId>` or `''`
  previews a base) → `{graph, node, project, upstreams, base, flags, incomplete,
  at}`: each upstream's tickets, running work, roll-up PR (state, CI), an older
  graph's review node's verdict and open findings, an upstream build's final review (`finalReview`:
  its verdict, open findings, and `stale` when reviewed at an older head — none
  yet warns), integration branch behind/unpushed, outcome doc,
  slice size, and `cut` (`{reason, why, stops}` — why the node is cut from that
  upstream); a build's base and stack options. `flags` (`warning`|`info`) only
  warn — a cut a run stops on, stacking on one upstream while another is
  unmerged, tickets blocked from outside the graph. `incomplete: true` means a
  GitHub/git read timed out — ask again. A **research** upstream's facts carry
  `research: {instruction, findings: [{docKey, title, documentKey, url,
  tickets}], outcomes: [{reportedAt, summary, products}], missing: [{key, title,
  why: open|never-run|no-findings}], runOn, outcomeRunning}`, and its flags warn
  on a run or outcome session still out, no outcome, and tickets open or never
  run — never a gate. Before a **build** whose project hasn't set the
  codebase's slot variable — the first backticked name with "slot" in the
  worktree guide's Project variables section (`guideSlotVar`) — in a codebase
  with a fleet record, `slot` = `{slotVar, proposed, slots, summary}`
  (`readSlots`, `server/utils/slotReads.ts` — the one slot read — worded by
  `moveOnSlot`): the root environments whose kind the variable is named after
  (a fleet with no kinds: all but the main checkout, which is never a slot), each `free`/`idle`/`held`/`reserved`
  with `why`, `heldBy` and `block` (`run`, `graph`, `claim`, `branch`,
  `sandboxes`, `dirty`, `reserved`), `proposed` the first free else idle one — while the graph's own run is on, the one that run would give the build — (`null` = none),
  and `summary` repeated as an info flag; `null` for any other node or a
  codebase with no slots. `slotByRun` = why none of them can be picked: the
  graph's own run is on, and gives the build one of its slots (`''` = it is off).
- `POST /api/graphs/:id/nodes/:nodeId/enter {note?, stackOn?, slot?}` — **Move on**:
  starts nothing, and no upstream's state holds it back. Its one refusal: a
  proposed review or plan-review node an older graph still holds (409,
  `moveOnRefusal`; one that already has its project can still be entered).
  Creates a proposed node's project (a Research node: an empty research
  project in the graph's codebase, the note as its brief), sets a build's
  `integrationBase` from `stackOn` when it has no integration branch yet,
  stamps `enteredAt` and keeps the briefing → `{graph, node, project, created,
  briefing, slot, flags}`. `slot` (a build): a slot the human picked in
  the briefing, kept for this build, checked against the slots it offered and set
  as the codebase's slot variable on the build — connected
  when its branch is cut (now, if it is already); `''`/`null`/omitted =
  automatic: its run takes one when it starts. Never refused for it, never overwriting a slot the
  build has: a slot that names none offered, a build with its slot already, no
  fleet record, no slot variable or the graph's own run being on is a warning flag, and the answer's `slot`
  is `null`.
- `GET /api/projects/:id/graph` → `{graph: {…, runOn}, node, upstream, downstream}` (or
  `{graph: null}`) — the project page's strip, and its Move on banner while the
  node isn't entered.

**Figure-out tickets and decision docs** (a Plan project's tickets;
`app/utils/decisionDocs.ts`, `server/utils/decisionDocs.ts`). A plan's tickets are
Figure-out bundles — titled `Figure out: <feature>` (or a HITL `decision`), each
grilled with `/jplan` in one sitting into a **decision doc**: a doc on the plan
tagged `decision`, recorded with `PATCH /api/tickets/:id {decisionDoc: "DOC-n"}`
(400 unless the doc is on the ticket's plan and tagged `decision`; `null` clears;
the ticket carries `{docId, docKey, documentKey, url, at}`). **Done-gate**:
finishing one — PATCH to `done`/`merged`, POST or import straight into a finished
status, a local-PR merge — is 409 without it (`decisionGate`,
`assertDecisionCanFinish`; `data.failed` is `no-decision-doc` or
`document-missing`). Exempt: a ticket labelled `plan:out-of-scope`, a ticket-plan
draft, supporting research/task tickets. The plan's Overview lists every
Figure-out ticket beside its decision doc (`PlanDecisions.vue`,
`planDecisionRows`), and its board rows carry the doc's key.

**Ticket plan** (a Plan project's tab, `ProjectTicketPlan.vue`;
`app/utils/ticketPlan.ts`, `server/utils/ticketPlan.ts`). A **draft** is a
ticket on the plan project with `plannedFor` = a build node's id in the plan's
graph (`POST/PATCH /api/tickets` and `/api/import` take it; 400 unless it names
a build node; `null` clears it): off the frontier, record-only. Routes under
`/api/projects/:id/ticket-plan` (409 on a non-plan project):
- `GET` → `{project, graph, planNodeId, drafts, building, builds: [{nodeId,
  title, note, proposed, project, after, reviews, layer, drafts}], reviews,
  unplaced, problems, review}` — `review` is the plan's review of its own spec
  and ticket plan (below): `{status: none|running|stale|current, run, runs,
  warning, findings: {open, total}}`; `stale` = the spec or a draft changed
  after the last review that came back started.
- `POST …/graph` — get-or-create the plan's graph → `{graph, planNodeId,
  created}` (201 when made).
- `POST …/build` (202 `{agent, paneId, graph}`; 409 without a repo, on a shared
  plan, or while a session is live) / `DELETE …/build` — the **Draft ticket
  plan** button: one Fable 5.2 high `/jplan-to-jtickets` session (prompt kind
  `ticketplan:build`; `JTICKET_TICKETPLAN_MODEL`/`_EFFORT`), marked by
  `project.ticketPlanBuild`. It reports back with `POST …/built {summary?}` →
  `{wasBuilding, summary, plan}`.
- `POST …/approve {nodes?}` → `{approved: [{nodeId, project, created, moved,
  notes}], plan, warning}` — each build node with drafts gets its project and its drafts
  move in (`projectId` ← the build, `plannedFor` ← null; blockers carry over).
  Starts and enters nothing. `warning` is the
  plan's review state before approving (never run, still out, or read an
  older draft; '' when current) — it warns, never refuses. 409 shared, drafting,
  in no graph, or nothing to approve. Then, unless `{ready: false}`, the plan's
  last step **readies the builds** (answer's `ready: {started, why, issues}`;
  it never fails the approve) — below.
- **Readying** (`app/utils/planReady.ts`, `server/utils/planReady.ts`,
  `project.ticketPlanReady`; slots `app/utils/fleetSlots.ts`). jTicket cuts
  every approved build's integration branch, upstream first — a build with no
  build of the plan upstream of it on the default branch, a later one stacked
  on its upstream build (the node's `stackOn` is set) — through the cut the
  integration-branch route uses (`server/utils/integrationCut.ts`); a build
  that has a branch keeps it, a stacked build whose upstream has none is
  skipped with why. Then one Opus 5.6 medium session (prompt kind
  `ticketplan:ready`, overridable; `JTICKET_PLANREADY_MODEL`/`_EFFORT`; ledger
  role `plan-ready`) does the rest through:
  - `GET …/ready` → `{plan, ready, decisions, adrBuilds, sources, issues}` —
    the record, the decision docs, the builds the ADRs go on, the build tickets
    to amend, and what did not get readied. It lists no slots: those a build
    could be given are `GET /api/projects/:id/slot`.
  - `POST …/ready/adrs {files: [{doc, path, content}], register?: {path,
    content}}` — one ADR per decision
    doc, each linking back to it (400 `data.problems` otherwise), committed in
    one commit onto every build that starts now without a checkout (a clean
    worktree holding it moves along; `server/utils/branchCommit.ts`), each
    branch pushed, so a stacked build carries them after Sync from upstream.
    Each build's commit and push is recorded (`ready.adrs`, one entry per
    build); a retry commits nothing new onto a branch that carries them, and a
    decision an earlier round recorded on a build keeps the ADR that branch
    holds — path and content, whatever is sent (`reused` in the answer) — so a
    reworded rerun commits no second set. `register` is the codebase's ADR
    index, whole, with a row added per ADR: it goes in the same commit in place
    of the branch's copy, and is a 409 when it loses a line a branch holds. 409
    for a path already on any of those branches with other content (nothing
    committed anywhere); a failed commit or push is recorded on its build with
    why, and the others go ahead. → `{ok, adrs, builds: [{key, branch, ok,
    written, unchanged}], reused: [{doc, path, from}]}`.
  - `POST …/ready/slot {project, slotVar, value, why?}` — set one by hand
    for a build that starts now (the session asks nothing: a build with no slot
    takes one when its run starts): stored as the value
    the guide reads (`1`, however it was named; `slotVar` must be the variable the
    guide names, and the value one of its slots — never the main checkout; 400 otherwise, 409 when the
    codebase has no slots), then connected through the
    cut-and-connect path (`connectAfterCut`); `value: ""` = no slot yet, why
    recorded, nothing set or connected. 409 for a stacked build.
  - `POST …/ready/amend {ticket, comment, description?, acceptanceCriteria?}`
    — one of the plan's **sources** (the GET's `sources`: each build ticket
    still open that one of the plan's tickets was copied up from, with the
    copy and its decision doc; listed on the record as `sources` when the
    readying starts, `amended` as they land) amended from the decision that
    covers it: jTicket posts the comment with a link to the decision doc and
    the copy, and replaces description / criteria only when sent. Status,
    labels and blockers are never touched. 400 for a ticket the readying
    didn't list, 409 for a finished one. A plan with no approved builds but
    sources is readied for those alone.
  - `POST …/ready/report {summary?}` — the session is done.
  `POST …/ready` reruns it (202; 409 while its session is out), `DELETE …/ready`
  cancels the session. The Ticket plan tab shows each build's branch, base,
  slot, connect and the ADRs, and every step that failed with which build and
  why (`readyIssues`); the session out is a run on **Running**.

**Send back** is retired: no review sends findings to another project. What
was sent while it was offered keeps its `review:sent-back` label and the
finding's `ticket.sentBack {ticketId, ticketKey, projectId, at}`, shown beside
the finding on the Review tab (`app/utils/reviewHandoff.ts`).

**Analytics** (passive — nothing is reported by agents): `GET /api/analytics`
(`?repo=` path or slug, `?from=`/`?to=` ISO dates on dispatch time, `?rows=1`
for per-ticket rows) returns the rollup — `summary` (medians: picked up →
closed, → PR, research before first edit, cost; verification share; whole-suite
runs per ticket), `spend` (by role/model), `verification` (by category, top
commands, failed/timed-out/repeated/hidden), `concurrency` (heavy runs in flight
over time + overlap inflation), `weekly`, `league` (per project),
`byModel`/`byMode`/`byType`, `orchestration` (overhead ratio, concurrency,
spec-check lag, idle share). `GET /api/projects/:id/analytics` is the same for
one project with `tickets`, `orchestrations`, `jobs`, `heavyRuns`.
`GET /api/tickets/:id/sessions` is one ticket's row. `POST /api/analytics/backfill
{project?}` / `POST /api/projects/:id/analytics/backfill` match older
transcripts to tickets by first prompt (idempotent), then measure every
stored session in scope again with today's rules (`digests: {refrozen, live,
missing}`). Source of truth: the
session ledger `.data/jticket/sessions.json` (every dispatch passes
`--session-id`, `server/utils/sessions.ts`), `ticket.pickedUpAt`, and the
transcripts under `~/.claude/projects/<cwd-slug>/` (`server/utils/transcripts.ts`
→ `sessionMetrics.ts` → `analytics.ts` / `analyticsRollup.ts`; verification
classification in `verification.ts`, extended per codebase with
`PATCH /api/repos?path= {verificationRules: [{id, category, pattern}]}` — the same route takes `{verifyCeiling}`, the run-plan section's ceiling, and
`{requiredInAuto: ["./tnt test-unit"]}`, the whole-suite commands the
codebase already asks every ticket session for: Gate health doesn't count them
as wasted (it tells no session to run them); `./tnt
<name>` and `bin/<name>.ts` are one command everywhere; prices
in `pricing.ts`, overridable at `.data/jticket/pricing.json`).

**Done and the retro.** `POST /api/projects/:id/done {retro?}` stamps
`project.doneAt` (the explicit Done mark — a marked project is done whatever
its tickets say; 409 for a TODO list or a project in auto mode) and, unless
`retro: false`, launches the retro: one Opus 5.6 session on the global
`/retro` skill (prompt kind `retro`) that reads the project's sessions through
the harness capture below and answers with
`POST /api/projects/:id/retro/findings {summary?, findings: [{category,
severity, title, detail?, evidence?, suggestion?, owner?, fingerprint?,
matches?, session?}]}` — `category` one of
`navigation`, `checks`, `standards`, `agents-md`, `tool-economy`, `no-ops`,
`information-access`, `other`; `severity` `high|medium|low`. The answer is
`{project, already, retro: {started, why}}`: the mark stands when the session
can't start. `project.retro` = `{running, reportedAt, sessionId, summary,
findings}`. `DELETE /api/projects/:id/done` reopens (findings stay);
`POST /api/projects/:id/retro` reruns it (409 with no repo or while one is
out), `DELETE /api/projects/:id/retro` cancels. Rules
`app/utils/projectDone.ts`, server `server/utils/projectRetro.ts`.

**The retro backlog.** Every finding the retros reported, kept once, on the
codebase that must make the fix (`store.retroFindings`, key `RF-n`; rules
`app/utils/retroBacklog.ts`, server `server/utils/retroBacklog.ts`). That
codebase is the finding's `owner` (a path; `repo` stays the codebase whose
retro first reported it). A report's finding names it as `owner`, by path or
slug — left out, it is the project's own codebase; one jTicket doesn't know is
a 400 that names it and stores nothing. jTicket knows every remembered repo, and
one that was forgotten while a project still points at it (`knownCodebases` in
`server/utils/codebases.ts`; Gate health's reports go by the same rule). A codebase's own settings in jTicket
(its worktree guide, say) count as that codebase, and a fix that needs two
codebases is two findings, each naming the other in its detail. A finding may
also carry `fingerprint`
(the file and rule it names — stored as `<category>:<subject>`; left out, its
title, never a path it mentions), `matches` (`RF-n`, the entry it is another
sighting of, open or fixed) and `session` (with a fixed entry: the claude
session that hit the problem again, named only when it ran with the fix). When the report lands each finding is
matched — the named entry, whichever codebase owns it, else the one of the
same owner with its fingerprint, whichever codebase reported it, else one the
operator moved away from that owner, one that isn't fixed before a fixed
one — and a match adds the project as a sighting (one per project) instead
of a new entry, the entry keeping the owner it has (a rerun takes the
project's sighting off what it no longer reports, whoever owns it); `finding.backlog` = `{id, key, seenBefore}`, and the answer
carries `backlog: {created, seenAgain, reopened, stillFixed}`.

**A fixed finding opens again** when a report that matches it names a `session`
in jTicket's ledger that started after the finding's ticket finished
(`reopened: [{title, key, ticket, fixedAt}]`). Otherwise it stays fixed, the
sighting is counted, and `stillFixed: [{title, key, ticket, why}]` says why. The
start time is jTicket's only check: a ticket finishes when it merges into its
build's branch, so a later session can still run the old code, and whether it
had the fix is the retro's to judge — for one on old code the report names no
session and says so in its evidence. Each comeback is kept on the finding,
oldest first: `cameBack: [{ticketKey, fixedAt, projectId, projectKey, sessionId,
sessionAt, at}]`, the ticket whose fix did not hold and when it had finished.
The finding keeps that ticket until it is filed again; the new ticket then
becomes its ticket, and it is fixed once a ticket finishes after that session
started. A rerun of that retro that no longer reports the finding takes its
comeback off with its sighting.
A dismissed finding stays `dismissed` when it is seen again, the sighting
counted.

`GET /api/retros?repo=`
lists the open findings that codebase owns, plus `reportedForOthers`, what its
own retros reported that another codebase owns (every status); `?project=` every codebase's, each
with its `owner`, plus `codebases: [{path, slug}]`, the ones a
retro can name as owner (what the session reads before it reports). Both list
the open ones, and `?project=` the fixed ones after them (`&all=1` every one,
`&status=open|filed|fixed|dismissed`), most-seen first, plus `counts`;
`?ticket=TICK-n` lists the findings one ticket lists, and `?findings=RF-n,…` those
named (one that no longer exists left out), every status. Each finding is a short
row: `key`, `owner`, `status`, `category`, `fingerprint`, `title`, `projects` (how
many projects' retros reported it) and `ticketNow` (`{key, status, projectKey,
finishedAt}`, `finishedAt` null while it is open) — enough to match one. `&full=1`
answers whole entries, with `detail`, `suggestion`, `severity`, `sightings` (each
project's evidence) and `cameBack`: read one whole with
`GET /api/retros?findings=RF-n&full=1`.
The link is the ticket's field: `PATCH /api/tickets/:id {retroFindings:
["RF-n", …]}` sets the whole list on any ticket (an unknown key is a 400
naming it, nothing changed; `[]` removes every link), never read from a
ticket's text. A finding is in the list of one ticket at a time — linked to a
second, it leaves the first. Status is derived: every finding of a finished
ticket is `fixed` until it comes back, of an open one `filed`; a ticket deleted or with no project
holds none, and they read `open`. A session that merges one ticket into
another moves the links to the ticket that stays. `POST /api/retros/:id/ticket {project, agency?: afk|hitl}` files it
as a `task` labelled `retro:finding`, that field set, on a project of its owner (400 for
another codebase, 409 for a record-only, research or done project, while it
is filed, or while it is fixed). `POST /api/retros/ticket {findings: ["RF-n", …],
project, agency?}` files several as ONE ticket that lists them all, with a section
and an acceptance criterion for each: the same rules, plus 400 for an unknown
finding or for findings with different owners, and a 409 naming every one that is
filed or fixed; refused, it makes no ticket. The operator files; a retro session
never does. `PATCH /api/retros/:id {dismissed: bool}` dismisses or restores it
(409 while filed), and `{owner}` instead (a codebase jTicket knows, by path or
slug; else 400) makes that codebase the one that must fix it: the finding moves
to its list with its sightings. 409 while the finding's ticket is open, or when
the new owner has a finding with the same fingerprint that isn't fixed (named:
dismiss one of the two). The change holds — `pastOwners` keeps the owners it
had, and a later report that names one of them, or names none and comes from a
codebase whose retros reported it, still lands on the finding and leaves its
owner alone. The Retro tab shows it, naming the owner
when it isn't the project's codebase; the **Retros** page (`/retros`) lists what
the codebase must fix, with the projects that saw it, and in a second, folded
section what its own retros reported for other codebases, each with its owner
(linked to that codebase's page) and status; **Change owner** is in both.

**Harness capture** (mechanical — no session reports anything; its only reader
is a done project's retro; kept under `.data/jticket/harness/` so it outlives claude's 30-day
transcript cleanup). `GET /api/harness/journal` (`?project=`, `?run=`,
`?kind=a,b`, `?from=`/`?to=`) is the **run journal**: one event per change in
an auto-mode run's state — `run-started`/`run-ended`, `loop-started`/
`loop-finished`, `final-review-started`/`final-review-finished` (a finished
build's final review; every event inside it carries a phase of its own,
`final-arch-reviewing` … `final-merging-fixes`), `phase`, `step-finished`, `dispatched`, `ticket-stopped`,
`nudged` (`data.checkIns`), `unstuck`, `forced`, `orchestrator-dispatched`/`-replaced`/`-nudged`,
`job-retried` (a merge, review or report session found dead and sent out
again; `data.job`), `paused`/
`resumed` (reason, detail, how long), `gate-passed`, `stop-requested`,
`merge-dispatched`/`merge-reported`, `no-pr-look`, `review-requested`,
`fix-tickets-filed`, `slice-*`, `report-*` — each with `runId`
(`PROJ-n@<start>`), `loop`, `phase`, `step`, `ticket`, `orchestrator`,
`detail`, `data`. Derived in `saveStore` by diffing `project.auto` against the
last save (`app/utils/runJournal.ts`, `server/utils/runJournal.ts`).
`GET /api/harness/runs` (`?project=`, `?repo=`, `?from=`/`?to=`) lists runs
with event counts and their snapshot's totals; `GET /api/harness/runs/:id` is
the **run snapshot** — events, `pauses`, `tickets` (dispatched/stopped/nudged/
forced, PR, `findingsAgainst`, `planned` — the plan's runner and the builder's
`prediction` for it, frozen at `run-started` — and `actualMinutes`), `reviews` (each finding with `introducedBy` —
the ticket whose merged PR git blames for the line; `by: line|file`),
`sessions`, merged `friction`, `totals` — stored once the run has ended and
settled, built live (`live: true`) before that. `GET /api/harness/sessions`
(`?project=`, `?repo=`, `?role=`, `?harness=`, `?from=`/`?to=`; `?full=1` for
whole digests) is the **session digests**: a ledgered session's metrics and
`friction` (`server/utils/friction.ts`: `toolErrors`, `byClass`, `samples`
with the error text, `apiErrors`, `interventions` human/interrupt/nudge,
`reads`, `repeatedCommands`, `slowCalls`, `compactions`), its subagents' too.
`POST /api/harness/capture {force?}` runs the capture pass now
(`server/utils/harnessCapture.ts`; the auto-loop plugin runs it every 10
minutes). Ledger rows carry `harness` / `commit` / `setup` — the harness
version the session ran under (`server/utils/harnessVersion.ts`).

**Worktrees**: `GET/PUT/DELETE /api/repos/worktree?repo=` — the codebase's
worktree guide; `POST /api/repos/worktree/herdr` dispatches the
`worktree:kickoff` prompt. `POST /api/projects/:id/herdr-worktree` dispatches
`worktree:connect` (409 until the codebase has a guide; 400 with no
integration branch) — or, with a connect session already out, sends that one
the slot (`{agent, told: true}`; 409 while it is asking); `GET/POST/DELETE /api/projects/:id/worktree` records the
link — POST re-checks the path against `git worktree list` (409 if not a
worktree of the repo, or the repo's own checkout). Every worktree consumer
(`/jimplement`, `/jreproduce`, the review engine, the connect prompt, the
merge sweep) GETs the guide first; agents take the guide's cheapest form that
fits (slim / test-only) and tear down once the PR is open; the merge sweep
removes any worktree still holding a merged head branch (`headWorktree`) and
deletes the branch; the review watcher removes its reviewer checkouts once a
review's panes close.

**Prompt kinds** (`app/utils/prompts.ts`; resolution ticket → project →
codebase → global → built-in): hand-offs per ticket kind, `batch`,
`worktree:kickoff`, `worktree:connect`, `runplan:build`, `graph:questions`, `ticketplan:build`. Codebase settings
(`/codebase`) hold a codebase's overrides.

**Planning warning and Copy up**: a build's page warns when at least 3 of its
open tickets are planning work (type `research` or `decision`, or titled
"Figure out: …") and they are more than half of the open ones
(`planningWarning`, `app/utils/planningWork.ts`; `PlanningWarning.vue`). It
only warns: no run, dispatch or merge is held.
`POST /api/projects/:id/planning/copy {to?, project?, ticketKeys?, title?,
outcome?}` (also the board's button on ticked cards, `CopyUpModal.vue`;
`server/utils/planningCopy.ts`) copies build tickets up. `project` (key or id)
names an existing plan or research project in the build's codebase; without it
`to: "plan"|"research"` makes a new one (`title` defaults to the build's title
with "— plan" / "— research"; `outcome` is a new research project's outcome
instruction). With both, `to` must match the project's type. `ticketKeys` takes
any open ticket of the build; left out, every open planning ticket with no copy
yet. A plan gets each as a HITL `decision` "Figure out: …", a research project
as an AFK `research` question, each linking back, labelled
`planning:from-build`, with `copiedFrom`; the source's `copies` are derived on
read, so the build is never written. Nothing is started, and with nothing to
copy no project is made.
Answers `{project: {id, key, title, mode, url, created} | null, sent: [{key,
ticketKey}], already: [key], refused: [{key, why}]}` — 201 when something was
copied, else 200; `refused` is a named ticket that is finished or not the
build's. Refusals: 400 for a bad body (no valid `to` and no `project`, a `to`
that doesn't match, `title`/`outcome` beside `project`, `ticketKeys` not a
list); 404 for an unknown build or `project`; 409 for a source that isn't a
build, is shared or has no codebase, and for a `project` that isn't a plan or
research project, is in another codebase, is shared or is marked done.

**Project variables** (`project.vars`, `app/utils/projectVars.ts`): free-form
name → value pairs on a project, e.g. `{"slot_environment": "1"}` — set with
`POST /api/projects {…, vars}` or `PATCH /api/projects/:id {vars}` (merged per
name; `''` or `null` drops one; values are one-line text, so `1` is stored as
`"1"`; names are letters, digits and `_`, and can't shadow a built-in prompt
variable — 400). jTicket gives them no meaning: `{name}` renders in any
hand-off template (unset → left as typed), and every hand-off of a project
with variables ends with "Project variables: name=value, … — the codebase's
worktree guide says what each means" (`projectVarsNote`). The meaning lives in
the codebase's worktree guide. Machine-local, never synced.

**Slots**: the variable the guide names as the slot is the one jTicket sets
itself — when a build's run starts with none, or after its last run shipped
and none was set by hand since, `auto.slotByHand` (`auto.slotGate`; paused `waiting-slot` while every slot is taken; `stuck` =
it needs the operator: `PATCH {vars}` naming a slot, one it was refused too,
puts the waiting run there). `GET
/api/projects/:id/slot` → `{slotVar, why, value, slots, proposed}`; `POST
/api/projects/:id/integration-branch {…, slot?}` sets one with the cut; `POST
/api/projects/:id/worktree {path, notes?, author?}` records the link and the
slot really used (the answer's `slot`: `{slotVar, was, value, note}` when that
changed the variable, else null), or `{blocked: "why", slot?}` when the session can't connect it (400 with no
reason; answers `{blocked, state, report, note}` — `report` is `refused`: the
waiting run's pause gives the reason, or it takes another slot when jTicket
chose this one; `late`: the run has moved on from `slot`; `none`: no run is
waiting; the last two change nothing, and on `none` the operator is told). A connect session idle or done for two
minutes with neither reads as stopped in the pause;
`PUT /api/fleet/reserve?repo= {env, reserved, why?}` keeps an environment out
of every choice.

**One session (batch)**: `POST /api/projects/:id/herdr-batch {prompt, tickets}`
— one claude session in a `PROJ-n · batch · …` tab works the ticked tickets in
key order, each on its own resolved hand-off (`resolveBatchPrompt`,
`dispatchBatchSession` in `server/utils/herdrDispatch.ts`). No claims, no
budget, no subagents; HITL tickets ask in that pane; 409 under auto mode unless
every ticket is HITL. `POST …/herdr-merge` runs the merge sweep by hand;
`POST …/herdr-cleanup` closes finished panes.

**Reviews from a project** (the Review tab): `GET/POST /api/projects/:id/reviews`
(POST `{branch?, base?, reviewers?}` — branch defaults to the integration
branch, and a stacked build's is reviewed from its slice base; starts a triage review with `project: KEY`; on a PR review
project it takes only `{reviewers?}` (2–4, default 3), re-fetches the PR head
and starts that PR's agreement review, 409 while one is still out; on a plan
review project likewise `{reviewers?}`, starting the plan's agreement review —
below), `GET …/reviews/:key`,
`POST …/reviews/:key/action {action: retry-reviewer|skip-reviewer|retry-triage, n?}`,
`POST …/reviews/:key/tickets` (files the picked findings as tickets in THIS
project; each finding records its ticket key; 409 for an agreement review,
whose findings are already tickets), `POST …/reviews/:key/pr-comments
{ticketKeys, body}` (Post to PR).

**Share / sync**: `/api/projects/:id/share` (GET/POST/DELETE), `/api/shares/validate`,
`/api/shares/import`, `/api/sync/channel…`, `/api/sync/pulls` (+ `approve`/`deny`),
`/api/sync/relay`, `/api/projects/:id/pull` (+ `pull/:pullId`). Config
`.data/jticket/sync.json` (`JTICKET_SUPABASE_URL`/`_KEY` override).

## jTicket — auto mode (the jButton), `server/plugins/autoLoop.ts` + `server/utils/autoLoop.ts`

`POST /api/projects/:id/auto` body `{enabled, orchestration?, once?, tickets?,
plan?, continue?}`:
- `{enabled: true}` — start looping. 409 when auto is already on, when the
  project is blocked (`autoModeBlocker`: only build and PR review projects
  run it; a PR review project needs its pull request and no review out), or
  when a `/jrunplan` build is in progress.
- `once: true` — one loop, then off (the board's **Loop frontier**).
  `tickets: [keys]` limits that loop to those keys (**Loop selected**); 409
  unless at least one is an AFK frontier ticket (HITL is never dispatched).
- `plan: true` — walk `project.runPlan` instead of looping (**Start plan**);
  409 with no plan, with `problems`, or with no implement step. A finished
  ticket (done/merged) in a step is not a problem — the engine skips it.
- `plan: true, resume: true` — **Continue plan**: pick the plan up where the
  last run stopped (`project.auto.resume`: the plan it walked, `cursor`,
  `planLog`, `checkpoints`, `lastSliceDoc`, `aside` — the tickets it had set
  aside behind a HITL ticket; left by Unlock & stop / Stop after
  this step, cleared when a plan runs to its end). The saved plan's steps are
  matched to the stopped run's by id and content (`resumePlanRun`): the leading
  run of unchanged finished steps stay done, the run continues at the next;
  only the steps from there on are validated (`frozen`), and an open blocker
  in `aside`, or that is or waits behind an open HITL ticket, is not a problem,
  wherever the plan has it: the ticket it blocks starts once it has landed.
  A run stopped past
  its last step with set-aside work left continues there: it waits for the
  answer, runs what it frees, and ends (`resumeHasWork`). 409 with nothing to
  continue, or when every step already ran and nothing was set aside.
- `continue: true` — pass the gate step in progress (409 when auto is off).
- `enabled: false` — stop, a plan's held work recorded in `resume.aside` first; "Stop at the end of next loop" sets `stopRequested`.

Each loop: dispatch the AFK frontier on Opus 5.6 high, each ticket in its own
session, at most 4 at once (`STEP_SESSIONS_MAX` — the rest queue in key order
and start as sessions free; `soloQueue`; `/jimplement`, local PRs) —
or, in **orchestrated** mode (`project.auto.orchestration`), one Fable 5.2
`/jorchestrate` session per phase working tickets through Opus 5.6 subagents
in pooled worktrees — wait for every ticket (finished with no PR → look twice
more, 20s apart, then skip the merge) → merge sweep on Sonnet 5.6 high (`JTICKET_MERGE_MODEL`/`_EFFORT`) — only the PRs
it was handed; a conflicted one rebased in a scratch worktree, never the main
checkout; a refused call never re-run; a PR with no commit its base lacks
closed as a no-op (`POST /api/prs/:id/merge` → `noop: true`) — which then checks
the merged tip — a light check after the loop's own merge, the codebase's full
gate after the review's fixes merge — and reports back via
`POST …/auto/merge-report {unmerged: [{pr, reason}], verify: {status:
green|red|skipped, summary, tickets, failed, flakes}}` (`failed`: a red report's
failing suites, by the gate's own names; `flakes`: `[{file, test, kind,
suite?, reruns, error}]` — what failed and passed when its file was rerun
alone, up to three times; they become Gate health sightings with the sweep
as source, once per sweep (`applyMergeReport`), a malformed one dropped and
named in the answer's `flakes.dropped`, a green tip with flakes still green,
and the journal's `merge-reported` event carries `flakes`, the count; every
form of the tip check — full, light, failed suites, a gate sweep, a graph's
merge-down — states the reruns, the list and that the sweep fixes nothing
(`sweepFlakeRule`), and names the codebase's known flakes; jTicket stamps `verify.scope:
full|light|failed` — which sweep runs which: run plans below; a PR it couldn't land pauses the loop;
a red tip's fix tickets, labelled `auto-loop:tip-red`, are fixed before the
run builds on the tip — at most `TIP_FIX_ROUNDS_MAX` = 2 rounds, then the
pause `tip-red`; a sweep whose session is gone is sent out again once by
itself (`jobStep`, journal `job-retried`); one silent past `MERGE_STALL_MS`, or
gone twice, pauses `phase-stalled`: its report landing after all resumes the
run, and Retry step sweeps again even over PRs that all landed — the step never
finishes without a report) →
2-reviewer consensus review on Opus 5.6 high (`reviewers: 2, consensus:
{projectKey, loop}`; `AUTO_REVIEW_RUNNER`) → implement (3 at once) + merge the
agreed findings, full gate on the tip (nothing to merge → one gate sweep runs
it, `loopOwesGate`) → next loop.

**The final review** — a finished build is reviewed whole before its run ends
and pushes. When a run is about to end with nothing left on the build to do
(the jButton, or a run plan past its last step, with no open AFK ticket —
`finalReviewDue`), the engine reviews the integration branch
against its base: where the branch's own work starts, the slice base for a
stacked build (`integrationBaseSha`, off `integrationDiffBase`). It is a run
plan's review step with the architecture pass on (`FINAL_REVIEW`,
`FINAL_REVIEWERS`: one architectural & technical reviewer on Opus 5.6 high,
then 2 reviewers on Opus 5.6 medium; both `consensus: {projectKey, loop}`
reviews titled `PROJ-n · final review …`), on the phases `arch-reviewing` →
`arch-fixing` → `arch-merging` → `reviewing` → `fixing` → `merging-fixes`
with `project.auto.final` = `{base, after: 'plan'|'loop', report, startedAt}`
set throughout. AFK findings are fixed (3 at once) and merged — full gate on
the tip at the last fix merge, a light check at the ones before it — and a HITL finding never holds it. Then the run ends the way it was
going to: the outcome report when no ticket was open (`final.report`), then
the push. Never run for a one-loop run, a run asked to stop or turned off, a
PR review project or a research run; skipped when the base can't be resolved,
the branch has no commit of its own, or nothing landed since the last one.
The result is `project.auto.finalReview` = `{base, tip, head, reviewKey,
archReviewKey, fixTickets, startedAt, endedAt}` (kept across runs; `head` is
the commit its regular reviewers read, `tip` the branch after its fixes
merged) and a
`final: true` record in `project.auto.history`; sessions it dispatches are
ledgered with `stepKind: 'final-review'`. It is the build's recorded verdict:
`GET /api/projects/:id/final-review` → `{finalReview: {running, last,
branchTip, stale}}` (null for a non-build; `last: null` = none yet), `last` =
`{startedAt, endedAt, head, tip, base, reviewKey, archReviewKey, verdict:
clean|fixed|findings-open, findings, openFindings}` — the verdict read off the
fix tickets it filed and their status now, `stale` = the branch tip is no
longer `tip` (reviewed at an older head). The build's Overview tab shows it,
and a graph briefing reads it for every upstream build (`finalReview` on its
facts).

With no open
ticket left, a last Opus 5.6 session writes the ≤500-word `outcome`-labelled
doc and reports back via `POST …/auto/outcome-report {doc, job?}` (`job` = the id its hand-off gave it; a
replaced session's is a 409); then auto turns off.

Orchestrator endpoints: `GET …/auto/queue?orchestrator=n` (409 unless an
orchestrated loop is running; `n` is 1-based; other orchestrators' tickets read
`other`, solo tickets `solo`); `POST …/auto/claim {ticket, orchestrator?}` —
the server enforces the budget (2–4 in flight, never 1): 409 with `data.wait = true`
while it is full (`jt claim` exits 75), other 409/404 mean not claimable; a
solo ticket's claim is refused. The orchestrator spec-checks each ticket against
its acceptance criteria before marking it done.

Watchdog: a session stopped with its ticket open for 10m (`STALL_NUDGE_MS`) is
checked in with — the prompt leaves the choice to it: keep waiting for a check
or subagent that is still running, mark the ticket done, or close it out as
stuck — and again every 10m it stays stopped. A stopped session whose
transcript shows a background task of its own still running is not checked in
with; its 10m start when the task ends. `auto.watch[KEY].checkIns` counts the
check-ins since it last made progress (worked on 2m past one, or moved its
branch) — a count only: no notice, no pause. A session working with nothing
written to its transcript for 20m (`WORK_SILENT_MS`) is sent esc and
"continue", at most once every 20m — not one whose turn is over while its
background agents run. The loop never closes the ticket
of a session that is still there. Only a session gone 1m has its ticket marked
done by the loop, the rest filed as an `auto-loop:carryover` ticket (`Finish
KEY: …`) that inherits the ticket's blocks and its own open blockers; a carryover closed the same way is
filed HITL. An orchestrator is checked in with the same way and replaced only
when it has vanished (its in-flight tickets go back to todo, unclaimed). A
loop-dispatched ticket runs only the checks its own change needs — the full
gate runs on the integration tip later in the run, before it ships. A review's
HITL finding never holds the AFK fixes beside it. An AFK ticket filed into the
project while the run is on (a session's follow-up), held by none of its lists, is a **stray**
(`strayTickets`: on the frontier, filed since `auto.runStartedAt`, not HITL or
paused): it is picked up as fixing work (`pickUpStrays`, named in
`auto.strays`, journal `strays-picked-up`) at the end of each fixing round,
before a loop or final review ends, and before a run plan ends — there as a
strays round between steps (`auto.strayRound`) whose merge (light, unless a stop was asked) returns
the run between steps, cursor unmoved. One whose finished blocker's PR has not
landed waits: the round lands that PR first (`straysToLand`, named in
`auto.takenUp`), and the stray goes out in a later one. Queue runs have none. A run plan's
**set-aside** tickets are not strays: an implement step whose open tickets all
wait behind an open HITL ticket ends with them in `auto.aside` (ticket → what it
waits behind: the HITL tickets, or, once answered, the tickets set aside
before it; dropped once finished and landed; a ticket whose finished blocker's
PR has not landed yet is set aside the same way, behind that blocker), the plan
goes on, and past its last step the run waits on that ticket (pause
`waiting-human`), then runs what the answer frees in rounds of their own
(`auto.takenUp`, the strays round's shape) before the final review. Freed work
that still waits behind another ticket is never left behind: one in progress or
claimed is waited for with no pause, one paused by hand or that the run can't
start is named in the pause (`otherHolds`) — journal
`tickets-set-aside`, `tickets-taken-up`. A plan step's ticket that waits
behind an open AFK ticket of the project outside the step has that ticket
**taken in** (`auto.takenIn`: ticket → the step's tickets it blocks; chains
included; journal `tickets-taken-in`): it runs in the step, its PR is merged
inside the step by a light sweep (`auto.landing`), then the blocked ticket
starts. A blocker that is paused by hand or another project's pauses the run
instead, reason `blocked-outside`, once nothing of the step can move;
`{retry: true}` goes on once it is finished. A HITL ticket of the step gets the
take-in too, never the pause. After every
phase-ending step `panesToClean` closes done tickets' panes and the loop's
merge/report panes — never a working/blocked agent, an open ticket's pane, or
an unlabelled pane. A review's tabs (`review
K`, `triage K`) are the review watcher's to close. The panes of a run plan
builder and of a connect session close by themselves (`app/utils/jobPanes.ts`),
a run on or not: 2 minutes after the session stopped, once `run-plan/built` or
the worktree link came in — never one asking, focused or with a background
task running.

On a **PR review project** the same loop fixes the review's findings on
`jreview/pr-<n>`, the local mirror of the PR head (hand-off kind `review:fix`:
always a local PR, never pushed). Starting it makes the project's open
in-scope finding tickets still labelled HITL AFK (`releaseReviewFindings`);
with no AFK ticket left on the frontier it turns off (`ended.reason:
complete`) rather than waiting on HITL findings, and it writes no outcome
report.

State: `project.auto` — `enabled`, `phase`, `loop`, `orchestration`, `paused
{reason, detail, at}`, `stopRequested`, `once`, `plan`, `cursor`, `planLog`,
`checkpoints`, `lastSliceDoc`, `sliceFrom`, `sliceDispatchedAt`, `slicedAt`.

## jTicket — run plans (Run setup tab)

`project.runPlan`, saved via `PUT /api/projects/:id/run-plan` (logic
`app/utils/runPlan.ts`; graph layout `app/utils/runPlanGraph.ts`,
`RunPlanGraph.vue`). 409 while the plan is running (locked whole — **Unlock &
stop** turns auto off first; the strip's **Stop after this step** finishes the
step) and on a shared project's peer side.

Steps: **implement** (3-step wizard: pick tickets → who runs each → confirm).
Each ticket runs as its own `/jimplement` agent — `--model`/`--effort` from the
step's `dispatch` (Opus 5.6 high by default) or the ticket's `runners[key]` —
unless in an orchestrator group (`step.groups`): then a Fable 5.2
`/jorchestrate` session works that group through subagents on the step's
model/effort or the group's own (`step.groupRunners`), under its own budget.
Solo agents and orchestrators run side by side (`orchestratedKeys` /
`runnerFor`; `effectiveOrchestration()` is what the engine, server and strip
read). HITL tickets are waited on, never dispatched (which ones: the HITL hold
rule, the jButton section of features.md): while a step waits on them the strip and the tab's step show a **waiting on you** banner with
**Launch** buttons — `POST …/auto/hitl {tickets?}` starts each (all the
waited-on ones when left out) in a herdr tab of its own on the run's hand-off
(slice doc first, local PR, the plan's model/effort) → `{launched, failed}`;
409 when the run isn't waiting on a named ticket, and a ticket that is only
paused is unpaused, never launched. **merge** sweeps the
plan's open PRs and then checks the merged tip at the step's level (`step.verify`, with a one-line `verifyWhy`; `mergeVerifyOf` in `app/utils/runPlan.ts`): `full` — the codebase's whole gate, the default — or `light` — lint, typecheck and the merged PRs' own tests, filtered down to the files they touched, no whole suite. A light merge defers the gate, it never drops it — a merge a later full sweep covers again runs light, and the tip a run ships has had one full sweep: the merge a review reads (the next step but gates is a review) and the plan's last merge run light, whatever they say (`mergeVerifyFloor`: `review`, `last`); so do the architectural pass's fix merge (the regular review follows it), a fix round that leaves held same-file tickets for the next (`fixesLeft`), the strays round at a plan's end, and the jButton's own merge in each loop (its review follows). A review's last fix merge, every fix merge of the jButton's plain loop and the sweep of a plan or final review asked to stop run full (`sweepVerify`, `app/utils/autoLoop.ts`); a plain loop whose review leaves nothing to merge runs one gate sweep before the loop ends (`loopOwesGate`), and so does a run about to end on a branch an earlier run, turned off midway, left with PRs only light-checked — even when the tip has moved since, by a sync or by hand (`tipOwesGate`, read off `tipGate.owed`, which only a full sweep that ran clears; `shipBlocker` holds the push on it too); a review step that leaves nothing to merge (no fix tickets, only HITL ones, or fixes closed with no PR) after the plan's last merge, with PRs still owed the gate, runs one full **gate sweep** on the reviewed tip — nothing to merge — before the run ships, and so does a run that ends on a tip still owed it — a step that ends a run asked to stop, a stop that takes effect between steps, a plan past its last step with no final review to carry it (one that starts takes `ungated` along: its last fix merge, or a gate sweep at its end, `loopOwesGate`) — once, without moving the cursor (`owesGateSweep`, `auto.gateSweep`, `auto.endSweep`); a merge of `auto-loop:tip-red` fix tickets in a run plan or a final review — after a merge step or a review's fix merge alike — runs only the suites that failed plus check (level `failed`; the red report names them in `verify.failed`) while a full sweep is still to come, the run's end counting as one (`fullSweepAhead`), else full (a stop asked, or the run's last gate sweep already out); the PRs light and failed-suites sweeps landed are kept in `auto.ungated` and named to the next full sweep, so a failure found late is still pinned on a PR, and the push at a run's end needs the tip's last report to be a green full sweep (`shipBlocker`). The merge step's modal sets the level, `/jrunplan` chooses it per merge, and `PUT …/run-plan` answers `merges: [{stepId, verify, asked, floor}]` — what each will run. A codebase can cap every check at light — its `verifyCeiling` (Codebase settings → Verification; `PATCH /api/repos?path= {verifyCeiling: 'light' | 'full'}`, served on `GET /api/repos`): then every merge is light, the last included (`floor: 'codebase'`), the jButton's plain loop and a review's fix merge too, a red tip's fix merge reruns only what failed, no gate sweep is ever owed (`owesGateSweep`, `loopOwesGate`), a graph's merge-down runs a light check, and a green light check ships the tip (`shipBlocker`); every `/jimplement` hand-off and the loop's ticket riders there say no whole suite runs, whatever the ticket's criteria ask. The worktree kickoff asks the operator for it.
**review** from a checkpoint (plan start, the previous review,
or any earlier step): optionally an architectural & technical pass first
(`step.review.arch`; review `pass: 'architecture'`, one reviewer on the global
`/jarch-review` skill; its `architecture` findings become mandatory fix
tickets, `technical` ones advisory HITL tickets, but for a proven bug) — phases `arch-reviewing` →
`arch-fixing` → `arch-merging` — then the 2–4 reviewer consensus review
(`step.review.model`/`effort`, Opus 5.6 medium by default; the review gets
`context.review` = the arch review so its reviewers read it first), whose
agreed findings are fixed and merged inside the step. **gate** waits for
`{continue: true}`.

Slice reports: before every implement step after the plan's first, when the
tip moved since the last one, the engine enters `slice-reporting` — one
Opus 5.6 medium `/jslice-report` session (`server/utils/sliceReport.ts`)
writes a facts-only ≤300-word `slice`-labelled doc and reports back via
`POST …/auto/slice-report {doc, job?}` (409 when none is awaited, or `job` — the id the hand-off gave — is a replaced session's; a doc with no project is linked to this one, another project's is a 400; the doc gets `slice` and `slice:step-<n>`); every hand-off,
claim prompt and review of that step opens with "read DOC-n first"
(`auto.lastSliceDoc`, recorded on the step as `sliceDoc`); the outcome report
synthesises the slice docs.

Strict ordering: a ticket's open blockers must each sit in an earlier
implement step with a merge between (`runPlanProblems`).

**Build with Fable**: `POST /api/projects/:id/run-plan/build` (`DELETE`
cancels) dispatches one Fable 5.2 high `/jrunplan` session (prompt kind
`runplan:build`) that reads the project, docs, open tickets and code, weighs
each ticket, chooses who runs what on which model/effort, places
merges and reviews sparingly (reviews between slices only — the engine ends
a finished build with its own whole-branch review, which the Run setup tab
draws after the last step), adds no gate (only
the operator adds one), leaves a hands-on HITL ticket out unless it blocks AFK
work (then it goes last, the tickets it blocks after it), keeps every implement step to the
concurrency rule — at most 4 sessions at once, an orchestrator counting as one:
own agents only (4 at once), mixed (1 orchestrator + 3), or 2 orchestrators
alone; budget 2 per orchestrator (a 1 is lifted on save) and 4+ tickets in a
group; groups are folded to 2 on save, a solo ticket beside two orchestrators
or a group under 4 tickets is a `problems` entry — orders
each step's ticket list as its dispatch queue (the engine starts the next
own-agent ticket as a session frees), records a prediction per open ticket
(`step.predictions[key]` = `{weight: light|medium|heavy, minutes, risk:
low|medium|high, why}` — what the run is later scored against), PUTs the plan
until `problems` is `[]`, and reports back via `POST …/run-plan/built` (400,
naming the tickets, while an open implement-step ticket has no prediction).
Before shaping steps it asks whether the project is one capability (never a
line count): when it holds a second one with a named reason to be its own
build — `depends`, `improvement`, `verify`, `risk` — it **proposes a split**
with the `AskUserQuestion` tool (it flags the pane in herdr) and waits. Only on a
yes: `POST /api/projects/:id/run-plan/split {builds: [{title, note, reason,
why?, tickets: ["TICK-n"]}]}` — the later builds in order, each with the
reason it is cut from the one before it (none is a 400 problem), every ticket
left out stays —
makes the project's graph when it is in none, adds a build node per entry
chained after the project, gives each its project (the source's prompt
overrides copied) and moves the tickets in with their blockers. Answers
`{graph: {id, key, created}, source: {key, nodeId, open}, builds: [{nodeId,
project, moved}]}`; 409 for a project that isn't a build, is shared or is in
auto mode; 400 with `data.problems` when a ticket is in progress, finished or
has a local PR open, a ticket is named twice, an open blocker would sit in a
later build, or nothing would stay. It starts, enters, cuts and stacks
nothing; the builder then plans only what stayed.
`project.runPlanBuild` marks it in progress; the tab is read-only meanwhile.

## PR review projects and the Reviews board

Mode `prreview` — one GitHub PR, reviewed; the PR itself is never changed, but its findings can be fixed locally (`app/utils/prReview.ts`).
They leave the type pages for the **Reviews** board
(`/reviews`, `app/pages/reviews/index.vue`; they join no new graph — one an
older graph already holds still shows there as a Review node), whose **Open PRs** section reads
`GET /api/repos/prs?repo=` → `{error, viewer, prs, total, nextCursor, fetchedAt,
refreshing}` — one GitHub search, 25 a page (`&limit=`, 50 at most), most
recently updated first: drafts are left out unless `&drafts=1`, `&mine=1` keeps
my PRs, `&reviewing=me|team` those asking me (or me and my teams) for review,
`&cursor=<nextCursor>` is the next page (a `gh` failure is `error`, not a 500) and whose **Make review project** opens the PR's project or
makes one — without `review`, so nothing is dispatched until the human
presses Start review on its Review tab. `POST /api/projects/pr-review {repo, pr, review?, reviewers?}`
get-or-creates it (PR head fetched to the never-pushed `jreview/pr-<n>`) and,
with `review: true`, starts the review → `{project, created, review?: {key,
url}, reviewError?}`. A review project can also be made with no PR yet — the
create modal's **Review** type, `POST /api/projects {mode: "prreview", repo,
title?}` (400 without a git repo): `prReview` is null and its page is only a
picker of the repo's open PRs until `POST /api/projects/:id/pr-review {pr}`
fetches that PR's head onto `jreview/pr-<n>` and attaches it → the project
(nothing is started; a blank title and description become the PR's; 409 once
the project has its PR, or when another project already reviews that one).
`POST /api/projects/:id/reviews {reviewers?}` is Start /
Rerun review (`startPrReview` in `server/utils/prReview.ts`): the head is
re-fetched and one agreement review of the PR's diff starts — 2–4 reviewers
(default 3) on Opus 5.6 high, `verify: true`; 409 while the last one is still
`reviewing`/`triaging` (retry a stuck reviewer with `…/reviews/:key/action`).
State `project.prReview` = `{pr, runs}` — one run per review started (`n`,
`status: running|done|stopped`, `headSha`, `reviewKey`, `verdict?`), settled
when the findings come back or the review is forgotten. `pr.headSha` is the
PR's own head as last fetched. The review neither runs nor reads the board's
tickets.

**Fixing locally.** A PR review project's tickets are ordinary frontier
tickets: the card's herdr button, Run selected, One session, **Loop
selected / Loop frontier** and the project's **jButton** (see auto mode)
dispatch them on prompt kind `review:fix` — `/jimplement` in a worktree off
`jreview/pr-<n>`, a LOCAL PR onto it, no push, no GitHub. The Pull requests
tab lists those local PRs (no roll-up PR: `POST …/integration-pr` is 409 on a
review project). Start / Rerun review is 409 while auto mode is on. Once the
branch's tip is no longer `pr.headSha` (fix PRs merged — `carriesLocalFixes`)
a re-fetch never overwrites it: the PR head goes to
`refs/remotes/origin/pull/<n>/head` and is merged in (up to date when the PR
hasn't moved, a fast-forward when the PR took the fixes; 409 with nothing
moved on a conflict or a dirty checkout). A review of such a branch records
`prHeadSha`, which Post to PR anchors to.

The review is an **agreement review**: when its consensus session hands
the verified findings back (`POST /api/reviews/:key/findings`), jTicket files
each as a ticket on the project (`server/utils/reviewTickets.ts`) — a
`bug` labelled `jreview`, `review:finding`, `severity:*`, `category:*`,
`scope:*`, `verdict:*`, with `ticket.finding` holding the structured copy;
AFK when the PR introduced it, HITL when it was there before (`scope: out` —
the loop leaves those; `findingLabels`). A rerun updates the
project's matching open finding ticket instead of filing a duplicate; a
re-POST of the same review withdraws tickets for findings it dropped. **Post
to PR** is `POST /api/projects/:id/reviews/:key/pr-comments {ticketKeys,
body}` (human-only; the old `{findingIds}` body is refused): one GitHub review
via `gh api`, event `COMMENT` always; "posted" is stamped on each ticket
(`finding.postedAt`, label `pr:posted`).

## A plan's review of its own spec and ticket plan

A plan reviews its own spec and ticket plan before Approve, never changing
either (`app/utils/planReview.ts`, `server/utils/planReview.ts`). State
`project.planReview` on the plan = `{planProjectId (the plan itself), runs}` —
one run per review started (`n`, `status`, `reviewKey`, `verdict?`, `drafts`,
`builds` — the ticket plan's size then, `startedAt`, `endedAt`).
- `POST /api/projects/:id/reviews {reviewers?}` on a plan — the Ticket plan
  tab's (and the Review tab's) Start / Rerun review (`startPlanReview`): 2–4
  reviewers (default 3) on Opus 5.6 high, `agreement: {loop}`, `verify: true`,
  `subject: {kind: 'plan', projectKey}`, `project` = the plan — no branch, PR,
  base, worktree or head sha. 409 while the last review is still out, while a
  session is drafting the ticket plan, on the peer side of a share, for a plan
  with no repo, or one with no ticket plan and no docs.
Each reviewer runs `/jplan-review` in the main checkout (never the codebase's
own review skill): it reads the plan through jTicket — resolutions, docs (the
spec is the `spec`-labelled one), the ticket plan — and the code read-only,
and publishes its report through `/jreview-report` (plan variant: `BASE: plan
PROJ-n`). The watcher and `/jreview-consensus` (its plan-review section) are
the PR review's; jTicket files each agreed finding on the plan as a HITL
`decision` ticket (`review:finding`, acceptance: the decision made and the spec
and ticket plan revised; a rerun updates the open one). Approve reads the runs
(`planReviewApproveState`): it warns when none came back, one is still out, or
the spec or a draft changed after the last one started.

Plan review projects (mode `planreview`) are retired: `POST /api/projects
{mode: "planreview"}` is a 400, `PATCH` refuses a `mode` change into or out of
it, and a review started on one is a 409. One stored before still loads on the
Reviews board, its tickets record-only; an older graph's plan review node still
briefs the build after it with that review's verdict and open findings.

## Research projects

Mode `research` (`app/utils/research.ts`, `server/utils/research.ts`; page
`/research`). `POST /api/projects {mode:
"research", repo, title, description?, research: {outcome}}` — the repo is
required (400 without it), `description` is the brief, `research.outcome` the
free-form **outcome instruction**; `PATCH /api/projects/:id {research:
{outcome}}` changes it, and nothing PATCHes into or out of the mode. Made from
a conversation by the user-invoked `/to-jresearch` (one `research` ticket per
independent question, created on the operator's approval, nothing started).
No Run setup, Diff, Pull requests or Review tab; auto mode (`autoModeBlocker`)
and a `/jimplement` hand-off (`researchHandoffError`) are 409.

**Tickets.** The hand-off is prompt kind `research` — `/jresearch TICK-n`,
read-only in the main checkout, no branch, worktree or PR. It publishes one
findings document as a doc on the project tagged `research` (sources in its
`sources` fields) and records it: `PATCH /api/tickets/:id {findingsDoc:
"DOC-n"}` (400 unless the doc is on the ticket's project and tagged
`research`; the ticket carries `{docId, docKey, documentKey, url, at}`).
**Done-gate**: finishing a research project's ticket — PATCH to
`done`/`merged`, POST or import straight into a finished status, a local-PR
merge — is 409 unless that document passes `checkSources` (`findingsGate` in
`app/utils/researchTickets.ts`, `assertResearchCanFinish`; `data.failed` is
`no-findings-doc`, `document-missing` or `sources`). The skill's script runs
the same check first: `node ~/.claude/skills/jresearch/scripts/check-findings.ts
TICK-n` (exit 0 pass, 1 names what is missing, 2 can't check). A
**follow-up**: `POST /api/tickets {title, followUpOf: "TICK-n"}` — a
`research` ticket on the parent's project, labelled `research:follow-up`,
`followUpOf: {ticketId, ticketKey}` (400 across projects); never a "confirm
this" ticket. Sessions are ledgered with role `research`.

**Run research**: `POST /api/projects/:id/research-run` with no body takes
every ticket open now (`researchRunPick`) and works them on `/jresearch`, 4 at
once on Opus 5.6 high (`JTICKET_RESEARCH_MODEL`/`_EFFORT`), the rest queued in
key order — auto mode with `queue: 'research'` (`startResearch` in
`server/utils/researchRun.ts`, over the shared `startQueue` in
`server/utils/queueRun.ts`; `startQueueRun` and `researchStep` in
`app/utils/autoLoop.ts`, its behaviour the `research` row of `QUEUE_POLICY`), on
the loop's queue and watchdog. The set is frozen: a ticket filed mid-run waits
for the next press, and a hand dispatch holding an AFK ticket is 409 meanwhile
(`handDispatchRefusal`; HITL tickets stay the human's). A
gone session's ticket whose findings fail the gate is left open, commented and
listed in `auto.gated` (`forceCloseOrHold`). Nothing follows the run — no
merge, review, outcome or push. Bodies: `{stop: true|false}` (no further
ticket starts; in-flight sessions finish), `{retry: true}` (clear a failed
dispatch's pause), `{dismiss: true}` (clear an ended run's follow-ups flag);
anything else is 400 (`queueRunBodyProblem`, `app/utils/queueRun.ts`). 409: another project type, a
run already on, no open ticket, Stop with no run. `GET …/research-run` →
`{run: {tickets, finished, inFlight, queued, held, waiting, standingStill,
needsYou, stopping, paused}, last, blocked, wouldRun}` (`researchRunView`,
`app/utils/researchRun.ts`). Journaled as run kind `research`.

**Grill Figure-outs** (a plan project's Figure-out queue):
`POST /api/projects/:id/figure-out-run` with no body takes the plan's open
Figure-out tickets (`isPlanFigureOut`, not paused, ours — `figureOutRunPick`)
and grills them ONE at a time in key order, each in its own herdr session on
the plan's `/jplan TICK-n` hand-off plus `figureOutTicketInstruction` — auto
mode with `queue: 'figure-out'` (`startFigureOut` in `server/utils/figureOutRun.ts`;
`startQueueRun` and `figureOutStep` in `app/utils/autoLoop.ts`, its behaviour
the `figure-out` row of `QUEUE_POLICY`). The next
starts once nothing of the set is in flight (a run session, or one launched by
hand) and it is on the frontier. A stopped session is a grilling asking the
human — never nudged; a gone one's open ticket is held (`holdFigureOut` →
`auto.gated`, its Launch button via `humanWait`) and the queue moves on. The
set is frozen; the plan's AFK supporting tickets stay hand-dispatchable.
Nothing follows it — no merge, review or push. Bodies: `{stop: true|false}`,
`{retry: true}`; anything else is 400 (`queueRunBodyProblem`). 409: another
project type, a run already on, no repo, the other side of a share, no open
Figure-out. `GET …/figure-out-run` → `{run: {tickets, finished, current: {key,
agent, since, asking, askingSince}, byHand, queued, held, standingStill,
needsYou, stopping, paused}, blocked, wouldRun}` (`figureOutRunView`,
`app/utils/figureOutRun.ts`). Running shows it as a **Figure-out queue** card,
flagged as waiting on you while the grilling asks. Journaled as run kind
`figure-out`.

**Produce outcome**: `GET /api/projects/:id/outcome` is the confirmation, read
only — `{instruction, findings: [{docKey, title, documentKey, url, tickets}],
missing: [{key, title, why: open|never-run|no-findings}], sources: [{ticketId,
ticketKey, title, status, buildKey, copy: {ticketKey, …}, doc: {docKey, url} |
null}], model, effort, blocker, running, records}` (`outcomeConfirmation`,
`app/utils/researchOutcome.ts`). `POST …/outcome {confirm: true}` (400
without it) dispatches one session — prompt kind `research:outcome`, Opus 5.6
high (`JTICKET_RESEARCH_OUTCOME_MODEL`/`_EFFORT`), role `research-outcome` —
409 (`outcomeBlocker`) for another type, no repo, a share's other side, a run
on, a session already out, no instruction, no findings document. The session
id is minted before the dispatch and the end of the prompt hands it over;
the session reports `POST …/outcome/report {session?, summary?, documents?:
[DOC-n], projects?: [PROJ-n]}`: appended to `project.researchOutcomes.records`
(never replacing). Only a report whose `session` is the `running` mark's
(`isOutcomeSessionReport`) takes the mark off, is stamped from it and links a
plan or build it made since it started into the research's graph right after
it (`linked`); any other — a cancelled session finishing anyway, none out, no
`session` — is kept as it came but leaves the mark alone and links nothing.
400 for an unknown ref, 409 when a project the live session made has auto
mode on, its integration branch cut, or a ticket in progress or picked up.
`DELETE …/outcome` cancels (mark off, pane
closed, reports kept). Server `server/utils/researchOutcome.ts`.

**Amending the sources** (TICK-1269): `sources` are the build tickets still
open, on a build not marked done, that one of the project's research
questions was copied up from (Copy up), each with its copy and the copy's
findings document (`researchCopySources`, `app/utils/planningWork.ts`). The
outcome prompt lists them after every layer (`outcomeSourcesNote`), and the
session amends each with `POST …/outcome/amend {ticket, comment,
description?, acceptanceCriteria?}`: jTicket posts the comment, authored
`PROJ-n outcome`, with a link to the findings document and the copy, and
replaces description / criteria only when sent (`amendCopySource`). Status,
labels, blockers and assignee are never touched; nothing is recorded on the
project and no session needs to be out. 400 for a ticket none of the
project's questions was copied from or a bad body, 409 off a research
project, on a share's other side, for a finished source or one on a build
marked done (`researchAmendProblem`) → `{ticket, doc, copy, described, at}`.

**Where it shows**: the research page's rows, a card on `/running` while a run
or outcome session is out (and after a run that ended with follow-ups filed,
until dismissed), the project's Overview (brief, instruction, outcomes) and
**Docs** tab (the findings), and in a graph a `research` node whose briefing
carries `project.research` (see Graphs).

## Deploys

A codebase's two standing projects and the record of each audited deploy
(`app/utils/deploys.ts`, `server/utils/deploys.ts`; page `/deploys`).

| Call | What it does |
| --- | --- |
| `POST /api/projects/standing {repo}` | Get-or-create the codebase's **Pre-deploy** and **Post-deploy** projects → `{predeploy, postdeploy, created}` (201 when it made one). Builds (`mode: standard`) marked `standing`; never done, never retyped |
| `GET /api/deploys?repo=` | The page's snapshot: `projects` (each counted: `open`, `reproduce`, `hitl`, `due`, `waiting`), `deploys` newest first, `pending`, `live`, `gate: {open, blocker}`, `fold` |
| `POST /api/deploys {repo, head, base?, …}` | **The audit's door** — open the record before sweeping. `base` defaults to the last deploy that went out. 409 with `data.failed`: `unanswered` (the last one has no answer) or `due` (`data.tickets` still open from a deploy that went out). 400 for no head, no base on a first deploy, an empty window |
| `GET /api/deploys/:key` | One record with `counts`, `filed` (the audit's pre-deploy tickets) and `dueTickets` |
| `PATCH /api/deploys/:key {verdict?, summary?, reportDoc?, gateUrl?, tickets?, addTickets?, head?, base?}` | What the audit writes back. The window moves only while unanswered |
| `POST /api/deploys/:key/mark {deployed, head?, note?, inspect?, notes?}` | **The answer.** `true`: Post-deploy's open tickets become `due`, and the inspection and release-notes sessions start (unless `inspect: false` / `notes: false`) → `{deploy, due, openPredeploy, inspection: {started, why}, releaseNotes: {started, why}}`. `false`: nothing due. Only the newest record is answered again (409) |
| `GET /api/deploys/:key/changes` | The release notes' raw material: `commits`, `prs` (each with its `project` and `tickets`), `direct`, `commitCount`, `stat`, `problem`, `ghError` |
| `POST` / `DELETE /api/deploys/:key/inspection` | Re-run or cancel the inspection (`deploy:inspect`, skill `jdeploy-inspect`) |
| `POST /api/deploys/:key/inspection/report {status?, live?, summary?, checks}` | The inspection's report; `checks: [{ticket, result: held\|failed\|skipped, note}]` |
| `POST` / `DELETE /api/deploys/:key/release-notes` | Re-run or cancel the release notes (`deploy:notes`, skill `jrelease-notes`) |
| `POST /api/deploys/:key/release-notes/report {doc, summary?}` | The notes are written: `doc` is the DOC-n, tagged `release-notes` |
| `DELETE /api/deploys/:key` | Drop a record; tickets and docs stay |
| `GET` / `POST /api/deploys/fold-in` (`?repo=` / `{repo, projects?}`) | Dry run / fold open audit boards (mode `predeploy`) into Pre-deploy and `… follow ups` builds into Post-deploy; each emptied project is marked done |

A **due** ticket is one that was open in Post-deploy when a deploy was marked
as gone out. It holds the next audit until it is closed or moved out of
Post-deploy; a ticket filed after the mark waits for the next deploy. A ticket
labelled `reproduce` hands off with `/jreproduce` and is never taken by a run.
`POST /api/projects {mode: "predeploy"}` is a 400.

## Monitors

A **monitor** is a per-codebase record (`store.monitors`, key `MON-n`): a
recipe for one repeatable check of a service the codebase depends on, or of
its own code. Every check reads; a recipe names how it authenticates
(`access`) and never holds a secret. Rules `app/utils/monitors.ts`, store
half `server/utils/monitors.ts`, sessions `server/utils/monitorSessions.ts`.

- `GET /api/monitors?repo=` → `{repo, monitors}` — each with `state`
  (`draft` no recipe · `ready` · `stale` a source file changed; `changed`
  names them), `settingUp`, `runs` (newest 20), `runCount`, `lastRun` (the
  newest run that reported) and `running`.
- `POST /api/monitors {repo, purpose, name?}` makes a draft; with `recipe`
  it makes a whole monitor (what the discover session does). 201.
- `GET /api/monitors/:key` — the monitor plus `previous: {run, reportedAt,
  findings: [{fingerprint, title, severity, priority}]}`, the last reported
  run a new one is compared with.
- `PUT /api/monitors/:key {name?, tool?, purpose?, recipe?, access?,
  sources?, verified?, author?}` — only the fields sent change. A written
  recipe re-hashes `sources`, clears the setup mark and is unverified unless
  `verified: true`.
- `DELETE /api/monitors/:key` — the monitor and every run of it (409 while a
  run is out).
- `POST /api/monitors/:key/setup` dispatches the setup session (Fable 5.2
  high, skill `jmonitor-setup`, prompt kind `monitor:setup`; 409 while one
  is out), `DELETE` cancels it. `POST /api/monitors/discover {repo}` starts
  the same skill in its discover entry (`monitor:discover`).
- `POST /api/monitors/:key/runs` — 201: a new project of mode `monitor`
  (`project.monitorRun = {monitorId, monitorKey, monitorName, status,
  startedAt, reportedAt, summary, headOid, comparedTo, gone}`) and one Opus
  5.5 high session on skill `jmonitor-run` (`monitor:run`) in the codebase's
  herdr workspace. 409 for a draft, or while a run of that monitor is live;
  a run whose session is gone is closed as `error` first.
- `POST /api/projects/:id/monitor-run/report {status?, summary?, headOid?,
  findings: [{fingerprint?, severity?, priority?, priorityWhy?, title,
  detail?, evidence?, suggestion?, url?, where?}]}` — the run's whole
  current picture (`[]` when clean; 400 without a `findings` list). `status`
  is `ok | warn | alert | error` (left out, it is read off the severities;
  `error` = the check could not run). Each finding becomes a `bug` ticket on
  the project (`ticket.monitorFinding = {monitor, fingerprint, severity,
  priority, state, firstSeenAt, firstSeenRun}`; labels `monitor:finding`,
  `monitor:new|recurring`, `priority:<p>`, `severity:<s>`): `recurring` when
  the previous reported run had the same fingerprint, else `new`; what it
  had and this report lacks is `gone`. Answers `{status, findings: [{ticket,
  fingerprint, state, severity, priority}], gone, comparedTo, dropped}`. A
  second report replaces the first.
- **Priority** is the run's triage — `critical | high | medium | low`: how
  soon to act on a finding in this codebase, where `severity` (which also
  has `info`) is how bad the tool or the recipe's rule says it is. The run
  sets it by the recipe's **Triage** section, else from the severity moved
  at most one level, and keeps a recurring finding's (`previous`). Left out
  of a report it is read off the severity (`info` → `low`); `priorityWhy` is
  one line for when the two differ. Findings are ordered most urgent first.
- `GET /api/projects/:id/monitor-run/promote` — what **Move to build**
  would work with: `{offered, why, monitor, findings: [{key, title,
  priority, severity, state, movable, work, note}], counts: {critical, high,
  medium, low: {findings, movable}}, titles: {critical, high, medium,
  low}}`. `titles` is what the new build project is called per level when
  the request names none; `work` is the ticket an earlier move made for the
  same fingerprint (in any run of the monitor). Not offered for a run that
  is out or never reported.
- `POST /api/projects/:id/monitor-run/promote {level?, ticketKeys?, title?,
  agency?}` — `level` is `critical | high | medium | low | all`: every
  finding at that priority and up (`ticketKeys` alone names findings; beside
  a level it narrows it). Every move makes a **new build project** in the
  run's codebase (`title`, else `<monitor> fixes — <level> · <date>`) —
  there is no way to file into a project that already exists — and each
  finding becomes a `bug` ticket on it (AFK, or `agency: "hitl"`; labels
  `monitor:promoted`, `priority:<p>`, `severity:<s>`; a link back in its
  description). The finding is copied,
  not moved — it stays on the run, which the next run compares against —
  and records the ticket it became (`ticket.promoted = {ticketId, ticketKey,
  projectId, at}`). A fingerprint whose work ticket is still open files
  nothing (`already`); it is moved again only when that ticket was closed
  before this run reported. With nothing to move no project is made
  (`project: null`). Starts nothing. 400 with no level or keys; 409 for a
  project that isn't a reported monitor run. Answers `{project: {id, key,
  title, url} | null, level, sent: [{key, ticketKey, priority}], already,
  refused}`.
- `DELETE /api/projects/:id/monitor-run` cancels a running run (its tab is
  closed, the project stays, status `cancelled`). `DELETE /api/projects/:id`
  on a monitor project removes the run and its finding tickets.

Monitor projects are record-only (`isRecordOnly`): no dispatch path, auto
mode, Mark done or retro takes one; `POST /api/projects` and `PATCH` refuse
the mode. They live on `/monitors`, off the type pages. Models:
`JTICKET_MONITOR_SETUP_MODEL`/`_EFFORT`, `JTICKET_MONITOR_MODEL`/`_EFFORT`.
Sessions are ledgered with roles `monitor-setup` and `monitor-run`.

## Notifications

macOS notifications, sent by the server — a tab need not be open. Rules
`app/utils/notifications.ts` (pure), delivery `server/utils/notify.ts`, the
notifier app `server/utils/notifierApp.ts` + `apps/jticket/notifier/`.

- `GET /api/notifications` → `{settings: {enabled, sound, kinds: {started,
  finished, waiting, claude, run}, logo}, off, app: {ready, building,
  error}}`. `off` is `''` on the live jTicket and otherwise says why this
  one sends none (a sandbox, a test run, another data directory,
  `JTICKET_NOTIFY=off`).
- `PUT /api/notifications {enabled?, sound?, kinds?}` — whatever is left out
  stays. Kept in `.data/jticket/notifications.json`.
- `POST /api/notifications/test` → `{ok, via: app|osascript|none, why}` —
  one notification now, whatever the settings say. It waits up to a minute
  on macOS's own "allow notifications?" prompt.

What is told: a ticket **started** (`pickedUpAt` stamped or moved to in
progress) or **finished** (marked done); a run **waiting** — on a HITL ticket
of the phase in progress, at a gate, or paused; a run that **ended** itself,
with how its push went; and **claude** stopped to ask — a herdr agent
`blocked` for three 5-second polls. The first four come from diffing each
save of the store against the last, batched for 2.5s so a project's tickets
of one kind share a notification. A click shows the ticket or project
(`https://jticket.local/...`) in the jTicket tab already open in the default
browser — Arc, Safari or a Chromium one; a new tab otherwise — or POSTs
`/api/herdr/focus {agent}` for a waiting claude.

## Fleet

A codebase's local dev environments, seen and driven through two commands the
codebase itself answers — its **fleet record** (`repo.fleet`, machine-local,
never synced). jTicket runs them with `execFile` in the repo root: no shell,
no LLM. Rules `app/utils/fleet.ts`, server `server/utils/fleet.ts`, log
following `server/utils/fleetLogs.ts`, job logs `.data/jfleet/<repo>/`.
Test locks: rules `app/utils/fleetLocks.ts`, server `server/utils/fleetLocks.ts`,
sampler `server/plugins/fleetLocks.ts`.

- `GET /api/fleet/contract` — the contract as markdown: what `state` prints
  (`{environments: [{id, name, kind, exists, dir, branch, dirty, status,
  summary, url, facts, services, logs, actions, children}]}` — ids unique
  across the fleet, children one level, `exists: false` a free place,
  `status` up|partial|down|free|unknown), what `run` receives, and the
  optional `locks` command (its **Locks** section).
- `GET /api/fleet/record?repo=` → `{repo, record, state: missing|ready|stale,
  changed}`. `PUT /api/fleet/record?repo= {state: argv, run?: argv template
  with {env} {action} {params}, locks?: argv, notes?, sources?, verified?,
  author?}` replaces it: `state` (and `locks`, when given) is run once and a
  record that doesn't hold the contract is refused (400) with the first
  problem; `sources` are hashed, so
  a changed one reads as stale. `DELETE` drops it.
- `POST /api/fleet/setup?repo= {prompt}` dispatches the setup session into
  herdr (prompt kind `fleet:setup`, codebase-level, resolved by the client):
  it reads the contract and the worktree guide, wraps the repo's own
  commands, asks before adding a tracked file, proves `state`, and PUTs.
- `GET /api/fleet?repo=` → `{repo, source: contract|introspected, record,
  state, changed, error, environments, jobs, locks, locksError, readAt}`
  (`?fresh=1` skips a
  1.5 s cache). Each environment and child also carries `project` (`{key,
  title, done}` — its integration branch, or the worktree link naming its
  directory), `ticket` (`{key, title, status, finished, projectKey}` — its
  work branch, or the key in the branch name) and `flags` (warnings only:
  a finished ticket's leftover, a done project's branch still held). With no
  record, or one whose `state` fails (`error`), the fleet is introspected:
  `git worktree list` (a worktree inside another is its child) plus docker's
  compose labels — read-only, no actions.
- `GET /api/fleet/watch?repo=` — SSE of that same snapshot, pushed when it
  changes; one reader per codebase, polling every 3 s only while subscribed.
- `POST /api/fleet/run?repo= {env, action, params?}` → 202 `{job: {id, env,
  root, action, label, command, startedAt, running, exitCode}}`. 415 unless
  the body is `application/json`; 404 for an environment or action not in
  the state as read now; 400 for a parameter the action didn't declare, a
  missing required one, a value starting with `-`, or a `branch` git refuses;
  409 while the root environment has a job running, or for a fleet with no
  `run`; 403 in a sandbox outside its writable repos. The command is the
  record's `run` template, detached, output to the root's job log, ending in
  an `[exit N]` line the job's result is read back from.
  `DELETE /api/fleet/run?repo=&env=` stops it → `{stopped}`.
- `GET /api/fleet/logs?repo=&env=&source=&tail=` — SSE: `{lines, reset}`
  messages, the last `tail` lines (500; 1–5000) then new ones; each carries
  an event id (a byte offset for a file, docker's timestamp for compose) and
  a reconnect with `Last-Event-ID` resumes there. `source` is one of the
  environment's `logs` — `file`, `compose` (all services on one timeline, or
  one `service`), `command` — or `job`. `&follow=0` → the tail once, as
  `text/plain` (400 for a `command` source).
- `GET /api/fleet/branches?repo=` → `{branches}`, most recent first.
- **Test locks.** `locks` in the snapshot is what the record's `locks`
  command printed — `[{id, name, about, order: fifo|any, holder: {pid,
  command, dir, queuedAt, acquiredAt, step, stepStartedAt, place} | null,
  waiting: [{pid, command, dir, queuedAt, place}]}]`, waiters in the order
  they asked; `place` = `{env, envName, rootName, project, ticket}`, the
  deepest environment the run's `dir` sits inside (`rootName` the checkout a
  sandbox sits in; project and ticket only from that environment's own
  branch). The command is read
  at most every 2.5 s whoever asks. A sampler reads it every 5 s whether or
  not anyone watches (on with the engines; `JTICKET_FLEET_LOCKS=on|off`)
  and keeps each run that ended — one per run per lock: `{lock, pid,
  command, dir, env, project, ticket, queuedAt, acquiredAt, endedAt, waitMs,
  heldMs, steps: [{name, startedAt, endedAt}], ended: released|left-queue}` —
  in `.data/jfleet/<repo>/lock-runs-YYYY-MM.jsonl`; a run gone after the
  sampler was away over 30 s ends when it was last seen.
  `GET /api/fleet/locks?repo=&days=` (1–90, default 7) → `{from, to, open,
  recent (newest first, ≤200), stats: [{lock, lockName, runs, leftQueue,
  wait, busy (0–1 share of the window held), commands: [{command, runs,
  held, wait, spread, steps}]}], recording}` — durations as `{count,
  median, p90, min, max}`, `spread` = p90 ÷ median (null under 3 runs),
  commands longest-held first.

`GET /api/repos` rows carry `fleet` and `fleetStanding: {state, changed}`.

The lock reading — holder, queue, live, and the history above — is shown on
**Gate health**'s machine lock section (`/gate-health#locks`,
`FleetLocks.vue`); the Fleet page sums it up in one line that links there,
and its old `/fleet?locks=1` link redirects there.

## Gate health

What is wrong with a codebase's gates — `test`, `e2e`, `lint`, `typecheck`,
`guards`, `build` — and how each is running. The page is `/gate-health`
(sidebar under Ops, badged with the unsolved count; nothing else is pushed —
no notification, no automatic ticket). Rules `app/utils/gateIssues.ts`
(register, fingerprint, status, load reading, hand-off text),
`app/utils/gateFigures.ts` (figures, waste, late catches, lock join, derived
issues), `app/utils/gateCauses.ts` (causes read off a failed run's output);
server `server/utils/gateIssues.ts`, `gateFigures.ts`, `gateLoad.ts`. State:
`store.gateIssues` (key `GI-n`), `store.gatePasses` — machine-local, never
synced.

**The register** follows the retro backlog's pattern: an entry per
fingerprint, a sighting per occurrence, a status read and never stored.
Kinds: `flake`, `timeout`, `infra` (reported), `failing` (a monitor only),
`never-green`, `recurring-cause`, `caught-late` (derived). Fingerprint: a test
by its file and name (`test:<file>::<name>`, any checkout's prefix and
`:line:col` taken off, so a flake and a timeout of one test share an entry);
an infra failure by gate, suite and its error's first line with numbers,
paths and quoted values taken out (two errors differing only by a port share
one). A sighting keeps `at`, `kind`, `source` (`session`, `sweep`,
`monitor`, `shell`), ticket, project, monitor run, reruns, command, scope, a
≤2000-char error excerpt and the machine's **load** — `{scope, lock:
held|queued|free, agents}`, read by the server (`machineLoad`, each part
bounded to 1.5 s, an unknown part left empty, never refusing). Statuses:
`open`, `filed` (its ticket open), `fixed` (its ticket finished, a session
reported it fixed, or — derived — its figure back under the line),
`dismissed`; `open` and `filed` are **unsolved**, the sidebar's number. A
sighting after a fix reopens it (`cameBack`), history and old ticket kept;
a dismissed one gains sightings and stays dismissed. **Load reading**
(`loadReading`): `under-load`, `fails-alone` or `unclear`, thresholds in
`LOAD_THRESHOLDS`. The list sorts unsolved first, then sightings in the last
14 days, then total reruns.

- `GET /api/gate-health?repo=|project=` → `{repo, issues, counts: {open,
  filed, fixed, dismissed, unsolved}, lastPass, thresholds: {load,
  derived}}` — unsolved only unless `&all=1`, or `&status=`; `&counts=1`
  answers `{repo, counts}`; unless `&figures=0` the figures ride along
  (`&days=7|14|30`, default 14).
- `GET /api/gate-health/figures?repo=&days=` → `{gates: [{gate, runs,
  passed, failed, unknown, redRate, medianMs, p90Ms, whole, filtered,
  totalMinutes, tickets, minutesPerTicket, wasted: {count, minutes,
  byReason, runs}, lateCatches: {red, sweeps, items}, causes: [{kind, id,
  failures, sessions, files, example, lastSeen}]}], runs (the last 50,
  newest first: an agent's run with the lock it held, or a lock run no
  session accounts for, `source: lock`), sessions: {read, missing}, sweeps,
  thresholds}`. Runs are the verification runs of the codebase's ledgered
  sessions (transcript first, the digest once it is gone; the codebase's
  verification rules decide the gate); a whole or filtered run is the
  classifier's word. One command that runs several gates is a run per gate:
  `shared: true`, `wallMs` an even share of the command's time (left out of
  `medianMs` and `p90Ms`). Any run is `outcome: unknown` unless the line shows
  that gate's own exit (`…; echo "check $?"`, or the line's when it is the
  gate's) or summary: `./tnt check | tail` exits with the tail's. **Wasted**: the same command again after a pass with
  no edit between, or a whole test/e2e suite in an auto run's ticket
  session the codebase doesn't require (`requiredInAuto`) — never a rerun
  after a failure. **Late catches**: merge sweeps
  red on the gate over sweeps that checked the tip, from the journal's
  `merge-reported` events. **Lock join** (`matchLockRuns`): the same
  directory tree, overlapping time (30 s slack), nearest start wins; one
  process's nested locks read as one run (`collapseLockRuns`).
- `POST /api/gate-health/issues {ticket|project|repo, kind?, gate?, file,
  test?, suite?, error?, reruns?, command?, scope?, source?, monitorRun?,
  at?, session?}` → `{issue, sighting, existed, duplicate, message}`; 400
  (storing nothing) for no known codebase, an unknown kind or gate, a flake
  with no file, `failing` or `at` from anyone but a monitor. A monitor's
  transcript sighting is dated `at` and keyed by `session` — the same
  session and test again adds nothing. `jt flake`.
- `POST /api/gate-health/issues/fixed {issue?: GI-n | ticket|project|repo
  + file, test?; pr?, note?}` → `{fixed, already?, issue, message}` — one
  matching nothing answers `fixed: false` and stores nothing; 409 for a
  derived issue. `jt flake fixed`.
- `PATCH /api/gate-health/issues/:id {dismissed}` — 409 while filed or
  once fixed.
- `POST /api/gate-health/issues/:id/ticket {project, agency?}` → `{issue,
  ticket}` — a `bug` labelled `gate:issue` with the test, file, gate and
  latest errors; 409 for a record-only, research or done project, while
  filed, or once fixed.
- `POST /api/gate-health/passes {project, runs: [{outcome:
  passed|failed, failed?, ms?, note?}], summary?}` — a monitor run's pass
  (3–5 runs, else 400; `project` must be a monitor run) → `{pass,
  notSeen}`. A clean pass closes nothing: the unsolved test issues it did
  not sight read "not seen in the last pass".

**The retry rule** (`gateRetryRule`, one sentence on every ticket hand-off
that ends in checks — the `/jimplement` kinds: a card's dispatch, Run
selected, One session (said once at the batch's end), the jButton's and a
run plan's tickets, review fix and red-tip fix tickets; after the template
and the brief, before the variables note, so an override still carries it
and the slash command stays first; a ticket's own replacing text that runs
no `/jimplement` is left alone): rerun the failing test's file alone up to
three times — unless the codebase's gate reruns failed files alone itself and
prints a verdict, which then stands; a pass on a rerun is a flake — report it; still failing is a
real failure — fix it inline, report no flake, and report it fixed when
Gate health lists it. Each hand-off also names up to 10 known flakes (the
unsolved test issues, most seen first; `knownFlakesFor`, carried as
`knownFlakes` on `GET /api/repos` rows) and where to read the rest. A merge
sweep reruns and reports but fixes nothing.

**Derived issues** (`DERIVED_THRESHOLDS`, shown on the page): `never-green`
— 5+ whole runs of a gate in 14 days, none green; `recurring-cause` — one
lint rule or type error failing in 4+ sessions; `caught-late` — a gate red
at 3+ merge sweeps. Evaluated every 10 minutes on the auto-loop plugin's
capture tick (`evaluateDerivedGateIssues`), page open or not: they open when
crossed, close when back under (a dismissal lapses with the recovery) and
reopen on a later crossing with history kept. File as ticket and Dismiss
work on them.

**Watching on demand**: a monitor whose recipe reports to Gate health
(`jmonitor-run`, its Gate health section) runs the suite 3 to 5 times — past
the third only while waiting for a green run after a failing one — reads
recent transcripts, posts each sighting with `source: monitor`, then the
pass. What still fails at the fifth run is `failing`, not flaky.

## Review engine (`/api/reviews`)

Runs inside jTicket's server (`server/utils/reviewActions.ts`,
`reviewStore.ts`, `reviewGit.ts`, `reviewGithub.ts`, `reviewHerdr.ts`). Every
review belongs to a project: `createReview` refuses one without `project` (or a
consensus review's `consensus.projectKey`) naming an existing project (400).
`GET/POST /api/reviews` — POST body: codebase, branch, target (defaults to the
PR's base; a branch not checked out is reviewed in a detached worktree),
`project: KEY`, `reviewers` (4 by default; 2 for consensus), `consensus:
{projectKey, loop}`, `pass: 'architecture'`, `context.review` — or, from a PR
review project, `pr: N`, `agreement: {loop}`, `verify: true`, `context: {brief:
DOC-n, checks: [TICK-n]}` — or, for a plan's own review, `subject: {kind:
'plan', projectKey: PROJ-n}` (no branch or target; stored with the plan's
`title`). Returns `{key, path: "/reviews/<key>"}`.
`GET /api/reviews?orphaned=1` lists the reviews no project's Review tab shows
(no project, or a deleted one) — the Reviews board's **Reviews without a
project**. `DELETE /api/reviews/:key` is the room's **Forget** (record and
worktree go; tickets and reports stay).
`GET/DELETE /api/reviews/:key`, `GET …/watch` (SSE), `POST …/findings`
(the triager's or agreement session's hand-back), `POST …/consensus` (the
consensus session's hand-back: `{findings: [{title, severity, category, file?,
line?, otherFiles?, description, acceptanceCriteria?, ticketKey?, kind?,
question?}], considered, kept}` —
jTicket files each agreed in-scope finding on `consensus.projectKey`, or
updates the open `review:finding` ticket it matches (`finding.reviews` gains
the review, a comment notes it) instead of filing a duplicate; a finished
ticket's finding is filed anew; answers `ticketKeys` and `tickets: {created,
matched, advisory}`. `otherFiles` are the files the fix changes besides
`file`: fix tickets that share any path run one after another. With no
`acceptanceCriteria` the category picks the criterion: a `docs` finding's asks
for no test. A point only the operator can decide is sent with `kind:
'question'` and `question: {ask, answers: [{answer, changes}, …]}` (two or
more, else 400): a HITL `decision` ticket labelled `review:question`, listed in
`ticketKeys` but never dispatched. A finding that lost the vote (not every reviewer raised
it) and that a prover proved comes in `findings` too, with `reviewers` and
`proof`: filed the same way, labelled `review:proved`. Both hand-backs take
`undecided: [{title, severity, category?, file?, line?, reviewers, fate:
proved|deferred|refuted|recorded, note, ticketKey?}]`, the record of the
other findings that lost the vote; the review keeps it as `undecided`, with
the filed ones added (an agreement review's are the findings whose
`reviewers` are not every slot), and the answer sums it up. An architecture pass sends its findings the same way,
each with `kind: mandatory|advisory` (else read off the category: `architecture` → mandatory, anything else advisory;
a proven bug of medium severity or higher is sent as mandatory; a regular
pass's carry none but `question`, 400 otherwise): mandatory ones filed as AFK
`review:architecture` tasks, advisory ones as HITL `review:advisory` tasks,
each matched against the open tickets of its own label; advisory keys are
left out of `ticketKeys` — the human's, not the loop's). That is all `/api/reviews` serves: every
human action on a review (retry/skip a reviewer, retry triage, file findings
as tickets, Post to PR) goes through the project's routes,
`/api/projects/:id/reviews/:key/{action,tickets,pr-comments}` (above), which
404 a review that isn't the project's. The room page is `/reviews/<key>`
(`/r/<key>` alias) and uses those routes too. Models: reviewers and agreement consensus
`claude-opus-5-6` (`JREVIEW_MODEL`), consensus `claude-sonnet-5-6` at high effort
(`JREVIEW_CONSENSUS_MODEL`/`_EFFORT`). Watcher `server/plugins/reviewWatcher.ts` (off in
a sandbox without `--engines`): polls the document pool for the pre-assigned
report keys, dispatches triage/consensus when every reviewer is in, closes the
review's herdr panes once the hand-back lands (never a busy one), removes the
review's worktree. State `.data/jreview/`.

## Documents and charts

`/api/documents` (GET/POST; `:key` GET/PATCH/DELETE, `:key/notes` GET/PUT,
`:key/media` POST) and `/api/media/:key/:file` over `.data/jexplain/` — the
`@jsuite/documents` layer. Pages: the reader `/e/<key>`, the library `/e`.
A document carries `tags` — one tag, its kind (lowercase kebab-case;
`packages/documents/tags.ts`), separate from a DOC-n's `labels`: POST takes
them, `PATCH /api/documents/:key {tags}` re-tags in place, and
`GET /api/document-tags` is the vocabulary (the kinds in use, with counts).
`GET /api/documents?q=` is a full-text search over titles, tags and block
text. The library lists and searches only `explainer`, `research`,
`decision`, `spec` and `proposal` (`LIBRARY_KINDS`) and untagged documents;
every other kind (`review-output`, `slice-report`, `outcome-report`,
`status-report`, `review-brief`, `reproduction`) waits for its **Other kinds**
switch (`?all=1`). A document may also carry `sources` — web
(`{url, title, note?}`) or code (`{path, line, endLine?, commit, note?}`) —
and a `noSourcesReason` for having none (`packages/documents/sources.ts`):
POST, `PATCH /api/documents/:key {sources?, noSourcesReason?}` and jTicket's
`/api/docs` take them, a malformed entry is a 400 naming it, and the reader
shows them (or the reason) as a **Sources** section after the last block.
`checkSources(doc)` there is the one pure check that they hold — a
well-formed source, or a reason that isn't a placeholder. The reader's
**Export PDF** is the browser's print dialog over the document's print styles.
A project's **Docs** tab (`ProjectDocs.vue`, `app/utils/projectDocSidebar.ts`) lists
its docs grouped by kind beside the selected one, read inline with the reader's
own article and notes rail (`/projects/KEY?tab=docs&doc=DOC-n`).
Publish with `j-explain`'s `explain.py` (`$JTICKET_URL` overrides the target).
`/api/charts` (GET/POST; `:key` GET/PUT/DELETE, `:key/notes` GET/PUT) over
`.data/jchart/` — the `@jsuite/charting` layer; POST answers `path:
/charts/<key>`. Pages: `/charts`, the editor `/charts/<key>` (`/c/<key>`
alias). Push with `j-chart`'s `chart.py`.

## Shared packages

- `@jsuite/charting` — Nuxt layer: Excalidraw canvas + `server/api/charts/**`
  over `.data/jchart/`.
- `@jsuite/documents` — Nuxt layer (extends charting): block model,
  `<DocumentArticle>`, `server/api/documents/**` over `.data/jexplain/`;
  extended by jTicket.
- `@jsuite/data` — `appDataDir` / `appDataFile` resolve `.data/<app>/`.
- `@jsuite/herdr` — `ensureHerdrWorkspace`, `acquirePackedPane`,
  `startClaudeIn`; imported by jTicket (`server/utils/herdr.ts` adds the
  sandbox guards and cuts a long command hand-off).

**Hand-off length** (`app/utils/handoff.ts`, `server/utils/handoffs.ts`): a
hand-off is typed into a claude pane, and one that opens with a slash command
runs that command only when it is short — typed as more than about 800
characters, Claude Code collapses it into pasted text and the skill is never
invoked. The built-in command hand-offs stay under `HANDOFF_TYPED_MAX` (700):
they name the ticket, the branch and who dispatched it, and the skill carries
the rules. A longer one (a ticket's own text, an override, a reviewer's brief,
the global `/retro`) is cut at a sentence in `startClaudeIn`: the head is
typed, ending "This hand-off continues: run `jt get /api/handoffs/<id>`", and
`GET /api/handoffs/:id` → `{id, note, rest}` is the rest, kept 30 days under
`.data/jticket/handoffs/` (404 when the typed message was the whole of it). A
hand-off that opens with no command is typed whole. Either kind also names the
file of the skill it asks for (`skillFallback`; the path is `skillFile` in
`server/utils/skillFiles.ts`) — "If the skill didn't load, read and follow
…/SKILL.md" — added in `startClaudeIn`, so an override gets it too, and always in
the typed part.
- `@jsuite/relay` — `wizard.sh` sync setup + local broadcast relay.
