import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { appDataDir } from '@jsuite/data'
import { writeDoc } from '@jsuite/documents/store'
import { findingsGate, noSourcesReasonOf, type TicketFindingsDoc } from '../app/utils/researchTickets'
import { planStep, soloQueue, startQueueRun, type AutoLoop, type AutoWorld, type AutoWorldTicket } from '../app/utils/autoLoop'
import { researchRunSummary, researchRunView } from '../app/utils/researchRun'
import { assertResearchCanFinish, finishesResearchTicket } from '../server/utils/research'
import { forceCloseOrHold } from '../server/utils/autoLoop'
import type { Project, Store, Ticket } from '../server/utils/store'

// A research ticket can't finish without sources: its findings document must
// exist and pass the documents package's sources check. The server refuses
// `done` otherwise, the research run's watchdog leaves such a ticket open
// instead of force-closing it, and the jresearch skill's script runs the same
// check (findingsGate) before the session marks the ticket done.

const root = join(__dirname, '..', '..', '..')
const AT = '2026-11-30T10:00:00.000Z'

const WEB = { url: 'https://vendor.example/docs/limits', title: 'Vendor — rate limits' }
const REASON = 'The question is about our own unwritten team convention, which no document records.'

const findings = (documentKey: string, docKey = 'DOC-5'): TicketFindingsDoc => ({ docId: `d-${documentKey}`, docKey, documentKey, url: '', at: AT })
const pool = (key: string, extra: Record<string, unknown> = {}) =>
  writeDoc(key, { format: 'j-explain', version: 1, key, title: key, createdAt: AT, updatedAt: AT, blocks: [], glossary: {}, tags: ['research'], ...extra } as never)

describe('findingsGate — the one rule', () => {
  it('refuses a ticket with no findings document, saying so', () => {
    expect(findingsGate({ key: 'TICK-1', findingsDoc: null }, null)).toMatchObject({ ok: false, failed: 'no-findings-doc', why: expect.stringContaining('TICK-1 has no findings document') })
  })

  it('refuses a findings document missing from the pool', () => {
    expect(findingsGate({ key: 'TICK-1', findingsDoc: findings('gone') }, null)).toMatchObject({ ok: false, failed: 'document-missing' })
  })

  it('refuses a document with no sources and no reason, or a placeholder reason', () => {
    const f = { key: 'TICK-1', findingsDoc: findings('k') }
    expect(findingsGate(f, {})).toMatchObject({ ok: false, failed: 'sources', why: expect.stringContaining('no sources and no reason') })
    expect(findingsGate(f, { noSourcesReason: 'n/a' })).toMatchObject({ ok: false, failed: 'sources', why: expect.stringContaining('placeholder') })
    expect(findingsGate(f, { sources: [{ url: 'ftp://x', title: 'x' }] })).toMatchObject({ ok: false, failed: 'sources' })
  })

  it('passes one valid source, or a real reason', () => {
    const f = { key: 'TICK-1', findingsDoc: findings('k') }
    expect(findingsGate(f, { sources: [WEB] })).toEqual({ ok: true })
    expect(findingsGate(f, { noSourcesReason: REASON })).toEqual({ ok: true })
  })

  it('gives the reason to show only when the document cites nothing', () => {
    expect(noSourcesReasonOf({ noSourcesReason: ` ${REASON} ` })).toBe(REASON)
    expect(noSourcesReasonOf({ sources: [WEB], noSourcesReason: REASON })).toBe('')
    expect(noSourcesReasonOf(null)).toBe('')
  })
})

