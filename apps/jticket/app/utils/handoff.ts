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
// it is never cut.
//
// Either kind also says where the skill it names is on disk (`skillFallback`):
// a session whose command did not run cannot load one itself — most of jSuite's
// skills are typed-only, so the Skill tool refuses them — and some then ended
// their turn with nothing done. Added where every dispatch goes out, so an
// override gets it like a built-in.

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

/** Everything up to a hand-off's first newline. */
const firstLine = (text: string) => text.split(/[\r\n]/, 1)[0]!

/** Quoted text in a hand-off: a ticket's, project's or PR's title, not jTicket's own words. */
const QUOTED = /"[^"]*"/g
/** A `/name` in running text: not a path, a URL, or the inside of a placeholder. */
const NAMED_SKILL = /(?<![\w./~:}>*-])\/([a-z][\w-]*)(?![\w/:-])/gi

/**
 * The sentence naming the SKILL.md of the skill a hand-off opens with — or,
 * when it opens with no command, of each skill its first line names. '' when
 * it names none, when `fileOf` knows no file for them, or when the hand-off
 * already gives the path. Short, because a command hand-off's length decides
 * whether its command runs at all. Only jTicket's own words are read: not what
 * follows a newline, which may be a collaborator's text (framing.ts), and not
 * what is in quotes — a PR titled "Teach /retro the rule" asks for no skill.
 */
export function skillFallback(prompt: string, fileOf: (skill: string) => string | null): string {
  const text = prompt.trimStart()
  const line = firstLine(text)
  const command = isCommandHandoff(text)
  const names = command ? [/^\/([\w:-]+)/.exec(line)![1]!] : [...new Set([...line.replace(QUOTED, '""').matchAll(NAMED_SKILL)].map((m) => m[1]!))]
  const files = names
    .filter((name) => !text.includes(`/skills/${name}/SKILL.md`))
    .map((name) => ({ name, path: fileOf(name) }))
    .filter((f) => f.path)
  if (!files.length) return ''
  return command
    ? `(If the skill didn't load, read and follow ${files[0]!.path}.)`
    : `(If a skill named here didn't load, read and follow its file: ${files.map((f) => `/${f.name} is ${f.path}`).join(', ')}.)`
}

/** A hand-off with its skill fallback at the end of its first line — before any collaborator's text. */
export function withFallback(prompt: string, note: string): string {
  if (!note) return prompt
  const text = prompt.trim()
  const line = firstLine(text)
  return `${line.trimEnd()} ${note}${text.slice(line.length)}`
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
 * the rest on the API: the session's id. `note` is the skill fallback: always
 * in the typed part, and counted in its length.
 */
export function splitHandoff(prompt: string, id: string, max = HANDOFF_TYPED_MAX, note = ''): { typed: string; rest: string } {
  const text = prompt.trim()
  const newline = text.search(/[\r\n]/)
  const whole = withFallback(prompt, note)
  if (!isCommandHandoff(text) || !id || (whole.length <= max && newline < 0)) return { typed: whole, rest: '' }

  const pointer = [note, handoffRestPointer(id)].filter(Boolean).join(' ')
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
  if (!rest) return { typed: withFallback(head, note), rest: '' }
  return { typed: `${head} ${pointer}`, rest }
}
