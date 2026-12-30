import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project } from '../server/utils/store'

// Mark done and the retro, on the server (server/utils/projectRetro.ts), over
// the real store in the per-worker throwaway data root. herdr is the only
// thing stubbed: the dispatch, the agent list and the pane close. The rules
// themselves are tests/projectDone.test.ts.

const dispatch = vi.fn()
const agents = vi.fn<() => Promise<Map<string, string> | null>>()
const herdrJson = vi.fn()
const capture = vi.fn(async () => ({}))

let storeMod: typeof import('../server/utils/store')
let retro: typeof import('../server/utils/projectRetro')

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  // The module reads Nitro's auto-imports as globals.
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('newId', storeMod.newId)
  vi.stubGlobal('herdrAgents', agents)
  vi.stubGlobal('herdrJson', herdrJson)
  vi.stubGlobal('invalidateHerdrState', () => {})
  vi.stubGlobal('captureHarness', capture)
  vi.stubGlobal('retroPrompt', (_store: unknown, p: Project) => `/retro ${p.key}`)
  vi.stubGlobal('dispatchProjectSession', dispatch)
  vi.stubGlobal('RETRO_MODEL', 'claude-opus-5-6')
  vi.stubGlobal('RETRO_EFFORT', 'high')
  retro = await import('../server/utils/projectRetro')
})

function seed(overrides: Partial<Project> = {}): Project {
  const store = storeMod.loadStore()
  store.projects = []
  const ts = storeMod.now()
  const project = {
    id: storeMod.newId('proj'),
    key: 'PROJ-1',
    title: 'Checkout',
    description: '',
    mode: 'standard',
    repo: '/tmp/shop',
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: null,
    hidden: false,
    share: null,
    prompts: {},
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  } as Project
  store.projects.push(project)
  storeMod.saveStore(store)
  return project
}
const stored = () => storeMod.loadStore().projects[0]!

beforeEach(() => {
  dispatch.mockReset().mockResolvedValue({ agent: 'retro-PROJ-1', paneId: 'pane-1', sessionId: 'sess-1' })
  agents.mockReset().mockResolvedValue(new Map())
  herdrJson.mockReset().mockResolvedValue({})
  capture.mockClear()
})

