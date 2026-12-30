import { readFileSync, writeFileSync } from 'node:fs'
import { createError } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RetroFindingView } from '../app/utils/retroBacklog'
import type { Project, Ticket } from '../server/utils/store'
import { DISMISS, LINKS, linkRetroFindings } from '../scripts/link-retro-findings'

// The one-time step that links the findings of 2026-12-29 to the tickets that
// cover them, against the real routes over the store in the per-worker
// throwaway data root. The store seeded here has the live one's shape that day.

const JSUITE = '/repo/jsuite'
const TNT = '/repo/tnt'
const PATHS: Record<string, string> = { 'jojo-ge/jsuite': JSUITE, 'jojo-ge/tnt': TNT }
const TS = '2026-12-29T01:18:53.193Z'
/** Fixed that day, on tickets of the table, and not in the table. */
const ALREADY_FIXED = { 'TICK-1878': 'RF-2', 'TICK-1882': 'RF-13', 'TICK-1883': 'RF-9', 'TICK-1889': 'RF-41' } as Record<string, string>

type Route = (event: { id?: string; body?: unknown; query?: Record<string, string> }) => unknown
let storeMod: typeof import('../server/utils/store')
let routes: Array<[method: string, path: RegExp, handler: Route]>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('readBody', async (e: { body: unknown }) => e.body)
  vi.stubGlobal('getRouterParam', (e: { id: string }) => e.id)
  vi.stubGlobal('getQuery', (e: { query?: unknown }) => e.query ?? {})
  vi.stubGlobal('createError', createError)
  for (const mod of [
    await import('../server/utils/store'),
    await import('../server/utils/ids'),
    await import('../server/utils/ownership'),
    await import('../server/utils/ticketTypes'),
    await import('../server/utils/prompts'),
    await import('../server/utils/github'),
    await import('../server/utils/codebases'),
    await import('../server/utils/graphs'),
    await import('../server/utils/ticketPlan'),
    await import('../server/utils/research'),
    await import('../server/utils/decisionDocs'),
    await import('../server/utils/retroBacklog'),
  ]) {
    for (const [name, value] of Object.entries(mod)) vi.stubGlobal(name, value)
  }
  storeMod = await import('../server/utils/store')
  const route = async (m: Promise<{ default: unknown }>) => (await m).default as Route
  routes = [
    ['GET', /^\/api\/projects$/, await route(import('../server/api/projects/index.get'))],
    ['GET', /^\/api\/retros$/, await route(import('../server/api/retros/index.get'))],
    ['PATCH', /^\/api\/retros\/([^/]+)$/, await route(import('../server/api/retros/[id].patch'))],
    ['GET', /^\/api\/tickets\/([^/]+)$/, await route(import('../server/api/tickets/[id].get'))],
    ['PATCH', /^\/api\/tickets\/([^/]+)$/, await route(import('../server/api/tickets/[id].patch'))],
  ]
})
afterAll(() => vi.unstubAllGlobals())

/** Every write sent, as `path body`. */
let writes: string[] = []
const api = async (url: string, init?: { method: string; body: string }) => {
  const { pathname, searchParams } = new URL(url)
  const method = init?.method ?? 'GET'
  if (init) writes.push(`${pathname} ${init.body}`)
  const [, path, handler] = routes.find(([m, p]) => m === method && p.test(pathname))!
  try {
    const body = await handler({ id: pathname.match(path)![1], body: init && JSON.parse(init.body), query: Object.fromEntries(searchParams) })
    return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) }
  } catch (err) {
    const e = err as { statusCode?: number; statusMessage?: string }
    if (!e.statusCode) throw err
    return { ok: false, status: e.statusCode, json: async () => ({ statusMessage: e.statusMessage }) }
  }
}

async function run(opts: { dryRun?: boolean } = {}) {
  const lines: string[] = []
  writes = []
  const exit = await linkRetroFindings({ base: 'http://jticket.test/', dryRun: false, ...opts, fetchFn: api, print: (l) => lines.push(l) })
  return { exit, lines, out: lines.join('\n') }
}

const ticket = (key: string, over: Partial<Ticket> = {}) =>
  ({
    id: `id-${key}`, key, title: key, description: '', acceptanceCriteria: [], type: 'task', status: 'merged', projectId: 'id-PROJ-1', assignee: '', labels: ['afk'],
    resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: TS, pickedUpAt: null, origin: '', owner: '', transfer: '', transferAt: '',
    createdAt: TS, updatedAt: TS, ...over,
  }) as Ticket
const finding = (key: string, over: object = {}) =>
  ({ id: `id-${key}`, key, repo: TNT, fingerprint: `checks:${key}`, category: 'checks', severity: 'medium', title: `Finding ${key}`, detail: '', suggestion: '', sightings: [{ projectId: 'id-PROJ-1', projectKey: 'PROJ-1', findingId: 'f', at: TS, evidence: '' }], dismissedAt: null, createdAt: TS, updatedAt: TS, ...over })

