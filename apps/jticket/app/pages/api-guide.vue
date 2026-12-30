<script setup lang="ts">
useHead({ title: 'API guide' })

const importExample =`curl -s http://localhost:43000/api/import \\
  -H 'content-type: application/json' \\
  -d '{
  "projects": [
    { "title": "Checkout", "description": "Everything payments-related", "mode": "standard" }
  ],
  "tickets": [
    {
      "title": "Add cart schema",
      "description": "Persist a cart end-to-end.",
      "acceptanceCriteria": ["Cart survives refresh", "API returns totals"],
      "type": "task",
      "labels": ["afk"],
      "project": "Checkout",
      "blockedBy": []
    },
    {
      "title": "Cart UI",
      "description": "Render the cart and let users edit quantities.",
      "type": "story",
      "labels": ["hitl"],
      "project": "Checkout",
      "blockedBy": ["Add cart schema"]
    }
  ]
}'`

const endpoints = [
  { m: 'GET', p: '/api/projects', d: 'List projects (?repo= narrows to one codebase — path, ~/…, or slug); rows carry derived repoPath' },
  { m: 'POST', p: '/api/projects/todo', d: "Get-or-create a codebase's TODO project { repo } — idempotent, one todo-mode project per codebase" },
  { m: 'POST', p: '/api/projects', d: 'Create a project { title, description, mode, repo?, integrationBranch?, vars?, starred? } — mode is required (standard is a build; none, or an unknown one, is a 400 naming the modes; wayfinder reads as plan); vars are its own name → value settings (e.g. { slot_environment: "1" }), named in every hand-off and explained by the worktree guide of its codebase; starred is legacy and read by nothing; mode "planreview" is retired and refused (a plan reviews its own spec and ticket plan); mode "research" needs a repo and takes { research: { outcome } } — the outcome instruction, free-form (PATCH changes it; nothing moves into or out of the mode)' },
  { m: 'GET', p: '/api/projects/:id', d: 'Get one project (id or key) + its tickets' },
  { m: 'PATCH', p: '/api/projects/:id', d: "Update a project; `prompts` merges per kind (a kind set to '' falls back to the global default). `vars` merges per name ('' or null drops one; letters, digits and _ only; 400 for a name that shadows a built-in prompt variable). `hidden: true` parks it in its type page's Hidden section (view only — tickets and loops carry on); `position` is its place in the manual order (null = never placed, sorts first)" },
  { m: 'POST', p: '/api/projects/:id/promote', d: 'Promote a backlog item (mode "backlog": a title and an overview, nothing else) { mode: "research"|"plan"|"standard", title, description, research?: { outcome } } — makes a NEW project in its codebase and marks the item done with promotedTo, its own words kept; starts nothing. 409 when it is not a backlog item or was promoted already. Every other write under /api/projects/:id/ is 409 on an item' },
  { m: 'PUT', p: '/api/projects/order', d: 'Renumber the order the type pages show { ids: [top, …] } — each named project gets position = its index; others keep theirs' },
  { m: 'DELETE', p: '/api/projects/:id', d: 'Delete a project (its tickets become unassigned)' },
  { m: 'GET', p: '/api/projects/:id/export', d: 'Download a shareable bundle (tickets, docs, charts, attachments)' },
  { m: 'POST', p: '/api/projects/import', d: 'Recreate a project from an exported bundle' },
  { m: 'GET', p: '/api/projects/:id/github', d: "The project's repo, integration branch, local PRs (with commits) and matching GitHub PRs — the GitHub side comes from a cache and `refreshing` says a fresher copy is on its way (?force=1 reads GitHub now)" },
  { m: 'POST', p: '/api/projects/:id/integration-branch', d: 'Cut (or adopt) the empty integration branch { branch?, base?, connect?, slot? } and push it — base records integrationBase (another build\'s integration branch stacks this one on it); connect also dispatches the worktree:connect session that checks it out where the worktree guide and the project\'s variables say (left out: it connects, unless the codebase has slots and none is set — its run takes one when it starts; false skips it); slot sets the codebase\'s slot variable first and answers connect: { dispatched, why, agent }' },
  { m: 'GET', p: '/api/projects/:id/integration-branch', d: 'The integration branch against its base: base, ahead/behind, unpushed, upstream merged?, what Sync would do, slice size (?force=1 re-asks origin and gh)' },
  { m: 'POST', p: '/api/projects/:id/integration-branch/sync', d: 'Sync from upstream: fetch, merge the base in locally (never rebase, never push); upstream squash-merged → its target becomes the base and the roll-up PR is retargeted. Conflict → ok: false, nothing moved' },
  { m: 'GET', p: '/api/projects/:id/diff', d: "The Diff tab's side-by-side rows, highlighted: the project's branch, ?pr=PR-n, ?gh=<n>, or ?head=&base=" },
  { m: 'GET', p: '/api/projects/:id/diff/file', d: 'One file at a commit, highlighted line by line (?oid=&path=) — the Diff tab\'s gaps and full view' },
  { m: 'GET', p: '/api/projects/:id/diff/tour', d: "A Diff tab target's guided tour and its build state (same target params) → { key, tour, createdAt, headOid, job, failure }" },
  { m: 'POST', p: '/api/projects/:id/diff/tour', d: 'Build tour: one Opus /jdiff-tour session in a new --no-focus herdr tab (body = the target); attaches to a live run' },
  { m: 'DELETE', p: '/api/projects/:id/diff/tour', d: 'Cancel a Build tour run (esc to its session; the pane stays)' },
  { m: 'POST', p: '/api/projects/:id/diff/tour/artifact', d: "The /jdiff-tour session's tour: { ...target, artifact: { overview, stops } } — saved as the target's detail tour" },
  { m: 'POST', p: '/api/projects/:id/diff/tour/complete', d: "The /jdiff-tour session's sign-off: { ...target, failures?: [{ message }] }" },
  { m: 'POST', p: '/api/projects/:id/integration-pr', d: 'Push, then open (or find) the roll-up PR on GitHub via gh: integration branch → its base (the default branch, or the upstream build\'s branch when stacked) — the only remote write in the local-PR flow. Its description lists the build\'s open HITL tickets as Still to walk, written again on every call. Every auto-mode run that ends itself makes this call as it ends (never one turned off by hand); project.auto.shipped records how it went' },
  { m: 'GET', p: '/api/projects/:id/branches', d: 'Branches in the project\'s repo, local + origin (?q= search, ?fetch=1 pulls origin first)' },
  { m: 'GET', p: '/api/prs', d: 'List local PRs (?projectId= &repo= &ticket= &status=open|conflicted|merged|closed)' },
  { m: 'POST', p: '/api/prs', d: 'Open a local PR { ticket, title?, description?, headBranch?, baseBranch? } — one per ticket' },
  { m: 'GET', p: '/api/prs/:id', d: 'One local PR (id or PR-n key) with the commits it would merge' },
  { m: 'PATCH', p: '/api/prs/:id', d: 'Edit a local PR; status accepts only closed / open (merge outcomes are the merge\'s)' },
  { m: 'POST', p: '/api/prs/:id/merge', d: 'Squash-merge onto the integration branch (a real merge when the PR brings upstream history), delete the branch, ticket → merged; 409 + conflictFiles on conflict' },
  { m: 'DELETE', p: '/api/prs/:id', d: 'Remove a local PR record (git untouched)' },
  { m: 'POST', p: '/api/tickets/:id/branch', d: 'Cut the ticket\'s local work branch off the integration branch { branch? } — never pushed' },
  { m: 'GET', p: '/api/herdr', d: 'Herdr state: available? + workspaces/tabs (workspace label = project title)' },
  { m: 'POST', p: '/api/herdr/focus', d: 'Focus a herdr agent, tab or workspace { agent?, tab?, workspace? } — the "go to herdr" buttons, and a click on a "Claude is waiting" notification' },
  { m: 'POST', p: '/api/tickets/:id/herdr', d: 'Run a hand-off prompt in herdr { prompt } — claude pane packed ≤4 per PROJ-n tab, no focus steal' },
  { m: 'POST', p: '/api/projects/:id/herdr-merge', d: 'Run the merge sweep in herdr { prompt } — new single-pane "PROJ-n · merge" tab' },
  { m: 'GET', p: '/api/prompts', d: 'The suite-wide hand-off prompt defaults — only overridden kinds are present' },
  { m: 'PATCH', p: '/api/prompts', d: "Edit them { prompts: { 'standard:local': '…' } } — merged per kind; '' drops one back to the built-in" },
  { m: 'GET', p: '/api/repos', d: 'Known repos = codebases — path, slug, default branch, which projects use each' },
  { m: 'POST', p: '/api/repos', d: 'Remember a repo { path } (validates it is a clone, resolves its slug)' },
  { m: 'PATCH', p: '/api/repos?path=', d: "Codebase settings: its prompt overrides { prompts: { … } } — the layer between project and global —, its verificationRules, the whole-suite commands it requires of every ticket session (requiredInAuto) and its verifyCeiling" },
  { m: 'DELETE', p: '/api/repos?path=', d: 'Forget a repo and its settings (projects and disk are untouched)' },
  { m: 'GET', p: '/api/repos/worktree?repo=', d: "The codebase's worktree guide + state (ready / stale / missing) — read before making any worktree" },
  { m: 'PUT', p: '/api/repos/worktree?repo=', d: 'Write the guide { body, root?, sources?, verified?, author? } — the kickoff agent calls this' },
  { m: 'DELETE', p: '/api/repos/worktree?repo=', d: "Drop the codebase's worktree guide" },
  { m: 'GET', p: '/api/fleet?repo=', d: "The codebase's local dev environments now { source: contract | introspected, error, environments, jobs } — each environment (and the worktrees inside it, as children) with its branch, status, services, log sources, the actions valid right now, and the project / ticket whose branch it holds; flags name leftovers" },
  { m: 'GET', p: '/api/fleet/contract', d: 'The fleet contract as markdown — what a codebase\'s state and run commands must do' },
  { m: 'GET', p: '/api/fleet/record?repo=', d: "The codebase's fleet record (its state and run commands) + state (ready / stale / missing)" },
  { m: 'PUT', p: '/api/fleet/record?repo=', d: 'Write the record { state, run?, notes?, sources?, verified?, author? } — the fleet setup agent calls this; state is run once and a record that breaks the contract is refused (400)' },
  { m: 'DELETE', p: '/api/fleet/record?repo=', d: "Drop the codebase's fleet record — the Fleet page falls back to git worktrees and compose containers, read-only" },
  { m: 'POST', p: '/api/fleet/run?repo=', d: 'Run one action on one environment { env, action, params? } → 202 { job } — JSON body only (415); one at a time per root environment (409); its output is the log source "job"' },
  { m: 'DELETE', p: '/api/fleet/run?repo=&env=', d: "Stop the action running on an environment's root" },
  { m: 'PUT', p: '/api/fleet/reserve?repo=', d: 'Keep an environment for yourself, or let it go { env, reserved, why? } — no run, graph or picker takes a reserved one' },
  { m: 'GET', p: '/api/fleet/logs?repo=&env=&source=&tail=', d: 'A log source as an SSE stream: the tail, then lines as they are written ({ lines, reset }; resumes from Last-Event-ID). &follow=0 answers the tail once as text' },
  { m: 'POST', p: '/api/repos/worktree/herdr?repo=', d: "Dispatch the worktree kickoff { prompt } into the codebase's herdr workspace" },
  { m: 'GET', p: '/api/projects/:id/worktree', d: "The integration branch's worktree link, re-checked against git worktree list" },
  { m: 'POST', p: '/api/projects/:id/worktree', d: 'Record the link { path, notes?, author? } — 409 unless git has the branch checked out there; the slot it is in becomes the project\'s slot variable, and the answer\'s slot says what changed. Or { blocked: "why", slot? } when it can\'t be connected' },
  { m: 'GET', p: '/api/projects/:id/slot', d: 'The slots this build could be given { slotVar, why, value, slots, proposed } — value "" means its run takes one when it starts' },
  { m: 'DELETE', p: '/api/projects/:id/worktree', d: 'Forget the link (the worktree stays on disk)' },
  { m: 'POST', p: '/api/projects/:id/herdr-worktree', d: 'Dispatch the connect prompt { prompt } — or send the slot to a connect session already out (told: true). 409 until the codebase has a guide, or while that session is asking' },
  { m: 'GET', p: '/api/repos/probe', d: 'What is this path? (?path=) — read-only check, no store write' },
  { m: 'GET', p: '/api/repos/pick', d: 'Native folder picker (macOS) → { path }' },
  { m: 'GET', p: '/api/tickets', d: 'List tickets (?projectId= &repo= &status= &assignee= &label= &frontier=true &finished=true &since=<ISO>) — ?repo= excludes tickets with no project' },
  { m: 'POST', p: '/api/tickets', d: 'Create a ticket; { followUpOf: TICK-n } files a follow-up research ticket on that ticket\'s research project (labelled research:follow-up; 400 across projects)' },
  { m: 'GET', p: '/api/tickets/:id', d: 'Get one ticket (id or key)' },
  { m: 'PATCH', p: '/api/tickets/:id', d: "Update a ticket; `prompt` + `promptMode` ('append'|'replace'|'') override its hand-off; `findingsDoc` (DOC-n | null) records a research ticket's findings document — a doc on its research project tagged research, else 400. Finishing a research project's ticket (done or merged — here, on POST or import, or by a local-PR merge) is 409 unless that document passes the sources check; data.failed is no-findings-doc, document-missing or sources. `decisionDoc` (DOC-n | null) records a plan's Figure-out ticket's decision doc — a doc on its plan tagged decision, else 400; finishing a plan's Figure-out ticket (titled \"Figure out: …\" or a HITL decision; not one labelled plan:out-of-scope) is 409 without it — data.failed is no-decision-doc or document-missing. `retroFindings` (['RF-n', …]) sets the retro findings the ticket fixes — the whole list, 400 for an unknown key; one linked elsewhere moves here, and all read fixed once the ticket is finished" },
  { m: 'DELETE', p: '/api/tickets/:id', d: 'Delete a ticket (cleans blocked-by edges)' },
  { m: 'POST', p: '/api/tickets/:id/comments', d: 'Add a comment { author, body }' },
  { m: 'DELETE', p: '/api/tickets/:id/comments/:cid', d: 'Delete one comment' },
  { m: 'POST', p: '/api/import', d: 'Bulk-create a whole breakdown at once' },
  { m: 'GET', p: '/api/graphs?repo=', d: 'Stored graphs of research, plan, build and review projects: key G-n, name, nodes (mode, project, state, layer, tickets, outcomeDoc), edges, problems' },
  { m: 'POST', p: '/api/graphs', d: '{title, repo, description?, nodes?, edges?} → {graph, problems}' },
  { m: 'GET', p: '/api/graphs/:id', d: 'One graph — by id, key (G-n, any case) or the key of a project in it; adds each build node\'s slice size and the briefing each node was entered with' },
  { m: 'PATCH', p: '/api/graphs/:id', d: '{title?, description?, repo?} — rename' },
  { m: 'PUT', p: '/api/graphs/:id', d: 'Whole shape {nodes, edges} — saved as sent, answered {graph, problems} (cycle, project in two nodes/graphs, bad stackOn)' },
  { m: 'DELETE', p: '/api/graphs/:id', d: 'Delete the graph; its projects are untouched' },
  { m: 'POST', p: '/api/graphs/:id/nodes', d: '{projectId} or {mode, title, note?}, plus {after?: [nodeId], stackOn?} — add one node' },
  { m: 'GET', p: '/api/graphs/:id/nodes/:nodeId/briefing', d: 'What stands before a node: each upstream\'s state, roll-up PRs, reviews, a research\'s findings and outcomes, slice size, base, the slot a build\'s run would take now (free, else idle; the taken ones with who holds them) — and flags. Never a gate. ?stackOn= previews a base' },
  { m: 'POST', p: '/api/graphs/:id/nodes/:nodeId/enter', d: 'Move on {note?, stackOn?, slot?}: creates a proposed node\'s project, records the base, sets a build\'s slot when one is picked ("" = its run takes one when it starts; while the graph\'s run is on none is set, with a warning; never refused for it), keeps the briefing. Starts nothing' },
  { m: 'GET', p: '/api/graphs/:id/slots', d: 'The slots a graph\'s run can use { slotVar, why, slots, proposed, forks, ownSlots, chosen, lost } — what the Run graph modal asks from; ownSlots = the builds to go whose slot the run replaces' },
  { m: 'POST', p: '/api/graphs/:id/run', d: 'Run the graph { planner?, slot?, second? }: each build starts once every build before it has shipped and its contract is approved, in the run\'s slots, four at most at once. Or { slot, second } to change them, { stop: true }, { continue | retry: nodeId, slot? }, { checked: nodeId } (a release\'s verify or risk cut is checked), { mergeDown: nodeId }' },
  { m: 'GET', p: '/api/graphs/:id/questions', d: 'The questions before the run\'s first build: { graph, open, tickets: [{ key, title, project }] } — the open HITL tickets of every build the run will still start. The /jgraph-questions session reads it' },
  { m: 'POST', p: '/api/graphs/:id/questions', d: 'That session\'s report { answered, skipped, handsOn, summary? }, ticket keys: the first build starts on it. 400 while an answered ticket reads HITL or has no comment, or one still HITL is not named; 409 when the run asks nothing' },
  { m: 'GET', p: '/api/projects/:id/graph', d: 'The graph and node a project sits in, with the projects before and after it' },
  { m: 'GET', p: '/api/projects/:id/ticket-plan', d: "A plan project's ticket plan: its graph, the proposed builds with their drafts (tickets with plannedFor), the reviews after them, problems, and review — where the plan's review of its spec and ticket plan stands (none, running, stale, current; its warning) and the finding tickets it filed" },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/graph', d: "Get-or-create the plan's graph → {graph, planNodeId, created}" },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/build', d: 'Draft ticket plan: one Fable /jplan-to-jtickets session (prompt kind ticketplan:build) — spec doc, drafts, proposed builds and reviews' },
  { m: 'DELETE', p: '/api/projects/:id/ticket-plan/build', d: 'Cancel that session (what it drafted stays)' },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/built', d: 'The session reports back {summary?}' },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/approve', d: 'Approve {nodes?, ready?}: each build node with drafts gets its project and its drafts move in. Starts and enters no build; answers warning when the plan\'s review hasn\'t run, is still out, or read an older draft — never refuses for it. Then readies the builds unless ready: false → ready: {started, why, issues}' },
  { m: 'GET', p: '/api/projects/:id/ticket-plan/ready', d: "The plan's readied builds → {plan, ready, decisions, adrBuilds, sources, issues}: each build's branch, base, slot, connect, its ADRs (commit, push), what failed and why; sources are the build tickets to amend" },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/ready', d: 'Ready the builds (again): cut every approved build\'s integration branch, upstream first, later ones stacked on their upstream, then dispatch the ticketplan:ready session (ADRs, source amends; it asks nothing) — 202' },
  { m: 'DELETE', p: '/api/projects/:id/ticket-plan/ready', d: 'Cancel the readying session (what it did stays)' },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/ready/adrs', d: 'The readying session\'s ADRs {files: [{doc, path, content}], register?: {path, content}} — one per decision doc, each linking back, and the codebase\'s ADR index with their rows added; committed onto every build that starts now and each pushed, recorded per build' },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/ready/slot', d: 'Set a starting build\'s slot by hand {project, slotVar, value, why?} — slotVar is the variable the worktree guide names, value a slot of the codebase, never its main checkout; set as that project variable, then the worktree connected; with none its run takes one when it starts' },
  { m: 'POST', p: '/api/projects/:id/ticket-plan/ready/report', d: 'The readying session reports back {summary?}' },
  { m: 'GET', p: '/api/projects/:id/contract', d: 'A contract build\'s page: why, its decisions, the operator\'s answers, whose turn it is ({page, summary, phase, facts, work, blocked, …}). Read by the Contract tab and the /jcontract session' },
  { m: 'PUT', p: '/api/projects/:id/contract', d: 'The /jcontract session sends the page {session, why, decisions, clashes, base}. 400 with data.problems (a decision with no example, an answer with no ending…); 409 from any session but the one out, or once the operator has begun on the page' },
  { m: 'DELETE', p: '/api/projects/:id/contract', d: 'Stop the session on a contract. What is prepared and answered stays' },
  { m: 'POST', p: '/api/projects/:id/contract/prepare', d: 'Send the agent that prepares the decisions (the tab\'s button); a run that reaches the contract sends it by itself' },
  { m: 'POST', p: '/api/projects/:id/contract/act', d: 'One act of the operator\'s {decision, do: say|ask|unsay|pick|choose|accept|gap|acceptGap|reopenGap|edit|settle|keepClash|leave|stay|bringBack|note, …}. The last one settled closes the contract:decisions ticket and puts the answers into the build\'s tickets' },
  { m: 'GET', p: '/api/projects/:id/contract/asks', d: 'The operator\'s own words that wait to be read, for the /jcontract session' },
  { m: 'POST', p: '/api/projects/:id/contract/reading', d: 'What those words mean {decision, ask, pick | own | gaps | unsure, clashes?, reply?, source?, change?: {decisions?, clashes?, drop?}} → {ok, late}. A reply answers a question; a change writes a question again, adds one, or proposes to leave one out. 400 for a decision settled elsewhere' },
  { m: 'POST', p: '/api/projects/:id/done', d: "Mark done {retro?}: stamps project.doneAt and launches the retro (one Opus /retro session, prompt kind retro) unless retro: false → {project, already, retro: {started, why}}. The mark stands when the retro can't start; 409 for a TODO list or a project in auto mode" },
  { m: 'DELETE', p: '/api/projects/:id/done', d: 'Reopen: the Done mark comes off; the retro and its findings stay' },
  { m: 'POST', p: '/api/projects/:id/retro', d: "Run (or rerun) the retro without touching the mark; 409 with no repo or while one is out" },
  { m: 'DELETE', p: '/api/projects/:id/retro', d: 'Cancel the retro session (earlier findings stay)' },
  { m: 'POST', p: '/api/projects/:id/research-run', d: 'Run research on a research project — no body: every ticket open now, each in its own /jresearch session, 4 at once (Opus 5.6 high), the rest queued in key order; the set is frozen (a ticket filed mid-run waits for the next press) and nothing follows the run. {stop: true|false} starts no further ticket (the sessions in flight finish), {retry: true} clears a failed dispatch, {dismiss: true} clears an ended run\'s follow-ups flag; any other body is a 400. 409 for another project type, a run already on, no open ticket' },
  { m: 'GET', p: '/api/projects/:id/research-run', d: 'The research run counted → {run: {tickets, finished, inFlight, queued, held, waiting, standingStill, needsYou, stopping, paused}, last, blocked, wouldRun}' },
  { m: 'POST', p: '/api/projects/:id/figure-out-run', d: 'Grill Figure-outs on a plan project — no body: its open Figure-out tickets, one /jplan grilling session at a time in key order (the set is frozen); {stop: true|false} ends it after the grilling in flight; {retry: true} clears a failed dispatch. 409 for any other project type' },
  { m: 'GET', p: '/api/projects/:id/figure-out-run', d: 'The Figure-out queue counted → {run: {tickets, finished, current, byHand, queued, held, standingStill, needsYou, stopping, paused}, blocked, wouldRun}' },
  { m: 'GET', p: '/api/projects/:id/outcome', d: "Produce outcome's confirmation, read only: the outcome instruction verbatim, the findings documents the session reads, the tickets still open or never run, the model → {instruction, findings, missing, model, effort, blocker, running, records}" },
  { m: 'POST', p: '/api/projects/:id/outcome', d: 'Produce outcome on a research project — {confirm: true} only (400 without it): one Opus session (prompt kind research:outcome) makes what the outcome instruction asks for. 409 while a research run is on or an outcome session is out, with no outcome instruction or no findings document' },
  { m: 'DELETE', p: '/api/projects/:id/outcome', d: 'Cancel the outcome session (reports already kept stay)' },
  { m: 'POST', p: '/api/projects/:id/outcome/report', d: 'The outcome session reports back {session?, summary?, documents?: [DOC-n], projects?: [PROJ-n]} — appended to project.researchOutcomes.records; only when session is the running mark\'s does the mark come off and a plan or build it made join the research\'s graph right after it (linked) — any other report is kept but touches neither; 400 for an unknown ref, 409 when a project the live session made has auto mode on' },
  { m: 'POST', p: '/api/projects/:id/retro/findings', d: 'The retro reports back {summary?, findings: [{category, severity, title, detail?, evidence?, suggestion?, owner?, fingerprint?, matches?, session?}]} — replaces project.retro, most severe first; each finding is matched into the retro backlog of its owner, the codebase that must fix it (path or slug, default the codebase of the project; an unknown one is a 400), one seen before adding a sighting. A fixed one opens again only when `session` names a ledgered session that started after its ticket finished → {wasRunning, dropped, retro, backlog: {created, seenAgain, reopened, stillFixed}}' },
  { m: 'GET', p: '/api/retros?repo=|project=|ticket=|findings=', d: "The retro backlog: with repo the findings that codebase must fix and, in reportedForOthers, what its own retros reported that another codebase owns; with project every codebase's and the codebases a retro can name as owner. Open findings, with project the fixed ones too (&all=1 every one, &status=open|filed|fixed|dismissed), most-seen first → {repo, findings, counts, codebases?, reportedForOthers?}. With ticket, the findings that ticket lists, every status, in its order → {ticket, findings}; with findings (RF-n, comma-separated) those → {findings}. Each is a short row — key, owner, status, category, fingerprint, title, projects, ticketNow ({key, status, projectKey, finishedAt}); &full=1 answers it whole, with detail, suggestion, severity, sightings and cameBack (each fix that did not hold)" },
  { m: 'POST', p: '/api/retros/:id/ticket', d: 'File as ticket {project, agency?} — a retro:finding task that lists the finding, on a project of its owner; finishing it marks the finding fixed. 409 for a record-only project, while filed, or while fixed (one that came back is filed again)' },
  { m: 'POST', p: '/api/retros/ticket', d: 'File several findings as one ticket {findings: [RF-n…], project, agency?} — one retro:finding task that lists them all, a section and an acceptance criterion each; finishing it marks them all fixed. 400 for an unknown finding, for findings with different owners or a project of another codebase, 409 naming each that is filed or fixed; refused, no ticket is made → {findings, ticket}' },
  { m: 'PATCH', p: '/api/retros/:id', d: 'Dismiss or restore {dismissed: bool}, 409 while filed; or {owner} (path or slug) makes another codebase the one that must fix it — later reports never move it back; 400 for an unknown one, 409 while its ticket is open or when that codebase has the same finding, not fixed' },
  { m: 'GET', p: '/api/gate-health?repo=|project=', d: "Gate health: the codebase's gate issues (GI-n) — flaky tests, timeouts, infrastructure failures, tests a monitor found failing, and the derived figures over their line — unsolved first, then most sightings in 14 days, then reruns (&all=1 every one, &status=open|filed|fixed|dismissed, &counts=1 only the counts) → {repo, issues, counts: {open, filed, fixed, dismissed, unsolved}, lastPass, thresholds}; unless &figures=0 also the figures (&days=7|14|30, default 14) — gates, runs, sessions, sweeps" },
  { m: 'GET', p: '/api/gate-health/figures?repo=&days=', d: 'The figures alone: a row per gate (runs, passed, failed, unknown, redRate, medianMs, p90Ms, whole, filtered, totalMinutes, minutesPerTicket, wasted, lateCatches, causes) and the last 50 gate runs joined to the lock history. A command that ran several gates is a run of each, `shared: true`: its wallMs is an even share, left out of medianMs and p90Ms' },
  { m: 'POST', p: '/api/gate-health/issues', d: 'Report a gate issue {ticket|project|repo, kind?: flake|timeout|infra, gate?: test|e2e|lint|typecheck|guards|build, file, test?, suite?, error?, reruns?, command?, scope?: whole|filtered, source?, monitorRun?, at?, session?} — the same test again is a sighting on its entry; the machine\'s load is stamped on it → {issue, sighting, existed, duplicate, message}. 400, storing nothing, for no known codebase, an unknown kind or gate, or a flake with no file. `jt flake` is this call' },
  { m: 'POST', p: '/api/gate-health/issues/fixed', d: 'A session fixed a listed issue inline {issue?: GI-n | ticket|project|repo + file, test?, pr?, note?} → {fixed, already?, issue, message}; one matching nothing answers fixed: false and stores nothing; 409 for a derived issue. `jt flake fixed` is this call' },
  { m: 'PATCH', p: '/api/gate-health/issues/:id', d: 'Dismiss or restore {dismissed: bool}; 409 while filed or once fixed. A dismissed issue still gains sightings and stays out of the unsolved count' },
  { m: 'POST', p: '/api/gate-health/issues/:id/ticket', d: 'File as ticket {project, agency?} — a bug labelled gate:issue with the test, file, gate and latest errors; finishing it marks the issue fixed. 409 for a record-only, research or done project, while filed, or once fixed' },
  { m: 'POST', p: '/api/gate-health/passes', d: "A monitor run's pass over the suite {project: its monitor run, runs: [{outcome: passed|failed, failed?, ms?, note?}] (3 to 5), summary?} → {pass, notSeen}; a clean pass closes nothing — what it did not see reads 'not seen in the last pass'" },
  { m: 'GET', p: '/api/notifications', d: 'System notification settings {enabled, sound, kinds: {started, finished, waiting, claude, run}}, whether this jTicket sends any (off = why not) and the notifier app\'s state' },
  { m: 'PUT', p: '/api/notifications', d: 'Change them {enabled?, sound?, kinds?} — whatever is left out stays' },
  { m: 'POST', p: '/api/notifications/test', d: 'Send one test notification now → {ok, via: app|osascript|none, why}' },
  { m: 'GET', p: '/api/monitors?repo=', d: "The codebase's monitors — read-only checks of its services or its code — each with state (draft / ready / stale), settingUp, runs, lastRun and running" },
  { m: 'POST', p: '/api/monitors', d: 'Create a monitor {repo, purpose, name?} — a draft, what to watch in your words — or a whole one with {recipe, tool?, access?, sources?, verified?}' },
  { m: 'POST', p: '/api/monitors/discover', d: 'Discover {repo}: one Fable /jmonitor-setup session proposes the monitors the codebase should have, in its herdr pane, and sets up the ones picked' },
  { m: 'GET', p: '/api/monitors/:key', d: 'One monitor (MON-n): its recipe, access, state and runs, plus previous — the last reported run and its findings {fingerprint, title, severity, priority}' },
  { m: 'PUT', p: '/api/monitors/:key', d: 'Write its fields {name?, tool?, purpose?, recipe?, access?, sources?, verified?, author?} — the setup session calls this; a written recipe re-hashes sources and is unverified unless verified: true' },
  { m: 'DELETE', p: '/api/monitors/:key', d: 'Delete the monitor and every run of it; 409 while a run is out' },
  { m: 'POST', p: '/api/monitors/:key/setup', d: 'Set up: one Fable 5.2 /jmonitor-setup session (prompt kind monitor:setup) explores the codebase, proves the check and PUTs the recipe; 409 while one is out' },
  { m: 'DELETE', p: '/api/monitors/:key/setup', d: 'Cancel the setup session (the monitor keeps what it had)' },
  { m: 'POST', p: '/api/monitors/:key/runs', d: 'Run: a new project of mode monitor and one Opus 5.6 high /jmonitor-run session on the recipe → {monitor, project, agent}; 409 for a draft or while a run is out' },
  { m: 'POST', p: '/api/projects/:id/monitor-run/report', d: 'The run reports back {status?: ok|warn|alert|error, summary?, headOid?, findings: [{fingerprint?, severity?, priority?: critical|high|medium|low, priorityWhy?, title, detail?, evidence?, suggestion?, url?, where?}]} — each finding a record-only ticket tagged priority:<level> (the run\'s triage; read off the severity when left out), new or recurring against the run before → {status, findings, gone, comparedTo, dropped}' },
  { m: 'GET', p: '/api/projects/:id/monitor-run/promote', d: 'What Move to build would work with → {offered, why, monitor, findings: [{key, title, priority, severity, state, movable, work, note}], counts per level, titles per level} — titles are what the new build project is called when the request names none' },
  { m: 'POST', p: '/api/projects/:id/monitor-run/promote', d: 'Move to build {level?: critical|high|medium|low|all, ticketKeys?, title?, agency?: afk|hitl}: makes a NEW build project in the run\'s codebase (never an existing one) and files every finding at that priority and up on it as a bug ticket (labelled monitor:promoted); the finding stays on the run and records the ticket it became, and one whose work ticket is still open files nothing → {project, level, sent, already, refused}' },
  { m: 'DELETE', p: '/api/projects/:id/monitor-run', d: 'Cancel a running monitor run: its herdr tab is closed, the project stays, marked cancelled' },
  { m: 'POST', p: '/api/projects/:id/reviews', d: 'Start a review — {branch?, base?, reviewers?}; on a PR review project {reviewers?} (2–4, default 3) starts its one agreement review; on a plan, the agreement review of its own spec and ticket plan, whose findings are filed on the plan as HITL decision tickets (409 while one is out, while its ticket plan is being drafted, or with nothing to read)' },
  { m: 'POST', p: '/api/admin/migrate-ids', d: 'The one-off move of pre-UUID ids to UUIDv7 across .data {dryRun?} — backs .data up first; a second run is a no-op' },
  { m: 'GET', p: '/api/docs', d: 'List docs (?projectId= &repo= &status= &label=)' },
  { m: 'POST', p: '/api/docs', d: 'Create a doc { title, blocks?|documentKey?, project?, labels?, status? }' },
  { m: 'GET', p: '/api/docs/:id', d: 'Get one doc (id or key)' },
  { m: 'PATCH', p: '/api/docs/:id', d: 'Update a doc' },
  { m: 'DELETE', p: '/api/docs/:id', d: 'Delete a doc' },
  { m: 'GET', p: '/api/documents', d: 'List the shared document pool (from @jsuite/documents)' },
  { m: 'POST', p: '/api/documents', d: 'Create/replace a shared document { title, blocks, key?, replace? }' },
  { m: 'GET', p: '/api/documents/:key', d: 'Get a shared document / :key/notes for its notes' },
  { m: 'GET', p: '/api/stream', d: 'SSE — one message per store revision; what makes the board live' },
  { m: 'GET', p: '/api/attachments', d: 'List uploaded attachments (images for ticket markdown)' },
  { m: 'POST', p: '/api/attachments', d: 'Upload { name, base64 | dataUrl } or { file, name? } → served at /attachments/:name, returns ready-made markdown' },
  { m: 'GET', p: '/api/media/:key/:file', d: "A doc's image-block media" },
]

