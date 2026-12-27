# jreview-consensus — the findings that lost the vote (§U)

A finding **lost the vote** when some reviewer's report has no match for it.
That reviewer may only have missed it: silence is not disagreement. So the
vote decides what is agreed, and this file decides the rest, by severity and
by proof. You never keep or drop one on your own judgment.

It applies after the matching (`SKILL.md` §2, or §A1) on a consensus review's
regular pass and on an agreement review, a plan review included. An
architecture pass has one report and no vote: skip this file.

Contents: §U1 sort by severity · §U2 send the high and critical ones to a
prover · §U3 place each one by its verdict · §U4 add them to the hand-back.

## U1. Sort by severity

Rate each finding that lost the vote yourself, by the rubric the reviewers
used (`~/.claude/skills/jreview-report/SKILL.md`, "Severity"): the highest
severity the code justifies, whatever its reviewer wrote.

| Severity | What happens |
| --- | --- |
| `critical`, `high` | A prover settles it (§U2). |
| `medium` | A record, no ticket: `undecided` entry with fate `recorded` (§U4). |
| `low` | Dropped, no record. It still counts in `considered`. |

**A stronger claim is a finding of its own.** Every reviewer may raise one
defect while one of them claims a worse outcome, at `high` or `critical`,
that the others' reports do not have. The agreed finding keeps the severity
the reports share. The stronger claim lost the vote: send it to a prover. If
it is proved, the agreed finding takes its severity, its proof and its fix,
and stays one finding with one ticket.

## U2. Prove

Launch one prover for each `critical` or `high` finding from §U1: the Agent
tool, `model: "opus"`, `subagent_type: "general-purpose"`, at most 4 in
flight. Launch them as soon as the matching is done, do the rest of your
work for the agreed findings meanwhile, and wait for every prover before the
hand-back. The prompt, filled in:

> You are a prover for a jTicket review. Read
> `~/.claude/skills/jreview-consensus/reference/prover.md` and follow it
> exactly. Review: `<key>`. Checkout: `<absolute cwd>`. Diff: `git diff
> <base>...HEAD` (a plan review: "no diff: the plan `<subject.projectKey>`,
> read-only"). Claim: **[<severity>] <title>** at `<where>`. Scenario:
> <the reviewer's failure scenario>. Raised by reviewer <n>, finding `<fN>`
> of report `<docKey>`.

The prover answers `PROVED`, `UNPROVEN` or `REFUTED` on its first line, with
its evidence, and for `PROVED` the severity it proved and the fix. A prover
that fails or gives no verdict is `UNPROVEN`, with the note "the prover gave
no verdict".

## U3. Place each one by its verdict

**A consensus review** (the loop's own diff):

| Verdict | Where it goes |
| --- | --- |
| `PROVED` | From here it is an agreed finding. Apply §2's scope rule, then §3 (in scope: the loop's fix round) or §3a (out of scope: a standing project, with the label `review:proved` and no `reproduce`). |
| `UNPROVEN` | A ticket in the codebase's **Pre-deploy** project, filed as §3a files one, with the labels `afk`, `jreview`, `review:follow-up`, `review:unproven`, `reproduce`, `from:<projectKey>`, `severity:…`, `category:…`. `/jreproduce` proves it with a failing test or closes it. |
| `REFUTED` | Dropped. Its evidence goes in `undecided` (§U4). |

A proved finding you hand back in §4's `findings` carries two more fields:
`"reviewers": [<the slots that raised it>]` and `"proof": "<the prover's
evidence, one line, under 500 characters>"`. jTicket files it on the loop's
frontier like an agreed one, labelled `review:proved`. Its `description` is
§3's with three changes:

- **Suggested fix** is the prover's fix, in full.
- A **Proof** section follows it: the prover's evidence, with each command,
  output line and `path:line` it gave.
- The footer says "Raised by reviewer <n> of <N> and proved by a prover",
  where §3's says "Agreed by every reviewer".

The Pre-deploy ticket of an unproven finding has §3's description with a
**What the prover tried** section, and the one fact that would settle it.

**An agreement review** (a PR review, or a plan review):

| Verdict | Where it goes |
| --- | --- |
| `PROVED` | In §A5's `findings`, with its true `reviewers`, `"verdict": "confirmed"`, the evidence as `verification` and the fix in `detail`. In §A3 it counts like an agreed finding. |
| `UNPROVEN` | In §A5's `findings`, with its true `reviewers`, `"verdict": "plausible"` and, as `verification`, the one fact that would settle it. The human decides. In §A3 an in-scope one makes the verdict at least `needs-discussion`. |
| `REFUTED` | Dropped. Its evidence goes in `undecided`, and in the summary document's **Dropped** prose. |

jTicket reads a finding whose `reviewers` are not every slot as one that lost
the vote, and its ticket says who raised it. An `UNPROVEN` one is filed for
the human (`hitl`), so no agent fixes a claim that nobody proved. With
`verify: true`, the prover's verdict is that finding's verification: §A2
skips it.

## U4. Add them to the hand-back

Add `undecided` to the body of your POST (`/consensus` in §4, `/findings` in
§A5). It holds every finding of this file that is not in `findings`:

```json
{
  "findings": [],
  "undecided": [
    { "title": "…", "severity": "high", "category": "correctness", "file": "docs/restore.md", "line": 128, "reviewers": [1], "fate": "deferred", "note": "The order lists path 3 for every restore; no run showed the sync.", "ticketKey": "TICK-77" },
    { "title": "…", "severity": "high", "category": "security", "file": "src/auth.ts", "line": 12, "reviewers": [2], "fate": "refuted", "note": "requireOwner at src/auth.ts:9 returns before the read." },
    { "title": "…", "severity": "medium", "category": "test-coverage", "reviewers": [1], "fate": "recorded", "note": "One reviewer; a missing spec for behaviour that works." }
  ],
  "considered": 9,
  "kept": 0
}
```

| `fate` | For | `note` | `ticketKey` |
| --- | --- | --- | --- |
| `deferred` | a consensus review's `UNPROVEN` | what the prover tried | the Pre-deploy ticket |
| `proved` | a consensus review's `PROVED` that went to a standing project | the proof | that ticket |
| `refuted` | every `REFUTED` | the evidence | none |
| `recorded` | every `medium` of §U1 | one line: who raised it, and what it is | none |

`kept` counts the findings in `findings`, the proved ones included. Your
final reply adds the counts to its line: "… · lost the vote: P proved, D kept
for later, R refuted, C on record".