describe('the done-gate on the server', () => {
  const research = { id: 'p-r', key: 'PROJ-9', mode: 'research' } as Project
  const build = { id: 'p-b', key: 'PROJ-2', mode: 'standard' } as Project
  const store = { projects: [research, build], tickets: [], docs: [] } as unknown as Store
  const ticket = (patch: Partial<Ticket>) => ({ key: 'TICK-42', status: 'done', projectId: research.id, findingsDoc: null, ...patch }) as Ticket
  const open = { status: 'in_progress' as const, projectId: research.id }

  beforeAll(async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string; data?: unknown }) => Object.assign(new Error(e.statusMessage), e))
    mkdirSync(appDataDir('jexplain'), { recursive: true })
    await pool('gate-bare')
    await pool('gate-placeholder', { noSourcesReason: 'TBD' })
    await pool('gate-sourced', { sources: [{ kind: 'web', ...WEB }] })
    await pool('gate-reasoned', { noSourcesReason: REASON })
  })
  afterAll(() => vi.unstubAllGlobals())

  it('refuses a research ticket with no findings document (409, which half failed and why)', async () => {
    await expect(assertResearchCanFinish(store, ticket({}), open)).rejects.toMatchObject({ statusCode: 409, data: { failed: 'no-findings-doc' }, message: expect.stringContaining('no findings document') })
  })

  it('refuses one whose document fails the check', async () => {
    await expect(assertResearchCanFinish(store, ticket({ findingsDoc: findings('gate-bare') }), open)).rejects.toMatchObject({ statusCode: 409, data: { failed: 'sources' } })
    await expect(assertResearchCanFinish(store, ticket({ findingsDoc: findings('gate-placeholder') }), open)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('placeholder') })
    await expect(assertResearchCanFinish(store, ticket({ findingsDoc: findings('gate-missing') }), open)).rejects.toMatchObject({ statusCode: 409, data: { failed: 'document-missing' } })
  })

  it('lets one with a passing document finish', async () => {
    await expect(assertResearchCanFinish(store, ticket({ findingsDoc: findings('gate-sourced') }), open)).resolves.toBeUndefined()
    await expect(assertResearchCanFinish(store, ticket({ findingsDoc: findings('gate-reasoned') }), open)).resolves.toBeUndefined()
    await expect(assertResearchCanFinish(store, ticket({ status: 'merged', findingsDoc: findings('gate-sourced') }), open)).resolves.toBeUndefined()
  })

  it('finishes every other project mode as before', async () => {
    await expect(assertResearchCanFinish(store, ticket({ projectId: build.id }), { status: 'in_progress', projectId: build.id })).resolves.toBeUndefined()
    await expect(assertResearchCanFinish(store, ticket({ projectId: null }), { status: 'todo', projectId: null })).resolves.toBeUndefined()
    expect(finishesResearchTicket(store, ticket({ projectId: build.id }), null)).toBe(false)
  })

  it('only gates finishing: an open write, or `done` sent again on a finished ticket, passes', async () => {
    await expect(assertResearchCanFinish(store, ticket({ status: 'in_progress' }), open)).resolves.toBeUndefined()
    await expect(assertResearchCanFinish(store, ticket({}), { status: 'done', projectId: research.id })).resolves.toBeUndefined()
    // A finished ticket moved INTO a research project is finishing there.
    await expect(assertResearchCanFinish(store, ticket({}), { status: 'done', projectId: build.id })).rejects.toMatchObject({ statusCode: 409 })
    // Created (or imported) finished: no findings document yet.
    await expect(assertResearchCanFinish(store, ticket({}), null)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("can't be created done") })
  })

  it('is applied by every route that finishes a ticket', () => {
    for (const route of ['server/api/tickets/[id].patch.ts', 'server/api/tickets/index.post.ts', 'server/api/import.post.ts']) {
      const src = readFileSync(join(root, 'apps/jticket', route), 'utf8')
      expect(src, route).toMatch(/await assertResearchCanFinish\(store, ticket, (before|null)\)/)
      // Before the write — a refusal saves nothing.
      expect(src.indexOf('assertResearchCanFinish(')).toBeLessThan(src.lastIndexOf('saveStore(store)'))
    }
    // Merging a local PR finishes its ticket too: gated before any git work.
    const merge = readFileSync(join(root, 'apps/jticket/server/api/prs/[id]/merge.post.ts'), 'utf8')
    expect(merge).toMatch(/await assertResearchCanFinish\(store, \{ \.\.\.gated, status: 'merged' \}, gated\)/)
    expect(merge.indexOf('assertResearchCanFinish(')).toBeLessThan(merge.indexOf('emptyPrHead('))
  })
})