const docExample = `curl -s http://localhost:43000/api/docs \\
  -H 'content-type: application/json' \\
  -d '{
  "title": "Checkout revamp — design notes",
  "project": "Checkout",
  "labels": ["design", "payments"],
  "status": "draft",
  "kicker": "DESIGN NOTES",
  "subtitle": "Why the legacy flow is being rebuilt.",
  "blocks": [
    { "type": "prose", "md": "## Why now\\n\\nLegacy flow drops **12%** of carts." },
    { "type": "callout", "tone": "warning", "title": "The trap", "md": "PCI scope is unconfirmed." },
    { "type": "compare", "columns": ["", "Rebuild", "Patch"], "rows": [["Effort", "High", "Low"]] },
    { "type": "takeaway", "points": ["Rebuild, but stage it."] }
  ]
}'`

const blockTypes = [
  { s: 'prose', d: 'Markdown backbone — headings, lists, links, tables, code' },
  { s: 'callout', d: 'Tone-coded aside: insight · warning · success · aside' },
  { s: 'code', d: 'Syntax-highlighted, line highlights + margin annotations' },
  { s: 'diff', d: 'Unified diff with per-line annotations and commentary' },
  { s: 'chart', d: 'Live Excalidraw canvas — the same chart /charts/<key> edits (mermaid in)' },
  { s: 'image', d: 'A screenshot — { file } local path or { base64 | dataUrl, name } inline; stored as doc media' },
  { s: 'steps', d: 'Numbered walkthrough' },
  { s: 'compare', d: 'Options table with markdown cells' },
  { s: 'timeline', d: 'Chronology of events' },
  { s: 'takeaway', d: 'Closing key-points card' },
]
const imageExample = `# Tickets: upload to the attachment store, embed the markdown it hands back
# (description, resolution, comments and project descriptions all render it)
curl -s http://localhost:43000/api/attachments \\
  -H 'content-type: application/json' \\
  -d '{ "file": "/tmp/checkout-flow.png", "name": "tick-7-flow.png" }'
# → 201 { "name": "tick-7-flow.png", "url": "/attachments/tick-7-flow.png", "size": 20480,
#         "markdown": "![tick-7-flow.png](/attachments/tick-7-flow.png)" }
# No local file? Send the bytes: { "name": "…png", "base64": "<bare base64 or data: URL>" }

curl -s -X PATCH http://localhost:43000/api/tickets/TICK-7 \\
  -H 'content-type: application/json' \\
  -d '{ "description": "Persist the cart.\\n\\n![Current flow](/attachments/tick-7-flow.png)" }'

# Docs: an image BLOCK — bytes by local path or inline; stored beside the document
curl -s -X PATCH http://localhost:43000/api/docs/DOC-3 \\
  -H 'content-type: application/json' \\
  -d '{ "blocks": [
    { "id": "why", "type": "prose", "md": "## Why now" },
    { "id": "shot", "type": "image", "file": "/tmp/checkout-flow.png", "alt": "Checkout", "caption": "Where carts drop." },
    { "id": "shot2", "type": "image", "base64": "iVBORw0KGgo…", "name": "after.png" }
  ] }'
# Stored as { "type": "image", "src": "/api/media/<documentKey>/01-checkout-flow.png" } —
# send existing image blocks back with their src on a republish, or their media is pruned.`

