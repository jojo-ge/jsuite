// PROTOTYPE — throwaway (branch prototype/contract-flow). The words a feature says, by the place a person meets them. Claude drafts
// them before it draws, you rewrite them on the Words board, and only what you send reaches Claude. Names are kept as {tokens}.
export interface WordsLine { id: string; role: 'title' | 'text' | 'button' | 'error'; when: string; text: string; max?: number }
export interface WordsPlace { id: string; label: string; kind: 'screen' | 'push' | 'email' | 'bell'; lines: WordsLine[] }
/** `names`: for each token an everyday name and a long one. */
export interface WorkshopWords { names: Record<string, [string, string]>; places: WordsPlace[] }

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** What a person reads: the names filled in. */
export const filled = (text: string, names: WorkshopWords['names'], long = false) => text.replace(/\{(\w+)\}/g, (all, k) => names[k]?.[long ? 1 : 0] ?? all)
/** Back to tokens: you type "Tom", and it stays whoever sends it. Whole words only, so "Tomorrow" is left alone. */
export const tokened = (text: string, names: WorkshopWords['names'], long = false) =>
  Object.entries(names).sort((a, b) => b[1][long ? 1 : 0].length - a[1][long ? 1 : 0].length).reduce((t, [k, n]) => t.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(n[long ? 1 : 0])}(?![\\p{L}\\p{N}])`, 'gu'), `{${k}}`), text)

/** What is wrong with a set of words Claude sends; empty when nothing is. */
export function wordsProblems(w: WorkshopWords): string[] {
  const out: string[] = []
  if (!w?.names || !Array.isArray(w.places) || !w.places.length) return ['words needs names and places']
  for (const [k, n] of Object.entries(w.names)) if (!Array.isArray(n) || n.length !== 2 || n.some((x) => !x)) out.push(`words: name ${k} needs an everyday one and a long one`)
  const ids = w.places.flatMap((p) => p.lines?.map((l) => l.id) ?? [])
  if (new Set(ids).size !== ids.length) out.push('words: two lines share an id')
  for (const p of w.places) {
    if (!p.id || !p.label || !['screen', 'push', 'email', 'bell'].includes(p.kind) || !p.lines?.length) { out.push(`words, place ${p.id ?? '?'}: id, label, kind (screen, push, email, bell) and lines are required`); continue }
    for (const l of p.lines) {
      if (!l.id || !l.when || !l.text || !['title', 'text', 'button', 'error'].includes(l.role)) out.push(`words, line ${l.id ?? '?'}: id, role, when and text are required`)
      for (const [, k] of String(l.text).matchAll(/\{(\w+)\}/g)) if (!w.names[k!]) out.push(`words, line ${l.id}: {${k}} has no name`)
    }
  }
  return out
}

/** The trial's own words, written by hand from its code: its session began before Claude was asked to draft any. */
export const TRIAL_WORDS: WorkshopWords = {
  names: { sender: ['Tom', 'Maximiliana-Josephine'], member: ['Joseph', 'Bartholomew-Alexander'], group: ['Morning Runners', 'The Thursday Evening Swimmers of Lower Bramley'] },
  places: [
    { id: 'send', label: 'Sending a nudge', kind: 'screen', lines: [
      { id: 'send-button', role: 'button', when: 'Joseph has not posted yet', text: 'Nudge {member}', max: 32 },
      { id: 'send-sent', role: 'text', when: 'Tom sent it', text: 'Nudge sent. You can nudge {member} again tomorrow.' },
      { id: 'send-posted', role: 'text', when: 'Joseph posted today', text: '{member} posted today.' },
      { id: 'send-just', role: 'text', when: 'Joseph posted a second before the tap', text: '{member} just posted, so there is no need to nudge.' },
      { id: 'send-failed', role: 'error', when: 'No connection', text: 'Your nudge did not go out. Check your connection and try again.' },
    ] },
    { id: 'push', label: 'The push Joseph gets', kind: 'push', lines: [
      { id: 'push-title', role: 'title', when: 'First line', text: '{sender} nudged you', max: 40 },
      { id: 'push-body', role: 'text', when: 'Second line', text: 'in {group}', max: 90 },
    ] },
    { id: 'email', label: 'The email Joseph gets', kind: 'email', lines: [
      { id: 'email-subject', role: 'title', when: 'Subject', text: '{sender} nudged you in {group}', max: 60 },
      { id: 'email-heading', role: 'title', when: 'Heading', text: '{sender} nudged you in {group}' },
      { id: 'email-button', role: 'button', when: 'Button', text: 'Open the group', max: 32 },
    ] },
    { id: 'bell', label: 'Under the bell', kind: 'bell', lines: [
      { id: 'bell-row', role: 'text', when: 'One nudge', text: '{sender} nudged you' },
    ] },
  ],
}
