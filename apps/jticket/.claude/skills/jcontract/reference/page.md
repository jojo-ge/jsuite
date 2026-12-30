# The page, field by field

Contents:

- [The whole page](#the-whole-page)
- [A decision](#a-decision), with a whole example
- [Blocks](#blocks)

## The whole page

```jsonc
{
  "session": "<the id your hand-off ends with>",
  "why": {
    "title": "Members can't build up a post through the day",   // the problem, as a person has it
    "lead": "They get one moment to post, and what happens after it is left out.",
    "problem": [{ "head": "A post is made in one sitting", "text": "…", "source": "DOC-361" }],
    "pull": "",            // one sentence worth remembering; "" = none
    "examples": [{ "who": "Maya", "story": "…", "today": "how it goes now", "after": "how it goes then" }],
    "shared": "Which builds share this, and why they agree on it first.",
    "risks": [{ "head": "A photo is lost for good", "text": "…", "source": "DOC-359" }],
    "not": "What this contract does not settle."
  },
  "decisions": [ /* below */ ],
  "clashes": [{
    "when": { "zone": "start", "closed": "arrived" },   // decision → answer, two or more
    "open": "closed",                                    // the one that is asked again
    "text": "Why the two cannot both stand, in the examples' terms."
  }],
  "base": [{ "file": "shared/draft.ts", "text": "export interface Draft {\n  id: string\n}" }]
}
```

`why` is read first, down the page: two to four `problem` paragraphs, one or two
`examples`, and only the `risks` that would hurt. `base` is the code that holds
whatever is answered.

## A decision

```json
{
  "id": "closed",
  "group": "When a day ends",
  "title": "A photo that arrives late",
  "context": "A draft takes photos until its day ends. A photo needs time to upload, so it can be sent before midnight and arrive after it.",
  "question": "When a member adds a photo just before the deadline and it arrives just after, should it count?",
  "who": "Priya",
  "story": "It is 23:58 in a hotel. Priya picks a video of the sunset for Tuesday's draft and presses \"Add\". The Wi-Fi is slow, and the video arrives at 00:01.",
  "known": [{ "text": "A draft closes at the end of its day.", "source": "DOC-346" }],
  "block": {
    "kind": "rule",
    "text": "A photo for a post that is up is refused when it arrives after midnight.",
    "source": "DOC-368",
    "so": "Another answer here means that drafts and posts follow different rules on the same evening."
  },
  "tickets": ["TICK-1817"],
  "picks": [
    {
      "id": "arrived",
      "name": "It has to arrive in time",
      "say": "A photo counts when it reaches us before the deadline.",
      "ending": "The video is refused. Tuesday's draft stays without the sunset.",
      "catch": "Priya did everything right, and loses the photo to the hotel's Wi-Fi.",
      "recommended": true,
      "code": [{ "file": "server/services/draft/side.ts", "text": "closesAfter(place: DraftPlace): CalendarDay" }],
      "gaps": []
    },
    {
      "id": "pressed",
      "name": "Pressing \"Add\" in time is enough",
      "say": "A photo counts when the member pressed \"Add\" before the deadline.",
      "ending": "The video joins, because Priya pressed in time.",
      "catch": "The phone tells us when they pressed, so somebody could lie about it.",
      "conflict": { "text": "A post that is up goes by when the photo arrives.", "source": "DOC-368" },
      "code": [{ "file": "shared/draft-requests.ts", "text": "pressedAgoMs: z.number().int().min(0).max(10 * 60_000)" }],
      "gaps": [{
        "id": "late",
        "question": "How late may it still arrive?",
        "value": "Up to 10 minutes",
        "alternatives": ["Up to 1 hour", "Any time"],
        "big": true,
        "why": "The longer it is, the later a day is really over."
      }]
    }
  ]
}
```

- **Ids** (decision, answer, gap): lower-case letters, digits and hyphens.
- **`picks`**: two to four, and exactly one `recommended`. `say` is what the
  operator agrees to, and what the agents build from.
- **`gaps`**: what the answer leaves open. A `big` one is asked, with your
  `value` first and at least one alternative. The others are filled in with your
  `value` and listed, so they can be changed. At most two big ones an answer.
- **`tickets`**: this build's tickets that wait for the answer. Each gets the
  answers that name it; a ticket that none names gets them all.
- **`code`**: only the lines this answer writes.

## Blocks

Shown beside the question until it is answered. Leave `block` out when the
example says it all.

| `kind` | Use it when | Fields |
| --- | --- | --- |
| `steps` | two devices, or a phone and the server, each know something different | `columns`, `rows`, `hot` |
| `clocks` | the answer depends on what time it is in two places | `columns`, `rows`, `hot` |
| `differs` | the question is whether two things should share their rules | `columns`, `rows`, `hot` |
| `rule` | an earlier decision limits this one, or says the opposite | `text`, `source`, `so` |
| `stakes` | the answer is hard to change later | `worst`, `later` |

A row is its label and then one cell for each column, so it is one longer than
`columns`; an empty cell is `""`. `hot` is the number of the row the question is
about, from 0, or left out.
