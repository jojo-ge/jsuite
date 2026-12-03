import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { appDataDir } from '@jsuite/data'
import { writeDoc } from '@jsuite/documents/store'
import {
  OUT_OF_SCOPE_LABEL,
  coerceDecisionDoc,
  decisionDocProblem,
  decisionGate,
  isPlanFigureOut,
  planDecisionRows,
  type TicketDecisionDoc,
} from '../app/utils/decisionDocs'
import { assertDecisionCanFinish, finishesPlanFigureOut, resolveDecisionDoc } from '../server/utils/decisionDocs'
import type { Project, Store, Ticket } from '../server/utils/store'

// A plan's tickets are Figure-out bundles, each grilled into a decision doc on
// the plan: the doc is recorded on the ticket, the ticket can't finish without
// it, and the plan's Overview lists every decision beside its ticket.

const root = join(__dirname, '..', '..', '..')
const AT = '2026-12-03T10:00:00.000Z'
const plan = { id: 'p-plan', key: 'PROJ-55', mode: 'plan' } as Project
const build = { id: 'p-b', key: 'PROJ-2', mode: 'standard' } as Project
const figureOut = { key: 'TICK-7', title: 'Figure out: account deletion', type: 'task', labels: ['afk'] }
const decided = (documentKey: string, docKey = 'DOC-5'): TicketDecisionDoc => ({ docId: `d-${documentKey}`, docKey, documentKey, url: '', at: AT })
const pool = (key: string, tags: string[]) =>
  writeDoc(key, { format: 'j-explain', version: 1, key, title: key, createdAt: AT, updatedAt: AT, blocks: [], glossary: {}, tags } as never)

describe('a plan\'s Figure-out ticket', () => {
  it('is a Figure-out title or a HITL decision, on a plan', () => {
    expect(isPlanFigureOut(figureOut, plan)).toBe(true)
    expect(isPlanFigureOut({ key: 'TICK-8', title: 'Pick a queue', type: 'decision', labels: ['hitl'] }, plan)).toBe(true)
    // Supporting work on a plan is not a decision: research, a task.
    expect(isPlanFigureOut({ key: 'TICK-9', title: 'Read the vendor docs', type: 'research', labels: ['afk'] }, plan)).toBe(false)
    expect(isPlanFigureOut({ key: 'TICK-9', title: 'Sign up for the API', type: 'task', labels: ['hitl'] }, plan)).toBe(false)
  })

  it('is only a plan\'s — a build\'s Figure-out ticket is grilled into its resolution, as before', () => {
    expect(isPlanFigureOut(figureOut, build)).toBe(false)
    expect(isPlanFigureOut(figureOut, null)).toBe(false)
  })

  it('leaves out a ticket ruled out of scope and a ticket-plan draft', () => {
    expect(isPlanFigureOut({ ...figureOut, labels: ['hitl', OUT_OF_SCOPE_LABEL] }, plan)).toBe(false)
    expect(isPlanFigureOut({ ...figureOut, plannedFor: 'node-1' }, plan)).toBe(false)
  })
})

