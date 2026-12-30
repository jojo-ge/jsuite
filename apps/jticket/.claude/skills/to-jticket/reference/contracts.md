# Contracts: cutting work so it runs side by side

Contents: The stub mark · The contract ticket · The human settles what it says · The human approves every contract · Inside one build · Across builds, in a graph

Two pieces of work wait on each other for one of two reasons. Either the second needs
the first one's **finished code** (it moves real data, or it can only be tried against
the real thing), or it only needs to know **what that code will look like**. The second
reason goes away once the seam is written down first: that is a **contract**.

```
contract ──► lane A ──┐
         ├─► lane B ──┼─► convergence
         └─► lane C ──┘
```

- **Contract** — the shared seams, written as code before anyone builds behind them:
  types, function and API signatures, table shapes and migrations, file ownership. Each
  body not yet written is a **stub** that compiles and is marked.
- **Lane** — one piece of the work, built against the contract beside the others.
- **Convergence** — the lanes brought together, fitted, and shown working as one.

Use one when **two or more** pieces would otherwise run one after another only because
they share a seam. Work that is already independent needs none, and one lane alone needs
none.

## The stub mark

`CONTRACT-STUB(TICK-n): <what belongs here>`, in a comment at the stub, where `TICK-n` is
the ticket that replaces it. It is how sessions, reviewers and jTicket tell work still to
come from work forgotten: a build's last push is refused while its branch holds one.

## The contract ticket

Its description has these four, and its acceptance criteria hold them:

1. **Seams** — each type, signature, endpoint and table: name, inputs, outputs, errors.
   Exact, because a lane builds on it without asking.
2. **Owners** — a table of files or folders → the lane that may change them. A file two
   lanes must touch is split, or the contract writes the shared part itself.
3. **Stubs** — each one with the ticket that replaces it.
4. **Fit** — the checks the convergence runs to show the lanes work together.

Criteria: it compiles, lint and typecheck pass, every existing test passes, and each stub
carries its mark. Migrations belong to the contract, additive ones only, so no two lanes
write one.

## The human settles what it says

A contract is decided before it is written. Give every contract build a decisions
ticket: `type: decision`, `labels: ["hitl", "contract:decisions"]`, titled "Settle the
decisions", and have it block each of the build's `afk` tickets. Its description names
what you know to be open, with the doc or ticket each point comes from; leave the
answers to the operator.

When a run gets there, an agent prepares the questions and the operator settles them on
the project's **Contract** tab. That closes the ticket and puts the answers in the
description of the tickets it blocks, so write those without guessing at an answer. A
contract with nothing open still has the ticket: the agent says so and the run goes on.

## The human approves every contract

A contract is followed by an approval ticket: `type: verification`, `labels: ["hitl"]`, blocked
by the contract ticket. Its description lists what to read (the seams and the owners
table) and what is hard to change afterwards. A session can walk them
through it. Finishing it is the approval.

## Inside one build

The decisions ticket belongs to a build that is a contract by itself. Inside one build, settle
what is open when you cut it. Four kinds of ticket, wired with `blockedBy`:

| Ticket | Type | Labels | Blocked by |
| --- | --- | --- | --- |
| The contract | `task` | `afk` | — |
| Approve the contract | `verification` | `hitl` | the contract |
| One per lane | `story`/`task` | `afk` | the approval |
| Bring the lanes together | `task` | `afk` | every lane |

Give this approval the plain `hitl` label only. The run does all other work first, then
waits for it.

## Across builds, in a graph

The same shape one level up, each box a build. jTicket reads the roles off the graph:

- **Contract build** — holds the decisions ticket, the contract ticket and an approval ticket labelled
  **`contract:approval`** (`["hitl", "contract:approval"]`). That label is what makes the
  build a contract. The approval blocks no ticket: the run holds the lanes by itself.
- **Lane builds** — each comes after the contract build.
- **Convergence build** — comes after **every** lane. jTicket merges the lanes' pull
  requests into it on GitHub before its first ticket starts, so its tickets hold only the
  work that is left: replace the stubs still there, run the contract's **Fit** checks, and
  show the whole working. Give it no "merge the lanes" ticket.

The lanes of a convergence must come from one contract (or another build they share); a
build after two that share nothing has no base to be cut from, and the graph says so.
A build that also needs the code of one released on its own names its contract as
`stackOn` and comes after both: that code is merged in, and the other build's pull request
stays its own.

A contract and its lanes go out in the convergence's pull request: one release. To let one
lane go out by itself first, name it as the convergence's `stackOn`; the contract then
goes out with that lane.

**A check on production holds a release, never a build.** Two ways to say it:

- a `verify` or `risk` reason on the edge, when an earlier build must be verified live;
- a ticket labelled **`release:check`** (`["hitl", "release:check"]`) in a build of that
  release, for anything else a person does before it goes out. Finishing it clears it.

The release's pull request stays a draft that lists what holds it. Two releases that share
no edge have no order: where one must go out first, a `release:check` on the other says so.
