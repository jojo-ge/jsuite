// How long a hand-off may be, and what happens to one that is longer.
//
// jTicket hands work to a claude session by typing one line into its herdr
// pane. herdr delivers that line as a paste, and Claude Code collapses a paste
// of more than about 800 characters into pasted text — which is shown to the
// model as content somebody pasted, and never runs as a command. A hand-off
// that opens with /jimplement but is 5,000 characters long therefore reached
// its session as text to read, the skill never invoked: measured over 45 days
// (December 2026, Claude Code 2.1.33x–2.1.35x), every hand-off of up to 632
// characters ran as a command and every one from 816 up arrived as a paste.
//
// So a hand-off that opens with a command is kept short, two ways:
//
//   1. The built-in hand-offs say only what the session's skill cannot know —
//      which ticket, which branch, who dispatched it — and the standing rules
//      live in the skill (`runsSkill` is how a rider asks which form to take).
//   2. Whatever is still too long (a ticket's own text, an override, a review's
//      long brief, a global skill's jTicket-specific instructions) is cut at a
//      sentence: the head is typed, the rest is kept by jTicket and fetched by
//      the session (`splitHandoff`; served at GET /api/handoffs/:id).
//
// A hand-off that opens with no command is plain text however it arrives, so
// it is left whole.

/** A paste longer than this is collapsed by Claude Code, and then runs no command. Between 632 and 816 as measured; 800 is its own constant. */
export const PASTE_COLLAPSE_CHARS = 800

/** The longest hand-off typed as one piece: under the collapse, with room for a sandbox's rewritten URLs. */
export const HANDOFF_TYPED_MAX = 700

/** Does this hand-off open with a slash command — the only kind whose length decides whether its skill runs? */
export function isCommandHandoff(prompt: string): boolean {
  return /^\/[a-z]/i.test(prompt.trimStart())
}

/** Does this hand-off open with `/skill`? What a rider asks before it says in a line what that skill says in full. */
export function runsSkill(prompt: string, skill: string): boolean {
  return new RegExp(`^/${skill.replace(/[^\w-]/g, '')}(?![\\w-])`).test(prompt.trimStart())
}

/** The sentence a cut hand-off ends on: where the rest is. Parenthesised, so it reads as an aside to whatever sentence it follows. */
export function handoffRestPointer(id: string): string {
  return `(This hand-off continues: run \`jt get /api/handoffs/${id}\` and read it before anything else — it is the rest of this message.)`
}

/** Where a hand-off may be cut: after a sentence, before the next one — never at a colon, which would type a label and fetch what it labels. */
const SENTENCE_END = /[.!?][)"'`\]]*\s+(?=\S)/g

/**
 * A hand-off as it is typed, and the rest jTicket keeps for the session to
 * fetch ('' when nothing was cut). Only a hand-off that opens with a command
 * and is longer than `max`, or holds a newline (a typed newline would submit
 * it early), is cut — at the last sentence end that leaves room for the
 * pointer, or at a word when its first sentence alone is too long. `id` names
 * the rest on the API: the session's id.
 */
export function splitHandoff(prompt: string, id: string, max = HANDOFF_TYPED_MAX): { typed: string; rest: string } {
  const text = prompt.trim()
  const newline = text.search(/[\r\n]/)
  if (!isCommandHandoff(text) || !id || (text.length <= max && newline < 0)) return { typed: prompt, rest: '' }

  const pointer = handoffRestPointer(id)
  const room = max - pointer.length - 1
  // Never past the first newline: everything typed is one line.
  const limit = Math.min(room, newline < 0 ? text.length : newline)
  let cut = 0
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].trimEnd().length
    if (end > limit) break
    cut = end
  }
  if (newline >= 0 && newline <= room) cut = Math.max(cut, newline)
  if (!cut) {
    // One sentence longer than the room: cut at a word, so no key or path is split.
    const at = text.lastIndexOf(' ', limit)
    cut = at > 0 ? at : limit
  }
  const head = text.slice(0, cut).trimEnd()
  const rest = text.slice(cut).trim()
  if (!rest) return { typed: head, rest: '' }
  return { typed: `${head} ${pointer}`, rest }
}