describe('Mark done', () => {
  it('stamps the mark and launches the retro on Opus, as a ledgered retro session', async () => {
    seed()
    const res = await retro.markProjectDone('PROJ-1')
    expect(res.already).toBe(false)
    expect(res.retro).toEqual({ started: true, why: '', agent: 'retro-PROJ-1', paneId: 'pane-1' })
    expect(stored().doneAt).toBeTruthy()
    expect(stored().retro?.running).toMatchObject({ agent: 'retro-PROJ-1', paneId: 'pane-1', sessionId: 'sess-1' })
    expect(res.project.retro?.running?.agent).toBe('retro-PROJ-1')
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ key: 'PROJ-1' }), 'retro', '/retro PROJ-1', {
      model: 'claude-opus-5-6',
      effort: 'high',
      session: { role: 'retro' },
    })
    // The digests the retro reads are frozen first.
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('retro: false marks only — no session', async () => {
    seed()
    const res = await retro.markProjectDone('PROJ-1', { retro: false })
    expect(res.retro.started).toBe(false)
    expect(stored().doneAt).toBeTruthy()
    expect(stored().retro ?? null).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('the mark stands when the retro cannot start — herdr down', async () => {
    seed()
    dispatch.mockRejectedValue(createError({ statusCode: 502, statusMessage: 'herdr is not running' }))
    const res = await retro.markProjectDone('PROJ-1')
    expect(res.retro).toMatchObject({ started: false, why: 'herdr is not running' })
    expect(stored().doneAt).toBeTruthy()
    expect(stored().retro ?? null).toBeNull()
  })

  it('the mark stands when the retro cannot start — no repo', async () => {
    seed({ repo: '' })
    const res = await retro.markProjectDone('PROJ-1')
    expect(res.retro.started).toBe(false)
    expect(res.retro.why).toMatch(/no repo/)
    expect(stored().doneAt).toBeTruthy()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('answers the tickets it was closed over — the mark never waits on them', async () => {
    const project = seed()
    const store = storeMod.loadStore()
    const ticket = (key: string, status: string, extra: Record<string, unknown> = {}) =>
      ({ id: storeMod.newId('tick'), key, title: `${key} title`, status, projectId: project.id, labels: [], ...extra }) as any
    store.tickets = [
      ticket('TICK-432', 'in_progress'),
      ticket('TICK-341', 'merged'),
      ticket('TICK-12', 'todo'),
      // A ticket-plan draft, and another project's ticket: neither is this project's open work.
      ticket('TICK-500', 'todo', { plannedFor: 'node-1' }),
      ticket('TICK-501', 'todo', { projectId: 'someone-else' }),
    ]
    storeMod.saveStore(store)
    const res = await retro.markProjectDone('PROJ-1', { retro: false })
    expect(stored().doneAt).toBeTruthy()
    expect(res.open).toEqual([
      { key: 'TICK-12', title: 'TICK-12 title', status: 'todo' },
      { key: 'TICK-432', title: 'TICK-432 title', status: 'in_progress' },
    ])
    // Nothing about the tickets changed.
    expect(storeMod.loadStore().tickets.find((t) => t.key === 'TICK-432')?.status).toBe('in_progress')
  })

  it('answers no open tickets for a project with none left', async () => {
    seed()
    const store = storeMod.loadStore()
    store.tickets = []
    storeMod.saveStore(store)
    expect((await retro.markProjectDone('PROJ-1', { retro: false })).open).toEqual([])
  })

  it('pressing it again keeps the first stamp', async () => {
    seed({ doneAt: '2026-11-01T00:00:00.000Z' })
    const res = await retro.markProjectDone('PROJ-1', { retro: false })
    expect(res.already).toBe(true)
    expect(stored().doneAt).toBe('2026-11-01T00:00:00.000Z')
  })

  it('refuses a TODO list and a project in auto mode, marking nothing', async () => {
    seed({ mode: 'todo' })
    await expect(retro.markProjectDone('PROJ-1')).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/TODO list/) })
    expect(stored().doneAt ?? null).toBeNull()
    seed({ auto: { enabled: true } as Project['auto'] })
    await expect(retro.markProjectDone('PROJ-1')).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/auto mode/) })
    expect(stored().doneAt ?? null).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('404s an unknown project', async () => {
    seed()
    await expect(retro.markProjectDone('PROJ-99')).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('Reopen', () => {
  it('takes the mark off and leaves the findings', async () => {
    seed({
      doneAt: '2026-11-01T00:00:00.000Z',
      retro: { running: null, reportedAt: '2026-11-01T01:00:00.000Z', sessionId: 's', summary: 'ok', findings: [{ id: 'f', category: 'checks', severity: 'high', title: 'Wire lint into CI', detail: '', evidence: '', suggestion: '', fingerprint: '', backlog: null }] },
    })
    expect(retro.reopenProject('PROJ-1').wasDone).toBe(true)
    expect(stored().doneAt ?? null).toBeNull()
    expect(stored().retro?.findings).toHaveLength(1)
    expect(retro.reopenProject('PROJ-1').wasDone).toBe(false)
  })
})

describe('the retro session', () => {
  it('a second retro is refused while herdr still lists the first', async () => {
    seed()
    await retro.startProjectRetro(stored().id)
    agents.mockResolvedValue(new Map([['retro-PROJ-1', 'working']]))
    await expect(retro.startProjectRetro(stored().id)).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/already running/) })
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('one whose session is gone is replaced', async () => {
    seed()
    await retro.startProjectRetro(stored().id)
    dispatch.mockResolvedValue({ agent: 'retro-PROJ-1-2', paneId: 'pane-2', sessionId: 'sess-2' })
    await retro.startProjectRetro(stored().id)
    expect(stored().retro?.running).toMatchObject({ agent: 'retro-PROJ-1-2', sessionId: 'sess-2' })
  })

  it('its report replaces the findings, most severe first, and clears the running mark', async () => {
    seed()
    await retro.startProjectRetro(stored().id)
    const store = storeMod.loadStore()
    const res = retro.recordRetroFindings(store.projects[0]!, {
      summary: '  Mostly smooth; the merge sweep fought the worktree guide.  ',
      findings: [
        { category: 'navigation', severity: 'low', title: 'Point CLAUDE.md at the route table' },
        { category: 'Automated checks', severity: 'high', title: 'Wire lint into CI', detail: 'Three sessions shipped unused imports.', evidence: 'sess-a, TICK-4', suggestion: 'Add `pnpm lint` to ci.yml' },
        { severity: 'high' },
      ],
    }, store)
    storeMod.saveStore(store)
    expect(res).toMatchObject({ wasRunning: true, dropped: 1 })
    const saved = stored().retro!
    expect(saved.running).toBeNull()
    expect(saved.reportedAt).toBeTruthy()
    expect(saved.sessionId).toBe('sess-1')
    expect(saved.summary).toBe('Mostly smooth; the merge sweep fought the worktree guide.')
    expect(saved.findings.map((f) => [f.severity, f.category, f.title])).toEqual([
      ['high', 'checks', 'Wire lint into CI'],
      ['low', 'navigation', 'Point CLAUDE.md at the route table'],
    ])
    expect(saved.findings.every((f) => f.id)).toBe(true)
  })

  it('a rerun keeps the old findings on show until the new report lands', async () => {
    seed({ retro: { running: null, reportedAt: '2026-11-01T01:00:00.000Z', sessionId: 's0', summary: 'first', findings: [{ id: 'f', category: 'checks', severity: 'high', title: 'Old finding', detail: '', evidence: '', suggestion: '', fingerprint: '', backlog: null }] } })
    await retro.startProjectRetro(stored().id)
    expect(stored().retro).toMatchObject({ summary: 'first', running: { sessionId: 'sess-1' } })
    expect(stored().retro?.findings.map((f) => f.title)).toEqual(['Old finding'])
  })

  it('a report never makes a ticket, whatever it sends', () => {
    seed()
    const store = storeMod.loadStore()
    const tickets = store.tickets.length
    const ask = { ticket: { project: 'PROJ-1', agency: 'afk' }, tickets: [{ title: 'Wire lint into CI' }], project: 'PROJ-1', file: true }
    const res = retro.recordRetroFindings(store.projects[0]!, { ...ask, findings: [{ ...ask, category: 'checks', title: 'Cache the browser install' }] } as Parameters<typeof retro.recordRetroFindings>[1], store)
    expect(store.tickets).toHaveLength(tickets)
    expect(res.backlog.created).toHaveLength(1)
  })

  it('an empty report is a report: nothing worth changing', () => {
    seed()
    const store = storeMod.loadStore()
    const res = retro.recordRetroFindings(store.projects[0]!, { summary: 'No sessions on record.', findings: [] }, store)
    expect(res.wasRunning).toBe(false)
    expect(res.retro.findings).toEqual([])
    expect(res.retro.reportedAt).toBeTruthy()
  })

  it('a report keeps each finding once in the codebase backlog, and survives a reload', () => {
    seed()
    const store = storeMod.loadStore()
    store.retroFindings = []
    const res = retro.recordRetroFindings(store.projects[0]!, { findings: [{ category: 'checks', title: 'Wire lint into CI', fingerprint: 'ci.yml' }] }, store)
    storeMod.saveStore(store)
    expect(res.backlog.created).toEqual([{ title: 'Wire lint into CI', key: expect.stringMatching(/^RF-\d+$/) }])
    const reloaded = storeMod.loadStore()
    expect(reloaded.retroFindings!.map((f) => [f.key, f.fingerprint, f.sightings.map((x) => x.projectKey)])).toEqual([[res.backlog.created[0]!.key, 'checks:ci.yml', ['PROJ-1']]])
    expect(stored().retro!.findings[0]!.backlog).toMatchObject({ key: res.backlog.created[0]!.key, seenBefore: false })
  })

  it('a fixed finding opens again on the start the ledger has for the session it names', async () => {
    const { saveSessions, sessionRow } = await import('../server/utils/sessions')
    const { appDataFile } = await import('@jsuite/data')
    const { mkdirSync, writeFileSync } = await import('node:fs')
    const { dirname } = await import('node:path')
    const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`
    const row = (id: string, day: number, source: 'dispatch' | 'adopted' = 'dispatch') => sessionRow({ id, role: 'other', projectId: 'p', projectKey: 'PROJ-1', repo: '/tmp/shop', cwd: '/tmp/shop', dispatchedAt: at(day), source })
    // A session tracked by hand is ledgered when it is tracked: its digest says when it began.
    saveSessions([row('old', 9), row('new', 11), row('tracked-late', 11, 'adopted'), row('no-digest', 11, 'adopted')])
    const digest = appDataFile('jticket', 'harness', 'sessions', 'tracked-late.json')
    mkdirSync(dirname(digest), { recursive: true })
    writeFileSync(digest, JSON.stringify({ transcript: { startedAt: at(9) } }))
    const report = (session?: string) => {
      const project = seed()
      const store = storeMod.loadStore()
      store.tickets = [{ id: 't', key: 'TICK-1', title: 'Fix', status: 'done', completedAt: at(10), projectId: project.id, labels: [], retroFindings: ['RF-1'] } as any]
      store.retroFindings = [{ id: 'rf', key: 'RF-1', repo: '/tmp/shop', title: 'Old', fingerprint: 'checks:ci.yml', sightings: [{ projectId: 'q', projectKey: 'PROJ-9' }] }] as any
      storeMod.saveStore(store)
      const loaded = storeMod.loadStore()
      return retro.recordRetroFindings(loaded.projects[0]!, { findings: [{ category: 'checks', title: 'Again', matches: 'RF-1', session }] }, loaded).backlog
    }
    expect(report('new')).toMatchObject({ created: [], reopened: [{ key: 'RF-1', ticket: 'TICK-1', fixedAt: at(10) }] })
    expect(report('old')).toMatchObject({ reopened: [], stillFixed: [{ why: expect.stringContaining('before TICK-1 finished') }] })
    expect(report('tracked-late')).toMatchObject({ reopened: [], stillFixed: [{ why: expect.stringContaining('before TICK-1 finished') }] })
    expect(report('no-digest')).toMatchObject({ reopened: [], stillFixed: [{ why: expect.stringContaining('does not know when') }] })
    expect(report('nowhere')).toMatchObject({ reopened: [], stillFixed: [{ why: expect.stringContaining('ledger') }] })
    expect(report()).toMatchObject({ created: [], reopened: [], stillFixed: [{ why: expect.stringContaining('names no session') }] })
  })

  it('a report naming a codebase jTicket does not know is a 400 that names it, and stores nothing', () => {
    seed()
    const store = storeMod.loadStore()
    store.retroFindings = []
    storeMod.saveStore(store)
    const body = { findings: [{ title: 'Good one' }, { title: 'Lost one', owner: '/repo/nowhere' }] }
    expect(() => retro.recordRetroFindings(store.projects[0]!, body, store)).toThrowError(expect.objectContaining({ statusCode: 400, statusMessage: expect.stringContaining('/repo/nowhere') }))
    expect(store.retroFindings).toEqual([])
    expect(store.projects[0]!.retro ?? null).toBeNull()
  })

  it('a store saved before owners loads with each finding owned by the codebase that reported it', () => {
    seed()
    const store = storeMod.loadStore()
    store.retroFindings = [{ id: 'rf-old', key: 'RF-7', repo: '/tmp/shop', title: 'Old', sightings: [{ projectId: 'p', projectKey: 'PROJ-1' }] }] as any
    storeMod.saveStore(store)
    expect(storeMod.loadStore().retroFindings!.map((f) => [f.key, f.owner])).toEqual([['RF-7', '/tmp/shop']])
  })

  it('a report without a findings list is refused', () => {
    seed()
    const store = storeMod.loadStore()
    expect(() => retro.recordRetroFindings(store.projects[0]!, { summary: 'x' }, store)).toThrowError(expect.objectContaining({ statusCode: 400 }))
  })

  it('cancel closes the pane and clears the mark; with nothing reported there is nothing left', async () => {
    seed()
    await retro.startProjectRetro(stored().id)
    expect(await retro.cancelProjectRetro('PROJ-1')).toBe(true)
    expect(herdrJson).toHaveBeenCalledWith(['pane', 'close', 'pane-1'])
    expect(stored().retro ?? null).toBeNull()
    expect(await retro.cancelProjectRetro('PROJ-1')).toBe(false)
  })
})
