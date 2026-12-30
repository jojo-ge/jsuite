import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanRetroFindings } from '../app/utils/projectDone'
import { resolveRetroPrompt } from '../app/utils/prompts'
import { retroBacklogQuery, type RetroFindingRow, type RetroFindingView } from '../app/utils/retroBacklog'
import type { Project, Store, Ticket } from '../server/utils/store'

// What GET /api/retros answers: short rows, so that the list a retro session
// reads before it reports stays readable whole while it only grows, and whole
// entries for who asks (`&full=1`). The route runs for real, over the store in
// the per-worker throwaway data root.

const REPO = '/repo/tnt'
const JSUITE = '/repo/jsuite'
const TS = '2026-12-26T01:18:53.193Z'
const ROW = ['category', 'fingerprint', 'key', 'owner', 'projects', 'status', 'ticketNow', 'title']
/** As many as the live store held when this was found, nearly all fixed. */
const N = 44

type Answer<F> = { findings: F[]; reportedForOthers?: F[]; counts?: Record<string, number>; codebases?: unknown[] }
let getRetros: (event: { query: Record<string, string> }) => Answer<RetroFindingRow>
let backlog: typeof import('../server/utils/retroBacklog')
let storeMod: typeof import('../server/utils/store')

const rows = (query: Record<string, string>) => getRetros({ query }).findings
const whole = (query: Record<string, string>) => getRetros({ query: { ...query, full: '1' } }) as Answer<RetroFindingView>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getQuery', (e: { query: unknown }) => e.query)
  vi.stubGlobal('createError', createError)
  storeMod = await import('../server/utils/store')
  backlog = await import('../server/utils/retroBacklog')
  for (const mod of [storeMod, await import('../server/utils/ids'), await import('../server/utils/codebases'), backlog]) {
    for (const [name, value] of Object.entries(mod)) vi.stubGlobal(name, value)
  }
  getRetros = (await import('../server/api/retros/index.get')).default as unknown as typeof getRetros
})
afterAll(() => vi.unstubAllGlobals())

const project = (key: string, repo: string) => ({ id: `id-${key}`, key, title: key, description: '', mode: 'standard', repo, share: null, prompts: {}, createdAt: TS, updatedAt: TS }) as unknown as Project
const long = (what: string, n: number) => `${what} ${'x'.repeat(n)}`
const finding = (n: number, over: object = {}) => ({
  id: `id-RF-${n}`, key: `RF-${n}`, repo: REPO, owner: JSUITE, pastOwners: [], fingerprint: `checks:apps/web/server/routes-${n}.ts`, category: 'checks', severity: 'high', title: `Finding ${n}`,
  detail: long('detail', 2500), suggestion: long('change', 2500), dismissedAt: null, createdAt: TS, updatedAt: TS,
  sightings: [1, 2, 3].map((p) => ({ projectId: `id-PROJ-${p}`, projectKey: `PROJ-${p}`, findingId: 'f', at: TS, evidence: long('evidence', 900) })),
  cameBack: [{ ticketKey: 'TICK-9', fixedAt: TS, projectId: 'id-PROJ-2', projectKey: 'PROJ-2', sessionId: 's', sessionAt: TS, at: TS }],
  ...over,
})

/** RF-1 open and tnt's own, RF-2 dismissed, the rest fixed by TICK-1 and jSuite's. */
let store: Store
beforeEach(() => {
  store = storeMod.loadStore()
  store.projects = [project('PROJ-1', REPO), project('PROJ-2', JSUITE), project('PROJ-3', REPO), project('PROJ-4', REPO)]
  store.retroFindings = Array.from({ length: N }, (_, i) => finding(i + 1, i === 0 ? { owner: REPO } : i === 1 ? { dismissedAt: TS } : {})) as Store['retroFindings']
  const fixed = store.retroFindings!.slice(2).map((f) => f.key)
  store.tickets = [{ id: 'id-TICK-1', key: 'TICK-1', title: 'Fix', description: '', acceptanceCriteria: [], type: 'task', status: 'done', projectId: 'id-PROJ-2', labels: [], blockedBy: [], comments: [], completedAt: '2026-12-27T00:00:00.000Z', createdAt: TS, updatedAt: TS, retroFindings: fixed }] as unknown as Ticket[]
  storeMod.saveStore(store)
  store = storeMod.loadStore()
})