const inTable = LINKS.flatMap((r) => r.findings)
/** The live store of 2026-12-29: RF-4 still on the emptied TICK-1888, which was merged into TICK-1889. */
function seed(change: (s: { tickets: Ticket[]; findings: ReturnType<typeof finding>[] }) => void = () => {}) {
  const s = {
    tickets: [
      ...LINKS.map((r) => ticket(r.ticket, ALREADY_FIXED[r.ticket] ? { retroFindings: [ALREADY_FIXED[r.ticket]!] } : {})),
      ticket('TICK-1888', { projectId: null, status: 'todo', title: '[merged into TICK-1889] The test skills', retroFindings: ['RF-4'] }),
    ],
    findings: [...inTable, ...Object.values(ALREADY_FIXED), DISMISS, 'RF-33'].map((k) => finding(k)),
  }
  change(s)
  const store = storeMod.loadStore()
  store.projects = [{ id: 'id-PROJ-1', key: 'PROJ-1', title: 'Build', description: '', mode: 'standard', repo: TNT, share: null, prompts: {}, createdAt: TS, updatedAt: TS } as unknown as Project]
  store.repos = [{ path: JSUITE, slug: 'jojo-ge/jsuite' }, { path: TNT, slug: 'jojo-ge/tnt' }] as typeof store.repos
  storeMod.saveStore(store)
  const file = JSON.parse(readFileSync(storeMod.DATA_FILE, 'utf8'))
  writeFileSync(storeMod.DATA_FILE, JSON.stringify({ ...file, tickets: s.tickets, retroFindings: s.findings }))
}

/** Every finding as the API answers it: key → [status, its ticket, its owner]. */
async function standing() {
  const { findings } = (await (await api('http://jticket.test/api/retros?project=PROJ-1&all=1')).json()) as { findings: RetroFindingView[] }
  return Object.fromEntries(findings.map((f) => [f.key, [f.status, f.ticketNow?.key ?? null, f.owner]]))
}
const stored = () => readFileSync(storeMod.DATA_FILE, 'utf8')

