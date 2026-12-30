---
name: jgraph-questions
description: Ask the operator what the open HITL tickets of a jTicket graph wait on, before its run starts the first build. Dispatched by Run graph as /jgraph-questions G-n.
argument-hint: "[G-n]"
disable-model-invocation: true
---

# jgraph-questions

The operator pressed **Run graph**. The run stands still until you report: it
starts no build before that, and it asks nothing after it. So you ask now
everything that words can settle, in this pane, and then you report (§3).

You change tickets only: no code, no branch, no plan, and you start nothing.

```bash
G=G-4   # the graph you were invoked with
```

Every jTicket call goes through `jt` (`jt help`).

## 1. Read the tickets

```bash
jt get /api/graphs/$G/questions | jq '{open, tickets}'
```

`tickets` is the whole list, in the order the builds run: the open HITL tickets
of every build this run will still start. Ask about these and no others. With
`open: false` the run waits for no report (it was stopped, or somebody reported
already): say so and stop.

Read each one (`jt show TICK-n`) and what it links. You are in the codebase's
main checkout: read the code a question is about, so that your recommendation
rests on it. Read all the tickets before you ask the first question. One answer
may settle two of them.

## 2. Ask, and write each answer down

Follow [word-answers.md](../jrunplan/reference/word-answers.md) for each ticket:
which tickets words can settle, how to ask, and what to write on the ticket.

Get the list of §1 again right before each question. A ticket that has left it
is no longer yours to ask about: somebody finished it, or started its build by
hand. A new one in it is.

Sort the tickets in three lists as you go:

- **answered** — the comment is on it, and it reads AFK.
- **skipped** — you asked, and the operator gave no answer. It stays HITL.
- **handsOn** — words cannot settle it. You did not ask. It stays HITL.

## 3. Report — last

```bash
jt post /api/graphs/$G/questions '{"answered": ["TICK-1"], "skipped": ["TICK-2"], "handsOn": ["TICK-3"], "summary": "<one line>"}' | jq '.questions'
```

Every ticket that §1's list still holds is under `skipped` or `handsOn`. Report
also when you have no answer at all. A
400 names what is missing (an answered ticket with no comment, or one that still
reads HITL): put it right and report again. A 409 says that the run waits for
nothing: stop.

Then tell the operator in a few lines which tickets are answered and which stay
HITL, by key and title, and stop. jTicket does the rest: it starts the first
build, and it adds an answered ticket to a run plan that does not hold it.
