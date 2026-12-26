---
name: jreproduce
description: Reproduce one suspected bug — a jTicket ticket labelled `reproduce`, usually in a codebase's standing Pre-deploy project — in a throwaway worktree, as a failing test, and record the test, the failure and the verdict back on the ticket without fixing anything. Use when "/jreproduce [TICK-n]" is invoked (jTicket dispatches these into herdr from a `reproduce` ticket's card).
disable-model-invocation: true
argument-hint: "[TICK-n]"
---

# jReproduce — prove the bug, don't fix it

You were dispatched from a ticket labelled **`reproduce`**: a suspected bug
nobody has proved yet. It usually sits in the codebase's standing
**Pre-deploy** project — what has to be settled before the next deploy — and
may sit on any build's board. (An **audit board**, a project of the retired
mode `predeploy`, holds the same kind of ticket without the label.) Each
ticket is one report. Your job is to find out whether it is **real**, encode
it as a **test that fails for the bug's reason**, and write that test plus the
verdict onto the ticket — so the human can decide what blocks the deploy
without reading a diff or re-running your session.

You do **not** fix anything. The reproduction happens in a git worktree you
create and delete; nothing you write survives in the repo. The failing test
survives on the ticket.

Invocation: `/jreproduce [TICK-n]`

## 0. Connect first — always

```bash
jt projects >/dev/null && echo up || echo down
```

If jTicket is down: say so (`jsuite status`, then `jsuite start`)
and STOP. Do
not reproduce from memory — without the board there is nowhere to record the
finding, which is the entire deliverable.

Every jTicket call goes through `jt` (on PATH after `./jsuite setup`; else
`bin/jt` in the jSuite checkout; `jt help`), never hand-built `curl`.
API reference: the `to-jticket` skill's [reference/api.md](../to-jticket/reference/api.md).
Markdown dialect for anything you write into a resolution or doc: the `to-jdoc` skill.

## 1. Read the report cold

```bash
jt show TICK-n | jq '{title, description, acceptanceCriteria, labels, comments, projectId}'
jt project PROJ-key | jq '{title, mode, standing, repo, integrationBranch, description}'
```

- `standing` (`predeploy` or `postdeploy`) and `mode` decide how you write the
  finding back in §6: a build project (`mode: standard`, standing or not)
  keeps a real bug open as its fix ticket; an audit board (`mode: predeploy`)
  closes every ticket with its verdict.

- The `description` is the human's report — **never edit it**. It is the claim
  you are testing.
- The `comments` narrow it: a version, a repro path, "only on staging". A newer
  comment beats the description where they conflict.
- Any doc the description links. `/api/docs/DOC-n` is only the tracker record; the
  content is `jt get /api/documents/$(jt get /api/docs/DOC-n | jq -r .documentKey)`.

Before touching the repo, write down — for yourself — the **observable** the
report is really about: an input, an action, and the wrong output. If the report
has no observable ("feels slow", "checkout is broken"), that is your first
finding: ask the human in this pane for the one missing detail, or record
`unclear` (§5) rather than guessing which bug they meant.

## 2. Claim it — before any work

```bash
jt set TICK-n assignee=claude status=in_progress
```

## 3. Cut a throwaway worktree — the codebase's way

The repo's own checkout is the human's, and several reproductions may be
running at once. Work in a worktree of your own, detached at a commit
you name in the finding — a reproduction against "whatever was checked out" is
not a reproduction.