describe('link-retro-findings', () => {
  beforeEach(() => seed())

  it('covers 32 findings, each once', () => {
    expect([inTable.length, new Set(inTable).size]).toEqual([32, 32])
  })

  it('links every finding of the table to its ticket under its owner, and dismisses RF-3', async () => {
    const { exit, out } = await run()
    const now = await standing()
    for (const row of LINKS) for (const key of row.findings) expect([key, now[key]]).toEqual([key, ['fixed', row.ticket, PATHS[row.owner]]])
    expect(now[DISMISS]![0]).toBe('dismissed')
    expect(Object.entries(now).filter(([, [status]]) => status === 'open')).toEqual([['RF-33', ['open', null, TNT]]])
    expect(out).toContain('Done: 22 owners changed, 32 findings linked, 1 dismissed.')
    expect(out).toContain('Open with no ticket: RF-33 (jojo-ge/tnt)')
    expect(exit).toBe(0)
  })

  it('keeps the links a ticket has: what read fixed before still does', async () => {
    const { out } = await run()
    const now = await standing()
    for (const [t, key] of Object.entries(ALREADY_FIXED)) {
      expect(now[key]).toEqual(['fixed', t, TNT])
      expect(out).toContain(`  keeps  ${key}`)
    }
  })

  it('prints each link, each change of owner and the dismissal on a dry run, and writes nothing', async () => {
    const before = stored()
    const dry = await run({ dryRun: true })
    expect(writes).toEqual([])
    expect(stored()).toBe(before)
    for (const row of LINKS) {
      for (const key of row.findings) {
        expect(dry.lines).toContain(`  link   ${key} -> ${row.ticket}`)
        expect(dry.lines.includes(`  owner  ${key}: jojo-ge/tnt -> jojo-ge/jsuite`)).toBe(row.owner === 'jojo-ge/jsuite')
      }
    }
    expect(dry.lines).toContain('RF-3  dismiss')
    expect(dry.out).toContain('Would be: 22 owners changed, 32 findings linked, 1 dismissed. Nothing was written.')
    expect(dry.out).toContain('Open with no ticket after it: RF-33 (jojo-ge/tnt)')
    expect(dry.exit).toBe(0)
  })

  it('changes nothing on a second run', async () => {
    await run()
    const after = stored()
    const again = await run()
    expect(writes).toEqual([])
    expect(stored()).toBe(after)
    expect(again.lines).toContain('No change.')
    expect(again.exit).toBe(0)
  })

  it('links to the ticket that stays when one of the table was merged into another, and says so', async () => {
    // TICK-1846 went into TICK-1847, and that one into TICK-1860, which has a row of its own.
    seed((s) => {
      Object.assign(s.tickets.find((t) => t.key === 'TICK-1846')!, { title: '[merged into TICK-1847] One sweep', projectId: null })
      s.tickets.push(ticket('TICK-1847', { title: '[merged into TICK-1860] Light merges', projectId: null }))
    })
    const { exit, out } = await run()
    const now = await standing()
    for (const key of ['RF-1', 'RF-16', 'RF-22', 'RF-7', 'RF-12', 'RF-23', 'RF-34']) expect([key, now[key]]).toEqual([key, ['fixed', 'TICK-1860', JSUITE]])
    expect(out).toContain('TICK-1860 (merged, PROJ-1), the ticket that stays: TICK-1846, TICK-1847 was merged into it')
    expect(exit).toBe(0)
    expect((await run()).lines).toContain('No change.')
  })

  it('moves what a merged-away ticket still holds, one that kept its project', async () => {
    seed((s) => {
      Object.assign(s.tickets.find((t) => t.key === 'TICK-1846')!, { title: '[merged into TICK-1847] One sweep', retroFindings: ['RF-16'] })
      s.tickets.push(ticket('TICK-1847'))
    })
    const { exit } = await run()
    expect((await standing())['RF-16']).toEqual(['fixed', 'TICK-1847', JSUITE])
    expect(exit).toBe(0)
  })

  it('reads every ticket before it writes: one it cannot read stops it with nothing changed', async () => {
    const before = stored()
    const failing = async (url: string, init?: { method: string; body: string }) => (url.endsWith('/TICK-1893') ? { ok: false, status: 500, json: async () => ({}) } : api(url, init))
    await expect(linkRetroFindings({ base: 'http://jticket.test', dryRun: false, fetchFn: failing, print: () => {} })).rejects.toThrow('TICK-1893 answered 500')
    expect(stored()).toBe(before)
  })

  it('says when it links a finding that was dismissed', async () => {
    seed((s) => Object.assign(s.findings.find((f) => f.key === 'RF-20')!, { dismissedAt: TS }))
    expect((await run()).lines).toContain('  link   RF-20 -> TICK-1889 (it was dismissed)')
  })

  it.each([
    ['is gone', (s: { tickets: Ticket[] }) => void (s.tickets = s.tickets.filter((t) => t.key !== 'TICK-1849')), 'TICK-1849  SKIPPED: TICK-1849 is gone. Not linked: RF-32'],
    ['has no project', (s: { tickets: Ticket[] }) => void (s.tickets.find((t) => t.key === 'TICK-1849')!.projectId = null), 'TICK-1849  SKIPPED: TICK-1849 has no project. Not linked: RF-32'],
  ])('skips and names a row whose ticket %s, does the rest, and exits 1', async (_, change, line) => {
    seed(change)
    const { exit, lines } = await run()
    expect(lines).toContain(line)
    expect(exit).toBe(1)
    const now = await standing()
    expect(now['RF-32']).toEqual(['open', null, TNT])
    expect(now['RF-27']).toEqual(['fixed', 'TICK-1893', TNT])
  })

  it('leaves out a finding that is gone, and one that another ticket holds by now', async () => {
    seed((s) => {
      s.findings = s.findings.filter((f) => f.key !== 'RF-16')
      s.tickets.push(ticket('TICK-3000', { status: 'todo', retroFindings: ['RF-22'] }))
    })
    const { exit, lines } = await run()
    expect(lines).toContain('  SKIPPED  RF-16: no such finding')
    expect(lines).toContain('  SKIPPED  RF-22: TICK-3000 holds it now (filed)')
    expect(exit).toBe(1)
    const now = await standing()
    expect([now['RF-1'], now['RF-22']]).toEqual([['fixed', 'TICK-1846', JSUITE], ['filed', 'TICK-3000', TNT]])
  })

  it('names a change that jTicket refuses, leaves that finding off the ticket, and goes on', async () => {
    seed((s) => s.findings.push(finding('RF-90', { owner: JSUITE, fingerprint: 'checks:RF-1' })))
    const { exit, out } = await run()
    expect(out).toContain('  SKIPPED  RF-1 to jojo-ge/jsuite: RF-90 (open) is the same finding')
    expect(exit).toBe(1)
    const now = await standing()
    expect([now['RF-1'], now['RF-16']]).toEqual([['open', null, TNT], ['fixed', 'TICK-1846', JSUITE]])
  })

  it('refuses to run on a jTicket from before findings had owners', async () => {
    const old = async (url: string) => (url.includes('/api/retros') ? { ok: true, status: 200, json: async () => ({ repo: TNT, findings: [] }) } : api(url))
    await expect(linkRetroFindings({ base: 'http://jticket.test', dryRun: false, fetchFn: old, print: () => {} })).rejects.toThrow('before findings had owners')
  })
})