const frontierExample = `# The takeable edge of a map: todo + all blockers done + unassigned + yours, in order
curl -s 'http://localhost:43000/api/tickets?projectId=PROJ-14&frontier=true'

# Claim the first one, do the work, then resolve it
curl -s -X PATCH http://localhost:43000/api/tickets/TICK-31 \\
  -H 'content-type: application/json' -d '{ "assignee": "Claude" }'
curl -s -X PATCH http://localhost:43000/api/tickets/TICK-31 \\
  -H 'content-type: application/json' \\
  -d '{ "status": "done", "resolution": "Chose X because…" }'`

const deploysExample = `# A codebase's two standing projects: get-or-create, never done
curl -s http://localhost:43000/api/projects/standing \\
  -H 'content-type: application/json' -d '{ "repo": "~/code/my-repo" }' | jq '{pre: .predeploy.key, post: .postdeploy.key}'

# The audit's door: open the deploy being audited before sweeping (409 while one is unanswered or tickets are due)
curl -s http://localhost:43000/api/deploys \\
  -H 'content-type: application/json' -d '{ "repo": "~/code/my-repo", "head": "b7d04e2", "base": "3f2a91c" }' | jq .deploy.key

# A suspected bug into Pre-deploy: 'reproduce' makes its hand-off /jreproduce
curl -s http://localhost:43000/api/tickets \\
  -H 'content-type: application/json' \\
  -d '{ "project": "PROJ-8", "title": "Cart total ignores the coupon", "type": "bug", "labels": ["afk", "reproduce"] }'

# The answer: it went out. Post-deploy's open tickets become due; the inspection and release notes start
curl -s http://localhost:43000/api/deploys/DEP-4/mark \\
  -H 'content-type: application/json' -d '{ "deployed": true }' | jq '{due: [.due[].key], inspection, releaseNotes}'

# Where the codebase stands
curl -s 'http://localhost:43000/api/deploys?repo=~/code/my-repo' | jq '{pending, live, gate}'`

