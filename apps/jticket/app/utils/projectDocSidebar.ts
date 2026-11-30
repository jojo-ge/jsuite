// The project page's Docs tab: a sidebar of the project's documents, grouped
// by kind, narrowed by a kind and a text selector, beside the selected one
// read inline (components/ProjectDocs.vue). Pure — the joining, filtering,
// grouping and selection all live here.
//
// A document's kind is the first tag on its POOL document (`@jsuite/documents/tags`),
// not a DOC-n's `labels` — the same kind the All documents library files it under.
import { searchWords } from '@jsuite/documents/tags'
import type { DocStatus } from '~/composables/useTracker'
import { DOCUMENT_KIND_META, documentKindMeta } from './documentLibrary'

/** The slice of a tracker doc (DOC-n) the sidebar needs. */
export interface SidebarDocInput {
  id: string
  key: string
  title: string
  documentKey: string
  status: DocStatus
}

/** The slice of a pool document's metadata (`GET /api/documents`) the sidebar needs. */
export interface SidebarPoolMeta {
  key: string
  tags?: readonly string[]
}

export interface SidebarDoc extends SidebarDocInput {
  /** The pool document's kind (its first tag), or null when it has none — or no content yet. */
  kind: string | null
}

export interface SidebarFilter {
  /** One kind to keep; null or '' keeps every kind. `UNTAGGED` keeps the documents with none. */
  kind?: string | null
  /** Every whitespace-separated word must appear in the key, title, pool key or kind. */
  query?: string
}

export interface SidebarGroup {
  /** The kind, or null for the untagged documents. */
  kind: string | null
  label: string
  docs: SidebarDoc[]
}

/** The kind selector's value for "no kind set". */
export const UNTAGGED = '__untagged'

/** The project's docs, each with its pool document's kind, in the order given. */
export function sidebarDocs(docs: readonly SidebarDocInput[], pool: readonly SidebarPoolMeta[]): SidebarDoc[] {
  const kindOf = new Map<string, string | null>()
  for (const m of pool) kindOf.set(m.key, m.tags?.[0] ?? null)
  return docs.map((d) => ({ ...d, kind: (d.documentKey && kindOf.get(d.documentKey)) || null }))
}

// Known kinds in DOCUMENT_KIND_META's order (the library's five first), then
// any other tag alphabetically, then the untagged documents last.
const KNOWN_KINDS = Object.keys(DOCUMENT_KIND_META)
function compareKinds(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  const ia = KNOWN_KINDS.indexOf(a)
  const ib = KNOWN_KINDS.indexOf(b)
  if (ia >= 0 && ib >= 0) return ia - ib
  if (ia >= 0 || ib >= 0) return ia >= 0 ? -1 : 1
  return a.localeCompare(b)
}

/** The rows the selectors leave, in the order given. */
export function filterSidebarDocs(docs: readonly SidebarDoc[], filter: SidebarFilter = {}): SidebarDoc[] {
  const words = searchWords(filter.query)
  const kind = filter.kind || null
  return docs.filter((d) => {
    if (kind === UNTAGGED ? d.kind !== null : kind !== null && d.kind !== kind) return false
    if (!words.length) return true
    const hay = [d.key, d.title, d.documentKey, d.kind, documentKindMeta(d.kind).label].filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** The rows grouped by kind — known kinds first, untagged last; each group keeps the order given. */
export function groupSidebarDocs(docs: readonly SidebarDoc[]): SidebarGroup[] {
  const groups = new Map<string | null, SidebarDoc[]>()
  for (const d of docs) {
    const list = groups.get(d.kind)
    if (list) list.push(d)
    else groups.set(d.kind, [d])
  }
  return [...groups.keys()]
    .sort(compareKinds)
    .map((kind) => ({ kind, label: documentKindMeta(kind).label, docs: groups.get(kind)! }))
}

/** The kind selector's items: every kind among the project's docs, in group order, with its count. */
export function sidebarKindItems(docs: readonly SidebarDoc[]): { value: string; label: string; count: number }[] {
  return groupSidebarDocs(docs).map((g) => ({ value: g.kind ?? UNTAGGED, label: g.label, count: g.docs.length }))
}

/**
 * The document the tab shows: the one `?doc=` names — by DOC key, id or pool
 * key — or, with none named or one that isn't the project's, the first in the
 * sidebar's order. The selectors narrow the list, never the selection: a
 * document filtered out of the sidebar stays open. Null with no documents.
 */
export function selectSidebarDoc(docs: readonly SidebarDoc[], named: unknown): SidebarDoc | null {
  return namedSidebarDoc(docs, named) ?? groupSidebarDocs(docs)[0]?.docs[0] ?? null
}

/** The doc `?doc=` names — by DOC key, id or pool key — when it is one of these; else null. */
export function namedSidebarDoc(docs: readonly SidebarDoc[], named: unknown): SidebarDoc | null {
  const r = typeof named === 'string' ? named.trim() : ''
  if (!r) return null
  return docs.find((d) => d.key === r || d.id === r || (!!d.documentKey && d.documentKey === r)) ?? null
}