describe('the decision doc', () => {
  const doc = { id: 'd1', key: 'DOC-5', documentKey: 'account-deletion-decisions', projectId: plan.id }
  const t = { id: 't1', key: 'TICK-7', projectId: plan.id }

  it('is a doc on the ticket\'s plan, tagged decision', () => {
    expect(decisionDocProblem(t, plan, doc, ['decision'])).toBeNull()
    expect(decisionDocProblem(t, plan, doc, ['spec'])).toMatch(/not tagged "decision"/)
    expect(decisionDocProblem(t, plan, doc, null)).toMatch(/missing from the pool/)
    expect(decisionDocProblem(t, plan, { ...doc, projectId: build.id }, ['decision'])).toMatch(/DOC-5 is not a doc on PROJ-55/)
    expect(decisionDocProblem(t, build, { ...doc, projectId: build.id }, ['decision'])).toMatch(/not in a plan project/)
  })

  it('is recorded on the ticket with a link the API answers with', async () => {
    mkdirSync(appDataDir('jexplain'), { recursive: true })
    await pool('account-deletion-decisions', ['decision'])
    await pool('plan-spec', ['spec'])
    const store = {
      projects: [plan, build],
      tickets: [t],
      docs: [doc, { id: 'd2', key: 'DOC-6', documentKey: 'plan-spec', projectId: plan.id }],
    } as unknown as Store
    const ticket = store.tickets[0]!
    expect(await resolveDecisionDoc(store, ticket, 'DOC-5')).toMatchObject({ docId: 'd1', docKey: 'DOC-5', documentKey: 'account-deletion-decisions', url: expect.stringMatching(/\/e\/account-deletion-decisions$/) })
    expect(await resolveDecisionDoc(store, ticket, null)).toBeNull()
    await expect(resolveDecisionDoc(store, ticket, 'DOC-6')).rejects.toMatchObject({ statusCode: 400 })
    await expect(resolveDecisionDoc(store, ticket, 'DOC-99')).rejects.toMatchObject({ statusCode: 400 })
    await expect(resolveDecisionDoc(store, ticket, 5)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('reads back from the store as stored, anything malformed as none', () => {
    expect(coerceDecisionDoc({ docId: 'd1', docKey: 'DOC-5', documentKey: 'k', at: 't' })).toEqual({ docId: 'd1', docKey: 'DOC-5', documentKey: 'k', url: 'https://jticket.local/e/k', at: 't' })
    expect(coerceDecisionDoc(undefined)).toBeNull()
    expect(coerceDecisionDoc({ docKey: 'DOC-5' })).toBeNull()
  })
})

describe('decisionGate — the one rule', () => {
  it('refuses a Figure-out ticket with no decision doc, saying how to finish it', () => {
    expect(decisionGate({ key: 'TICK-7', decisionDoc: null }, false)).toMatchObject({
      ok: false,
      failed: 'no-decision-doc',
      why: expect.stringContaining('PATCH /api/tickets/TICK-7 {decisionDoc: "DOC-n"}'),
    })
  })

  it('refuses one whose document is gone, and passes one that is there', () => {
    expect(decisionGate({ key: 'TICK-7', decisionDoc: decided('gone') }, false)).toMatchObject({ ok: false, failed: 'document-missing' })
    expect(decisionGate({ key: 'TICK-7', decisionDoc: decided('k') }, true)).toEqual({ ok: true })
  })
})

describe('the done-gate on the server', () => {
  const store = { projects: [plan, build], tickets: [], docs: [] } as unknown as Store
  const ticket = (patch: Partial<Ticket>) => ({ ...figureOut, status: 'done', projectId: plan.id, plannedFor: null, decisionDoc: null, ...patch }) as Ticket
  const open = { status: 'in_progress' as const, projectId: plan.id }

  beforeAll(async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string; data?: unknown }) => Object.assign(new Error(e.statusMessage), e))
    mkdirSync(appDataDir('jexplain'), { recursive: true })
    await pool('gate-decided', ['decision'])
  })
  afterAll(() => vi.unstubAllGlobals())

  it('refuses a plan\'s Figure-out ticket with no decision doc (409, why)', async () => {
    await expect(assertDecisionCanFinish(store, ticket({}), open)).rejects.toMatchObject({ statusCode: 409, data: { failed: 'no-decision-doc' }, message: expect.stringContaining('no decision doc') })
    await expect(assertDecisionCanFinish(store, ticket({ decisionDoc: decided('gate-gone') }), open)).rejects.toMatchObject({ statusCode: 409, data: { failed: 'document-missing' } })
  })

  it('lets one with its decision doc finish, done or merged', async () => {
    await expect(assertDecisionCanFinish(store, ticket({ decisionDoc: decided('gate-decided') }), open)).resolves.toBeUndefined()
    await expect(assertDecisionCanFinish(store, ticket({ status: 'merged', decisionDoc: decided('gate-decided') }), open)).resolves.toBeUndefined()
  })

  it('finishes everything else as before: supporting plan tickets, out-of-scope ones, other modes', async () => {
    await expect(assertDecisionCanFinish(store, ticket({ title: 'Read the vendor docs', type: 'research' }), open)).resolves.toBeUndefined()
    await expect(assertDecisionCanFinish(store, ticket({ labels: ['hitl', OUT_OF_SCOPE_LABEL] }), open)).resolves.toBeUndefined()
    await expect(assertDecisionCanFinish(store, ticket({ projectId: build.id }), { status: 'in_progress', projectId: build.id })).resolves.toBeUndefined()
    expect(finishesPlanFigureOut(store, ticket({ projectId: null }), null)).toBe(false)
  })

  it('only gates finishing: an open write, or `done` sent again, passes; created finished is refused', async () => {
    await expect(assertDecisionCanFinish(store, ticket({ status: 'in_progress' }), open)).resolves.toBeUndefined()
    await expect(assertDecisionCanFinish(store, ticket({}), { status: 'done', projectId: plan.id })).resolves.toBeUndefined()
    // A finished Figure-out ticket moved INTO a plan is finishing there.
    await expect(assertDecisionCanFinish(store, ticket({}), { status: 'done', projectId: build.id })).rejects.toMatchObject({ statusCode: 409 })
    await expect(assertDecisionCanFinish(store, ticket({}), null)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("can't be created done") })
  })

  it('is applied by every route that finishes a ticket, before the write', () => {
    for (const route of ['server/api/tickets/[id].patch.ts', 'server/api/tickets/index.post.ts', 'server/api/import.post.ts']) {
      const src = readFileSync(join(root, 'apps/jticket', route), 'utf8')
      expect(src, route).toMatch(/await assertDecisionCanFinish\(store, ticket, (before|null)\)/)
      expect(src.indexOf('assertDecisionCanFinish(')).toBeLessThan(src.lastIndexOf('saveStore(store)'))
    }
    const patch = readFileSync(join(root, 'apps/jticket/server/api/tickets/[id].patch.ts'), 'utf8')
    // Recording the doc and marking done in one PATCH passes: the doc is read first.
    expect(patch.indexOf('resolveDecisionDoc(')).toBeLessThan(patch.indexOf('assertDecisionCanFinish('))
    const merge = readFileSync(join(root, 'apps/jticket/server/api/prs/[id]/merge.post.ts'), 'utf8')
    expect(merge).toMatch(/await assertDecisionCanFinish\(store, \{ \.\.\.gated, status: 'merged' \}, gated\)/)
    expect(merge.indexOf('assertDecisionCanFinish(')).toBeLessThan(merge.indexOf('emptyPrHead('))
  })
})