describe('the research run\'s watchdog and the gate', () => {
  const project = { id: 'p-r', key: 'PROJ-9', mode: 'research', share: null } as unknown as Project
  const tk = (key: string): Ticket =>
    ({ id: `id-${key}`, key, title: key, description: '', acceptanceCriteria: [], type: 'research', status: 'in_progress', projectId: project.id, assignee: 'claude', labels: ['afk'], resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '' }) as unknown as Ticket
  const failing = findingsGate({ key: 'T-1', findingsDoc: null }, null)

  beforeAll(() => {
    vi.stubGlobal('now', () => AT)
    vi.stubGlobal('newId', (kind: string) => `${kind}-new`)
    vi.stubGlobal('nextKey', () => 'T-50')
    vi.stubGlobal('entityOwnership', () => ({ origin: '', owner: '' }))
    vi.stubGlobal('stampCompletion', () => AT)
  })
  afterAll(() => vi.unstubAllGlobals())

  it('leaves a gone session\'s ticket open and flagged when its findings fail, instead of closing it', () => {
    const store = { projects: [project], tickets: [tk('T-1')], prs: [] } as unknown as Store
    const auto = startQueueRun('research', null, ['T-1'], AT)
    expect(forceCloseOrHold(store, project, auto, 'T-1', 'its herdr session is gone', failing)).toBe('held')
    expect(store.tickets).toHaveLength(1)
    expect(store.tickets[0]).toMatchObject({ status: 'in_progress' })
    expect(store.tickets[0]!.comments[0]!.body).toMatch(/Not closed by the research run: its herdr session is gone, and T-1 has no findings document/)
    expect(auto.gated).toEqual(['T-1'])
    expect(auto.forced).toEqual([])
    // Asked again, it does nothing — one comment, never a close.
    expect(forceCloseOrHold(store, project, auto, 'T-1', 'its herdr session is gone', failing)).toBe('none')
    expect(store.tickets[0]!.comments).toHaveLength(1)
  })

  it('closes it as before when its findings pass, and any other ticket (no gate)', () => {
    for (const gate of [{ ok: true } as const, null]) {
      const store = { projects: [project], tickets: [tk('T-1')], prs: [] } as unknown as Store
      const auto = startQueueRun('research', null, ['T-1'], AT)
      expect(forceCloseOrHold(store, project, auto, 'T-1', 'its herdr session is gone', gate)).toBe('closed')
      expect(store.tickets[0]).toMatchObject({ status: 'done' })
      expect(auto.forced).toEqual(['T-1'])
    }
  })

  const t = (key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket => ({ key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch })
  const world = (tickets: AutoWorldTicket[], patch: Partial<AutoWorld> = {}): AutoWorld => ({ tickets, prs: [], tip: null, review: null, now: Date.parse(AT) + 60 * 60_000, ...patch })
  const held = (patch: Partial<AutoLoop> = {}): AutoLoop => ({
    ...startQueueRun('research', null, ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'], AT),
    dispatched: { 'T-1': AT, 'T-2': AT, 'T-3': AT, 'T-4': AT },
    watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } },
    gated: ['T-1'],
    ...patch,
  })
  const busy = (k: string) => t(k, { status: 'in_progress', frontier: false, claimed: true })

  it('never asks to close a held ticket again, and frees its session slot', () => {
    const tickets = [busy('T-1'), busy('T-2'), busy('T-3'), busy('T-4'), t('T-5')]
    const step = planStep(held(), world(tickets, { agents: { 'T-1': 'gone', 'T-2': 'working', 'T-3': 'working', 'T-4': 'working' } }))
    expect(step).toEqual({ kind: 'dispatchTickets', keys: ['T-5'] })
    expect(soloQueue(held(), world(tickets), ['T-1', 'T-2', 'T-3', 'T-4', 'T-5']).ready).toEqual(['T-5'])
  })

  it('waits on the operator for it, saying why', () => {
    const tickets = [busy('T-1'), t('T-2', { status: 'done', frontier: false })]
    const step = planStep(held({ tickets: ['T-1', 'T-2'], dispatched: { 'T-1': AT, 'T-2': AT } }), world(tickets, { agents: { 'T-1': 'gone' } }))
    expect(step).toMatchObject({ kind: 'wait', note: expect.stringContaining('waiting on you for T-1: its session is gone and the findings fail the sources check') })
    // A stop doesn't wait on a session that is gone.
    expect(planStep(held({ tickets: ['T-1', 'T-2'], stopRequested: true }), world(tickets, { agents: { 'T-1': 'gone' } }))).toEqual({ kind: 'turnOff' })
  })

  it('shows on the run as held, needing the operator', () => {
    const view = researchRunView(held({ tickets: ['T-1'], dispatched: { 'T-1': AT } }), [{ key: 'T-1', status: 'in_progress', frontier: false, hitl: false }])!
    expect(view).toMatchObject({ gated: ['T-1'], inFlight: [], needsYou: true })
    expect(researchRunSummary(view)).toContain('1 held at the sources check')
  })
})

