# A HITL ticket that only needs the human's words

Two sessions follow these steps, both before a run starts: `/jrunplan`, while
it builds a run plan by hand, and `/jgraph-questions`, before a graph's run
starts its first build. Once a run is on, nobody asks.

For each open HITL ticket, read what it waits on: its description, acceptance
criteria and comments, and the code it names.

## Words, or hands?

- **Words settle it** when the human can unblock it by *saying* something: a
  choice between options, a name, a value, a yes or no, a priority. Ask it.
- **It needs hands** when the human has to *do* something: a manual test on a
  device, a login or a secret, a purchase, a call to a person, a deploy only
  they may run. Do not ask about it. It stays HITL.

A ticket that needs both stays HITL: an agent could not finish it. So does an
approval of a contract: there is nothing to read until the contract is written.
A contract's decisions (`contract:decisions`) are asked on its Contract tab, when
the run gets there: leave that ticket as it is.

## Ask

Use the `AskUserQuestion` tool: it is what flags your pane for the human. One
call for each ticket, with up to 4 questions in it:

- `header` — the ticket key.
- `question` — stands on its own: name the ticket and what the answer changes.
- 2–4 concrete options, your recommendation first and marked `(Recommended)`.
  The tool adds **Other** for an answer in their own words.

Wait for the answer before the next ticket. Never answer for them.

## Write the answer down

Write the comment first, then change the ticket to AFK:

```bash
jt comment TICK-n "**Answered before the run:**
- <question> — <answer>"
# labels are replaced wholesale: swap hitl for afk, keep the rest
jt set TICK-n labels="$(jt show TICK-n | jq -r '[.labels[] | if . == "hitl" then "afk" else . end] | unique | join(",")')"
```

A ticket titled `Figure out: …` is the human's whatever its label. Retitle it
without the prefix too (`jt set TICK-n title="…"`), so its agent records the
decision from your comment.

## When it stays HITL

The human skips the question, can't answer yet, or the answer turns out to need
their hands: leave the ticket HITL, change nothing on it, and name it when you
report. Do not ask it a second time.
