import { describe, expect, it } from 'vitest'
import { groupByGraph, lastActivity, mergeOrder, moveBy, moveTo, shortAge, sortByOrder } from '../app/utils/projectOrder'

const p = (key: string, position: number | null, day = 1) => ({
  key,
  position,
  createdAt: `2026-09-${String(day).padStart(2, '0')}T00:00:00.000Z`,
})

describe('sortByOrder', () => {
  it('puts never-placed projects first, newest first, then the manual order', () => {
    const sorted = sortByOrder([p('PROJ-1', 1), p('PROJ-2', null, 3), p('PROJ-3', 0), p('PROJ-4', null, 9)])
    expect(sorted.map((x) => x.key)).toEqual(['PROJ-4', 'PROJ-2', 'PROJ-3', 'PROJ-1'])
  })
  it('breaks position ties by key number', () => {
    expect(sortByOrder([p('PROJ-10', 0), p('PROJ-9', 0)]).map((x) => x.key)).toEqual(['PROJ-9', 'PROJ-10'])
  })
  it('handles negative positions from unhiding', () => {
    expect(sortByOrder([p('PROJ-1', 0), p('PROJ-2', -1)]).map((x) => x.key)).toEqual(['PROJ-2', 'PROJ-1'])
  })
})

describe('moveBy / moveTo', () => {
  it('steps one place and stops at the ends', () => {
    expect(moveBy(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b'])
    expect(moveBy(['a', 'b', 'c'], 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(moveBy(['a', 'b', 'c'], 'c', 1)).toEqual(['a', 'b', 'c'])
  })
  it('drops before or after a target', () => {
    expect(moveTo(['a', 'b', 'c', 'd'], 'd', 'b', false)).toEqual(['a', 'd', 'b', 'c'])
    expect(moveTo(['a', 'b', 'c', 'd'], 'a', 'c', true)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveTo(['a', 'b'], 'a', 'a', true)).toEqual(['a', 'b'])
  })
})

describe('lastActivity / shortAge', () => {
  const now = new Date('2026-09-29T12:00:00.000Z')
  it('takes the newest ticket edit', () => {
    expect(lastActivity([{ updatedAt: '2026-09-01T00:00:00Z' }, { updatedAt: '2026-09-20T00:00:00Z' }])).toBe('2026-09-20T00:00:00Z')
    expect(lastActivity([])).toBeNull()
  })
  it('shortens ages', () => {
    expect(shortAge(null, now)).toBe('—')
    expect(shortAge('2026-09-29T08:00:00Z', now)).toBe('today')
    expect(shortAge('2026-09-26T08:00:00Z', now)).toBe('3d')
    expect(shortAge('2026-09-07T08:00:00Z', now)).toBe('3w')
    expect(shortAge('2026-07-01T08:00:00Z', now)).toBe('3mo')
  })
})

describe('mergeOrder — reordering the rows shown, inside the whole order', () => {
  it('puts the visible ids back into the slots they held, in their new order', () => {
    // b and d belong to another type's page: they keep their places.
    expect(mergeOrder(['a', 'b', 'c', 'd', 'e'], ['e', 'a', 'c'])).toEqual(['e', 'b', 'a', 'd', 'c'])
  })
  it('is the new order itself when everything is visible, and the old one when nothing moved', () => {
    expect(mergeOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b'])
    expect(mergeOrder(['a', 'b', 'c'], ['a', 'c'])).toEqual(['a', 'b', 'c'])
  })
})

describe('reordering one type page — the order merge', () => {
  // Every listed type's active projects as one stored order, interleaved.
  type Row = { id: string; key: string; mode: string; createdAt: string; position: number | null }
  const row = (n: number, mode: string, position: number | null): Row => ({
    id: `id-${n}`, key: `PROJ-${n}`, mode, position, createdAt: `2026-09-${String(n).padStart(2, '0')}T00:00:00.000Z`,
  })
  // What PUT /api/projects/order does with the ids it is sent.
  const save = (rows: Row[], ids: string[]): Row[] =>
    rows.map((r) => (ids.includes(r.id) ? { ...r, position: ids.indexOf(r.id) } : r))
  const keysOf = (rows: Row[], mode: string) => sortByOrder(rows.filter((r) => r.mode === mode)).map((r) => r.key)

  const stored = [
    row(1, 'standard', 0),
    row(2, 'plan', 1),
    row(3, 'standard', 2),
    row(4, 'predeploy', 3),
    row(5, 'research', 4),
    row(6, 'plan', 5),
    row(7, 'standard', 6),
    row(8, 'research', 7),
  ]

  it('changes the builds\' relative order and leaves plans, predeploy and research as they were', () => {
    const full = sortByOrder(stored).map((r) => r.id)
    // On the Builds page, PROJ-7 is dragged to the top.
    const builds = ['id-7', 'id-1', 'id-3']
    const after = save(stored, mergeOrder(full, builds))

    expect(keysOf(after, 'standard')).toEqual(['PROJ-7', 'PROJ-1', 'PROJ-3'])
    for (const mode of ['plan', 'predeploy', 'research']) {
      expect(keysOf(after, mode)).toEqual(keysOf(stored, mode))
      // Not only their relative order: the stored positions themselves.
      expect(after.filter((r) => r.mode === mode).map((r) => r.position)).toEqual(stored.filter((r) => r.mode === mode).map((r) => r.position))
    }
    // The builds took the slots builds held: the interleaving across types is unchanged.
    expect(sortByOrder(after).map((r) => r.mode)).toEqual(sortByOrder(stored).map((r) => r.mode))
  })

  it('keeps every other type in its relative order when projects were never placed', () => {
    const fresh = stored.map((r) => ({ ...r, position: null }))
    const full = sortByOrder(fresh).map((r) => r.id)
    const builds = sortByOrder(fresh.filter((r) => r.mode === 'standard')).map((r) => r.id).reverse()
    const after = save(fresh, mergeOrder(full, builds))
    expect(keysOf(after, 'standard')).toEqual(['PROJ-1', 'PROJ-3', 'PROJ-7'])
    for (const mode of ['plan', 'predeploy', 'research']) expect(keysOf(after, mode)).toEqual(keysOf(fresh, mode))
  })
})

describe('groupByGraph — the lists nested by graph', () => {
  const g1 = { id: 'g1', key: 'G-1' }
  const g2 = { id: 'g2', key: 'G-2' }
  const inGraph: Record<string, typeof g1 | null> = { a: g2, b: null, c: g1, d: g2, e: null }
  const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }))

  it('groups each graph by its first project, keeps the order inside, and leaves the rest at the bottom', () => {
    const { groups, loose } = groupByGraph(rows, (p) => inGraph[p.id] ?? null)
    expect(groups.map((g) => [g.graph.key, g.projects.map((p) => p.id)])).toEqual([
      ['G-2', ['a', 'd']],
      ['G-1', ['c']],
    ])
    expect(loose.map((p) => p.id)).toEqual(['b', 'e'])
  })

  it('with no graphs, every project is loose', () => {
    expect(groupByGraph(rows, () => null)).toEqual({ groups: [], loose: rows })
  })
})
