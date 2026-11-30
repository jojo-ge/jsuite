import { describe, expect, it } from 'vitest'
import {
  UNTAGGED,
  filterSidebarDocs,
  groupSidebarDocs,
  namedSidebarDoc,
  selectSidebarDoc,
  sidebarDocs,
  sidebarKindItems,
  type SidebarDocInput,
} from '../app/utils/projectDocSidebar'

const doc = (n: number, title: string, documentKey = `pool-${n}`, status: 'draft' | 'ready' = 'draft'): SidebarDocInput => ({
  id: `id-${n}`,
  key: `DOC-${n}`,
  title,
  documentKey,
  status,
})

const pool = [
  { key: 'pool-1', tags: ['spec'] },
  { key: 'pool-2', tags: ['slice-report'] },
  { key: 'pool-3', tags: [] },
  { key: 'pool-4', tags: ['explainer', 'spec'] },
  { key: 'pool-5', tags: ['zany'] },
  { key: 'pool-6', tags: ['spec'] },
]
const inputs = [
  doc(1, 'Research projects spec'),
  doc(2, 'Slice report before step 2'),
  doc(3, 'Loose notes'),
  doc(4, 'How the reader works'),
  doc(5, 'Odd one'),
  doc(6, 'Second spec', 'pool-6', 'ready'),
  doc(7, 'Not written yet', ''),
]
const rows = sidebarDocs(inputs, pool)

describe('sidebarDocs', () => {
  it("gives each doc its pool document's first tag as its kind, in the order given", () => {
    expect(rows.map((r) => [r.key, r.kind])).toEqual([
      ['DOC-1', 'spec'],
      ['DOC-2', 'slice-report'],
      ['DOC-3', null],
      ['DOC-4', 'explainer'],
      ['DOC-5', 'zany'],
      ['DOC-6', 'spec'],
      ['DOC-7', null],
    ])
  })
  it('reads every doc as untagged before the pool has loaded', () => {
    expect(sidebarDocs(inputs, []).every((r) => r.kind === null)).toBe(true)
  })
})

describe('groupSidebarDocs', () => {
  it('groups by kind — known kinds in the library order, other tags alphabetically, untagged last', () => {
    expect(groupSidebarDocs(rows).map((g) => [g.label, g.docs.map((d) => d.key)])).toEqual([
      ['Explainer', ['DOC-4']],
      ['Spec', ['DOC-1', 'DOC-6']],
      ['Slice report', ['DOC-2']],
      ['zany', ['DOC-5']],
      ['Untagged', ['DOC-3', 'DOC-7']],
    ])
  })
  it('is empty with no docs', () => {
    expect(groupSidebarDocs([])).toEqual([])
  })
})

describe('sidebarKindItems', () => {
  it('lists the kinds in use, in group order, with their counts', () => {
    expect(sidebarKindItems(rows)).toEqual([
      { value: 'explainer', label: 'Explainer', count: 1 },
      { value: 'spec', label: 'Spec', count: 2 },
      { value: 'slice-report', label: 'Slice report', count: 1 },
      { value: 'zany', label: 'zany', count: 1 },
      { value: UNTAGGED, label: 'Untagged', count: 2 },
    ])
  })
})

describe('filterSidebarDocs', () => {
  const keys = (filter: Parameters<typeof filterSidebarDocs>[1]) => filterSidebarDocs(rows, filter).map((d) => d.key)

  it('keeps everything with no filter', () => {
    expect(keys({})).toHaveLength(rows.length)
    expect(keys({ kind: '', query: '  ' })).toHaveLength(rows.length)
  })
  it('narrows by kind', () => {
    expect(keys({ kind: 'spec' })).toEqual(['DOC-1', 'DOC-6'])
  })
  it('narrows to the untagged documents', () => {
    expect(keys({ kind: UNTAGGED })).toEqual(['DOC-3', 'DOC-7'])
  })
  it('narrows by text — every word, case-insensitively, over key, title, pool key and kind', () => {
    expect(keys({ query: 'SPEC' })).toEqual(['DOC-1', 'DOC-6'])
    expect(keys({ query: 'second spec' })).toEqual(['DOC-6'])
    expect(keys({ query: 'doc-3' })).toEqual(['DOC-3'])
    expect(keys({ query: 'pool-5' })).toEqual(['DOC-5'])
    expect(keys({ query: 'slice report' })).toEqual(['DOC-2'])
    expect(keys({ query: 'nothing-matches' })).toEqual([])
  })
  it('narrows by kind and text together', () => {
    expect(keys({ kind: 'spec', query: 'research' })).toEqual(['DOC-1'])
    expect(keys({ kind: 'explainer', query: 'research' })).toEqual([])
  })
})

describe('namedSidebarDoc', () => {
  it('is the doc ?doc= names, or null when it names none of them', () => {
    expect(namedSidebarDoc(rows, 'DOC-2')?.key).toBe('DOC-2')
    expect(namedSidebarDoc(rows, 'DOC-99')).toBeNull()
    expect(namedSidebarDoc(rows, undefined)).toBeNull()
  })
})

describe('selectSidebarDoc', () => {
  it('opens the doc ?doc= names, by DOC key, id or pool key', () => {
    expect(selectSidebarDoc(rows, 'DOC-6')?.key).toBe('DOC-6')
    expect(selectSidebarDoc(rows, 'id-2')?.key).toBe('DOC-2')
    expect(selectSidebarDoc(rows, 'pool-5')?.key).toBe('DOC-5')
  })
  it("opens the first doc in the sidebar's order with none named", () => {
    expect(selectSidebarDoc(rows, undefined)?.key).toBe('DOC-4')
    expect(selectSidebarDoc(rows, '')?.key).toBe('DOC-4')
    expect(selectSidebarDoc(rows, ['DOC-6'])?.key).toBe('DOC-4')
  })
  it("falls back to the first doc when the named one isn't the project's", () => {
    expect(selectSidebarDoc(rows, 'DOC-99')?.key).toBe('DOC-4')
  })
  it('does not match an empty pool key', () => {
    expect(selectSidebarDoc(rows, ' ')?.key).toBe('DOC-4')
  })
  it('is null with no docs', () => {
    expect(selectSidebarDoc([], 'DOC-1')).toBeNull()
  })
})