describe('the jresearch check script', () => {
  const script = join(root, 'apps/jticket/.claude/skills/jresearch/scripts/check-findings.ts')
  const source = readFileSync(script, 'utf8')
  const docs: Record<string, unknown> = {
    'f-sourced': { sources: [{ kind: 'web', ...WEB }] },
    'f-reasoned': { noSourcesReason: REASON },
    'f-bare': {},
    'f-placeholder': { noSourcesReason: 'n/a' },
  }
  const tickets: Record<string, unknown> = Object.fromEntries(
    [
      ...Object.keys(docs).map((k, i) => [`TICK-${i + 1}`, { key: `TICK-${i + 1}`, findingsDoc: findings(k, `DOC-${i + 1}`) }]),
      ['TICK-9', { key: 'TICK-9', findingsDoc: null }],
      // The same ticket reached by its id.
      ['01a22b26-c962-7307-9f78-84c73a146909', { key: 'TICK-1', findingsDoc: findings('f-sourced', 'DOC-1') }],
    ],
  )
  let server: Server
  let base = ''

  beforeAll(async () => {
    server = createServer((req, res) => {
      const [, kind, ref] = /^\/api\/(tickets|documents)\/([^/?]+)/.exec(req.url ?? '') ?? []
      const body = kind === 'tickets' ? tickets[decodeURIComponent(ref!)] : kind === 'documents' ? docs[decodeURIComponent(ref!)] : undefined
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { message: 'not found' }))
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((ok) => server.close(() => ok())))
  afterEach(() => vi.unstubAllGlobals())

  const run = async (ref: string): Promise<{ code: number; out: string }> => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, [script, ref], { env: { ...process.env, JTICKET_URL: base } })
      return { code: 0, out: stdout + stderr }
    } catch (err) {
      const e = err as { code: number; stdout: string; stderr: string }
      return { code: e.code, out: e.stdout + e.stderr }
    }
  }

  it('exits 0 for a document with one valid source, and for one with a real no-sources reason', async () => {
    expect(await run('TICK-1')).toMatchObject({ code: 0, out: expect.stringContaining('pass the sources check') })
    expect(await run('TICK-2')).toMatchObject({ code: 0 })
    expect(await run('f-reasoned')).toMatchObject({ code: 0 })
    // A ticket's id, or its key in any case, is a ticket — never read as a document.
    expect(await run('01a22b26-c962-7307-9f78-84c73a146909')).toMatchObject({ code: 0, out: expect.stringContaining('TICK-1') })
    expect(await run('tick-2')).toMatchObject({ code: 0 })
  })

  it('exits non-zero, naming the problem, for no sources and no reason, a placeholder reason, or no findings document', async () => {
    expect(await run('TICK-3')).toMatchObject({ code: 1, out: expect.stringContaining('no sources and no reason') })
    expect(await run('TICK-4')).toMatchObject({ code: 1, out: expect.stringContaining('placeholder') })
    expect(await run('TICK-9')).toMatchObject({ code: 1, out: expect.stringContaining('no findings document') })
    expect(await run('f-bare')).toMatchObject({ code: 1 })
    // A key that names nothing is the caller's to fix, not a retry.
    expect(await run('TICK-404')).toMatchObject({ code: 1, out: expect.stringContaining('no ticket TICK-404') })
  })

  it('exits 2 when it cannot check', async () => {
    expect((await run('')).code).toBe(2)
  })

  it('runs the shared check — no second implementation of the rule', () => {
    expect(source).toMatch(/import \{ checkSources, type SourcedDocument \} from '@jsuite\/documents\/sources'/)
    expect(source).toMatch(/import \{ findingsGate, type TicketFindingsDoc \} from '\.\.\/\.\.\/\.\.\/\.\.\/app\/utils\/researchTickets\.ts'/)
    expect(source).not.toMatch(/placeholder|n\/a|PLACEHOLDER/i)
  })

  it('is a required step of the jresearch skill, before the ticket is marked done', () => {
    const skill = readFileSync(join(root, 'apps/jticket/.claude/skills/jresearch/SKILL.md'), 'utf8')
    expect(skill).toMatch(/## 5\. Check the sources — required/)
    expect(skill).toContain('node ~/.claude/skills/jresearch/scripts/check-findings.ts TICK-7')
    expect(skill.indexOf('check-findings.ts')).toBeLessThan(skill.indexOf('## 6. Close it'))
  })
})