const streamExample = `# Follow the tracker: one message whenever the store changes
curl -N http://localhost:43000/api/stream
# data: {"kind":"hello","revision":7}
# data: {"kind":"change","revision":8}   <- something moved; refetch what you care about
# data: {"kind":"ping"}                  <- heartbeat every 25s, ignore it

# The revision is a change signal, not a cursor — it resets when the server
# restarts, so treat a fresh 'hello' as "refetch, you may have missed something".`

const finishedExample = `# What just landed, newest completion first
curl -s 'http://localhost:43000/api/tickets?finished=true'

# Only the last day's work — since takes any ISO timestamp
curl -s 'http://localhost:43000/api/tickets?finished=true&since=2026-08-14T00:00:00Z'

# completedAt is stamped by the status change itself; you never send it
curl -s -X PATCH http://localhost:43000/api/tickets/TICK-31 \\
  -H 'content-type: application/json' -d '{ "status": "done" }'`

const assignExample = `# An agent claims a ticket by name (id or key both work)
curl -s -X PATCH http://localhost:43000/api/tickets/TICK-1 \\
  -H 'content-type: application/json' \\
  -d '{ "assignee": "Claude" }'

# List everything assigned to me
curl -s 'http://localhost:43000/api/tickets?assignee=Claude'

# Unassign
curl -s -X PATCH http://localhost:43000/api/tickets/TICK-1 \\
  -H 'content-type: application/json' -d '{ "assignee": "" }'`

