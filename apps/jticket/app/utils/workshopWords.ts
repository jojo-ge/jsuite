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