describe('GET /api/retros', () => {
  it('lists a retro session every open and fixed finding as a row of a few hundred bytes', () => {
    const list = rows({ project: 'PROJ-4' })
    expect(list).toHaveLength(N - 1)
    for (const f of list) expect(Object.keys(f).sort()).toEqual(ROW)
    expect(list[0]).toEqual({ key: 'RF-1', owner: REPO, status: 'open', category: 'checks', fingerprint: 'checks:apps/web/server/routes-1.ts', title: 'Finding 1', projects: 3, ticketNow: null })
    expect(list.at(-1)).toMatchObject({ owner: JSUITE, status: 'fixed', ticketNow: { key: 'TICK-1', finishedAt: '2026-12-27T00:00:00.000Z' } })
    // However much was reported on each: whole, these are over 300 KB.
    expect(JSON.stringify(list).length).toBeLessThan(N * 400)
    expect(JSON.stringify(whole({ project: 'PROJ-4' })).length).toBeGreaterThan(300_000)
    // It can tell that it read all of them.
    const { counts, codebases } = getRetros({ query: { project: 'PROJ-4' } })
    expect(counts!.open! + counts!.filed! + counts!.fixed!).toBe(list.length)
    expect(codebases).toHaveLength(2)
  })

  it('answers rows for every scope, and whole entries with full=1', () => {
    for (const query of [{ project: 'PROJ-4' }, { repo: JSUITE, all: '1' }, { ticket: 'TICK-1' }, { findings: 'RF-1,RF-3' }] as Array<Record<string, string>>) {
      expect(rows(query).length).toBeGreaterThan(1)
      for (const f of rows(query)) expect(Object.keys(f).sort()).toEqual(ROW)
      const full = whole(query).findings
      expect(full.map((f) => f.key)).toEqual(rows(query).map((f) => f.key))
      expect(full.every((f) => f.detail && f.suggestion && f.cameBack.length && f.sightings.every((s) => s.evidence))).toBe(true)
    }
    const others = (full?: string) => getRetros({ query: { repo: REPO, ...(full && { full }) } }).reportedForOthers!
    expect(others()).toHaveLength(N - 1)
    expect(Object.keys(others()[0]!).sort()).toEqual(ROW)
    expect(others('1')[0]).toMatchObject({ sightings: expect.any(Array) })
  })

  it('answers the findings named, by key or id, in any status and that order, without one that is gone', () => {
    expect(rows({ findings: 'RF-3, id-RF-2,RF-1,RF-3,RF-99' }).map((f) => [f.key, f.status])).toEqual([['RF-3', 'fixed'], ['RF-2', 'dismissed'], ['RF-1', 'open']])
    expect(whole({ findings: 'RF-3' }).findings).toEqual([backlog.retroFindingView(store, store.retroFindings![2]!)])
    expect(rows({ findings: 'RF-99' })).toEqual([])
  })

  it('has in a row all that a report needs to match the finding again', () => {
    const [open, fixed] = [rows({ project: 'PROJ-4' })[0]!, rows({ project: 'PROJ-4', status: 'fixed' })[0]!]
    const report = [
      { title: 'Said by its key', category: 'other', matches: open.key },
      { title: 'Said by its fingerprint', category: fixed.category, fingerprint: fixed.fingerprint, owner: fixed.owner },
    ]
    const res = backlog.recordSightings(store, store.projects[3]!, cleanRetroFindings(report, () => 'f').findings, TS)
    expect(res).toMatchObject({ ok: true, value: { backlog: { created: [], seenAgain: [{ key: open.key }, { key: fixed.key }] } } })
    expect(store.retroFindings).toHaveLength(N)
  })
})

describe('who reads it', () => {
  it('the Retro tab gets only the entries its report links, whole', () => {
    const query = retroBacklogQuery({ findings: ['id-RF-3', 'id-RF-1'] })
    expect(query).toEqual({ findings: 'id-RF-3,id-RF-1', full: '1' })
    const { findings } = getRetros({ query }) as Answer<RetroFindingView>
    // What its strip and File as ticket show.
    expect(findings).toMatchObject([
      { id: 'id-RF-3', status: 'fixed', owner: JSUITE, sightings: [{ projectKey: 'PROJ-1' }, {}, {}], cameBack: [{ ticketKey: 'TICK-9' }] },
      { id: 'id-RF-1', status: 'open' },
    ])
  })

  it('the Retros page gets both its lists whole, in every status', () => {
    const page = (repo: string) => getRetros({ query: retroBacklogQuery({ repo }) }) as Answer<RetroFindingView>
    const { findings, counts } = page(JSUITE)
    expect([findings.length, counts]).toEqual([N - 1, { open: 0, filed: 0, fixed: N - 2, dismissed: 1 }])
    for (const f of [...findings, ...page(REPO).reportedForOthers!]) expect(f).toMatchObject({ id: expect.any(String), severity: 'high', suggestion: expect.any(String), sightings: [{}, {}, {}], cameBack: [{}] })
  })

  it('the retro is told what a row holds and how to read one finding whole', () => {
    const text = resolveRetroPrompt({ key: 'PROJ-4', title: 'T', repo: REPO, integrationBranch: '', prompts: {} }, {})
    expect(text).toContain('GET http://localhost:43000/api/retros?project=PROJ-4 ')
    expect(text).toContain('GET http://localhost:43000/api/retros?findings=RF-n&full=1')
    for (const field of ROW) expect(text).toContain(`\`${field}\``)
  })
})
