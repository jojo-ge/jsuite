// PROTOTYPE — throwaway (branch prototype/contract-flow). The feature's glossary, settled by the operator before anything is approved,
// and the map of what is around the feature, with the things that can happen next door.
export interface WorkshopTerm { id: string; word: string; means: string; example: string; known?: boolean;
  /** Ids of terms this one takes the place of; and every confirmed word it had, or took over, before. */
  replaces?: string[]; was?: string[] }
/** What the operator wrote about a word or a line of the copy (`term` is its id; '' is the whole list), and what Claude did with it.
 *  `changed` names each earlier answer it changed. `done` once they confirmed after the answer. */
export interface TermNote { id: string; term: string; on: string; text: string; at: string; says?: string; changed?: string[]; done?: boolean; message?: string; state?: 'queued' | 'applying' | 'done' }
/** As the operator confirmed it; `was` is every word it had before. */
export interface SettledTerm { word: string; means: string; was: string[]; at: string }
export const VERDICTS = ['free', 'taken', 'close', 'reserved'] as const
export type Verdict = (typeof VERDICTS)[number]
export interface TermCheck { word: string; means: string; status: 'checking' | 'failed' | Verdict; says: string; places: Array<{ what: string; where: string }>; suggest: string[]; at: string; sent?: boolean }

export interface MapNode { id: string; label: string; does: string; file: string; group: 'feature' | 'around' }
export interface MapFlow { from: string; to: string; says: string }
export interface MapScene { id: string; title: string; story: string; touched: Array<{ at: string; why: string }>; ending: string }
export interface WorkshopMap { nodes: MapNode[]; flows: MapFlow[]; scenes: MapScene[] }

const twice = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i)
export const sameWord = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function termsProblems(terms: WorkshopTerm[], before: WorkshopTerm[], settled: Record<string, SettledTerm>, rework = false): string[] {
  const out: string[] = []
  for (const t of terms) {
    if (!t?.id || !t.word || !t.means || !t.example) { out.push(`term ${t?.id ?? '?'}: id, word, means and example are required`); continue }
    const old = before.find((x) => x.id === t.id)
    if (!rework && settled[t.id] && (!old || old.word !== t.word || old.means !== t.means)) out.push(`term ${t.id}: the operator settled it as "${settled[t.id]!.word}", so it can't be changed here. A new meaning is a new term`)
  }
  const all = [...before.filter((x) => !terms.some((t) => t?.id === x.id)), ...terms].map((t) => ((rework && terms.includes(t) ? undefined : settled[t?.id]?.word) ?? t?.word ?? '').trim().toLowerCase())
  for (const w of new Set(twice(all))) if (w) out.push(`two terms are called "${w}"`)
  return out
}

export function mapProblems(m: WorkshopMap): string[] {
  if (![m?.nodes, m?.flows, m?.scenes].every(Array.isArray)) return ['map needs nodes, flows and scenes']
  const out: string[] = []
  const ids = m.nodes.map((n) => n.id)
  for (const id of new Set(twice(ids))) out.push(`map: two nodes are called ${id}`)
  for (const n of m.nodes) if (!n.id || !n.label || !n.does || !n.file || !['feature', 'around'].includes(n.group)) out.push(`map, node ${n.id ?? '?'}: id, label, does, file and group (feature or around) are required`)
  for (const [group, lo, hi] of [['feature', 3, 9], ['around', 3, 10]] as const) { const n = m.nodes.filter((x) => x.group === group).length; if (n < lo || n > hi) out.push(`map: ${lo} to ${hi} nodes of group ${group}, not ${n}`) }
  for (const f of m.flows) if (!ids.includes(f.from) || !ids.includes(f.to) || !f.says) out.push(`map, flow ${f.from} to ${f.to}: both must be nodes, and says is required`)
  for (const n of m.nodes) if (!m.flows.some((f) => f.from === n.id || f.to === n.id)) out.push(`map: nothing connects ${n.id}`)
  if (m.scenes.length < 3 || m.scenes.length > 8) out.push('map: 3 to 8 scenes')
  for (const s of m.scenes) {
    if (!s.id || !s.title || !s.story || !s.ending || !s.touched?.length) out.push(`map, scene ${s.id ?? '?'}: id, title, story, touched and ending are required`)
    for (const t of s.touched ?? []) if (!ids.includes(t.at) || !t.why) out.push(`map, scene ${s.id}: touched "${t.at}" must be a node, with why`)
  }
  return out
}
