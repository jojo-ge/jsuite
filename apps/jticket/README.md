# jTicket

A lean, local task tracker — **projects** and **tickets** with title,
description, acceptance criteria, and blocked-by edges — plus **docs**, draft
Confluence-style pages. It is **not connected to Jira or Confluence** and has no
relation to them. It exists so LLM skills (e.g. Matt Pocock's `to-tickets`, or the
local `to-jdoc`) can author a breakdown or a document *locally first*, for you to
review and edit before you author anything to Jira/Confluence by hand.

Built with Nuxt 4 + Nuxt UI 4. Data lives in a single human-editable JSON file at
`.data/jticket.json`.

## Run

```bash
pnpm install
pnpm dev          # http://localhost:43000
```

`pnpm build && node .output/server/index.mjs` for a production run.

## Checks

```bash
pnpm typecheck    # vue-tsc over the app, the server and the specs; green is exit 0
pnpm test         # the unit suite; several runs may go at once on one machine
```

The gate is `./jsuite verify` at the repo root, which runs these two and the
rest; `./jsuite verify --light [spec…]` is its light form, and
`./jsuite verify --only <step,…>` reruns named steps (the root `CLAUDE.md`,
Verification).

`pnpm typecheck` checks three TypeScript projects side by side
(`scripts/typecheck.mjs`): the app's and the server's, which Nuxt generates, and
the specs' (`tsconfig.specs.json`).
It runs the workspace root's `vue-tsc`, so it works from any
worktree that has its `node_modules`, and generates `.nuxt` when there is none.
It does not refresh one that is there: after adding an auto-imported file in a
worktree, run `pnpm exec nuxt prepare` first. The `[Vue] Resolve plugin path
failed: vue-router/volar/…` block it prints is noise, not a type error.

Each `pnpm test` keeps its stores in a temp folder of its own, removed when the
run ends (`tests/setup/`).

## Pages

| Route | What it shows |
| --- | --- |
| `/` | **All projects**, the homepage — every research, plan and build project as one list on the type pages' layout (`ProjectTypePage.vue`, `mode="all"`), each row naming its type; reordering here moves a project through the whole saved order |
| `/prompts` | **Prompts** — the suite-wide hand-off prompt defaults every codebase and project inherits and can override |
| `/codebase` | **Codebase settings** — the selected codebase's worktree guide (how it does worktrees, and the branches connected to one) and its prompt overrides |
| `/fleet` | **Fleet** — the selected codebase's local dev environments: what runs where, the project or ticket each belongs to, their logs as live streams, and the codebase's own commands as buttons (see **Fleet** below) |
| `/research` · `/plans` · `/builds` | A page per project type, one shared layout (`ProjectTypePage.vue`): **Up next** in the manual order (reordering moves a project only among its own type), **Recently finished** with Mark done, the **Backlog** of hidden projects, **Done**; a project with a run on is marked Running and links to its card on `/running` |
| `/running` | **Running** — a card per project with a run on, any type: auto mode or a run plan, a research run or outcome session, a review out, a plan-build / ticket-plan / retro session, tickets launched by hand (`runSource` in `app/utils/projectRuns.ts`); the ones waiting on you first |
| `/deploys` | **Deploys** — the selected codebase's standing Pre-deploy and Post-deploy projects, whether an audit can start, the deploy waiting for its answer, and every deploy on record with its due tickets, inspection and release notes (see **Deploys** below); `/predeploy` redirects here |
| `/monitors` | **Monitors** — the selected codebase's repeatable checks of its services and its code: set up, run, and each one's runs (see **Monitors** below) |
| `/projects/PROJ-1` | Project detail — the board (frontier cards with their hand-off and herdr buttons), overview, docs, pull requests, agents and loops tabs; the back link goes to its type's page. `/projects` itself redirects to `/` |
| `/docs` · `/docs/DOC-1` | Docs list and a doc's block document |
| `/graphs` · `/graphs/G-1` | **Graphs** — a menu of the codebase's graphs of research, plan, build and review projects, a card each; a graph's own page draws it, and a node opens its briefing and Move on (see **Graphs** below) |
| `/api-guide` | Full HTTP API reference, live in the app |

## Data model

- **Project** — `{ key: "PROJ-1", title, description, mode, repo, integrationBranch }`. Top-level grouping; contains tickets.
  - `mode`: `standard` (plain tracker) · `plan` (see **Plan mode** below — the `description` *is* the map body) · `todo` (a codebase's todo list, one per repo) · `predeploy` (retired — a new one is a 400; a codebase's audit files into its standing Pre-deploy project, see **Deploys** below; one stored before loads as an audit board) · `prreview` (one GitHub PR, reviewed) · `planreview` (retired — a new one is a 400; a plan reviews its own spec and ticket plan, see **Plan review** below) · `research` (research questions as tickets, always in a codebase — `research: { outcome }`, the free-form outcome instruction; `app/utils/research.ts`). The two review modes are record-only and live on the Reviews board. The UI shows the mode as the project's **type** and calls `standard` **Build**, `prreview` **Review** and `planreview` **Plan review** (wording only — `app/utils/projectType.ts`). The mode picks which prompt a ticket's herdr hand-off fires — `/jimplement`, `/jplan`, `/jreproduce`, `/jresearch` (a research ticket: read-only, one findings document, no branch or PR; the jButton and run plans refuse research projects, which run with **Run research** — see **Research projects** below).
  - `repo` / `integrationBranch`: the optional GitHub link — see **GitHub** below. Both `""` when unset.
  - `integrationBase`: the branch the integration branch was cut from and the roll-up PR targets — `""` = the repo's default branch, or another build's integration branch when this build is **stacked** on it (see **Graphs** below).