Make it the way **this codebase** makes worktrees. jTicket keeps each
codebase's answer as its **worktree guide** — where worktrees go, how they're
set up (deps, env files, ports so parallel reproductions don't collide), how
tests run, how they're torn down:

```bash
REPO="<project.repo>"                       # from §1
jt get "/api/repos/worktree?repo=$(jq -rn --arg r "$REPO" '$r|@uri')" \
  | jq '{state, changed, root: .guide.root, body: .guide.body}'
BASE="<project.integrationBranch or the repo's default branch>"
SHA="$(git -C "$REPO" rev-parse "$BASE")"
```

- **`ready`** — create and set up the worktree exactly as `body` says, but
  **detached at `$SHA`** (no branch — nothing here is kept), under the guide's
  `root` when it names one.
- **`stale`** — the same, adapting where the files in `changed` now disagree;
  note that in the finding.
- **`missing`** — fall back to the plain recipe, and read the repo's
  `CLAUDE.md`/`AGENTS.md` for setup and how it runs tests:

```bash
WT="$(mktemp -d)/TICK-n"
git -C "$REPO" worktree add --detach "$WT" "$SHA"
cd "$WT" && <install deps the way this repo does — pnpm i / npm ci / …>
```

Call the directory `$WT` either way, and use whatever skills the repo names.
Everything from here happens inside `$WT`.

## 4. Reproduce it — as a failing test

Reproduce by hand first if that is faster, but the deliverable is a test.

- **Tightest layer that still shows the bug.** A unit test beats an integration
  test beats an e2e test: it names the broken behavior instead of a symptom.
  Go wider only when the bug lives in the wiring.
- **Assert the correct behavior**, not the buggy one — the test is written to be
  green after a fix, and handed to whoever writes it.
- **Run it and read the failure.** A test that fails on a typo, a missing
  fixture, or an import error has reproduced nothing. The failure message must
  name the actual wrong value or the actual thrown error.
- **Control the experiment.** A failing test alone doesn't prove the bug —
  it might just be a wrong test. Prove the test is sound: check it passes
  against the behavior everyone agrees is correct (an adjacent case that works,
  the commit before the suspected regression via `git log -S` / `git bisect`,
  or the same assertion on a sibling code path).
- **Run it at least twice.** Intermittent failures are a different finding (§5)
  and the human needs the rate, not the anecdote.
- **Time-box it.** Say up front how long you'll spend (30 minutes of honest
  effort is a reasonable default). Not reproducing is a legitimate, useful
  result — it is not a failed session, and it must not turn into a fishing trip.

Follow leads with `/diagnosing-bugs` if the observable is there but the cause
isn't. Stop at the point where you can *name* where the bug lives — that is the
edge of this job.

## 5. Land on a verdict

Exactly one, and say it in the first line of the resolution:

| Verdict | What it means |
| --- | --- |
| `reproduced` | The test fails at `SHA`, deterministically, for the reported reason |
| `flaky` | It reproduces intermittently — record the rate (`7/20 runs`) and what changes between runs |
| `not-reproduced` | The reported behavior doesn't happen at `SHA`. Say what you saw instead, and what you tried |
| `already-fixed` | Reproduces at the reported version, not at `SHA` — name the commit that fixed it |
| `invalid` | The system behaves as designed; name the rule or test that says so |
| `unclear` | The report doesn't pin an observable, and the human hasn't supplied it |
| `blocked` | Couldn't stand the environment up (missing service, secret, fixture) — say exactly what stopped you |

Then answer the question the board exists for: **does this block the deploy?**
yes / no / human's call, in one line with your reason. That is a
recommendation, not a decision — you never change the deploy plan yourself.

## 6. Record it on the ticket

The test does **not** get committed — the worktree is about to be deleted. It
lives in the resolution, paste-ready: full file path, imports included, plus the
exact command that runs it.

````markdown
## Verdict

**reproduced** — at `a1b2c3d` (`main`). Blocks the deploy: **yes** — every
guest checkout loses the cart.

## What happens

<observed vs expected in the domain's language: the input, the action, the
wrong output. Two or three lines.>

## The failing test

`packages/cart/src/cart.test.ts` — new file. Run: `pnpm vitest run packages/cart/src/cart.test.ts`

```ts
<the test, verbatim and complete — imports, fixtures, assertions>
```

## Failure output

```
<the trimmed real output — the assertion diff or the stack's top frames>
```

## Where it lives

- `packages/cart/src/store.ts:88` — <what the test bottoms out on>. Suspicion,
  not a diagnosis: <what would confirm it>.

## Notes

<the control experiment and what it showed; flakiness rate; environment needed;
what a fix must not break; anything the report claimed that you could NOT
confirm.>
````

More than one test, or a repro that needs a fixture dump? Publish it as a doc on
the project and link it from the resolution:

```bash
jt post /api/docs - <<'JSON'
{ "title": "TICK-n — <bug title> — reproduction", "project": "<PROJ-key>",
  "labels": ["predeploy", "predeploy:repro", "TICK-n"], "tags": ["reproduction"], "status": "draft", "kicker": "REPRO", "blocks": [ … ] }
JSON
```

