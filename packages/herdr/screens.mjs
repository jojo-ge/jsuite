// Reading what is on a pane's screen: claude's input box, its folder-trust
// dialog, a shell's startup question. Pure text → answer, shared by both
// backends.

const RULE_RE = /^\s*[╭╰]?─{8,}[╮╯]?\s*$/
const INPUT_RE = /^\s*│?\s*[❯>](\s|$)/

/**
 * Split a claude screen into what's above its input box and the text in the
 * box (`input`, '' when empty). The box is a horizontal rule, a line starting
 * '❯', then everything up to the next rule. `input` is null when no box is
 * on screen (a dialog, a different UI) — callers must not read that as empty.
 */
export function readInputBox(screen) {
  const lines = String(screen ?? '').split('\n')
  for (let i = lines.length - 1; i > 0; i--) {
    if (!INPUT_RE.test(lines[i]) || !RULE_RE.test(lines[i - 1])) continue
    const box = [lines[i].replace(INPUT_RE, '')]
    for (let j = i + 1; j < lines.length && !RULE_RE.test(lines[j]); j++) box.push(lines[j].replace(/^\s*│/, ''))
    return { input: box.join('\n').replace(/│\s*$/gm, '').trim(), before: lines.slice(0, i - 1).join('\n') }
  }
  return { input: null, before: String(screen ?? '') }
}

/**
 * The keys that accept claude's trust-this-folder dialog, or null when the
 * screen isn't that dialog (or its options can't be read). Works out the
 * moves from wherever the cursor sits to the "Yes" option, so it holds
 * whichever order claude lists them in — Enter alone picks "No, exit" today.
 */
export function trustDialogKeys(screen) {
  const text = String(screen ?? '')
  if (!/trust (the files in )?this (folder|directory)|one you trust/i.test(text)) return null
  // Options may be numbered ('❯ 1. Yes, …') or not ('❯ No, exit').
  const options = text.split('\n').filter((l) => /^\s*(?:[❯›>]\s*)?(?:\d+\.\s+)?(?:yes|no)\b/i.test(l))
  const yes = options.findIndex((l) => /\byes\b/i.test(l))
  const cursor = options.findIndex((l) => /^\s*[❯›>]/.test(l))
  if (yes < 0 || cursor < 0) return null
  const moves = yes - cursor
  return [...Array(Math.abs(moves)).fill(moves > 0 ? 'down' : 'up'), 'enter']
}

/** The last `n` lines of a screen, for an error message. */
export const tail = (text, n = 12) => String(text ?? '').trimEnd().split('\n').slice(-n).join('\n')

const YES_NO_RE = /[[(]\s*y(?:es)?\s*\/\s*n(?:o)?\s*[\])]/i

/**
 * A yes/no question a shell's startup asked in a fresh pane — oh-my-zsh's
 * "[oh-my-zsh] Would you like to update? [Y/n]" — which swallows the launch
 * command typed at it. 'pending' = it is the screen's last line, still
 * waiting for its answer; 'passed' = it is among the last lines but the
 * shell has moved on; null = no such question on screen.
 */
export function shellQuestion(screen) {
  const lines = String(screen ?? '').split('\n').map((l) => l.trimEnd()).filter(Boolean)
  if (!lines.length) return null
  if (YES_NO_RE.test(lines.at(-1))) return 'pending'
  return lines.slice(-6).some((l) => YES_NO_RE.test(l)) ? 'passed' : null
}