const commentExample = `# The human leaves direction before handing the ticket to an agent…
curl -s http://localhost:43000/api/tickets/TICK-7/comments \\
  -H 'content-type: application/json' \\
  -d '{ "author": "Joseph", "body": "Keep the old endpoint alive — mobile still calls it." }'

# …and agents comment back (questions, progress notes) under their own name
curl -s http://localhost:43000/api/tickets/TICK-7/comments \\
  -H 'content-type: application/json' \\
  -d '{ "author": "Claude", "body": "Done behind a flag; see the resolution for details." }'

# Comments come back inline on every ticket GET
curl -s http://localhost:43000/api/tickets/TICK-7 | jq '.comments'`

const localPrExample = `# The local flow: cut the ticket's branch (off the integration branch, never pushed)
curl -s -X POST http://localhost:43000/api/tickets/TICK-7/branch -d '{}' \\
  -H 'content-type: application/json'
# → { "branch": "tick/TICK-7-persist-cart", "created": true }

# ...do the work on that branch, then open the local PR (one per ticket)
curl -s http://localhost:43000/api/prs \\
  -H 'content-type: application/json' \\
  -d '{ "ticket": "TICK-7", "description": "Persists the cart via localStorage." }'

# Merge = squash onto the integration branch, no checkout, working tree untouched.
# Deletes the ticket branch and moves the ticket to 'merged'.
curl -s -X POST http://localhost:43000/api/prs/PR-4/merge
# On conflict: 409, the PR turns 'conflicted' with conflictFiles, repo untouched —
# rebase the ticket branch onto the integration branch and POST the merge again.

# The only remote write: push the integration branch and open (or find) the roll-up PR
curl -s -X POST http://localhost:43000/api/projects/PROJ-2/integration-pr`

