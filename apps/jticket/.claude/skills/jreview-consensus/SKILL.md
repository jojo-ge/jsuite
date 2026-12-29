---
name: jreview-consensus
description: Close a consensus or agreement review run — keep the findings every reviewer raised and hand them back to jTicket, which files them as tickets.
argument-hint: "[KEY]"
disable-model-invocation: true
---

# jreview-consensus

Several reviewers ran independently over the same diff and each published a
report document. Your job is to find the findings **every** reviewer raised:
agreement is the filter. A finding that only some reviewers raised lost the
vote, and its severity and a prover settle it, never your judgment (§2,
"Lost the vote"). You run in the reviewed checkout (cwd), so you can read the
code. Don't add findings of your own.

Argument: the review key.

API: jTicket — the review engine included — through the `jt` CLI
(`jt project KEY`, `jt projects --json`, `jt post PATH JSON|@file|-`, `jt new`,
`jt set` — `jt` alone prints the verbs). Never hand-build curl against :43000.

The run is one of two kinds, and §1 tells you which. This file holds what
both share — reading the run (§1) and the matching rules (§2); the rest of
each kind is in its own file under `reference/` (the last section here says which). Every review belongs to
a jTicket project and its findings always end up as tickets there — the two
kinds differ in who files them and what the tickets are for:

| | **Consensus review** (`consensus` is set) | **Agreement review** (`agreement` is set) |
| --- | --- | --- |
| Who asked | jTicket's auto loop or a run plan — the diff is this loop's own changes | a PR review project's Review tab — the diff is someone else's pull request (or a plan's own Start review — §P) |
| Your job | match and file, don't re-review | match, then also verify each finding and judge approvability |
| Follow | §2 here (an architecture pass: §2a instead), then §3 → §4 — all three in `reference/consensus.md` | §A (a plan review: with §P's changes), in `reference/agreement.md` — in place of §2a–§4 |
| Tickets | **jTicket** files one per agreed in-scope finding you hand back (§3) — or updates the open finding ticket it matches — work the loop implements next; an architecture pass's too (§2a); **you** file only the out-of-scope ones, into the codebase's standing Pre-deploy or Post-deploy project (§3a) | **jTicket** files one per finding you hand back (§A5) — the human posts them to the PR or has them fixed locally; a plan review's land on the plan as HITL decision tickets. You file none |
| You write | no document | the consensus document (§A4) |
| You POST | the findings (and any keys you filed) to `/consensus` (§4) — never `/findings` | the findings + assessment to `/findings` (§A5) — never `/consensus` |

## 1. Read the run

```sh
jt get /api/reviews/<key>
```

Gives `repoPath`, `base`, `branch`, `reviewers[]` (`n`, `docKey`, `status`),
`consensus` (`projectKey`, `loop`) — or, instead, `agreement` (`loop`) with
`project`, `pr`, `verify` and
`triage.docKey`: an agreement review, §A; with `subject` (`kind: plan`,
`projectKey`) as well it is a **plan review** — §A with §P's changes — and `pass` — `consensus` (or unset) for
the regular run, or `architecture`: one reviewer ran the `/jarch-review`
skill and the rules in §2a (`reference/consensus.md`) apply instead of §2. Every reviewer is `done` —
read each report:

```sh
jt get /api/documents/<docKey>
```

Findings are the callout blocks (ids `f1`, `f2`, … titled `[severity] claim`),
usually with `**Where:**` and `**Category:**` lines.

## 2. Match

- Two findings **match** when they describe the same underlying defect — same
  root cause at the same place — however differently worded. Different
  symptoms of one root cause match. The same smell in two unrelated places
  does not.
- A finding is **agreed** when every reviewer's report has a match for it.
  Keep only agreed findings. (With one reviewer agreement is trivial — every
  finding is agreed; the code check below is then your only filter.) Don't add findings of your own, and don't rescue
  a finding one reviewer missed because you think it's right.
- **Lost the vote.** A finding that some reviewer's report has no match for
  is not agreed, and it is not dropped yet. On a regular pass and on an
  agreement review, read
  `~/.claude/skills/jreview-consensus/reference/undecided.md` in full when
  the matching is done, and follow it to the end before your hand-back: a
  prover settles each `high` or `critical` one, each `medium` one goes on
  record, and the POST carries what became of them.
- Drop an agreed finding only when reading the code (`git diff
  <base>...HEAD`) shows it is plainly wrong. Say so in your final reply.
- For each agreed finding: the clearest title, the most concrete failure
  scenario, and the **highest severity the code justifies**.
- **Scope.** Each report marks its findings `**Scope:** in` or `out`. An
  agreed finding is **in scope** when any reviewer marked it in, or its
  severity is `critical` (a break is always fixed), or it concerns code this
  diff added or changed. It is **out of scope** when every reviewer marked it
  out and it is pre-existing debt, an unrelated refactor or a nice-to-have.
  Reports without scope lines (older reviewers): in scope when the finding
  sits in the diff, out otherwise.
- **Four rules decide what an agreed finding's ticket is** (a consensus
  review; `reference/consensus.md` has each in full):
  1. A fix that changes more files than its `file` names the others in
     `otherFiles`, so two fixes that share a file never run side by side (§3).
  2. A finding about a document has category `docs`. Its fix is held to the
     text and the codebase's doc checks, never to a new test (§3).
  3. A point only the operator can decide goes back as `"kind": "question"`,
     with both answers and what each changes. It is not a fix (§3).
  4. On an architecture pass, a proven bug of `medium` severity or higher is
     `"kind": "mandatory"`, whatever its category (§2a).
- Count the distinct findings you weighed (agreed or not) — that's
  `considered`.

## Then: the file for your kind of run

Each kind of run has its own file beside this one (installed under
`~/.claude/skills/jreview-consensus/reference/`). Read the one for your run,
in full, before you do anything else, and follow it to its hand-back:

| The run | Read | It covers |
| --- | --- | --- |
| `consensus` is set — a regular pass, or `pass: architecture` | [reference/consensus.md](reference/consensus.md) | §2a an architecture pass · §3 the in-scope findings · §3a out-of-scope findings → Pre-deploy or Post-deploy · §4 hand back |
| `agreement` is set — a PR review, or a plan review (`subject.kind: plan`) | [reference/agreement.md](reference/agreement.md) | §A1 match · §A2 verify · §A3 assess · §A4 the summary document · §A5 hand back · §P a plan review |

The two never mix: a consensus review POSTs to `/consensus` and an agreement
review to `/findings`, and each file's last step (§4, §A5) is the POST its caller
waits on. Write that JSON to a file with the Write tool, never a Bash heredoc — a
heredoc whose text names a denied command is refused — and send it with
`jt post … @file`. A session that stops after §2 leaves the loop, or the Review tab, waiting.