Write the ticket back. Labels are replaced wholesale, so read them first
(`jt show TICK-n | jq -r '.labels | join(",")'`) and send the full list back.

**In a build project** (`mode: standard` — the standing Pre-deploy project,
or any build) the ticket is where the fix gets done, so a bug you proved
stays open:

| Verdict | What you write |
| --- | --- |
| `reproduced`, `flaky` | The reproduction goes in a **comment** (`jt comment TICK-n @resolution.md`). Then the ticket becomes the fix ticket: take `reproduce` off, add the verdict label, `status=todo`, no assignee, and add the acceptance criterion "The failing test in the reproduction comment passes". It is now an ordinary build ticket: `/jimplement` or the project's run picks it up. |
| `not-reproduced`, `already-fixed`, `invalid` | `status=done` with the reproduction as the `resolution`, the verdict label added, `reproduce` taken off. |
| `blocked`, `unclear` | Stays `in_progress` with `reproduce` on, waiting on the human; say what is missing in a comment. |

```bash
# reproduced / flaky — the ticket stays open as the fix
jt comment TICK-n @resolution.md
jt patch /api/tickets/TICK-n '{"status": "todo", "assignee": null,
  "labels": ["<existing labels without reproduce>", "predeploy:reproduced"],
  "acceptanceCriteria": ["<the existing ones>", "The failing test in the reproduction comment passes"]}'
# not-reproduced / already-fixed / invalid — closed with the finding
jt set TICK-n labels=<existing labels without reproduce>,predeploy:not-reproduced status=done resolution=@resolution.md assignee=claude
```

**Which standing project it belongs in is yours to say.** A bug you proved in
the Pre-deploy project whose answer to "does this block the deploy?" is
**no** moves to Post-deploy, and one proved in Post-deploy that does block
moves to Pre-deploy — add `"projectId": "<the other one's key>"` to the PATCH
(`jt post /api/projects/standing '{"repo": "<repo>"}'` names both). "Human's
call" stays where it is, with `hitl` in place of `afk`.

**On an audit board** (`mode: predeploy`) every verdict but `blocked` and
`unclear` closes the ticket, the reproduction as its resolution:

```bash
jt set TICK-n labels=<existing labels>,predeploy:reproduced status=done resolution=@resolution.md assignee=claude
```

Anything that isn't the finding — a question for the human, a mid-flight note —
goes in a comment (`jt comment TICK-n "body"`), never in the description.

## 7. Tear the worktree down — always

Success, failure, or abandoned. Leaving worktrees behind poisons the next
reproduction and the human's own repo. With a guide, run its teardown first
(containers, databases, ports it claimed); then, either way:

```bash
git -C "$REPO" worktree remove --force "$WT" && git -C "$REPO" worktree prune
git -C "$REPO" worktree list      # yours is gone
git -C "$REPO" status --short     # the human's checkout, untouched
rm -rf "$(dirname "$WT")"         # only for the mktemp fallback
```

If teardown fails, say so loudly in your report with the path — a stranded
worktree is the one thing here a human must clean up by hand.

## 8. Report back

One line per: `TICK-n — <title>` with its URL, the verdict, whether it blocks the
deploy, where the test is, and — in a build project — whether the ticket stays
open as the fix and in which project. Then stop. **Do not** take the next
ticket unless asked: reproductions are dispatched a ticket at a time on purpose.

## Never

- **Never fix the bug.** No source edits at all: the only file you write is the
  test, in the worktree, and it dies with the worktree.
- Never commit, cut a branch, push, or open a PR. Nothing leaves the machine.
- Never leave the worktree behind (§7), and never work in the repo's own checkout.
- Never call something reproduced without a test you ran and watched fail —
  "I read the code and it looks wrong" is a suspicion, and belongs under **Where
  it lives**, not in the verdict.
- Never edit the ticket's description; the report is the human's.
- Never open a new ticket, a project, or a PR off the back of the finding unless
  the human asks. The reproduction IS the hand-off: in a build project the
  ticket itself stays open for `/jimplement`; on an audit board the resolution
  is what the fix is written from.