const methodColor: Record<string, string> = {
  GET: 'info',
  POST: 'success',
  PATCH: 'warning',
  DELETE: 'error',
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <header class="border-b border-default">
      <UContainer class="flex items-center justify-between py-3">
        <div class="flex items-center gap-2">
          <UButton icon="i-lucide-arrow-left" color="neutral" variant="ghost" to="/">All projects</UButton>
          <h1 class="text-lg font-semibold">API guide</h1>
        </div>
      </UContainer>
    </header>

    <UContainer class="prose-none max-w-3xl space-y-8 py-8">
      <section class="space-y-2">
        <p class="text-sm text-muted">
          jTicket is a local-only store for drafting <strong>projects</strong> &amp;
          <strong>tickets</strong> before you author them to Jira by hand.
          LLM skills (e.g. Matt Pocock's <code class="text-primary">to-tickets</code>) can author here
          first so you can review and edit before anything goes online.
        </p>
      </section>

      <section>
        <h2 class="mb-3 text-base font-semibold">Endpoints</h2>
        <div class="overflow-hidden rounded-lg border border-default">
          <div
            v-for="(e, i) in endpoints"
            :key="e.p + e.m"
            class="flex items-center gap-3 px-4 py-2.5 text-sm"
            :class="i % 2 ? 'bg-elevated/30' : ''"
          >
            <UBadge :color="(methodColor[e.m] as any)" variant="subtle" size="sm" class="w-16 justify-center font-mono">
              {{ e.m }}
            </UBadge>
            <code class="font-mono text-default">{{ e.p }}</code>
            <span class="ml-auto text-muted">{{ e.d }}</span>
          </div>
        </div>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Bulk import (recommended for skills)</h2>
        <p class="mb-3 text-sm text-muted">
          One call authors a whole breakdown. Reference a ticket's <code>project</code> by title or
          key, and <code>blockedBy</code> by ticket title or key — ids are generated for you.
          <code>projects</code> is optional.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ importExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Docs — draft Confluence-style pages</h2>
        <p class="mb-3 text-sm text-muted">
          A doc is a tracker record wrapping a <strong>shared block document</strong> (the
          <code>j-explain</code> format): <code>title</code>, <code>blocks</code> (or <code>documentKey</code> to link an
          existing document), optional <code>project</code> (by title, key, or id), <code>labels</code>,
          and <code>status</code> (<code>draft</code> · <code>ready</code>). Nothing is ever posted
          anywhere external — docs render at <code>/docs/DOC-n</code> (and at <code>/e/&lt;documentKey&gt;</code>, the
          reader over the same pool). PATCH with <code>blocks</code> rewrites the content; notes survive.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ docExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Document blocks</h2>
        <p class="mb-3 text-sm text-muted">
          One shared block vocabulary serves docs, specs, review reports and explainers (the
          <code>j-explain</code> format — see the to-jdoc / j-explain skills for payload shapes).
          Ticket / project descriptions and resolutions are plain GFM markdown:
        </p>
        <div class="overflow-hidden rounded-lg border border-default">
          <div
            v-for="(row, i) in blockTypes"
            :key="row.s"
            class="flex items-center gap-3 px-4 py-2 text-sm"
            :class="i % 2 ? 'bg-elevated/30' : ''"
          >
            <code class="shrink-0 font-mono text-xs text-default">{{ row.s }}</code>
            <span class="ml-auto text-right text-xs text-muted">{{ row.d }}</span>
          </div>
        </div>
      </section>

      <section>
        <h2 class="mb-2 flex items-center gap-2 text-base font-semibold">
          <UIcon name="i-lucide-image-plus" class="size-4 text-primary" />Images
        </h2>
        <p class="mb-3 text-sm text-muted">
          Two stores, one per content kind. <strong>Ticket markdown</strong> (description,
          resolution, comments, project descriptions) embeds files from
          <code>POST /api/attachments</code> — a local <code>file</code> path or inline
          <code>base64</code> / <code>dataUrl</code>, named by you (same name overwrites) — as
          <code>![alt](/attachments/&lt;name&gt;)</code>; the response's <code>markdown</code> is
          ready to paste. <strong>Docs</strong> carry pictures as <code>image</code> blocks, whose
          bytes (<code>file</code> or <code>base64</code>) are copied into
          <code>.data/jexplain/media/&lt;documentKey&gt;/</code> and served at
          <code>/api/media/…</code> — never link
          <code>/attachments/</code> from a doc, the document reader can't serve it. Max 12MB either way.
          In the UI: paste or drop an image into any of those ticket fields (or click
          <em>Attach image</em>), and on a doc page use <em>Add image</em> or paste / drop onto the
          article to append an image block.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ imageExample }}</code></pre>
      </section>

      <section class="space-y-2">
        <h2 class="text-base font-semibold">Ticket fields</h2>
        <ul class="list-inside list-disc text-sm text-muted">
          <li><code>title</code> — short descriptive name (required)</li>
          <li><code>description</code> — the end-to-end behaviour ("what to build"); GFM markdown, images via <code>/attachments/</code></li>
          <li><code>acceptanceCriteria</code> — string array</li>
          <li>
            <code>type</code> — the kind of work: <code>story</code> (user-facing slice of value) ·
            <code>task</code> (technical work) · <code>bug</code> (something broken) · <code>review</code>
            (review code/PR/doc) · <code>verification</code> (confirm something works — QA, acceptance,
            post-deploy check) · <code>research</code> (investigate; output is knowledge) ·
            <code>decision</code> (a choice to make/grill out) · <code>docs</code> (write/refresh
            documentation). Omitted → implied by mode labels / the project mode, else <code>task</code>
          </li>
          <li><code>status</code> — <code>todo</code> · <code>in_progress</code> · <code>done</code> · <code>merged</code> (set by a local PR merge; done and merged both count as finished)</li>
          <li><code>projectId</code> / <code>project</code> — parent project</li>
          <li><code>assignee</code> — free-form name of who is working on it (agents self-assign by name; <code>''</code> = unassigned)</li>
          <li>
            <code>labels</code> — free-form strings, plus the tags: exactly one of <code>afk</code>
            (agent-runnable) or <code>hitl</code> (needs a human; own herdr tab) — <code>afk</code> is added
            when neither is sent — and optional <code>prototype</code> (throwaway work that must never
            ship; any type). A legacy <code>"type": "AFK" | "HITL"</code> is still accepted and becomes the tag
          </li>
          <li><code>resolution</code> — the answer, recorded on resolve (markdown)</li>
          <li><code>blockedBy</code> — tickets that gate this one</li>
          <li><code>branch</code> — the ticket's local work branch (cut via <code>POST /api/tickets/:id/branch</code>; a local PR's default head)</li>
          <li>
            <code>completedAt</code> — when the ticket last became done (ISO), <code>null</code> while
            unfinished. Server-set on the status change; PATCHing it does nothing. Editing a done
            ticket keeps the original stamp; leaving <code>done</code> clears it
          </li>
          <li><code>comments</code> — discussion thread; append via <code>POST /api/tickets/:id/comments</code>, not PATCH</li>
          <li class="text-dimmed">
            GET adds derived <code>blocked</code> · <code>claimed</code> · <code>frontier</code> flags (not stored).
            <code>frontier</code> means takeable <em>here</em>: on a shared project the peer's tickets, and any
            ticket mid-ownership-transfer, are read-only and undispatchable on this machine, so they never read
            as frontier
          </li>
        </ul>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Assigning yourself</h2>
        <p class="mb-3 text-sm text-muted">
          Any agent can claim a ticket by PATCHing its <code>assignee</code> with its own name, then
          filter the board down to its own work with <code>?assignee=</code>. Set it to <code>""</code> to
          release the ticket.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ assignExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Recently finished</h2>
        <p class="mb-3 text-sm text-muted">
          Moving a ticket to <code>done</code> stamps <code>completedAt</code>; moving it back out clears
          it. <code>?finished=true</code> returns done tickets newest-completion-first, and
          <code>?since=</code> narrows that to a window — the quickest way for an
          agent to write up what it landed today.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ finishedExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 text-base font-semibold">Comments</h2>
        <p class="mb-3 text-sm text-muted">
          Every ticket carries a discussion thread: <code>comments</code> —
          <code>{ id, author, body, createdAt }</code>, markdown bodies. Agents should read them
          before working a ticket (the human leaves direction there) and post their own under
          their name. Append-only via the endpoint — PATCH can't touch them; the final answer
          still goes in <code>resolution</code>.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ commentExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 flex items-center gap-2 text-base font-semibold">
          <UIcon name="i-lucide-git-pull-request-arrow" class="size-4 text-primary" />Local pull requests
        </h2>
        <p class="mb-3 text-sm text-muted">
          GitHub for your local: a PR is a <strong>ticket branch</strong> squash-merged onto the
          project's <strong>integration branch</strong> by jTicket itself — title, ticket, commits,
          description, destination and a merge button, nothing pushed — the diff is on the project's Diff tab.
          Exactly one ticket per PR; merging it is what moves the ticket to <code>merged</code>.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ localPrExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 flex items-center gap-2 text-base font-semibold">
          <UIcon name="i-lucide-radio" class="size-4 text-primary" />Live updates
        </h2>
        <p class="mb-3 text-sm text-muted">
          Every write lands in one JSON file, and <code>/api/stream</code> tails it — so a
          <code>PATCH</code> from an agent and a hand edit of the file both show up the same way. The
          browser follows this stream, which is why an open board keeps up without a refresh; the
          message carries no payload, because the client refetches the lists it already knows.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ streamExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 flex items-center gap-2 text-base font-semibold">
          <UIcon name="i-lucide-compass" class="size-4 text-primary" />Plan mode
        </h2>
        <p class="mb-3 text-sm text-muted">
          Set a project's <code>mode</code> to <code>plan</code> and the project is a
          <strong>map</strong> — its description is the map body. Tickets are plan
          tickets — sub-type via <code>type</code>: <code>research</code>, <code>research</code> + the
          <code>prototype</code> tag, <code>decision</code> (a grilling) or <code>task</code> —
          claim by setting <code>assignee</code>, resolve by setting <code>status: done</code> + <code>resolution</code>.
          The board groups them into <strong>Frontier · In progress · Blocked · Resolved</strong>.
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ frontierExample }}</code></pre>
      </section>

      <section>
        <h2 class="mb-2 flex items-center gap-2 text-base font-semibold">
          <UIcon name="i-lucide-rocket" class="size-4 text-primary" />Deploys
        </h2>
        <p class="mb-3 text-sm text-muted">
          Every codebase has two <strong>standing projects</strong>: <strong>Pre-deploy</strong> (what must be settled
          before the next deploy) and <strong>Post-deploy</strong> (what waits until after it). They are build projects
          marked <code>standing</code>, made by <code>POST /api/projects/standing</code>, and never done. A ticket
          labelled <code>reproduce</code> fires <code>/jreproduce</code> instead of <code>/jimplement</code>: the agent
          proves the suspected bug in a throwaway worktree as a <strong>failing test</strong> and never fixes it — a bug
          it proves stays open as the fix ticket, labelled
          <code>predeploy:&lt;reproduced|flaky&gt;</code>; the rest close with their verdict.
        </p>
        <p class="mb-3 text-sm text-muted">
          A <strong>deploy</strong> (<code>DEP-n</code>) is one audited window, <code>base</code> to <code>head</code>.
          The codebase's audit opens it with <code>POST /api/deploys</code> and is refused (409) while the last one has
          no answer, or while post-deploy tickets <strong>due</strong> from a deploy that went out are still open. You
          answer it with <code>POST /api/deploys/:key/mark</code>. One that went out makes Post-deploy's open tickets
          due, and starts a read-only <strong>inspection</strong> and the <strong>release notes</strong> (a doc tagged
          <code>release-notes</code>, written from <code>GET /api/deploys/:key/changes</code>).
          <code>"mode": "predeploy"</code> on a new project is retired (400).
        </p>
        <pre class="overflow-x-auto rounded-lg bg-elevated p-4 text-xs leading-relaxed"><code>{{ deploysExample }}</code></pre>
      </section>
    </UContainer>
  </div>
</template>