describe('the plan\'s decisions, beside the tickets that made them', () => {
  const isFinished = (s: string) => s === 'done' || s === 'merged'
  const t = (key: string, patch: Record<string, unknown> = {}) => ({ id: `id-${key}`, key, projectId: plan.id, status: 'todo', labels: ['hitl'], type: 'decision', title: `Figure out: ${key}`, decisionDoc: null, ...patch })
  const docs = [{ id: 'd-k1', key: 'DOC-11', title: 'Account deletion — decisions' }]

  it('lists every Figure-out ticket in key order, each with its decision doc or none yet', () => {
    const rows = planDecisionRows(
      plan,
      [
        t('TICK-12'),
        t('TICK-3', { status: 'done', decisionDoc: decided('k1', 'DOC-11') }),
        t('TICK-4', { title: 'Read the vendor docs', type: 'research', labels: ['afk'] }),
        t('TICK-5', { labels: ['hitl', OUT_OF_SCOPE_LABEL], status: 'done' }),
        t('TICK-6', { projectId: build.id }),
      ],
      docs,
      isFinished,
    )
    expect(rows).toEqual([
      { ticketId: 'id-TICK-3', ticketKey: 'TICK-3', ticketTitle: 'Figure out: TICK-3', finished: true, doc: { docKey: 'DOC-11', title: 'Account deletion — decisions', url: '' } },
      { ticketId: 'id-TICK-12', ticketKey: 'TICK-12', ticketTitle: 'Figure out: TICK-12', finished: false, doc: null },
    ])
  })

  it('titles a doc it can\'t find by its key, and lists any ticket that has a decision doc', () => {
    const rows = planDecisionRows(plan, [t('TICK-4', { title: 'Old decision', type: 'task', labels: ['afk'], decisionDoc: decided('k9', 'DOC-19') })], docs, isFinished)
    expect(rows).toMatchObject([{ ticketKey: 'TICK-4', doc: { docKey: 'DOC-19', title: 'DOC-19' } }])
  })
})
