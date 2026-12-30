# What to send for their words

Every reading is `POST /api/projects/<key>/contract/reading` with `decision` and
`ask` as `GET …/contract/asks` gave them, and one or more of the parts below.

Contents:

- [An answer](#an-answer): `pick`, `own`, `unsure`
- [A question](#a-question): `reply`
- [An objection](#an-objection): `reply` with `change`
- [Words in a gap](#words-in-a-gap): `gaps`

## An answer

They mean one of the prepared answers:

```json
{ "decision": "zone", "ask": "<ask>", "pick": "start" }
```

They mean something else, and it can be built. Write it in the page's shape,
without an id. `clashes` name it as `own`:

```json
{
  "decision": "zone",
  "ask": "<ask>",
  "own": {
    "name": "The later one",
    "say": "The day ends at the later of the two midnights.",
    "ending": "The photo joins: it is still 20:30 in London.",
    "catch": "A draft can stay open for a day and a half.",
    "conflict": { "text": "The rest of the app uses the time zone the member is in.", "source": "ADR-0022" },
    "code": [{ "file": "shared/day.ts", "text": "closesAt(member: Member, draft: Draft): Date" }],
    "gaps": []
  },
  "clashes": [{ "when": { "zone": "own", "late": "pressed" }, "open": "late", "text": "Both keep a day open longer than it is." }]
}
```

You cannot tell: `"unsure": "<one sentence, to them, that says what you cannot
tell>"`. They then choose from the answers.

## A question

`reply` answers it. Their answer, if they had one, stays as it was; otherwise
the box is empty for them again.

```json
{
  "decision": "zone",
  "ask": "<ask>",
  "reply": "They stay on the draft. Only photos sent after the deadline are affected, so Sam keeps the two from the morning.",
  "source": "DOC-346"
}
```

- One to four short sentences, the answer first, in the example's terms.
- **Look before you answer.** What the page, a doc or the code settles, say with
  its `source`. What nobody has settled, say that nobody has: when it belongs on
  the page, add the question (below).
- Words that hold an answer and a question get both: `pick` or `own`, with
  `reply`.

## An objection

The question is wrong, one is missing, or one should not be asked. Check it
against the plan and the code. When they are right, change the page and say in
`reply` what you changed. When you find that they are not, `reply` with why and
its `source`, and change nothing: they can insist, and then it is their
decision.

`change` holds one or more of these:

- **`decisions`** — whole decisions, as on the page. One with the id of a
  question on the page replaces it; a new id adds one after this one. Keep the
  `question` and an answer's `say` as they are when only something around them
  was wrong: what they answered is then kept.
- **`clashes`** — for the answers you wrote. `open` names one that isn't settled.
- **`drop`** — ids to leave out. They are asked first, and `reply` is all they
  read there: say what holds in its place. It goes to the agents that write the
  contract, so make it something to build from. An ask with `keep: true` is about
  a question that they kept, or brought back: leave it on the page, unless these
  very words tell you to drop it.

```json
{
  "decision": "zone",
  "ask": "<ask>",
  "reply": "You're right, a draft never closes by the clock. The contract then says: a draft stays open until it is posted or deleted.",
  "change": { "drop": ["zone"] }
}
```

```json
{
  "decision": "zone",
  "ask": "<ask>",
  "reply": "Nobody has decided that. I added it as the next question.",
  "change": {
    "decisions": [{
      "id": "summer",
      "group": "When a day ends",
      "title": "The night the clocks change",
      "context": "Twice a year a day has 23 or 25 hours.",
      "question": "On the night the clocks go back, does a draft stay open for the extra hour?",
      "who": "Sam",
      "story": "It is 1:30 for the second time that night, and Sam adds a photo to Saturday's draft.",
      "known": [],
      "block": null,
      "tickets": [],
      "picks": [
        { "id": "clock", "name": "The clock decides", "say": "A day ends when the clock says midnight.", "ending": "The photo is refused.", "recommended": true, "code": [], "gaps": [] },
        { "id": "hours", "name": "Always 24 hours", "say": "A day ends 24 hours after it began.", "ending": "The photo joins.", "catch": "In spring, a draft closes at 1:00.", "code": [], "gaps": [] }
      ]
    }]
  }
}
```

A decision they settled elsewhere is theirs: changing or dropping it is a 400.
When their words mean that it should be looked at again, name it in `reply`.

## Words in a gap

`about` is `gap`, and the ask's `gaps` hold each question with what they typed.
Send every one of them back.

```json
{ "decision": "late", "ask": "<ask>", "gaps": { "limit": { "value": "the whole night" } } }
```

- Their words can be built as they are → send them back unchanged. They are not
  asked again.
- They are vague, or cost something, or go against an earlier decision → send
  what the contract would say as `value` (`"Until 6:00 the next morning"`), and
  the cost as `catch`, in one sentence. They see both, and say yes or no.
