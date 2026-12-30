---
name: jcontract
description: Prepare the decisions of a jTicket contract build for the operator to settle on its Contract tab, and read what they type there (an answer, a question or an objection). Dispatched by a run that reaches a contract, as /jcontract PROJ-n.
argument-hint: "[PROJ-n]"
disable-model-invocation: true
---

# jcontract

A **contract** build writes down what several builds share, before any of them
starts. The operator decides what it says; agents write it. You prepare those
decisions as a page in jTicket. The operator walks through it there, and is not
in this pane: ask nothing here.

You read only: no code, no branch, no ticket changes. Every jTicket call goes
through `jt` (`jt help`).

```bash
P=PROJ-7       # the project you were invoked with
S=…            # the session id your hand-off ends with
```

## 1. See what there is to do

```bash
jt get /api/projects/$P/contract | jq '{work, blocked, ticket, branch, graph, lanes, tickets, earlier}'
```

- `work: "prepare"` → §2.
- `work: "read"` → another session prepared the page and is gone. Read it
  (`jt get /api/projects/$P/contract | jq .page`), then go to §4.
- `work: ""` → nothing waits for you. Stop.

## 2. Find what is open

Read all of these before you write the first question:

- every ticket of this build, and every ticket of the builds in `lanes`
  (`jt show TICK-n`; `jt get /api/projects/PROJ-m`);
- the plan they came from: its spec and every decision doc they name
  (`jt get /api/documents/DOC-n`), and the codebase's ADRs;
- `earlier`: what the operator settled on the graph's other contracts;
- the code the seams touch. You are in the main checkout; the contract is
  written on `branch`, so read files as they are there
  (`git show <branch>:path`) when it is set.

A decision belongs on the page when all three hold:

1. **It is open.** No doc, ADR, ticket or earlier answer settles it. What is
   settled goes under `known`, with its source.
2. **It changes what a person gets, keeps or loses**, or what is hard to change
   later. Names, addresses, status codes and file layout are yours: put them in
   `base`, or in a small gap.
3. **Two lanes would answer it differently** if nobody settled it here.

Then check every possible answer against what the operator decided before. Where
one goes against it, that answer carries a `conflict`, also when you recommend
it. Check the answers against each other too: a pair that cannot both stand is
a clash.

Done when each seam in the contract ticket is settled by a source, by a decision
on your page, or by your own choice written in `base` or a gap. A plan that
leaves nothing open gives `"decisions": []`, and the run goes straight on.

## 3. Write the page, and send it

The operator has just switched to this from something else. Write for that
moment: plain words, short sentences, nothing that needs the ticket open beside
it. The shape, field by field, with a whole example decision, is in
[page.md](reference/page.md). Read it before you write.

- **The question** is one sentence about what a person gets, keeps or loses. It
  reads by itself, without the context line. Code words go in `code` only.
- **The example** is a person with a name, a day and a place, up to the moment
  where the answer matters. Each answer's `ending` finishes that same story, so
  that comparing endings is comparing answers.
- **The catch** is the worst thing the answer does, in the example's terms.
- **Decide behaviour only.** What a screen looks like, its buttons and its
  wording are settled when the feature is built.
- **One block, or none.** Pick the one that shows what a sentence cannot.
- **Order** the decisions so that each one can be read after the ones above it.

```bash
jt put /api/projects/$P/contract @page.json | jq '{ok, decisions, url}'
```

`page.json` holds `session` (your `$S`), `why`, `decisions`, `clashes` and
`base`. Write it in your scratch directory. A 400 lists every problem under
`data.problems`: fix them all and send it again. A 409 means that the page is no
longer yours: stop.

Then stop, and stay in this pane. jTicket tells the operator, and types a line
here when they have typed something for you to read.

## 4. Read their words

The operator watches a spinner until you answer. An answer needs no looking up:
you know this contract, and the page is in your context. A question or an
objection may need a look at a doc or the code: take it, and keep it to that one
thing.

```bash
jt get /api/projects/$P/contract/asks | jq '.asks'
```

Each ask says what they were on (`about`): `answer`, the question itself;
`aside`, something beside an answer that stands meanwhile; `gap`, what they typed
in its gaps. Read what the words are, whatever the box they came from, and send
one reading for each (`decision` and `ask` as you got them):

| They | Send |
| --- | --- |
| answer the question | `pick`, a prepared answer (most mean one), or `own`, a new one |
| fill a gap | `gaps`, a value for each |
| ask something | `reply`, with its `source` |
| say that the question is wrong, is not worth asking, or that one is missing | `reply`, with `change` |
| cannot be understood | `unsure`, one sentence that says what you cannot tell |

```bash
jt post /api/projects/$P/contract/reading '{"decision": "zone", "ask": "<ask>", "pick": "start"}'
```

[reading.md](reference/reading.md) has each one whole. Read it before you send
anything but a `pick`.

Their words decide, also when you recommended something else: the catch is where
you say what it costs. What they settled stays settled until they open it, and a
question is left out only on their yes. `late: true` means that they have changed
their words meanwhile: get the asks again. When the list is empty, stop and wait.

jTicket closes this pane once the last decision is settled. They may still ask
something after that: then you are sent for that alone (`work: "read"`).
