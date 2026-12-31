# jSuite — features, one section each

Detail behind `SKILL.md`'s routing table: its **Section** column names a section
here. Each opens with the request it answers and what to use, then how the
feature works. Endpoints, bodies, 409 rules and state fields are in
[api.md](api.md).

## Contents

Intake · Backlog · The board and Copy up · Plans · Documents · Docs tab ·
Charts · Grilling · Review tab · PR review projects · Diff tab ·
One session · Integration branch · Project variables · TODO inbox · Running ·
Project type pages · Auto mode (the jButton) · Run setup / run plans ·
Run research · Grill Figure-outs · Produce outcome · Graph run ·
Decision register · Graphs · Ticket plan · Research projects · Plan review ·
Send back (retired) · Analytics · Gate health · Harness capture ·
Mark done and the retro · Monitors · Fleet · herdr bridge · Notifications ·
Verification ceiling · Worktrees · Deploys ·
Share / sync · How it fits together

## Intake

**The request:** new work — "build X", "we should…", "look into Y", turning a conversation into a project; which project type it gets — **the first question**

**Use:** `jintake`, asked in order, stopping at the first yes: outcome unknown → a **Research** project (`/to-jresearch`; then **Run research** and **Produce outcome**); outcome known but decisions open → a **Plan** project (`/jplan`; **Grill Figure-outs** works its Figure-outs into decision docs, then the **Ticket plan** tab drafts, reviews, approves and readies its builds); acceptance criteria writable now → a **Build** (mode `standard`; `/to-jticket`, then `/jimplement`, the board's run buttons or the **jButton**). A build whose open tickets turn out to be planning or research warns, and can copy them up into a plan or research project — the build's own tickets are left as they are

## Backlog

**The request:** write something down to do later, or promote it — "put this in my backlog", "promote this to a build project"

**Use:** the **Backlog** page (`/backlog`): each item is a project of mode `backlog`, a title and an overview only (`POST /api/projects {mode: "backlog", repo, title, description}`); **Copy** takes one to a chat anywhere, nothing starts from the page. `jpromote` makes the real project — new title and overview from what was settled (`POST /api/projects/:id/promote {mode, title, description}`) — and the item moves to Done as first written

## The board and Copy up

**The request:** break a plan/spec into tickets, query or update the board

**Use:** `to-jticket` (drives :43000 through the `jt` CLI). A build whose open tickets are mostly research, decision or Figure-out work warns on its page (it holds nothing; `planningWarning`, `app/utils/planningWork.ts`, `PlanningWarning.vue`); **Copy up** — on the warning or on ticked board cards (`CopyUpModal.vue`) — copies tickets into a new or existing plan or research project, the build unwritten (`POST /api/projects/:id/planning/copy`, `server/utils/planningCopy.ts`)

## Plans

**The request:** chart or work a plan — the outcome is known but decisions are open

**Use:** `jplan` (a **Plan** project — mode `plan`; called wayfinder / `jwayfinder` before the rename): Figure-out tickets, each grilled in one sitting into a `decision` doc recorded on it (`decisionDoc`; closing one without it is 409)

## Documents

**The request:** a rich explainer / walkthrough / post-mortem

**Use:** `j-explain` → read at `https://jticket.local/e/<key>`; every document is listed at `/e`

**Documents** — every doc, spec, review report and explainer is a block
document (the format `j-explain` documents: prose, code, diff, chart, image,
steps, compare, timeline, takeaway, glossary) in one pool,
`.data/jexplain/`, served at `/api/documents`. A doc record
(`/api/docs/DOC-n`) wraps one by its `documentKey`. The reader is
`/e/<key>` (per-block notes rail, "Copy notes for Claude", tags, **Export
PDF**), the library `/e` (full-text search, kind chips). Every document is
published with one tag, its kind; the library lists and searches only
`explainer`, `research`, `decision`, `spec` and `proposal` — reports and
review outputs wait for its **Other kinds** switch.

## Docs tab

**The request:** a project's own documents — read one beside the board, its notes, a new one

**Use:** the project's **Docs** tab (every project but a monitor run): a sidebar of its docs grouped by kind, narrowed by a kind select and a text filter, beside the selected doc read inline with the reader's own article and notes rail — a note there is the reader's note; `/projects/KEY?tab=docs&doc=DOC-n`; **Open in reader**, **Edit**, **New doc**

## Charts

**The request:** a diagram the human can edit and annotate

**Use:** `j-chart` → the editor at `https://jticket.local/charts/<key>`

**Charts** — Claude pushes Mermaid (`j-chart`, `chart.py`); jTicket lays it
out as an Excalidraw scene; the human redraws and pins shape notes in the
editor (`/charts/<key>`, list `/charts`); Claude reads scene + notes back off
`.data/jchart/`. After first import the canvas is the source of truth. A
chart block in a document IS the chart the editor opens.

## Grilling

**The request:** be grilled about a plan

**Use:** `grilling` in the terminal — always; a todo's **Grill** button, and the herdr button on a HITL `decision` ticket of a standard project, dispatch it into its own tab (prompt kinds `todo`, `standard:decision`; no branch, no PR)

## Review tab

**The request:** a thorough multi-reviewer review of a project's branch, findings → tickets

**Use:** the project's **Review** tab (`POST /api/projects/:id/reviews`): 4 Opus 5.6 reviewers on the global `/code-review` (`jreview-report`), then `jreview-triage`; the human files the picked findings as tickets in that project. The room is `/reviews/<key>`. On a build it is the on-demand extra review — the build's recorded verdict is its run's own **final review**; on a plan the Review tab is the plan's own review

**Reviews** — every review belongs to a project. A project's **Review** tab
runs **four Opus 5.6 reviewers** (global `/code-review`, never the repo's
own), each publishing a report document via `/jreview-report` at a
pre-assigned key; the review watcher (`server/plugins/reviewWatcher.ts`) sees
every report land, dispatches the Opus 5.6 triager (`/jreview-triage` →
deduped findings), closes the review's panes (never a busy one) and removes
its worktree. **Filing findings as tickets is the human's button**, into
that project. The auto loop's and run plan's **consensus reviews**
(`reviewers: 2`, `consensus: {projectKey, loop}`) skip triage: a Sonnet 5.6 high
`/jreview-consensus` session files only agreed findings (in-scope → the
project; out-of-scope → the codebase's standing Pre-deploy or Post-deploy project); `pass: 'architecture'`
runs one reviewer on `/jarch-review`. The room `/reviews/<key>` shows any
review live. State `.data/jreview/`.

## PR review projects

**The request:** review someone's GitHub PR with several reviewers, findings → post to the PR

**Use:** the **Reviews** board (`/reviews`): its **Open PRs** list's **Make review project** (makes the project only — the human presses **Start review** on its Review tab), or the create modal's **Review** type (a review project with no PR yet — its page is a picker of the repo's open PRs until one is picked: `POST /api/projects/:id/pr-review {pr}`) → a **PR review project** (mode `prreview`): Start review re-fetches the PR head and runs one agreement review — 2–4 reviewers, then consensus + adversarial verification + approvability + a summary — which files each finding as a ticket on the project; the Review tab's **Post to PR** sends the picked finding tickets, with the summary, as a COMMENT review under your gh auth (never an approval) and **Rerun review** reviews the new head. The findings can be fixed **locally**: the project's **jButton** (or the board's cards / Run selected / Loop selected) fixes them as local PRs merged into `jreview/pr-<n>`, the mirror of the PR head — nothing is pushed, the PR is never touched

**PR review projects and the Reviews board** — mode `prreview`, one GitHub
PR, reviewed and never changed. They leave the type pages for
the **Reviews** board (`/reviews`; they join no new graph — one an older
graph already holds still shows there as a Review node), which also lists the
codebase's open PRs a page at a time (`GET /api/repos/prs?repo=`; drafts left
out unless `&drafts=1`). The project's Review tab's **Start review**
(`POST /api/projects/:id/reviews {reviewers?}`, 2–4) re-fetches the PR head
and runs an **agreement review**: reviewers
use the codebase's own `code-review` skill when it has one (a skill named exactly that; else the global /code-review), an Opus 5.6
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

## Diff tab

**The request:** read a diff — integration branch, a local PR, a GitHub PR, two refs — or a guided tour of it

**Use:** the project's **Diff** tab (`/projects/KEY?tab=diff` — the integration branch against its base, so a stacked build shows only its own work; `&pr=PR-n` / `&gh=N` / `&head=&base=`); **Build tour** dispatches one Opus `/jdiff-tour` session. Tours are for humans, never handed to reviewers

**Diff tab and tours** — side-by-side, server-highlighted rows, expandable
context, full-file view, for the project's own branch or a `?pr=` / `?gh=` /
`?head=&base=` target. The file list's chips show only some kinds of file
(source, tests, docs, config, generated, assets) and its order menu sorts by
path or line churn. **Build tour** dispatches one Opus `/jdiff-tour`
session that posts its stops back; the floating tour bar walks them
(`?stop=i` deep links). Tours live in `.data/jdiff/tours.json`.

## One session

**The request:** a few small tasks/decision tickets in ONE session ("run these together")

**Use:** jTicket board: tick 2+ frontier cards → **One session** — one claude session, tickets in key order, each on its own hand-off; prompt kind `batch` (overridable per project/codebase/global); no claims, budget or subagents; HITL asks in that pane; 409 under auto mode unless every ticket is HITL (`POST /api/projects/:id/herdr-batch`)

## Integration branch

**The request:** a project's integration branch — cut/set it, stack a build on another, sync from upstream, connect a worktree, open the roll-up PR

**Use:** the **Overview** tab (integration-branch card: base picker, **Sync from upstream** — `POST /api/projects/:id/integration-branch/sync`, a local merge, never a rebase or push — Connect worktree) and the **Pull requests** tab (roll-up PR to the project's base, `POST …/integration-pr`)

**Local PRs** — GitHub for the local repo: a ticket branch squash-merged onto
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

**Still to walk** — a build can ship with a HITL ticket open, and its run's own
notice doesn't name it. Its open HITL tickets show in three places: the roll-up PR's
description (a **Still to walk** section, written again at every such push and from the tab's button;
the rest of the description is left alone), the build's page once its run
ended with a push, and the build's node in its graph. A review's
`review:advisory` notes are in none of them.

**Stacked builds** — `project.integrationBase` is the branch a build was cut
from and its roll-up PR targets (`''` = the default branch, else another
build's integration branch; at most one upstream). A stacked build shows only
its own work — Diff tab, slice size, Review tab measure from where it meets
the upstream. **Sync from upstream** merges the base in locally (upstream
squash-merged → what it merged into becomes the base and the roll-up PR is
retargeted); a conflict answers `ok: false` with nothing moved.

## Project variables

**The request:** per-project settings an agent must know — which environment/slot a project's integration branch lives in

**Use:** **project variables**: free-form name → value on the project (`vars`, e.g. `{"slot_environment": "1"}`) — the create/edit modal's **Variables** section, `POST /api/projects {…, vars}`, `PATCH /api/projects/:id {vars}` (per name; `''` drops one). jTicket gives them no meaning: `{name}` renders in any hand-off template and every hand-off of the project ends by naming them; the codebase's worktree guide says what each means. Cutting the integration branch (`POST …/integration-branch {connect?}`) also dispatches the connect session that checks it out where the guide and the variables say. A build with no slot set takes one when its run starts — a free slot, else an idle one — and lets it go when it ships; with every slot taken the run waits and starts by itself; refused every one, it tells you, and naming a slot (a refused one too) puts it there. A connect session that can't connect the branch says why (`POST …/worktree {blocked: "why", slot?}`): the run's pause gives that reason, or the run takes another slot when jTicket chose this one; one that stopped for two minutes without a word reads as stopped, not as connecting. Setting the variable by hand still works; **Reserve** on the Fleet page keeps a slot out of it

## TODO inbox

**The request:** the TODO inbox; my PRs' CI and review requests

**Use:** no page of their own (the Board and Today pages are retired; the homepage is All projects): the TODO inbox is the codebase's todo-mode project (`POST /api/projects/todo`), read on its own page `/projects/KEY`; `GET /api/today/github?repo=` rolls up my PRs' CI and review requests

**No Board or Today page** — both are retired: the homepage (`/`) is **All
projects**, a project's board is its own page (`/projects/KEY`), and the
codebase's TODO inbox is its todo-mode project's page.

## Running

**The request:** everything running now, every project type — how far each run has got, which is waiting on me

**Use:** jTicket's **Running** page (`/running`; the sidebar entry is badged with the runs waiting on you): a card per run, the project's type named — auto mode on (at a gate or paused too, a PR review's jButton included, a research project's **Run research** too), a research outcome session out (**Producing outcome**), a research run that ended with tickets filed during it (waiting on you until dismissed or run), a review out (a PR review project's, or a plan's own review), a plan-build / ticket-plan / retro session out, or tickets launched by hand; never a monitor or the TODO list (`runSource`) — with its phase, tickets in flight and, when it stands still for the human, **Continue** / **Retry step** / the HITL **Launch** buttons; the ones waiting on you first

## Project type pages

**The request:** every project at once, or a project type's projects — what is up next, what each needs to start

**Use:** jTicket's sidebar page per type — **Research** (`/research`), **Plans** (`/plans`), **Builds** (`/builds`); one layout: **Up next** rows in the manual order (drag, `PUT /api/projects/order {ids}`; a page reorders only its own type) with what each needs to start and a **Running** mark on one with a run on, **Recently finished** (every ticket finished, not marked done yet — each row has **Mark done**), **Hidden** and **Done** (marked done only). **All projects** (`/`, the homepage) is the same layout over all three types at once, each row naming its type; `/projects` redirects to it; a project's page stays `/projects/KEY`

## Auto mode (the jButton)

**The request:** run a project hands-off: implement → merge → review → fix loops, then one whole-build review before it pushes

**Use:** the project's **jButton** (auto mode; `POST /api/projects/:id/auto`) — see below

**Auto mode (the jButton)** — on build projects and PR review projects.
The server loops implement → merge → review →
fix → merge (`server/plugins/autoLoop.ts`). Each loop dispatches the AFK
frontier on Opus 5.6 high, each ticket in its own session, at most 4 at once
(the rest queue in key order; `/jimplement`, local PRs) — or, **orchestrated**, one
Fable 5.2 `/jorchestrate` session per phase working tickets through Opus 5.6
subagents in pooled worktrees, claiming each via `POST …/auto/claim` (budget
2–4 in flight, never 1, enforced server-side) and spec-checking it before marking it
done; an orchestrator that is gone is replaced — waits for every ticket, runs the
merge sweep on Sonnet 5.6 high (only the PRs it was handed; it then checks the
merged tip — a light check after the loop's own merge, the codebase's full gate
after the review's fixes, or in a gate sweep when it files none — and reports back via
`…/auto/merge-report {unmerged, verify}` — `verify.flakes` lists what passed
only when rerun alone, Gate health sightings; the sweep fixes nothing; an unlandable PR pauses the loop, a
red tip's fix tickets are worked before the run builds on it), starts a 2-reviewer **consensus review** on Opus 5.6 high
(Sonnet 5.6 high `/jreview-consensus` files only findings BOTH raised — in-scope, or
any critical break, as tickets in the project (handed back to jTicket, which
updates the open finding ticket a finding matches instead of filing a duplicate; a point only the
operator can decide becomes a HITL `review:question` decision); out-of-scope into the
codebase's standing Pre-deploy or Post-deploy project; reviewers mark `scope: in|out`), implements
+ merges those, loops again. HITL is never auto-dispatched.
**A session in a run decides and records** (`decideRule` in
`app/utils/runDecisions.ts`; `/jimplement` §5 and `/jorchestrate` state it for
theirs): every session a run starts — a ticket's, an orchestrator and its
subagents, a merge sweep, the connection the run's own slot wait starts — takes
the option it would recommend at a choice nobody settled, product direction
included, and asks nothing. It records the choice as a comment on the ticket
starting `**Decided during the run:**`, with the same lines in the PR's
description (a slot connection: in its link's `notes`). Three kinds are never a
session's: hard to undo; money, accounts, secrets; facts only the operator
knows. For those it files a HITL ticket with the question and its
recommendation, and does the rest of its work. A ticket that can't go on
without the answer is closed out: what is left becomes a new AFK ticket blocked
by the HITL one, that ticket blocks each open ticket the closed one blocked,
then the PR is opened and the ticket marked done. A sweep that can't go on
reports it; a run's slot connection posts `{blocked}` to `…/worktree`. A HITL
ticket the operator launches, a Figure-out, and a connection anything else
starts still ask in their pane.
**When a HITL ticket holds a run** (the HITL hold rule, `hitlHoldsRun` in
`app/utils/hitlHold.ts`; the jButton's loop, a run plan and a graph's run all ask it): an
open HITL ticket holds the run only while an open AFK ticket is blocked by
it, directly or through other blockers. One that blocks nothing stays open
and the run goes past it to its final review, its push and its end
(`ended.hitl` and the journal's `run-ended` name it, but no `review:advisory`
note). For one that holds, the
loop first does and merges everything that is not blocked, then waits between
loops (pause `waiting-human`) with the ticket's **Launch** button, and starts
the blocked work once it is finished. AFK work filed behind a HITL ticket
during the final review or the outcome report sends the run back to that wait,
also when the answer is already in and something else still blocks the work
(`heldAtEnd`): the pause names the ticket in the way — paused by hand, in
progress, or one the run can't start. A run that came from a plan waits there
only for work a HITL ticket held (`auto.afterPlan`), never for what the plan
left out, a ticket paused by hand say: it ends past that. A one-loop run, a run asked to stop, a
PR review project and a queue run keep their own ends.
Watchdog: a
session stopped with its ticket open 10m is checked in with — it chooses:
keep waiting on a running check, finish, or close out as stuck — and again
every 10m, but not while its transcript shows a background task of its own
still running; one working with nothing written for 20m is sent esc and
"continue"; only a session that is gone (1m) has its ticket marked done by
the loop and the rest filed as `auto-loop:carryover` (inherits its blocks
and its open blockers; a second carryover is HITL). Loop tickets run only the checks their own change
needs; the full gate is a merge sweep's (a merge a later full sweep covers
runs a light check — next bullet). Pane cleanup after each phase never
closes a working/blocked agent, an open ticket's pane or an unlabelled pane;
a review's tabs are the review watcher's to close. A run plan builder's pane
and a connect session's close by themselves about 2 minutes after the plan is
reported or the branch linked, a run on or not — not while the pane is focused.
**The final review**: a build whose run is about to end with nothing left
to do (the jButton, or a run plan past its last step, with no open AFK
ticket) is reviewed whole first — the integration branch against its
base (the slice base for a stacked build), architecture pass first, then 2
reviewers; its AFK findings are fixed and merged, a HITL finding stays open
and holds nothing — and only then does the run end and push (it pushes
nothing while the tip's last merge report is not green, a sweep never
reported, or the branch owes a full gate (`tipGate.owed`): `shipBlocker`, journal `ship-refused`). A one-loop
run, a run asked to stop and a PR review project end without it. Kept on
`project.auto.finalReview`; `project.auto.final` is set while it runs.
With nothing open left, a last Opus 5.6 session writes the ≤500-word
`outcome` doc (`…/auto/outcome-report`). "Stop at the end of next loop"
finishes the loop in progress. **Strays** — AFK tickets filed into the
project during a run (a session's follow-up) that none of its lists holds —
are picked up as fixing work at the end of each fixing round, before a loop
or final review ends and before a run plan ends — the PR of a finished blocker
landed first (`straysToLand`) — so a run never ships with them todo (`strayTickets`, journal `strays-picked-up`). State `project.auto`.

## Run setup / run plans

**The request:** a hand-built sequence — which tickets go together, who runs each, where merges/reviews/gates sit

**Use:** the project's **Run setup** tab (run plan: every step listed on the left, one step in full on the right, or the graph view) — **Build with Fable** drafts it, **Start plan** runs it; see below

**Run setup / run plans** — `project.runPlan` (`PUT …/run-plan`; 409 while
running — **Unlock & stop** / **Stop after this step**). Steps: **implement**
(each ticket its own `/jimplement` agent, Opus 5.6 high by default, or a
Fable 5.2 `/jorchestrate` group with its own model/effort and budget;
`GET …/auto/queue?orchestrator=n`, a solo ticket's claim is refused;
which HITL tickets hold a run is the HITL hold rule, in the jButton
section above; a plan goes past the step they hold — **Set aside**, below),
**merge** (its tip check is `step.verify`: `full`, the codebase's whole
gate, or `light` — lint, typecheck and the merged PRs' own tests, no whole
suite; the merge a review reads and the plan's last merge are light
whatever they say, as is an architectural pass's fix merge: the full gate is
the last fix merge of a review, or one gate sweep when it files nothing to
merge, before the run ships; a tip-red fix merge runs only
the failed suites plus check while a full sweep is still to come, and the
PRs light merges landed are named to the next full sweep; `/jrunplan`
chooses per merge; a codebase whose `verifyCeiling` is `light` — Codebase
settings → Verification — runs every merge light, the last included, owes
no gate sweep, and ships on a green light check), **review** from a checkpoint (optional `/jarch-review` pass first:
`arch-reviewing` → `arch-fixing` → `arch-merging`; then a 2–4 reviewer
consensus review, Opus 5.6 medium by default — placed between slices only:
the engine's final review closes a finished build, and the tab draws it
after the last step), **gate** (`{continue: true}`).
Only the operator adds a gate: `/jrunplan` adds none and proposes none, and it
leaves a hands-on HITL ticket out of the plan unless the ticket blocks AFK
work, which puts it last with the tickets it blocks after it.
**Set aside** — a plan goes past a step that waits for the operator, and
finishes that work last (`setAsideOf`, `heldWork` in
`app/utils/asideRules.ts`; `lastStretch`, `takeUp` in
`app/utils/autoLoop.ts`; `holdersOf` in `app/utils/hitlHold.ts`). An implement
step whose open tickets all wait behind an open HITL ticket that holds the
run (chains included), or are that ticket, ends with them set aside
(`project.auto.aside`: ticket → what it waits behind, the HITL tickets or,
once answered, the tickets set aside before it, or a finished blocker whose PR
has not landed; a ticket finished with nothing left to land is dropped from it); one ticket that can
still start or is in work, a paused one, or one that also waits behind a
paused ticket, another project's or the other side of a share's (`blockerKind`
in `app/utils/hitlHold.ts`, the one answer to what an open blocker is to a
run) holds the step — and
the last pauses the run once nothing of the step can move (`blocked-outside`,
below). A ticket whose blockers are all finished, but one's PR has not landed
(`blockersToLand`: say a HITL ticket answered with code while the run went on), is
set aside too — neither dispatched nor claimable in the step, since its branch
would lack that code; the next merge step or the last stretch lands the PR first. The later steps go on — a merge lands
the PRs that exist, a review reads what landed, the operator's gate holds — a
later step's ticket that a set-aside ticket blocks is set aside too while
the HITL ticket is open, and a
step with nothing left to start is skipped with a reason naming the HITL
ticket. Held AFK work no step still to come holds (left out of the plan, or
filed before the run) is set aside between steps, whatever else it waits behind
(no step would ever pause over it, so the run's end names that) — also one filed while a
step ran whose HITL ticket was answered before that step ended, when something else still
blocks it (`answeredHolders`) — and so is held work whose
own step comes too late for a ticket it blocks (a later step, the same one, or
no merge between): the ticket it blocks waits until it has landed. An early
answer stops nothing: the freed work waits for the end of the plan, unless a
step still to come holds it and runs it there, or a step it blocks takes it
in (below). Past the last step the
run waits for you only while an open HITL ticket holds AFK work (pause
`waiting-human`, the ticket's **Launch** button) or set-aside work needs an
Unpause or a ticket it can't start; after the answer it runs
what was freed in rounds of their own (`auto.takenUp`; a light merge, the
cursor unmoved), each PR merged before the ticket it blocks starts — a
set-aside ticket already in progress is waited for, one paused by hand waits
for Unpause, a PR a round cut short left open lands first. It never ends
without set-aside AFK work still open: when the answer is in and the work still
waits behind another ticket (`otherHolds`, `app/utils/hitlHold.ts`), one in
progress or claimed is waited for with no pause, and one paused by hand,
another project's, or that the run can't start is named in the pause. Then it ends as
ever: final review, one green full sweep of the tip, the push. A run asked
to stop turns off instead; `auto.resume.aside` keeps the tickets and
**Continue plan**, offered past the last step while any are left, finishes
them. Journal: `tickets-set-aside` (`data.behind`), `tickets-taken-up`. The
strip, the tab (a **Set aside** row after the last step) and the Running card
name the HITL ticket and what waits behind it (`asideView`,
`app/utils/setAside.ts`).
**A step takes in the ticket that blocks it, or the run pauses and names it**
(`outsideBlockers` in `app/utils/asideRules.ts`; `takeIn`, `landTakenIn`,
`resumeStep` in `app/utils/autoLoop.ts`) — a ticket of an implement step that waits behind an
open ticket outside the step has one of two results, never a silent wait.
*Taken in*: the blocker is an open AFK ticket of the same project that the run
can start, the whole chain behind it too. The engine adds each to the step
(`project.auto.takenIn`: ticket taken in → the step's tickets it was taken in
for; the saved plan is not rewritten) and runs it there as its own agent (one
session for it even beside two orchestrators); one
already in progress is waited for. Its pull request lands inside the step:
once nothing else of the step is in work or able to start, one merge sweep
merges the finished taken-in tickets' PRs — and a finished blocker's open PR
that a taken-in ticket itself waits for (`landsInStep`) — (`auto.landing`;
phase `merging`, then back to `implementing` in the same step, cursor
unmoved — or, with nothing of the step left to do, on to the next: `landedStep`) at the `light` level, a stop asked for or not — its
PRs named to the next full sweep (`auto.ungated`), a red tip fixed on the path
every sweep has — and only then does the blocked ticket start, its branch cut
from the merged tip. Each PR of a chain lands before the next ticket of the
chain starts; an orchestrator's claim of the blocked ticket is told to wait
meanwhile and its queue lists the ticket as `waiting`; the step's
orchestrators, idle by then, are closed for the sweep and fresh ones start
after it; a taken-in ticket finished with no PR frees the blocked one at
once. A chain that reaches an open HITL ticket of the project takes nothing
in — its tickets are set aside as above — and a set-aside ticket that is free
again, the answer in early, is taken into a later step it blocks. *Paused*:
the blocker is outside the step and paused by hand or another project's (or
one this run can't start). Once nothing of the step can move — and the step is
not waiting on you for a HITL ticket of its own, which is said already — the
run pauses with reason
`blocked-outside`, the detail naming the blocker and each ticket it blocks,
told by the notice every pause sends; **Retry step** goes on once the blocker
is finished (a paused one: unpaused is enough — it is then taken in), and
pauses again while it is not. A paused ticket of the step itself is the
step's own wait, as ever: Unpause frees it. A HITL ticket of the step gets the
first result only: each AFK ticket it waits behind that the run can bring to
its end (`runsToItsEnd`: with its whole chain, and not one somebody claimed and
has not started) is taken in, run and landed — a step with only HITL tickets
left is entered for it — then the step goes past the HITL ticket as ever, or
sets it aside when AFK work waits behind it; you are not asked for it before
that code has landed (`askedFor`). What it waits behind that the run can't
start never pauses the run, and a ticket taken in for it alone that gains such
a blocker is let go (`letGo`). A run stopped after a take-in
keeps it (`auto.resume.takenIn`) and **Continue plan** accepts that blocker;
the same shape in a plan a person or a planner saves is still a validator
problem. Journal: `tickets-taken-in` (`data.blocks`; a continued run says it
again); a step's record and the plan's history record keep `takenIn`; the run
snapshot gives the ticket the role `taken-in`. The tab shows it in its step,
marked **taken in** with what it blocks (`runTakenIn`,
`app/utils/runSetupView.ts`), and its graph draws it as a card in that step's
band, with the arrow to the ticket it blocks (`stepsTakenIn`); the strip marks its chip and says so in one
sentence (`takenInView`, `app/utils/takenIn.ts`).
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
they're skipped, nor is an open blocker the stopped run had set aside or
taken into a step (`resume.takenIn`), or one
that is or waits behind an open HITL ticket, wherever the plan has it
(`heldAtResume`): the ticket it blocks starts once it has landed. Turning a
run off records held work too, so the answer may come while it is off. **Build with Fable** = `POST …/run-plan/build` (`DELETE` cancels):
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
tickets go out 3 at a time; a merge sweep, review or report whose
session died (for a report, also stopped) is dispatched again once by itself; a
second death, or silence (reports 10 min; reviews and sweeps 90), pauses the
run. A merge, slice or outcome report that lands during that pause resumes it;
Retry step re-runs the job — a sweep even when its PRs all landed.

## Run research

**The request:** run a research project's tickets; stop the run; why a follow-up wasn't picked up

**Use:** the research project's **Run research** button (`POST /api/projects/:id/research-run`, no body): every ticket open at that moment, each in its own `/jresearch` session (Opus 5.6 high; `JTICKET_RESEARCH_MODEL`/`_EFFORT`), 4 at once, the rest queued in key order — auto mode with `queue: 'research'` (its behaviour the `research` row of `QUEUE_POLICY`), so the loop's queue and watchdog drive it (a gone session's ticket whose findings fail the sources check is left open and waited on, never closed — `auto.gated`). The set is frozen: a ticket filed mid-run waits for the next press. It ends when its tickets are finished and nothing follows (no merge, review, outcome or push). `{stop: true}` starts no further ticket and lets the sessions in flight finish; `{retry: true}` clears a failed dispatch; `{dismiss: true}` clears the ended run's follow-ups flag; `GET` reads it counted; anything else in the body is a 400. A run left with only tickets blocked by ones it doesn't run is flagged as standing still — Stop it. 409 for other project types, a run already on, or no open ticket. Shown on the project's strip and on **Running**

## Grill Figure-outs

**The request:** grill a plan's Figure-out tickets one after another; how far the queue has got; stop it

**Use:** a plan project's **Grill Figure-outs** button (`POST /api/projects/:id/figure-out-run`, no body): the plan's open Figure-outs, one grilling session at a time in key order on `/jplan TICK-n` — auto mode with `queue: 'figure-out'` (the `figure-out` row of `QUEUE_POLICY`); a stopped session is the grilling asking you (the Running card flags it), a gone one's ticket is held for you and the queue moves on; `{stop: true}` ends it after the grilling in flight; 409 on every other project type. `GET …/figure-out-run` reads it

## Produce outcome

**The request:** produce a research project's outcome — the summary, PRD, plan or build its outcome instruction asks for

**Use:** the research project's **Produce outcome** button: a confirmation first (`GET /api/projects/:id/outcome` — the instruction verbatim, the findings documents it reads, the tickets still open or never run, the build tickets still open its questions were copied up from with each copy's findings document, the model), then `POST /api/projects/:id/outcome {confirm: true}` dispatches one Opus 5.6 high session (prompt kind `research:outcome`, role `research-outcome`) that makes what the instruction asks for, amends each of those build tickets (`POST …/outcome/amend {ticket, comment, description?, acceptanceCriteria?}` — a comment linking the findings, description/criteria only when sent, never status, labels or blockers; not on a build marked done) and reports `POST …/outcome/report {session?, summary, documents, projects}` (only a report naming the session out clears its mark and links projects into a graph); each report is kept on the project and listed on its Overview tab — a later outcome adds to them. Whatever it creates is created and nothing more. 409 while a research run is on, while an outcome session is out, with no outcome instruction or no findings document; `DELETE …/outcome` cancels. A card on **Running** while it is out

## Graph run

**The request:** run a whole graph hands-off — each build started when those before it have shipped, side by side behind a contract; where it stops; what holds a pull request back; a fix that must go into the builds below

**Use:** the graph page's **Run graph** (`POST /api/graphs/:id/run` — `{planner?: 'runplan' | 'loop', slot?, second?}` starts, `{stop: true}`, `{continue: nodeId}` past a stop, `{retry: nodeId}` on a hold, `{checked: nodeId}` once a release's cut is checked, `{mergeDown: nodeId}`; `GET` reads it). It asks before it starts and never after: with open HITL tickets on the builds it will still start, one session (skill `jgraph-questions`, prompt kind `graph:questions`) first asks the operator in its pane what words can settle, writes each answer on its ticket and makes it AFK, and reports (`GET`/`POST /api/graphs/:id/questions`); the first build starts on that report. Skipped and hands-on tickets stay HITL, a session gone without a report holds the run with Retry, and an answered ticket that a build's ready run plan doesn't hold is added at the plan's end, with the work that waited behind it. Then each build is entered, cut or synced from its upstream, given the run's slot (picked in the Run graph modal, kept from the first build to the last), planned by one `/jrunplan` session (no gate — only the operator adds one — and a HITL ticket left out unless it blocks AFK work) and started, then runs as its own run — final review, push, stacked PR; nothing merges to the default branch. A **contract** build (it holds a `contract:approval` ticket) writes the shared interfaces with stubs; its **lanes** wait for the operator to approve it (the strip's **Approve**), then all start; a **convergence** build, after several others, has each lane's pull request merged into it on GitHub before its own tickets fit them together. A contract and its lanes go out in the convergence's pull request. A `verify` or `risk` cut, or an open `release:check` ticket, holds that pull request (a draft that says why, until **Checked** or the ticket is finished) and never a build. How to cut them: `to-jticket` → reference/contracts.md. The run stops after a build that ended without a push or left an AFK ticket open, or after one that left a HITL ticket open that an AFK ticket of a later build is blocked by (the jButton section's rule, asked over the builds still to come; the stop names both tickets), or before a build whose own AFK ticket is blocked by one still open further up. Any other open HITL ticket is only told (a review's advisory notes aside): the graph goes on, and a late fix is merged down. At most four builds run at once, each other slot taken only while it is needed, and eight ticket sessions over every run; one with no slot yet waits and starts by itself; a build whose upstream builds share no build is never started. Merge-down: a build that ships again is merged into every build below, each gated in full and pushed once green. See reference/api.md → Graph runs

## Contract

**The request:** settle what a contract build says, change an answer, approve the contract

**Use:** the build's **Contract** tab (`/projects/KEY?tab=contract`), for the operator; a session never answers for them. A HITL ticket labelled `contract:decisions` holds the decisions and blocks the build's AFK tickets. When a run gets there one session (skill `jcontract`, prompt kind `contract:write`) prepares the page (`PUT /api/projects/:id/contract`) and the operator is told once it is ready; with no run on, the tab's button sends it (`POST …/contract/prepare`). The session stays while the operator decides: what they type may be an answer, a question it replies to, or an objection it rewrites, adds or proposes to leave out a question for (`POST …/contract/reading`). The last answer closes the ticket and puts the answers into the build's tickets under **Settled by the operator**; agents then write the code, and **Approve** on the tab closes the `contract:approval` ticket and starts the lanes. An answer changed after that files one `contract:change` ticket and reopens the approval

## Decision register

**The request:** what counts as high risk here, how work is cut into builds — decisions the operator already made

**Use:** the codebase's **decision register** (Codebase settings; `GET`/`POST /api/projects/:id/register`, `GET`/`POST`/`PATCH`/`DELETE /api/repos/register?repo=[&key=REG-n]`): planning sessions read it before they ask and record what the operator newly decides. It informs the question, never answers it — risk is always asked

## Graphs

**The request:** cut large work into builds, one per capability, handed research → plan → builds; how projects lead into each other and what each delivered; why a build is its own; **Move on** to the next one

**Use:** jTicket **Graphs** (`/graphs` menu, one graph at `/graphs/G-n`): stored, hand-built graphs of research/plan/build nodes (proposed ones have no project yet; a research outcome's plan or build joins after its research node, a graph made around the research if it sat in none). A graph takes no new review or plan-review node (a save adding one is a 400; an older graph's, G-2's among them, still load) — a build is reviewed whole by its own run's final review, which the briefing after it reads as its verdict. `GET /api/graphs?repo=`, `GET /api/graphs/G-n` (a member project key works too); no hard gates — a briefing with warning `flags` before each node, and Move on (`POST /api/graphs/:id/nodes/:nodeId/enter`) starts nothing and no upstream holds it back; its one refusal is a proposed review node an older graph still holds (409)

**Graphs** (`/graphs`) — how a large piece of work is cut into builds, one
per capability (a capability stands alone: one sentence with no "and", one
walkthrough; line count never decides a cut), and handed along. Every cut
between two builds has a reason on its edge — `depends`, `improvement`,
`verify` (production verifies the earlier build first) or `risk` (a step of a
high-risk change, the operator's call) — and the last two hold the later
build's pull request until the operator has checked. A stored graph (`G-n`) of
research, plan and build nodes joined by directed edges, any mix, a project in
at most one node; a **proposed** node has no project yet. A graph takes no
new review or plan-review node (a save that adds one is a 400) — a build is
reviewed whole by its own run's final review; an older graph's review nodes
(G-2's) still load, draw and save. Each node shows its
project's progress and outcome report, and each build its open HITL tickets
(how many, and their keys — also on the build's page and in its roll-up PR's
**Still to walk** section) and its slice size (a fact; no size is flagged). **No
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

## Ticket plan

**The request:** turn a finished plan into build tickets and a proposed graph; ready the builds to start

**Use:** a Plan project's **Ticket plan** tab: **Draft ticket plan** dispatches `jplan-to-jtickets` (spec doc citing the plan's decision docs, draft tickets with `plannedFor` each naming the decision docs it implements, proposed build nodes only — one per capability, each cut recorded with its reason (`depends`, `improvement`, `verify`, `risk`) after asking the operator which changes are high risk, no Review or Plan review node; a Figure-out still open is left out and named in the report back); the plan's own review (the plan review row) runs before **Approve**, which warns — never refuses — when it is missing, out or stale, then makes the build projects, moves the drafts in and readies them — branches cut, an ADR per decision doc on each build that starts now; each takes its slot when its run starts (`POST /api/projects/:id/ticket-plan/approve`; `…/ticket-plan/ready`)

**Ticket plan** (Plan projects' tab) — **Draft ticket plan** runs one Fable
5.2 `/jplan-to-jtickets` session: the spec as a doc, draft build tickets on
the plan (`plannedFor` = a proposed build node; record-only, off the
frontier), and the proposed builds — builds only, no review nodes — in the
plan's graph. The plan then reviews its own spec and ticket plan (below).
**Approve** warns, never refuses, when that review is missing, out or
stale; it creates the build projects and moves the drafts in, then readies
them (branches cut, ADRs committed; each build takes its slot when its run
starts); it starts no build and enters nothing.

## Research projects

**The request:** research projects — a brief, research questions as tickets, an outcome the operator chose

**Use:** a **Research** project (mode `research`; made from a primed conversation with skill `to-jresearch` — user-invoked: outcome instruction, one `research` ticket per independent question, created on the operator's approval, nothing started — or `POST /api/projects {mode: "research", repo, title, research: {outcome}}` — the repo is required; `PATCH … {research: {outcome}}` changes the outcome instruction; nothing moves into or out of the mode). Listed on the **Research** page (`/research`); its findings documents read on its **Docs** tab; no branch, Diff, Pull requests or Review tab. Its tickets' hand-off is `/jresearch TICK-n` (prompt kind `research`): read-only in the main checkout, one findings document on the project tagged `research` and recorded on the ticket (`PATCH /api/tickets/:id {findingsDoc: "DOC-n"}`) — done is 409 until that document passes the sources check (the skill's `scripts/check-findings.ts` runs it first; a gone session's ticket that fails it is left open, not closed), follow-ups filed with `POST /api/tickets {title, followUpOf: "TICK-n"}` (labelled `research:follow-up`); never `/jimplement`, no auto mode (409); ledger role `research`

**Research projects** (`/research`) — mode `research`: a brief, one research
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

## Plan review

**The request:** review a plan before it is built — spec against the code, missing decisions, each build one capability cut for a named reason

**Use:** the plan's **Ticket plan** tab (or its Review tab) → **Start review** (`POST /api/projects/:id/reviews` on the plan): one agreement review of the plan — no diff — with each reviewer on `jplan-review`; agreed findings are HITL `decision` tickets on the plan; `GET /api/projects/:id/ticket-plan` carries the review's state and Approve warns (never refuses) when it is missing, out or stale. Plan review projects (mode `planreview`) are retired

**A plan's own review** — a plan reviews its own spec and ticket plan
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

## Send back (retired)

**The request:** send review findings back to where they get fixed

**Use:** retired — **Send back** no longer exists; old `review:sent-back` tickets and `ticket.sentBack` links still show on the Review tab. Every review files its findings where they get fixed: a build's Review tab and its run's final review on the build, a PR review on its PR review project, a plan's own review on the plan (as HITL `decision` tickets)

**Send back** — retired. Every review files its findings where they get
fixed: a build's Review tab and its run's final review on the build, a PR
review on its PR review project, a plan's own review on the plan. What was
sent before keeps its `review:sent-back` label and `ticket.sentBack` link.

## Analytics

**The request:** how long tickets take / what they cost, per ticket, project or across projects; verification time, whole-suite vs filtered runs, orchestrator overhead

**Use:** project **Analytics** tab (`GET /api/projects/:id/analytics`) and the **Analytics** page (`/analytics`; `GET /api/analytics?repo=&from=&to=&rows=1`) — passive, read off claude transcripts via the session ledger; `POST /api/analytics/backfill {project?}` adds older sessions

**Analytics** (`/analytics`, and a project's Analytics tab) — session
timing and cost per ticket, measured passively: dispatches run claude with
`--session-id` and log it to `.data/jticket/sessions.json`; the transcript
under `~/.claude/projects/` is parsed for duration, research → first edit,
verification runs (category + whole/filtered scope), PR time and token
cost. Orchestrations are measured whole and per inner ticket. Agents report
nothing; `POST /api/analytics/backfill` matches older transcripts to tickets
and measures the stored sessions again with today's rules.
The verification figures link to Gate health, which reads the same runs per gate.
A command that runs several gates counts as a run of each: they share its time
evenly (`call` on the run keeps the call's measured start and span). A run, of
one gate or several, whose own exit or summary the command never showed has no outcome: `./tnt check | tail -5` exits
with the tail's. `./tnt check > c.log 2>&1; echo "check $?"` shows it.
Of a long output the first and last 6000 characters are read: an exit or a red
summary there counts, a green summary only with a green exit, as a red one may
be in the part left out. Vitest's `Tests` line alone (`… | grep "Tests "`)
says a run failed, never that it passed: a file that failed to load has no tests.

## Gate health

**The request:** what is wrong with a codebase's gates — flaky tests, timeouts, broken environments; report a flake; how often each gate is red, how long it takes, wasted runs, late catches; the retry rule

**Use:** the **Gate health** page (`/gate-health`; sidebar badge = unsolved issues): the gate issue register (`GI-n`; `GET /api/gate-health?repo=`, `POST /api/gate-health/issues` = `jt flake`, `POST /api/gate-health/issues/fixed` = `jt flake fixed`, `PATCH /api/gate-health/issues/:id {dismissed}`, `POST /api/gate-health/issues/:id/ticket {project}`), the figures per gate and the recent runs (`GET /api/gate-health/figures?repo=&days=`), the machine lock, and a monitor's pass (`POST /api/gate-health/passes`). Kinds flake, timeout, infra, failing, never-green, recurring-cause, caught-late; statuses open, filed, fixed, dismissed. The retry rule is `/jimplement`'s; a ticket hand-off that runs the checks without it says the rule itself. Detail in `reference/api.md`

**Gate health** (`/gate-health`) — what is wrong with a codebase's gates and
how each runs. A register of gate issues (`GI-n`: flaky tests, timeouts,
broken environments, tests a monitor found failing, and derived ones — a
gate never green, a recurring lint rule or type error, a gate caught late
at merge sweeps), each kept once by fingerprint with a sighting per
occurrence; statuses open, filed, fixed, dismissed, read never stored; the
sidebar's number is the unsolved ones. Sessions report with `jt flake` and
`jt flake fixed`, merge sweeps in `verify.flakes`. Every ticket session follows **the retry
rule** — rerun the failing test's file alone up to three times, unless the
codebase's gate does that itself and prints a verdict, which then stands; a pass is a
flake to report, still failing is a real failure to fix inline (a sweep
fixes nothing). `/jimplement` states it and reads the known flakes itself; a
hand-off that runs the checks without that skill says the rule and names them. Above the
issues, a row per gate (red rate, durations, wasted runs, late catches, top
causes), then the last 50 runs joined to the machine lock, and the lock.
Detail in `reference/api.md`.

## Harness capture

**The request:** how a run went and what got in the way — nudges, pauses, forced closes, tool errors, refused API calls, human interventions, which ticket a review finding came from

**Use:** **harness capture** (no page yet; mechanical, kept in `.data/jticket/harness/`): the run journal `GET /api/harness/journal?project=&run=&kind=`, runs and their snapshots `GET /api/harness/runs` / `GET /api/harness/runs/:id`, session digests with friction `GET /api/harness/sessions?project=&repo=&role=&harness=&full=1`; `POST /api/harness/capture {force?}` freezes what is ready now

## Mark done and the retro

**The request:** mark a project done / reopen it; a retro over how its sessions went

**Use:** the project header's **Mark done** (`POST /api/projects/:id/done {retro?}`, `DELETE` reopens): stamps `project.doneAt` — done whatever its tickets say; the mark is the only way a project is done: an unmarked one whose tickets are all finished waits under its type page's **Recently finished**, each row with its own Mark done — and launches the **retro**, one Opus session on the global `/retro` skill (prompt kind `retro`) that reads the project's sessions via the harness capture and reports findings (`POST /api/projects/:id/retro/findings`), shown on the project's **Retro** tab. Rerun `POST /api/projects/:id/retro`, cancel with `DELETE`. Each finding is kept once in the **retro backlog** of its **owner**, the codebase that must make the fix (`RF-n`; the report names it as `owner`, else it is the project's own codebase; matched by the `matches` key the session sends, whoever owns the finding, or by fingerprint within the owner, one the operator moved away from it included, an unfixed one before a fixed one; a repeat adding a sighting instead of a duplicate), listed on the owner's **Retros** page (`/retros`, whose second, folded section lists what the codebase's own retros reported for other codebases, each with its owner and status; `GET /api/retros?repo=` what that codebase must fix, plus `reportedForOthers`, `?project=` every codebase's findings and the owners a retro can name, `?findings=RF-n,…` the ones named; short rows, `&full=1` for whole entries with their detail, suggestion and evidence), filed as a ticket by the operator (**File as ticket**, `POST /api/retros/:id/ticket {project, agency?}`), alone or several as one ticket (tick them on the page, then **File as one ticket**, `POST /api/retros/ticket {findings: ["RF-n", …], project, agency?}`: one owner for all, on a project of that codebase, none of them filed or fixed; a retro never files or proposes a ticket), linked to any ticket that exists (`PATCH /api/tickets/:id {retroFindings: ["RF-n", …]}`, the whole list; a finding has one ticket at a time, and finishing the ticket marks every finding it lists fixed), dismissed (`PATCH /api/retros/:id {dismissed}`), or given another owner with the page's **Change owner** (`PATCH /api/retros/:id {owner}`; 409 while its ticket is open or when that codebase has the same finding unfixed; later reports never move it back). A **fixed** finding opens again when a report matches it and names a `session` in jTicket's ledger that started after its ticket finished; the retro names one only when it judges that the session ran with the fix (a ticket finishes when it merges into its build's branch, so other sessions can still run the old code), and with none named the finding stays fixed and the sighting is counted. It then shows **Came back**, with the old ticket and the date of the fix (`cameBack`), and can be filed again; a dismissed finding stays dismissed

## Monitors

**The request:** watch what a codebase runs on, or the code itself — "check Sentry / the droplets / the scanner", "run the monitors", a codebase hygiene check

**Use:** the **Monitors** page (`/monitors`): a per-codebase **monitor** (`MON-n`) holds a recipe for one repeatable, read-only check. **New monitor** (`POST /api/monitors {repo, purpose, name?}`) + **Set up** (`POST /api/monitors/:key/setup`) dispatch a Fable 5.2 session on `jmonitor-setup` that explores the codebase, proves the check and PUTs the recipe (`PUT /api/monitors/:key`); **Discover** (`POST /api/monitors/discover {repo}`) proposes them. **Run** (`POST /api/monitors/:key/runs`) makes a **monitor project** (mode `monitor`) and dispatches an Opus 5.6 high session on `jmonitor-run`, which reports to `POST /api/projects/:id/monitor-run/report`; findings are record-only tickets there, marked new or recurring against the run before and tagged with the **priority** the run triaged them as (`priority:critical | high | medium | low`). **Move to build** (the run's banner; `POST /api/projects/:id/monitor-run/promote {level, title?}`) makes a new build project and files the findings at a level and up — critical only, high and up, medium and up, all — on it as tickets (never into a project that already exists); the findings stay on the run as its record. Manual runs only

**Monitors** (`/monitors`) — per-codebase, read-only checks of a service
the codebase depends on or of its own code. A setup session writes each
one's recipe; every run is its own record-only monitor project whose
findings are tickets marked new or recurring. Detail in `reference/api.md`.

## Fleet

**The request:** see or drive a codebase's local dev environments — what's running where, restart a dev server, tail logs, which project lives in which environment, leftover worktrees; which test suite holds the machine lock, what waits, how long suites take

**Use:** the **Fleet** page (`/fleet`): a codebase answers a small contract, its **fleet record** (`GET /api/fleet/contract`; `PUT /api/fleet/record?repo= {state, run?, locks?, notes?, sources?, verified?, author?}`, written by the `fleet:setup` session — Codebase settings → Fleet, `POST /api/fleet/setup?repo= {prompt}`): `state` prints the environments as JSON (children one level, free places, the actions valid now), `run` performs one action. `GET /api/fleet?repo=` is the fleet now, each environment joined to its project or ticket by branch, with `flags` for leftovers; with no record it is introspected from git worktrees and compose containers, read-only. `POST /api/fleet/run?repo= {env, action, params?}` runs an action (JSON body; one at a time per root environment; `DELETE /api/fleet/run?repo=&env=` stops it); `GET /api/fleet/logs?repo=&env=&source=&tail=` streams a log source (`&follow=0` for the tail as text; `source=job` is the last action's output). An optional `locks` command lists the codebase's verification locks — holder, its step, waiters — summed up on the page in one line that leads to Gate health's machine lock section (`/gate-health#locks`; `/fleet?locks=1` redirects there), and sampled every 5s into a history of runs: `GET /api/fleet/locks?repo=&days=` (per lock and command: typical, slow, spread, wait, per step). Detail in `reference/api.md`

**Fleet** (`/fleet`) — the codebase's local dev environments, live: what
runs where, the project or ticket each belongs to, their logs as streams,
and the codebase's own commands as buttons. Driven by the codebase's
**fleet record** (two commands it answers, and an optional third, `locks`:
who holds the machine's suite lock, who waits, how long suites take — shown
on Gate health's machine lock section); with none, a read-only view of git
worktrees and compose containers. Detail in `reference/api.md`.

## herdr bridge

**The request:** herdr reflecting jTicket and back — what a pane or workspace works on, herdr's sidebar showing tickets, phases and what needs me, jump to what's waiting, make a hand-started claude session a project, the herdr plugin and theme

**Use:** the **herdr bridge** (spec DOC-92, herdr ≥ 0.9.5): jTicket mirrors each watched herdr session live over its socket and writes its state back as pane/workspace metadata tokens and agent views; panes join the session ledger by claude session id, never by label. `GET /api/herdr` is the mirror (`sessions`, `untracked`, `bridge`); the `jticket` herdr plugin (`apps/jticket/herdr-plugin`) calls `POST /api/herdr/hello`, `GET /api/herdr/context`, `POST /api/herdr/open`, `POST /api/herdr/next-waiting`, `POST /api/herdr/view`, `GET /api/herdr/inbox` + `POST /api/herdr/inbox/act`, `GET`/`POST /api/herdr/track`. `./jsuite herdr` (also asked by `./jsuite setup`) links the plugin and applies the jTicket theme to herdr and Ghostty, each optional

## Notifications

**The request:** be told when something happens — macOS notifications for tickets starting and finishing, a run waiting on a HITL ticket or a gate, a pause, a run ending, claude asking a question

**Use:** the **Notifications** page (`/notifications`): switches per kind (`GET`/`PUT /api/notifications {enabled?, sound?, kinds?}`) and a test button (`POST /api/notifications/test`). The server sends them, tab open or not, from the store's own saves (`server/utils/notify.ts`, rules `app/utils/notifications.ts`) and from herdr agents that sit `blocked`; delivered by a small notifier app the server builds (`apps/jticket/notifier`, jTicket's name and logo, a click opens the ticket or the asking herdr pane), with `osascript` as the fallback. Live jTicket only — a sandbox sends none

## Verification ceiling

**The request:** never run a whole test suite in a codebase — how heavy the checks jTicket runs there may be

**Use:** Codebase settings (`/codebase`) → Verification: `verifyCeiling` `light` (`PATCH /api/repos?path= {verifyCeiling: "light"}`) holds every merge sweep, gate sweep, merge-down and ticket hand-off to lint, typecheck and the changed tests; the worktree guide says what those commands are, and the worktree kickoff asks for both

**Codebase settings** (`/codebase`) — prompt overrides (ticket → project →
codebase → global → built-in), the **worktree guide** (agents take its
cheapest fitting form, slim/test-only, and tear down once the PR is open),
and **Verification**: the most any check may run there (`verifyCeiling`,
`full` or `light` — `light` = lint, typecheck and the changed tests, never
a whole suite, in every sweep, gate and hand-off). Its verification rules
teach Analytics and Gate health the codebase's own runners, and `requiredInAuto`
names the whole-suite commands it asks for before every PR (never "wasted").

## Worktrees

**The request:** worktrees — how a codebase makes/sets up/tears down worktrees; connect an integration branch to one

**Use:** Codebase settings (`/codebase`) → Worktrees: kickoff dispatches `worktree:kickoff`, the agent PUTs the guide to `/api/repos/worktree?repo=`; Connect worktree dispatches `worktree:connect` → `POST /api/projects/:id/worktree` (re-checked against `git worktree list`). Every worktree consumer GETs the guide first

## Deploys

**The request:** pre-deploy and post-deploy work, "did that deploy go out", what a deploy shipped, release notes, why an audit won't start; check whether a suspected bug is real before a deploy

**Use:** jTicket's **Deploys** page (`/deploys`). Each codebase has two **standing projects** — **Pre-deploy** and **Post-deploy** (builds marked `standing`; `POST /api/projects/standing {repo}` get-or-creates them; never done) — where the codebase's audit and every run's out-of-scope review findings file, the filing session choosing which. A ticket labelled `reproduce` dispatches `jreproduce` (failing test + verdict, never a fix; a proved bug stays open as the fix ticket). A **deploy** (`DEP-n`) is one audited window: the audit opens it with `POST /api/deploys {repo, head, base?}` — 409 while the last one is unanswered or post-deploy tickets due from a deploy that went out are still open — and the human answers it, `POST /api/deploys/:key/mark {deployed}`. Gone out: Post-deploy's open tickets become due, and two sessions start — `jdeploy-inspect` (read-only; what production runs, the due tickets) and `jrelease-notes` (one `release-notes` doc from `GET /api/deploys/:key/changes`). `mode: predeploy` is retired (400); `POST /api/deploys/fold-in {repo}` folds old audit boards and `… follow ups` projects into the two. Endpoints in `reference/api.md` → Deploys

**Deploys** (`/deploys`) — a codebase's standing **Pre-deploy** and
**Post-deploy** projects, its deploy records (`DEP-n`), the audit's door,
the inspection and the release notes; `reproduce` tickets (`/jreproduce`:
failing test + verdict `reproduced`/`flaky`/`not-reproduced`/
`already-fixed`/`invalid`, no fix). Endpoints in `reference/api.md` →
Deploys.

## Share / sync

**The request:** share/sync a jTicket project with a coworker

**Use:** the project page's Share panel; one-time setup `packages/relay/wizard.sh`

**Share/sync** — pull-only snapshots over Supabase Realtime Broadcast,
sealed end-to-end; 2-hour capability links; every pull approved in the
serving side's UI; peer-owned entities read-only, never dispatchable.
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