- **Ticket** — `{ key: "TICK-1", title, description, acceptanceCriteria[], type, status, projectId, assignee, labels[], resolution, blockedBy[], completedAt }`
  - `projectId`: the parent project; `null` = backlog
  - `type`: the kind of work — `story` (user-facing slice of value) · `task` (technical work) · `bug` (something broken) · `review` (review code/PR/doc) · `verification` (confirm something works — QA, acceptance, post-deploy check) · `research` (investigate; output is knowledge) · `decision` (a choice to make/grill out) · `docs` (write/refresh documentation). With no `type`, mode labels / the project mode pick one: `review:finding` / predeploy projects → `bug`, else `task`.
  - `status`: `todo` · `in_progress` · `done`
  - `assignee`: free-form name of who is working on it — agents self-assign by name; `""` = unassigned. Filter with `GET /api/tickets?assignee=<name>`. In plan terms, the assignee **is** the claim.
  - `labels`: free-form strings, plus the **tags**: exactly one of `afk` (agent-runnable) or `hitl` (needs a human; gets its own herdr tab) — the server adds `afk` when neither is sent — and optional `prototype` (throwaway work that must never ship; combines with any type). Filter with `GET /api/tickets?label=<label>`. Legacy writes (`"type": "AFK"|"HITL"`, `wayfinder:<sub-type>` labels) are still accepted and folded into this shape; `./jsuite setup` migrates stored tickets.
  - `resolution`: the answer recorded when the ticket resolves (GFM markdown); `""` until then.
  - `blockedBy`: ids of tickets that must finish first
  - `completedAt`: ISO timestamp of when the ticket last became `done`; `null` while unfinished. **Set by the server on the status change, never by the caller** — PATCHing it is ignored. Re-saving an already-done ticket keeps the original stamp, so fixing a resolution doesn't move it up the `?finished=true` order; moving a ticket out of `done` clears it, and moving it back stamps afresh. Tickets finished before the field existed were backfilled from `updatedAt`.
  - `plannedFor`: on a Plan project's ticket-plan **draft**, the id of the proposed build node it will move into; `null` on every other ticket. A draft is off the frontier and never dispatched.
  - `sentBack`: on a review finding sent back while Send back was offered (it is retired), `{ ticketId, ticketKey, projectId, at }` — the ticket it became (on a plan review's plan; on a build for older PR review findings).
  - `findingsDoc`: on a research ticket, `{ docId, docKey, documentKey, url, at }` — the findings document its `/jresearch` session published on the project (tagged `research`), set with `PATCH {findingsDoc: "DOC-n"}`; `null` otherwise. A research ticket can't be marked done until this document passes the sources check (409 otherwise — `findingsGate`).
  - `followUpOf`: on a follow-up research ticket, `{ ticketId, ticketKey }` — the ticket on the same research project whose findings led to it (`POST {followUpOf: "TICK-n"}`; labelled `research:follow-up`); `null` otherwise. Both are cleared when a ticket moves out of its project (`app/utils/researchTickets.ts`).
  - GET responses also attach derived booleans **`blocked`**, **`claimed`**, **`frontier`** (never persisted). `frontier` means takeable *here*: on a shared project a ticket the peer owns, or one mid-ownership-transfer, is read-only and undispatchable on this machine, so it never reads as frontier.
Every `description` / `resolution` field is **plain GFM markdown** and is
rendered as such in the UI (via the shared `@jsuite/documents` renderer). Card
summaries are the exception — they show a flattened plain-text preview so the
line clamp stays honest.

- **Graph** — `{ key: "G-1", title, description, repo, nodes[], edges[] }`: plan,
  build and review projects passed along in order. See **Graphs** below.

- **Ids** — every record above also has an `id`, a bare UUIDv7
  (`server/utils/ids.ts`) that stored references use; the key is for people.
  Every `:id` route takes either, and an id from before the UUID migration
  (`tick_…`) still resolves through `.data/jticket/id-migration.json`.

- **Known repo** — `{ path, slug, defaultBranch, lastUsedAt }`. Not a tracker
  record: the list of clones jTicket has been pointed at, so setting up the next
  project is a click. See **GitHub** below.

- **Doc** — `{ key: "DOC-1", title, documentKey, projectId, labels[], status }`.
  A tracker record wrapping a **block document** in the shared jSuite document
  system (`@jsuite/documents`; files in the root `.data/jexplain/` pool, which
  the reader at `/e/<documentKey>` renders and the library at `/e` lists).
  Shown at the top of the board and at `/docs/DOC-1`.
  - Content is authored as **blocks** (prose, callout, code, diff, chart, image,
    steps, compare, timeline, takeaway + glossary — the vocabulary the
    `j-explain` skill documents).
    `POST /api/docs` with `blocks` creates the document; `documentKey` links an
    existing one; `PATCH` with `blocks` rewrites it (notes survive). Full
    reference at **/api-guide** in the running app.
  - `status`: `draft` · `ready`
  - Images are `image` blocks — `{ type: "image", file }` (a local path) or
    `{ type: "image", base64 | dataUrl, name }` (inline bytes); the server copies
    them into `.data/jexplain/media/<documentKey>/` and serves them at
    `/api/media/<documentKey>/<file>`. The doc page's
    **Add image** button (or a paste / drop onto the page) appends one.

- **Images in ticket markdown** — descriptions, resolutions, comments (and
  project descriptions) render GFM, so a picture is `![alt](/attachments/<name>)`.
  Upload with `POST /api/attachments` — `{ name, base64 }` (bare base64 or a
  data: URL; `dataUrl` is a synonym) or `{ file, name? }` (a local path) — and
  embed the `markdown` it returns. In the UI, paste or drop an image into any of
  those fields, or click **Attach image**. Files live in
  `.data/jticket/attachments/`, outside the document pool (a document's
  `/api/media` paths can't reach them — hence image blocks for docs). Same name overwrites; the UI prefixes a timestamp.

## HTTP API

See **/api-guide** in the running app. Summary:

| Method | Path | Purpose |
| --- | --- | --- |
| GET/POST | `/api/projects` | List / create projects (a new project names its `mode` — no mode, or an unknown one, is a 400 naming the modes) |
| GET/PATCH/DELETE | `/api/projects/:id` | Read / update / delete a project (id or key) |
| GET/POST | `/api/tickets` | List (`?projectId=`, `?status=`, `?finished=true`, `?since=`) / create tickets |
| GET/PATCH/DELETE | `/api/tickets/:id` | Read / update / delete a ticket (id or key) |
| POST | `/api/import` | Bulk-create a whole breakdown at once |
| GET/POST | `/api/docs` | List (`?projectId=`, `?status=`, `?label=`) / create docs |
| GET/PATCH/DELETE | `/api/docs/:id` | Read / update / delete a doc (id or key) |
| GET/POST | `/api/attachments` | List / upload attachments (`{ name, base64 }` or `{ file }`) for ticket markdown |
| GET | `/api/stream` | SSE — one message per store revision (see **Live updates**) |
| GET/POST | `/api/projects/:id/research-run` | A research project's **Run research**: no body starts a run over every open ticket (`/jresearch`, 4 at once); `{stop}`, `{retry}`, `{dismiss}`; GET counts the run (see **Research projects**) |
| GET/POST/DELETE | `/api/projects/:id/outcome` | **Produce outcome**: the confirmation (GET), `{confirm: true}` dispatches the one outcome session, DELETE cancels; it reports to `…/outcome/report` and amends the build tickets its questions were copied up from through `…/outcome/amend` |
| GET/POST, GET/PATCH/PUT/DELETE | `/api/graphs`, `/api/graphs/:id` | Graphs: list (`?repo=`) / create; one graph (id, `G-n` or a member project key), rename, save its whole shape, delete (see **Graphs**) |

### Bulk import (recommended for skills)

`POST /api/import` authors an entire breakdown in one call. Reference each ticket's
`project` by **title or key**, and `blockedBy` by ticket **title or key** — generated
ids are resolved for you after everything is created. `projects` is optional; each
entry names its `mode` (`standard` is a build), and one without refuses the whole import.

```bash
curl -s http://localhost:43000/api/import -H 'content-type: application/json' -d '{
  "projects": [{ "title": "Checkout", "description": "Everything payments-related", "mode": "standard" }],
  "tickets": [
    { "title": "Add cart schema", "description": "Persist a cart.", "type": "task", "labels": ["afk"],
      "project": "Checkout", "acceptanceCriteria": ["Survives refresh"] },
    { "title": "Cart UI", "description": "Edit quantities.", "type": "story", "labels": ["hitl"],
      "project": "Checkout", "blockedBy": ["Add cart schema"] }
  ]
}'
```

## Live updates

The store is a single JSON file, so `GET /api/stream` just tails it and pushes a
message whenever it changes — a `PATCH` from an agent and a hand edit of
`.data/jticket/jticket.json` are the same event:

```
curl -N http://localhost:43000/api/stream
data: {"kind":"hello","revision":7}
data: {"kind":"change","revision":8}
data: {"kind":"ping"}
```

The message carries no payload — the revision is a change *signal*, not a
cursor, and it resets when the server restarts (so a second `hello` means
"refetch, you may have missed something"). The browser follows this stream and
refetches, which is why an open board keeps up with an agent working through an
project without a refresh. Tickets that moved ring themselves for a few seconds and
raise a toast; the sidebar dot says whether the stream is actually connected.

## GitHub

A project can point at a **local clone** (`repo` — a path, `~` allowed) and own an **integration branch**: an *empty*
branch cut from its base — the repo's default branch, or the integration branch
of a build it stacks on — that the project's PRs target, and which lands as one
roll-up PR when the project is done. Both are edited on the
project form; nothing here needs a GitHub token — it shells out to the `git` and
`gh` you already have (`gh auth status`).

### Pointing a project at a repo

Three ways in, on the project form: pick one of the **repos you've used before**,
**Browse…** (a native folder dialog, macOS), or type the path. Whatever lands in
the field is checked as you type (`GET /api/repos/probe`) and the form tells you
what it found — `jojo-ge/jsuite · default branch master`, or why the path is no
good.

The remembered list lives in the store (`repos[]`), not in browser storage, so
agents on the HTTP API see it too. A repo is remembered the moment a project
points at it; `GET /api/repos` returns each with its slug, default branch,
whether the path still exists, and which projects use it, and
`DELETE /api/repos?path=…` forgets one (the list only — projects and disk are
untouched).

The project header carries the branch: a **Branch** button while the project has
a repo but no integration branch (one click — same call as below), which becomes
a menu entry opening its **Diff** tab once it exists.

The project page's **Overview** tab manages the integration branch, under the
description:

- **Cut the branch** — `POST /api/projects/:id/integration-branch` runs
  `git branch <name> origin/<default>` + `git push -u origin <name>` and records
  the name on the project. It is idempotent: a branch that already exists (yours
  or cut by hand) is *adopted*, not re-cut. The default name is
  `proj/<KEY>-<title-slug>`; pass `{ "branch": "...", "base": "..." }` to override.
- **Or adopt one that already exists** — *use an existing branch* opens a search
  over every branch in the repo, local and on origin
  (`GET /api/projects/:id/branches?q=`, matching branch names *and* commit
  subjects, newest tip first; ↻ does a `git fetch --prune` first so a branch a
  teammate pushed a minute ago shows up). Picking one just sets
  `integrationBranch` — nothing is created or pushed. The same search sits
  behind the 🔍 on a project that already has a branch, for repointing it.
- **Its worktree** — the **Connect worktree** card (below) sits under the
  branch.

The **Pull requests** tab lists the project's PRs, and carries the **roll-up
PR** button (below):

- **The PR list** — `GET /api/projects/:id/github` returns the repo's open PRs
  that belong to this project, matched three ways:

  | Match | Meaning |
  | --- | --- |
  | `integration` | the PR whose **head** is the integration branch — the project's roll-up PR, listed first |
  | `base` | the PR **targets** the integration branch |
  | `key` | the PR's head branch or title names one of the project's keys (`PROJ-3`, `TICK-12`) — so work that went straight to the default branch still shows up |

  Every row links to the project's **Diff** tab on that PR, and to **github.com**.

`gh` is best-effort: without it (offline, not logged in, no GitHub remote) the
branch side still works and the PR list reports why it's empty.

### The Diff tab

A project's **Diff** tab is the side-by-side diff viewer (it replaced jDiff and
the old Branches tab): a file list, syntax-highlighted rows built server-side,
the hidden context between hunks expandable in place, and a full-file view. It
shows one **target**, named in the page's query, so every "see the changes"
link — ticket cards, local and GitHub PR rows, the integration branch — opens it
on the right one (`app/utils/diffTarget.ts`, `diffTabUrl`):

| Query | Diffs |
| --- | --- |
| *(none)* | the project's own branch: the integration branch vs its base — the default branch, or for a stacked build the slice base, so only its own work shows (`target.baseLabel` names the upstream branch); a PR review project's `jreview/pr-<n>` vs its base |
| `?pr=PR-n` | a local PR: its ticket branch vs the integration branch; once merged, the squash commit vs its parent |
| `?gh=<n>` | a GitHub PR: its head (fetched into `refs/remotes/jticket/pr-<n>`) vs its base |
| `?head=…&base=…` | any two refs — a ticket branch with no PR yet (`base` defaults to the integration branch) |

`GET /api/projects/:id/diff` (same params) answers `{ target: {kind, label, head,
base, headOid, baseOid}, files }` — the diff is three-dot (merge-base → head,
as GitHub shows it) and cached per commit pair; `GET /api/projects/:id/diff/file?oid=&path=`
is one file at a commit, highlighted, for the gaps and the full view. Rows are
built in `server/utils/diffBuild.ts` (parse-diff) and highlighted in both
themes by `server/utils/diffHighlight.ts` (the same shiki the documents package
uses). The PR-list fields `diffUrl` carry these links as jTicket paths.

**File filters and sort.** The file list's chips narrow the diff to kinds of
file — **Source**, **Tests**, **Docs**, **Config**, **Generated** (lockfiles,
snapshots, vendored code) and **Assets** — one chip per kind the diff holds,
any number picked at once (none = everything); the files shown follow the
chips, not just the list. The order menu sorts by path (git's order) or by line
churn — **Most churn** (added + removed), **Most added**, **Most removed** — to
put the most affected files first; the order is remembered per browser. A kind
is read off the path alone (`fileKind` in `app/utils/diffFiles.ts`): anything
under a tests directory is a test, and what nothing claims is source. A tour
stop in a hidden file clears the chips.

**Guided tours.** A target can carry a tour: an overview plus 20–40 ordered
stops at the lines that matter, for the human reading the diff (nothing hands
tours to reviewers). **Build tour** dispatches one Opus `/jdiff-tour` session
into the project's herdr workspace, in its own `PROJ-n · tour …` tab and
without taking focus; it reads the target's exact commits and POSTs the tour
back. The floating tour bar walks it: ← → (or n / p) and esc, a resume point
per browser, and `?stop=i` links (the overview's stop list uses them); a stop
on unchanged code expands its gap, or opens the full file, to show itself.
Tours live in `.data/jdiff/tours.json` (the store the retired jDiff app
kept), keyed by target (a GitHub PR's number, `branch/<name>`, `PR-n`), so
detail tours saved before the move still walk. Only the detail tour survived:
the overview and chain tours the old app left stay in the file, never shown. Logic: `server/utils/tours.ts`, `tourStore.ts`,
`tourJobs.ts` (the run in flight, and why the last one failed);
`app/composables/useTourWalk.ts`. Endpoints, each taking the target's params:
`GET|POST|DELETE /api/projects/:id/diff/tour` (read / build / cancel), and the
session's `POST …/diff/tour/artifact` and `POST …/diff/tour/complete`.

### Local pull requests

GitHub for your local: single-ticket review happens entirely on the machine, and
only the integration branch ever talks to origin. A **local PR** is a store
record (`prs[]`, `PR-n` keys) — title, description, one ticket, head branch,
base branch, lifecycle — over the project's repo; git holds the code, jTicket
holds the story. Each row links to its diff on the project's **Diff** tab.

The loop, per ticket:

1. **Cut the ticket branch** — `POST /api/tickets/:id/branch` cuts
   `tick/<TICK-n>-<slug>` off the integration branch, **local only**, and records
   it on the ticket (`ticket.branch`). A board's hand-off does this automatically
   when you copy a "Local PR" hand-off prompt, and bakes the branch name into the
   prompt.
2. **Open the PR** — `POST /api/prs { ticket }` (agents) or the *New local PR*
   button. One ticket per PR, one open PR per ticket; the title defaults to
   `<TICK-n> <title>` and the description becomes the squash commit body.
3. **Merge** — the button, or `POST /api/prs/:id/merge`. A **squash** onto the
   integration branch done with plumbing (`merge-tree` → `commit-tree` →
   `update-ref`, git ≥ 2.38): no checkout, your working tree is never touched,
   whatever you're mid-way through. On success the ticket branch is deleted and
   the ticket moves to **`merged`** (a fourth status; `done` and `merged` both
   count as finished everywhere). If the integration branch happens to be checked
   out *clean*, that checkout is fast-forwarded; checked out *dirty* refuses.
   One exception to the squash: a PR whose branch carries upstream
   (`origin/HEAD`) commits the integration branch lacks — a "catch up with
   master" PR — lands as a real two-parent merge, so upstream stays an ancestor
   and GitHub doesn't count upstream's changes as the branch's own. The response
   says which way it went (`mergedAs: "squash" | "merge"`).
4. **Conflicts refuse cleanly** — the repo is left exactly as it was, the PR
   turns `conflicted` with the file list on the row. Rebase the ticket branch
   onto the integration branch, then hit merge again.
5. **Roll up** — the Pull requests tab's *Open roll-up PR* button
   (`POST /api/projects/:id/integration-pr`) pushes the integration branch to
   origin — the only remote write in the flow — and then opens, or finds, the
   one real GitHub PR, integration branch → its base (the default branch, or
   the upstream build's integration branch when stacked), via `gh`. Each push
   writes the PR description's *Still to walk* section again — the HITL tickets
   still open — and leaves the rest of the description alone; once the PR is
   open the button reads *Push to roll-up PR*.

The project page's *Pull requests* tab shows both lists: **Local pull
requests** (with per-PR commit fold-outs, merge/close buttons) above **On
GitHub** (the read-only `gh pr list` view, usually just the roll-up).

### Review tab

The project page's **Review** tab runs the review engine over the project's
branches and turns what it finds into tickets **in this project**. The rule
(`app/utils/reviewFindings.ts`): every review belongs to a project — starting
one without a project is refused, and nothing is ever split into a new
project — and its findings are always tickets on that project's board.

- **Start review** — `POST /api/projects/:id/reviews { branch?, base?, reviewers? }`
  starts a review on the engine (`POST /api/reviews`'s `createReview`) with
  `project: <KEY>`. The branch
  defaults to the integration branch (a branch only on origin is
  `origin/<name>`), the target to the branch's PR base else the default branch
  (a stacked build's own branch: its slice base, so reviewers read only its work),
  and 1–4 Opus reviewers (default 4) run in herdr, then a triager merges their
  findings. When triage lands, jTicket opens the browser on this tab
  (`?tab=review&review=<key>`).
- **Follow it** — `GET /api/projects/:id/reviews` lists the project's reviews
  (the ones this tab started, plus the auto loop's consensus reviews,
  read-only); `GET /api/projects/:id/reviews/:key` is one of them whole. The tab
  polls while a review is in flight. Reviewer and triage reports are
  documents in the shared pool and open inline. Retry/skip a reviewer or retry
  the triager with `POST /api/projects/:id/reviews/:key/action
  { action: 'retry-reviewer' | 'skip-reviewer' | 'retry-triage', n? }`.
- **Add findings as tickets** — tick findings and press *Add N to <KEY>*:
  `POST /api/projects/:id/reviews/:key/tickets { findingIds }` files
  one AFK `bug` ticket per finding (labelled `jreview`, `review:finding`,
  `severity:*`, `category:*`) into this project. The engine records each finding's
  ticket key, so a finding is never added twice and the rest can be added
  later. A review belongs to one project, and every route checks it.
- **A PR review project's findings file themselves** — its agreement reviews
  have no Add button: when the consensus session hands the verified findings
  back (`POST /api/reviews/:key/findings`), the server files each one on the
  project as a **record-only** ticket (HITL `bug`, labels `review:finding`,
  `severity:*`, `category:*`, `scope:*`, `verdict:*`; `ticket.finding` keeps
  the review, file, line, scope and verdict). A rerun matches the project's
  open finding tickets — the ticket the session named, else the same title on
  the same file, else a reworded title on the same file in the same category —
  and updates them instead of filing duplicates (conservative on purpose: a
  wrong match rewrites another defect's ticket). Record-only means no hand-off: the board lists them under
  *Review findings* with no copy/herdr buttons, the ticket form shows no
  hand-off prompt, they are never frontier (board, `?frontier=true`), Run all
  and One session leave them out, and
  every dispatch path answers 409 (`isRecordOnly`). A PR review project's
  Review tab never starts a triage review — Start review there is its PR's
  agreement review.
- **Post to PR picks finding tickets** —
  `POST /api/projects/:id/reviews/:key/pr-comments { ticketKeys, body }` posts
  one COMMENT review under your `gh` login: a ticket whose file and line are a
  line the PR changes goes inline, the rest in the body, and each posted
  ticket is stamped (`finding.postedAt`, label `pr:posted`). A finding that
  isn't a ticket yet can't be posted.

### Herdr dispatch

When the [Herdr](https://herdr.dev) server is running, the hand-off prompts on a
board don't have to go through the clipboard — each ticket card and the "Merge N PRs" button
grows a **herdr** twin that builds the terminal itself over Herdr's socket CLI
(`server/utils/herdr.ts`):

- one Herdr **workspace per project** — label = the project title, cwd = the
  repo (created on first dispatch);
- ticket agents as **panes, packed up to four per tab**, tabs labelled with the
  project key (`PROJ-2`, then `PROJ-2 · 2`, …), each pane running `claude` with
  the same hand-off prompt the copy button would have copied (the ticket branch
  is cut first, exactly like copying);
- merge sweeps as their **own single-pane tab** (`PROJ-2 · merge`), one agent
  working through the PR queue;
- **nothing steals focus** — every create/split passes `--no-focus`. Moving over
  is explicit: the group-header **herdr** button focuses the project's
  workspace, and per-tab chips (with agent-status dots) focus individual tabs
  via `POST /api/herdr/focus`.

All of it degrades: no `herdr` binary or no running server and the buttons
simply don't render (`GET /api/herdr` → `available: false`). If the binary
lives somewhere unusual, point `HERDR_BIN` at it.

### Research projects

A research project (mode `research`, on `/research`) is a brief, one research
question per ticket and a free-form **outcome instruction**. The operator
makes one from a primed conversation with `/to-jresearch`, or with
`POST /api/projects {mode: "research", repo, title, description, research: {outcome}}`
(the repo is required).

- **A ticket** dispatches `/jresearch TICK-n` (prompt kind `research`):
  read-only in the main checkout, no branch or PR. It publishes one findings
  document on the project, tagged `research`, with its sources, and records it
  with `PATCH /api/tickets/:id {findingsDoc: "DOC-n"}`.
- **Sources are mandatory.** A research project's ticket can't finish (PATCH,
  POST or import into a finished status, a local-PR merge — 409) unless its
  findings document passes the documents package's `checkSources`
  (`findingsGate`, `app/utils/researchTickets.ts`). The skill's
  `scripts/check-findings.ts` runs the same check.
- **Follow-ups**: `POST /api/tickets {title, followUpOf: "TICK-n"}` files a
  `research:follow-up` ticket on the same project. It waits for the next run.
- **Run research** (`POST /api/projects/:id/research-run`) runs every ticket
  open at that moment, 4 at once on Opus 5.6 high, the rest queued. It is auto
  mode with `queue: 'research'`, on the loop's queue and watchdog; the set is frozen
  and nothing follows the run.
- **Produce outcome** (`GET`/`POST /api/projects/:id/outcome`) shows a
  confirmation — the instruction, the findings it reads, the tickets it will be
  missing, the build tickets its questions were copied up from — and only
  `{confirm: true}` dispatches the one session. The session amends each of
  those build tickets still open (`POST …/outcome/amend`: a comment linking the
  findings, the description rewritten only where they change the work; a build
  marked done is left alone). What it reports is kept on
  `project.researchOutcomes.records` and listed on the Overview tab; nothing it
  creates is started.
- **In a graph**, a research node's briefing shows the next project what the
  research delivered, and a plan or build its outcome makes joins the graph
  after it.

Logic `app/utils/research*.ts`; server `server/utils/research.ts`,
`researchRun.ts`, `researchOutcome.ts`.

### Monitors

A codebase depends on things jTicket has never heard of — where it is hosted,
what tracks its errors, what scans it — and has habits of its own worth
checking in the code. A **monitor** (`MON-n`, per codebase) is one repeatable
check of one of them, kept as a **recipe**: markdown a later session follows.
jTicket knows no tool by name; a setup session works each recipe out.

- **New monitor** on the Monitors page (`/monitors`) takes what to watch, in
  your words — "new production errors", "droplet health and disk", "codebase
  hygiene". That is a **draft**. **Set up** dispatches one Fable 5.2 session
  (`/jmonitor-setup`) into the codebase's herdr workspace: it explores the
  repo, finds how this machine reaches the service (an MCP server, a logged-in
  CLI, a token the environment names), asks you in its pane for what the repo
  can't say, runs the check once to prove it, and writes the recipe. It
  records how the check authenticates by name and never a secret.
  **Discover** has the same session propose the monitors a codebase should
  have and set up the ones you pick.
- **Run** dispatches one Opus 5.6 high session (`/jmonitor-run`) on the
  recipe. Every run is its own project of type **Monitor**: the session
  reports a status (OK, warning, alert, or could not run), a summary and its
  findings, and each finding becomes a ticket there. Findings carry a
  fingerprint, so a run marks each one **new** or **recurring** against the
  run before and lists what has **gone**. A clean run still makes its project.
  Tick monitors to run only those: the page's button reads **Run selected**
  then, and **Run all** with none ticked.
- A check only reads: a run never changes a service or the code. Monitor
  projects hold records, never work — nothing on one is dispatched, and they
  live on the Monitors page, off the type pages.
- A recipe names the repo files it rests on; when one changes the monitor is
  marked **stale** (it still runs) until it is set up again.

Runs are started by hand, and findings are reported only: turning one into
build or plan work comes later.

### Deploys

Where a codebase's cycle closes (`app/utils/deploys.ts`,
`server/utils/deploys.ts`, `server/utils/deploySessions.ts`,
`server/utils/deployChanges.ts`; page `app/pages/deploys.vue`).

- **Two standing projects per codebase.** `POST /api/projects/standing {repo}`
  get-or-creates **Pre-deploy** (what must be settled before the next deploy)
  and **Post-deploy** (what waits until after it). Both are build projects
  (`mode: standard`) with `standing: 'predeploy' | 'postdeploy'`: never marked
  done, never retyped, off the type pages. The codebase's own audit files
  into them, and so does every out-of-scope finding a run's consensus review
  agrees on — the filing session chooses which. A `high` or `critical`
  finding that only some reviewers raised, and that the review's prover could
  neither prove nor refute, goes to Pre-deploy with `reproduce`.
- **Reproduce tickets.** A ticket labelled `reproduce` hands off with
  `/jreproduce` (a failing test and a verdict, never a fix), cuts no branch
  and is never taken by a run. A bug it proves stays open as the fix ticket.
- **Deploy records** (`store.deploys`, `DEP-n`). The audit opens one before it
  sweeps — `POST /api/deploys {repo, head, base?}` — and is refused (409)
  while the last deploy has no answer, or while post-deploy tickets **due**
  from a deploy that went out are still open. It writes its verdict back with
  `PATCH /api/deploys/:key`.
- **The answer.** `POST /api/deploys/:key/mark {deployed}`. Gone out: every
  ticket open in Post-deploy becomes due for it, and two sessions start in the
  codebase's herdr workspace — the **inspection** (`/jdeploy-inspect`,
  read-only: what production runs, the due tickets) and the **release notes**
  (`/jrelease-notes`: one `release-notes` doc on Post-deploy, written from
  `GET /api/deploys/:key/changes`, every PR and direct commit accounted for).
  Not shipped: nothing becomes due.
- **Fold-in.** `POST /api/deploys/fold-in {repo}` (dry run: `GET …?repo=`)
  moves the open tickets of every audit board (mode `predeploy`) into
  Pre-deploy and of every `… follow ups` build into Post-deploy, and marks
  each emptied project done. A project with work in flight is left alone.

`JTICKET_DEPLOY_INSPECT_MODEL`/`_EFFORT` and `JTICKET_DEPLOY_NOTES_MODEL`/
`_EFFORT` choose the sessions' runners. Machine-local: never synced.

### Fleet

Every codebase runs its local environments its own way — compose stacks, a
`slot` script, a dev server on the host, slim test worktrees inside full ones
— so jTicket knows none of it by name. The **Fleet** page (`/fleet`) is a
generic view over two commands the codebase answers, kept as its **fleet
record** (`/codebase` → Fleet; `app/utils/fleet.ts`):

- `state` prints the environments as JSON: each with its branch, status,
  services, log sources, the actions valid right now, and the worktrees made
  inside it as children. A place nothing is in yet is listed as free.
- `run` performs one action on one environment.

*Run setup in herdr* fires the `fleet:setup` prompt: the agent reads the
contract (`GET /api/fleet/contract`) and the worktree guide, wraps the
commands the repo already has, asks before it adds a file, and PUTs the
record — which jTicket proves by running `state` before it saves. jTicket
then runs those commands itself, with no shell and no LLM in the loop.

- **What it adds**: each environment is joined to jTicket's records by
  branch — the project whose integration branch it holds, the ticket a child
  worktree belongs to — and a worktree whose ticket is finished is flagged as
  a leftover. A build project's page shows its environment as a strip.
- **Actions** run one at a time per environment, detached, their output in
  the environment's job log; one that takes parameters, asks a question or
  destroys something opens a confirm first.
- **Logs** are streams, not polls: the tail, then lines as they are written
  — a file, a compose project on one timeline, or the codebase's own
  follower. Nothing is followed once the viewer closes.
- **No record yet**: the page shows what jTicket can see by itself — git
  worktrees and the compose containers started from them — read-only.

### Codebase worktrees

Every codebase does worktrees differently — deps, env files and secrets, ports
two worktrees would fight over, a script of its own — so jTicket doesn't guess:
it asks the codebase, and keeps the answer as the codebase's **worktree guide**
(`/codebase` → Worktrees; `server/utils/worktrees.ts`).

1. **Kickoff.** *Run kickoff in herdr* fires the `worktree:kickoff` prompt into
   a HITL tab in the codebase's workspace. The agent reads the repo, asks you in
   its pane for what the repo can't say, proves the recipe on a throwaway
   worktree, and `PUT`s the guide to `/api/repos/worktree?repo=` — markdown
   `body`, the `root` worktrees go under, and the `sources` it rests on, hashed
   at save so a changed lockfile or `CLAUDE.md` turns the guide **stale**.
2. **Consumers.** Everything that makes a worktree `GET`s the guide first:
   `/jimplement`, `/jreproduce`, the review engine (its reviewer checkouts go under the
   guide's `root`), and the connect prompt. Agents take the cheapest form the
   guide offers that fits the ticket (a slim/test-only worktree for tests, lint
   and typecheck; the full one only when the app must run) and tear it down,
   forced, as soon as the PR is open — the branch carries the commits.
4. **After the merge.** `POST /api/prs/:id/merge` deletes the head branch
   unless a worktree still has it checked out, in which case the answer names
   it as `headWorktree`; the merge sweep's prompt then tears that worktree
   down the guide's way and deletes the branch, so nothing outlives its merge
   into the integration branch. The review watcher removes its own reviewer
   checkouts once a finished review's panes close.
3. **Connect.** Once a guide exists, the integration branch's row on the
   project's GitHub panel shows **Connect worktree**: it fires
   `worktree:connect`, whose agent checks the branch out the guide's way (or
   adopts the worktree it's already in), sets it up and `POST`s the link to
   `/api/projects/:id/worktree`. With a connect session already out, that one
   is sent the slot instead of a second being started. "Linked" is re-checked against
   `git worktree list` on every read, and the row refreshes itself when the
   agent writes. Keep that worktree clean — local PR merges reset it to each
   squash commit and refuse while it's dirty.

Guides and links live on the codebase (`store.repos`), machine-local, never
synced. Forgetting a codebase forgets them too.

### Hand-off prompts

Every hand-off — dispatched or copied — is one string built from a template,
and which template resolves through five layers, first answer winning:

```
ticket.prompt (promptMode 'append' | 'replace')     the ticket's own text
  → project.prompts[kind]                           the project page's Prompts panel
    → repo.prompts[kind]                            /codebase, PATCH /api/repos?path=
      → store.promptDefaults[kind]                  /prompts, GET/PATCH /api/prompts
        → the built-in text                         app/utils/prompts.ts
```

There are twelve **kinds**, each picked by what fires it — the three
`standard:*` PR targets of the hand-off picker, `standard:decision` (a HITL
`decision` ticket on a standard board: a `/grilling` interview in its herdr
pane, no branch and no PR, whatever the picker says), the board's `batch` session,
`plan`, `todo`, `predeploy`, the project-level `merge` sweep,
`worktree:connect` and `runplan:build`, and the
codebase-level `worktree:kickoff` (see **Codebase worktrees**).
A kind is stored only when overridden, so an untouched jTicket fires exactly
the strings it always has (`tests/prompts.test.ts` pins them).

Templates interpolate `{key}`, `{title}`, `{branch}`, `{onBranch}`,
`{projectKey}`, `{projectTitle}`, `{repo}`, `{integrationBranch}`,
`{worktreeGuide}` (the codebase's worktree guide URL) and — for the sweep —
`{prs}`; an unknown placeholder is left standing rather than blanked,
so a typo shows up in the prompt instead of vanishing from it. A ticket's own
box takes placeholders too, and keeps its text when you switch back to "use the
project prompt", so a draft survives.

Overrides are **machine-local**, like `repo` and the ticket branches: they say
how *this* machine dispatches agents, not what the work is. They never ride the
sync wire, they don't travel in a project bundle, and they stay editable on
both sides of a shared project.

## Plan mode

Set a project's `mode` to `plan` and it becomes a home for a plan's map — the way `/jplan` charts work too big for one session. (The mode was called `wayfinder` before the rename; the API still reads that as `plan`.) The mapping:

| Plan concept | jTicket |
| --- | --- |
| Map | the project's **description** (the map body: Destination / Notes / Decisions / Fog / Out-of-scope) |
| Figure-out bundle | a **ticket** titled `Figure out: <feature>`, `type: "decision"`, tag `hitl` — a feature's worth of decisions, grilled with `/jplan` in one sitting (or the plan's **Grill Figure-outs** queue); never built, never dispatched to `/jimplement` |
| Decision doc | a **doc** on the plan tagged `decision`, recorded on its ticket with `PATCH /api/tickets/:id {decisionDoc: "DOC-n"}` |
| Supporting ticket | rare: a `research` (AFK), prototype (`research` + the `prototype` tag) or `task` ticket that blocks the bundle it serves |
| AFK / HITL | the **`afk` / `hitl` tag** in `labels` |
| Blocking | **`blockedBy`** |
| Claim | set **`assignee`** (an assigned ticket leaves the frontier) |
| Frontier | `GET /api/tickets?projectId=<project>&frontier=true` — todo + all `blockedBy` done + unassigned + takeable on this machine, key-ordered |
| Resolve | record the decision doc, fill **`resolution`** with a gist linking it, set `status: "done"` — a Figure-out ticket can't finish without its decision doc (409) |

In the UI, **every** project — plan or standard — renders its tickets grouped into **Frontier · In progress · Not takeable here · Blocked · Resolved**, key-ordered within each group, with frontier tickets ring-highlighted. *Not takeable here* holds the peer's open work and anything frozen mid-ownership-transfer, so it is only ever non-empty on a shared project; empty groups aren't rendered, so a local-only board still reads as the four it always did. What a wayfinder project adds on top is the map body (behind the board's Brief button); every card carries its type badge.

**Authoring a whole map** via `POST /api/import`: give the project `"mode": "plan"` and a map-body `description`, and each ticket its `type` and agency tag — e.g.:

```jsonc
{
  "projects": [{ "title": "Rive Story Assets", "mode": "plan", "description": "## Destination\n…" }],
  "tickets":  [{ "title": "Figure out: the runtime", "project": "Rive Story Assets", "type": "decision", "labels": ["hitl"] }]
}
```

## Graphs

A build is one capability that can stand alone — one sentence with no "and"
says what it does, one walkthrough shows it; a **graph** is how a larger piece
of work is cut into such builds and handed along —
research → plan → builds, in any combination (`app/utils/graphs.ts`,
`server/utils/graphs.ts`). It is stored (`store.graphs`, key `G-n`,
machine-local — never synced): **nodes**, each a project or a **proposed** one
(a mode, title and `note`, no project yet), joined by directed, acyclic
**edges**. A project sits in at most one node of one graph; deleting it turns
its node back into a proposed one. Cross-project ticket blockers are plain
ticket facts and make no graph.

- **The pages**: the menu (`/graphs`, `GraphCard.vue`) shows each of the
  codebase's graphs as a card — its type chain, progress, where it is now, a
  thumbnail of its shape, when it last changed — and creating a graph starts
  there. A graph's page (`/graphs/G-n?node=<nodeId>`, `GraphCanvas.vue`; a
  member project's key and the old `/graphs?g=G-n` redirect to it) draws it in
  layers and lists every node in detail: each node's type, project status
  (tickets done/total, running), outcome report, whether it was moved on into,
  and each build's **slice size** (files, lines added/removed against its
  base). Create a graph, add a node (an existing project or a proposed one),
  draw or remove edges, rename, delete (projects are untouched). The
  whole-shape save (`PUT /api/graphs/:id`) answers `problems` like a run plan.
- **No hard gates.** Clicking a node opens its **briefing**
  (`GraphBriefing.vue`, `GET /api/graphs/:id/nodes/:nodeId/briefing`): every
  upstream's tickets and running work, roll-up PRs and CI, each upstream
  build's final review (its verdict, open findings, and whether the branch
  moved since), an older graph's review node's verdict, whether an integration branch is behind its base or has
  unpushed commits, the base a build would start from — and `flags`, which
  only warn. A build's slice size is shown as a fact; no size is flagged, and
  line count never decides a cut. Every cut between two builds has a reason on
  its edge (`depends`, `improvement`, `verify`, `risk`; `CUT_REASONS`), and
  `verify` and `risk` are where a graph's run stops. **Move on** (`POST …/nodes/:nodeId/enter {note?,
  stackOn?, slot?}`) starts nothing and no upstream's state holds it back: it
  creates a proposed node's project, records the stacking choice, and keeps
  the briefing on the node. Before a build with no slot, in a codebase with
  slots (a fleet record and a slot variable named in its worktree guide), the
  briefing says the build takes one when its run starts, and which that would
  be now — while the graph's own run is on, the one that run would give it
  (Graph run, below). **Automatic** is the default: Move on sets nothing.
  Picking a slot there only keeps it for this build — Move on sets it as the codebase's slot
  variable and, when the build's branch is cut already, connects it there; a
  slot already set is never overwritten and a reserved one can't be picked
  (`moveOnSlot`, `app/utils/fleetSlots.ts`; the run's own pick is
  `server/utils/slotGate.ts`). A graph takes no new review or plan-review node
  (a save adding one is a 400, Move on into a proposed one a 409): a build is
  reviewed whole by its own run's final review, and a plan reviews itself.
  An older graph's review nodes still load, draw and save. A project
  whose node wasn't entered still runs; its page shows the graph strip
  (`ProjectGraphStrip.vue`, `GET /api/projects/:id/graph`) and the briefing as
  a banner with Move on. While the graph's own run is on, Move on takes no slot
  for a build: the run gives it one of its own whatever was picked, so the
  briefing points at the graph's page instead of offering a picker, and a slot
  sent anyway is a warning (`runPicksSlot`, `app/utils/graphs.ts`).
- **Stacked builds.** A build may stack on one upstream build: its
  `integrationBase` is that build's integration branch, its roll-up PR targets
  it, and the Diff tab, slice size and Review tab measure from where the two
  meet, so it shows only its own work. The Overview card's **Sync from
  upstream** (`POST /api/projects/:id/integration-branch/sync`) fetches and
  merges the base in locally — never a rebase, never a push; once the upstream
  was squash-merged it merges what that merged into, makes it the base and
  retargets the open roll-up PR. A conflict moves nothing and lists the files.
  `GET /api/projects/:id/integration-branch` is the state behind the card
  (`app/utils/stacking.ts`, `server/utils/integrationBase.ts`).
- **Graph run.** The graph page's **Run graph** (`GraphRunStrip.vue`;
  `POST /api/graphs/:id/run`) starts the graph's builds one after another,
  each when the build before it has shipped — its own run ended with its
  whole-branch review, its push and its stacked PR. The tick
  (`server/utils/graphRun.ts`, on the auto loop's plugin) does what was done
  by hand between builds: Move on, cut or sync the branch from the upstream,
  put the build in the graph's slot, have one `/jrunplan` session write the
  run plan, start it. It stops (**Continue**) before a build cut for `verify`
  or `risk`, when the build before it ended without a push or left an AFK
  ticket open, and when that build left a HITL ticket open that an AFK ticket
  of a later build is blocked by (`hitlHoldsRun`, `app/utils/hitlHold.ts`, asked
  by `openTicketStops`); any other HITL ticket left open, advisory review notes
  aside, is told to you and the run carries on. A step that fails holds that build (**Retry**).
  **The graph keeps its slot** (`graph.run.slots`; `app/utils/graphSlots.ts`,
  `server/utils/graphLease.ts`): picked in the Run graph modal, used by build
  after build, through the stops too, and let go when the run ends or is
  stopped. A second slot is taken only while two builds have work side by
  side, then given back. At most two builds run at once (`GRAPH_BUILDS_MAX`;
  one with no second slot): a third, or one with no slot free, is queued and
  starts by itself. A build with two upstream builds is never started.
  A build that ships again is **merged down** into every build below it, each
  gated in full and pushed once green. The rules are pure
  (`app/utils/graphRun.ts`): every state is read off the builds' projects, so
  a restart loses nothing.
- **Decision register.** Per codebase (`repo.register`, `REG-n`;
  `app/utils/register.ts`; Codebase settings): what the operator decided about
  risk, scoping and stops. Planning sessions read it before they ask and
  record what the operator newly decides; it never answers the question for
  them.
- **Ticket plan.** A Plan project's **Ticket plan** tab
  (`ProjectTicketPlan.vue`) turns the finished map into builds: **Draft ticket
  plan** (`POST /api/projects/:id/ticket-plan/build`) dispatches one Fable 5.2
  `/jplan-to-jtickets` session that writes the spec as a doc, drafts the build
  tickets on the plan (`plannedFor` = the proposed build node), and proposes
  the graph's builds — one per capability, each cut recorded with its reason
  after asking the operator which changes are high risk (the codebase's
  decision register, `app/utils/register.ts`, holds what they decided before),
  builds only, no review nodes. Drafts are record-only and editable in the tab.
  **Approve** (`POST …/ticket-plan/approve`) creates the build projects and
  moves the drafts in; it starts and enters no build. Then it readies them
  (`server/utils/planReady.ts`): every approved build's integration branch is
  cut — later ones stacked on their upstream — and one `ticketplan:ready`
  session writes an ADR per decision doc (jTicket commits them onto every
  build that starts now and pushes each, recording each commit and push, so
  stacked builds take them in when they sync from upstream) and amends the build tickets the plan was copied up from. It asks
  nothing: each build takes its slot when its run starts
  (`server/utils/slotGate.ts`). The tab shows what was readied and, build by build, what wasn't
  and why.
- **Plan review.** A plan reviews its own spec and ticket plan before
  Approve: the Ticket plan tab's **Start review** (also on its Review tab;
  `POST /api/projects/:id/reviews {reviewers?}` on the plan, `startPlanReview`
  in `server/utils/planReview.ts`) runs one agreement review whose subject is
  the plan — no branch, worktree or diff: 2–4 reviewers run `/jplan-review`
  over the plan's resolutions, docs, ticket plan and the code,
  `/jreview-consensus` keeps what they all raised, and each finding lands on
  the plan as a HITL `decision` ticket. It is refused while the ticket plan is
  being drafted and for a plan with nothing to read. **Approve** says when the
  review hasn't run, is still out, or read an older draft (the spec or a draft
  changed after it started) — and approves all the same. Plan review projects
  (mode `planreview`) and **Send back** are retired; one stored before still
  loads.

## Pointing the `to-tickets` skill here

When the skill asks where to publish, tell it: **publish to the local jTicket app
via `POST http://localhost:43000/api/import`** instead of Jira. It maps cleanly:
skill "tickets" → tickets, "blocked by" → `blockedBy` (by title), AFK/HITL → the `afk`/`hitl` tag in `labels` (plus a `type` per ticket),
parent → `project`.

## The `to-jdoc` skill

The companion `/to-jdoc` skill (bundled at `.claude/skills/to-jdoc`) teaches an LLM to
draft docs here via `POST /api/docs` — a spec, a design note, any page — including the
block-document format and the format every ticket and project field takes. For a spec it
pairs with Matt Pocock's `/to-spec`, which decides what the document says — `to-jdoc` covers
how it is written and where it lands. Documents are drafts only — review them at
`http://localhost:43000/docs`, then copy into Confluence by hand if and when you want them
there.
