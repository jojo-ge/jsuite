import { createError } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Project as ClientProject, Ticket as ClientTicket } from '../app/composables/useTracker'
import { newAutoLoop } from '../app/utils/autoLoop'
import { projectRun, runSource } from '../app/utils/projectRuns'
import { outcomeSessionNote, resolveResearchOutcomePrompt } from '../app/utils/prompts'
import {
  coerceResearchOutcomes,
  isOutcomeSessionReport,
  outcomeBlocker,
  outcomeConfirmation,
  outcomeFindings,
  outcomeMissing,
  outcomeReportInput,
  researchTicketsOf,
  startedProjectProblem,
  withOutcomeRecord,
  withoutOutcomeSession,
  type OutcomeRecord,
  type ResearchOutcomes,
} from '../app/utils/researchOutcome'
import type { Doc, Project, Ticket } from '../server/utils/store'

// Produce outcome: a research project's outcome, produced by one session and
// only on the operator's confirmation. The confirmation's contents and the
// refusals are pure (app/utils/researchOutcome.ts); the dispatch, report and
// cancel run over the real store in the per-worker throwaway data root, with
// herdr stubbed (server/utils/researchOutcome.ts).

const AT = '2026-11-30T10:00:00.000Z'
const LATER = '2026-11-30T11:00:00.000Z'
const RUNNER = { model: 'claude-opus-5-5', effort: 'high' }

const finding = (docId: string, docKey: string) => ({ docId, docKey, documentKey: `${docKey.toLowerCase()}-findings`, url: `https://jticket.local/e/${docKey.toLowerCase()}-findings`, at: AT })
const t = (key: string, over: Partial<Ticket> = {}) => ({ key, title: `Question ${key}`, status: 'done', pickedUpAt: AT, findingsDoc: null, ...over }) as Ticket
const doc = (id: string, key: string, title: string) => ({ id, key, title, documentKey: `${key.toLowerCase()}-findings` })
const research = (over: Record<string, unknown> = {}) => ({
  key: 'PROJ-9',
  mode: 'research',
  repo: '~/code/shop',
  research: { outcome: 'Write a one-page summary and a PRD for the rate limiter.' },
  auto: null,
  share: null,
  researchOutcomes: null,
  ...over,
})

describe("researchTicketsOf — the one selection of a research project's tickets", () => {
  it("keeps the project's own tickets and leaves out ticket-plan drafts and other projects' tickets", () => {
    const tickets = [
      { key: 'TICK-1', projectId: 'p1', plannedFor: null },
      { key: 'TICK-2', projectId: 'p1' },
      { key: 'TICK-3', projectId: 'p1', plannedFor: 'node-1' },
      { key: 'TICK-4', projectId: 'p2', plannedFor: null },
    ]
    expect(researchTicketsOf(tickets, { id: 'p1' }).map((x) => x.key)).toEqual(['TICK-1', 'TICK-2'])
  })
})

describe('the confirmation — what the session will read, and what the outcome will miss', () => {
  const tickets = [
    t('TICK-10', { findingsDoc: finding('d2', 'DOC-2') }),
    t('TICK-2', { findingsDoc: finding('d1', 'DOC-1') }),
    t('TICK-3', { status: 'todo', pickedUpAt: null }),
    t('TICK-4', { status: 'in_progress' }),
    // Still open though it already recorded findings: the outcome may miss what is left.
    t('TICK-8', { status: 'in_progress', findingsDoc: finding('d2', 'DOC-2') }),
    t('TICK-5', { status: 'done', pickedUpAt: null }),
    t('TICK-6', { status: 'done' }),
    // Two tickets answered by one document: read once.
    t('TICK-7', { findingsDoc: finding('d1', 'DOC-1') }),
  ]
  const docs = [doc('d1', 'DOC-1', 'Token buckets in the gateway'), doc('d2', 'DOC-2', 'What Redis gives us')]

  it('shows the outcome instruction verbatim', () => {
    const outcome = '  Write a PRD.\n\n- with *sources*  '
    // Stored trimmed (research.ts); shown exactly as stored — never reworded.
    expect(outcomeConfirmation(research({ research: { outcome: outcome.trim() } }), tickets, docs, RUNNER).instruction).toBe(outcome.trim())
  })

  it('lists every findings document once, by title, in key order, with the tickets it answers', () => {
    expect(outcomeFindings(tickets, docs)).toEqual([
      { docKey: 'DOC-1', title: 'Token buckets in the gateway', documentKey: 'doc-1-findings', url: 'https://jticket.local/e/doc-1-findings', tickets: ['TICK-2', 'TICK-7'] },
      { docKey: 'DOC-2', title: 'What Redis gives us', documentKey: 'doc-2-findings', url: 'https://jticket.local/e/doc-2-findings', tickets: ['TICK-8', 'TICK-10'] },
    ])
  })

  it('falls back to the key a findings record kept when its doc is gone', () => {
    expect(outcomeFindings([t('TICK-1', { findingsDoc: finding('gone', 'DOC-9') })], [])[0]).toMatchObject({ docKey: 'DOC-9', title: 'DOC-9' })
  })

  it('warns of every ticket still open or never run — and of one run with no findings', () => {
    expect(outcomeMissing(tickets)).toEqual([
      { key: 'TICK-3', title: 'Question TICK-3', why: 'open' },
      { key: 'TICK-4', title: 'Question TICK-4', why: 'open' },
      { key: 'TICK-5', title: 'Question TICK-5', why: 'never-run' },
      { key: 'TICK-6', title: 'Question TICK-6', why: 'no-findings' },
      { key: 'TICK-8', title: 'Question TICK-8', why: 'open' },
    ])
  })

  it('names the model and effort the session runs on, and may be confirmed', () => {
    const view = outcomeConfirmation(research(), tickets, docs, RUNNER)
    expect(view).toMatchObject({ model: 'claude-opus-5-5', effort: 'high', blocker: null })
    expect(view.findings).toHaveLength(2)
    expect(view.missing).toHaveLength(5)
  })
})

describe('the refusals', () => {
  it('refuses while a research run is on', () => {
    expect(outcomeBlocker(research({ auto: { enabled: true, queue: 'research' } }), 2)).toMatch(/research run is on/)
  })
  it('refuses while an outcome session is out', () => {
    expect(outcomeBlocker(research({ researchOutcomes: { running: { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }, records: [] } }), 2)).toMatch(/already out/)
  })
  it('refuses with no outcome instruction, or no findings document', () => {
    expect(outcomeBlocker(research({ research: { outcome: '' } }), 2)).toMatch(/no outcome instruction/)
    expect(outcomeBlocker(research(), 0)).toMatch(/no findings document/)
  })
  it('refuses on another project type, with no repo, or from the other side of a share', () => {
    expect(outcomeBlocker(research({ mode: 'standard' }), 2)).toMatch(/not one/)
    expect(outcomeBlocker(research({ repo: '' }), 2)).toMatch(/no repo/)
    expect(outcomeBlocker(research({ share: { side: 'joiner' } }), 2)).toMatch(/shared with you/)
  })
  it('lets a research run that is over, and an earlier outcome, stand', () => {
    const records = [{ id: 'o1', reportedAt: AT, startedAt: AT, sessionId: 's', summary: '', products: [] }]
    expect(outcomeBlocker(research({ auto: { enabled: false, queue: 'research' }, researchOutcomes: { running: null, records } }), 1)).toBeNull()
  })
})

describe('the record', () => {
  const rec = (id: string): OutcomeRecord => ({ id, reportedAt: AT, startedAt: AT, sessionId: 's', summary: 'made it', products: [{ kind: 'document', key: 'DOC-3', title: 'Summary', url: 'https://jticket.local/e/summary' }] })

  it('appends each report — a second outcome keeps the first', () => {
    const one = withOutcomeRecord({ running: { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }, records: [] }, rec('o1'), true)
    expect(one).toEqual({ running: null, records: [rec('o1')] })
    expect(withOutcomeRecord(one, rec('o2'), true).records.map((r) => r.id)).toEqual(['o1', 'o2'])
  })

  it('takes a report as the live session\'s only by the session id it names — another\'s leaves the mark on', () => {
    const running = { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }
    expect(isOutcomeSessionReport(running, 's')).toBe(true)
    expect(isOutcomeSessionReport(running, 'old')).toBe(false)
    expect(isOutcomeSessionReport(running, '')).toBe(false)
    expect(isOutcomeSessionReport(null, 's')).toBe(false)
    expect(isOutcomeSessionReport({ ...running, sessionId: '' }, '')).toBe(false)
    expect(withOutcomeRecord({ running, records: [] }, rec('o1'), false)).toEqual({ running, records: [rec('o1')] })
  })

  it('a cancel takes the mark off and keeps the reports (none left: no record)', () => {
    const running = { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }
    expect(withoutOutcomeSession({ running, records: [rec('o1')] })).toEqual({ running: null, records: [rec('o1')] })
    expect(withoutOutcomeSession({ running, records: [] })).toBeNull()
  })

  it('survives the store round trip, and reads garbage as none', () => {
    const stored: ResearchOutcomes = { running: { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }, records: [rec('o1')] }
    expect(coerceResearchOutcomes(JSON.parse(JSON.stringify(stored)))).toEqual(stored)
    expect(coerceResearchOutcomes({ running: {}, records: [{ nope: 1 }] })).toBeNull()
    expect(coerceResearchOutcomes('x')).toBeNull()
  })

  it('checks a report\'s shape', () => {
    expect(outcomeReportInput({ session: ' sess-1 ', summary: ' s ', documents: ['DOC-1', 'DOC-1'], projects: ['PROJ-2'] })).toEqual({ ok: true, session: 'sess-1', summary: 's', documents: ['DOC-1'], projects: ['PROJ-2'] })
    expect(outcomeReportInput({})).toEqual({ ok: true, session: '', summary: '', documents: [], projects: [] })
    expect(outcomeReportInput({ session: 7 })).toMatchObject({ ok: false })
    expect(outcomeReportInput({ documents: 'DOC-1' })).toMatchObject({ ok: false })
    expect(outcomeReportInput({ projects: [3] })).toMatchObject({ ok: false })
    expect(outcomeReportInput(null)).toMatchObject({ ok: false })
  })

  it('flags a project made since the session started with auto mode on', () => {
    const made = [
      { id: 'p20', key: 'PROJ-20', createdAt: LATER, auto: { enabled: true } },
      { id: 'p1', key: 'PROJ-1', createdAt: '2026-01-01T00:00:00.000Z', auto: { enabled: true } },
      { id: 'p21', key: 'PROJ-21', createdAt: LATER, auto: null },
    ]
    expect(startedProjectProblem(made, AT, [])).toMatch(/^PROJ-20 has auto mode on/)
    expect(startedProjectProblem(made.slice(1), AT, [])).toBeNull()
  })

  it('flags a project made since the session started with its integration branch cut', () => {
    const made = [
      { id: 'p20', key: 'PROJ-20', createdAt: LATER, integrationBranch: 'proj/PROJ-20-limiter', auto: null },
      { id: 'p1', key: 'PROJ-1', createdAt: '2026-01-01T00:00:00.000Z', integrationBranch: 'proj/PROJ-1-old' },
      { id: 'p21', key: 'PROJ-21', createdAt: LATER, integrationBranch: '  ' },
    ]
    expect(startedProjectProblem(made, AT, [])).toMatch(/^PROJ-20 has its integration branch cut \(proj\/PROJ-20-limiter\) — .*integrationBranch/)
    expect(startedProjectProblem(made.slice(1), AT, [])).toBeNull()
  })

  it('flags a project made since the session started with a ticket in progress or picked up', () => {
    const made = [
      { id: 'p20', key: 'PROJ-20', createdAt: LATER },
      { id: 'p21', key: 'PROJ-21', createdAt: LATER },
      { id: 'p1', key: 'PROJ-1', createdAt: '2026-01-01T00:00:00.000Z' },
    ]
    const tickets = [
      { key: 'TICK-5', projectId: 'p20', status: 'in_progress', pickedUpAt: null },
      { key: 'TICK-6', projectId: 'p20', status: 'todo', pickedUpAt: LATER },
      { key: 'TICK-7', projectId: 'p21', status: 'todo', pickedUpAt: null },
      { key: 'TICK-8', projectId: 'p1', status: 'in_progress', pickedUpAt: LATER },
    ]
    expect(startedProjectProblem(made, AT, tickets)).toMatch(/^PROJ-20 has TICK-5, TICK-6 in progress or picked up — .*DELETE \/api\/tickets/)
    expect(startedProjectProblem(made.slice(1), AT, tickets)).toBeNull()
  })

  it('names every way a project was started, and takes nothing as started with no session start to tell by', () => {
    const made = [{ id: 'p20', key: 'PROJ-20', createdAt: LATER, integrationBranch: 'proj/x', auto: { enabled: true } }]
    const tickets = [{ key: 'TICK-5', projectId: 'p20', status: 'in_progress' }]
    expect(startedProjectProblem(made, AT, tickets)).toMatch(/^PROJ-20 has auto mode on, its integration branch cut \(proj\/x\), TICK-5 in progress or picked up — .* Turn auto mode off/)
    expect(startedProjectProblem(made, '', tickets)).toBeNull()
  })
})

describe('the Running page', () => {
  const project = (over: Partial<ClientProject> = {}): ClientProject => ({
    id: 'p9', key: 'PROJ-9', title: 'Rate limits', description: '', mode: 'research', repo: '~/code/shop',
    integrationBranch: '', integrationBase: '', starred: false, position: 0, hidden: false, share: null, prompts: {},
    createdAt: AT, updatedAt: AT, auto: null, ...over,
  } as ClientProject)
  const running = { running: { agent: 'outcome-PROJ-9', paneId: 'p', sessionId: 's', startedAt: AT }, records: [] }

  it('has a card while the outcome session is out, and none once it reported', () => {
    expect(projectRun(project({ researchOutcomes: running }), [], [])).toMatchObject({ kind: 'job', kindLabel: 'Producing outcome', since: AT })
    expect(projectRun(project({ researchOutcomes: { running: null, records: [] } }), [], [])).toBeNull()
  })

  it('reads the outcome session before a research run\'s waiting follow-ups', () => {
    const off = { ...newAutoLoop(LATER), enabled: false, queue: 'research' as const, ended: { reason: 'complete' as const, at: LATER } }
    const follow = [{ key: 'T-7', status: 'todo', createdAt: LATER } as ClientTicket]
    expect(runSource(project({ auto: off, researchOutcomes: running }), follow)).toMatchObject({ kind: 'job', label: 'Producing outcome' })
  })
})

// ── The server: dispatch on confirm, report, cancel ─────────────────────────

const dispatch = vi.fn()
const agents = vi.fn<() => Promise<Map<string, string> | null>>()
const herdrJson = vi.fn()
const prompt = vi.fn((_s: unknown, p: Project, session: string) => `Produce the outcome of ${p.key} as ${session}`)

let storeMod: typeof import('../server/utils/store')
let outcome: typeof import('../server/utils/researchOutcome')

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
  vi.stubGlobal('researchOutcomePrompt', prompt)
  vi.stubGlobal('dispatchProjectSession', dispatch)
  vi.stubGlobal('RESEARCH_OUTCOME_MODEL', 'claude-opus-5-5')
  vi.stubGlobal('RESEARCH_OUTCOME_EFFORT', 'high')
  outcome = await import('../server/utils/researchOutcome')
})

function seed(over: Partial<Project> = {}, tickets: Partial<Ticket>[] = [{ findingsDoc: finding('d1', 'DOC-1') }]): Project {
  const store = storeMod.loadStore()
  const ts = storeMod.now()
  const project = {
    id: 'p9', key: 'PROJ-9', title: 'Rate limits', description: 'The brief', mode: 'research', repo: '/tmp/shop',
    integrationBranch: '', integrationBase: '', starred: false, position: null, hidden: false, share: null, prompts: {}, vars: {},
    research: { outcome: 'Write a summary.' }, auto: null, researchOutcomes: null, createdAt: ts, updatedAt: ts, ...over,
  } as Project
  store.projects = [project]
  store.docs = [{ id: 'd1', key: 'DOC-1', title: 'Token buckets', documentKey: 'doc-1-findings', projectId: 'p9', labels: [], status: 'ready', origin: '', owner: '', createdAt: ts, updatedAt: ts } as Doc]
  store.tickets = tickets.map((o, i) => ({ id: `t${i + 1}`, key: `TICK-${i + 1}`, title: `Q${i + 1}`, status: 'done', projectId: 'p9', pickedUpAt: ts, labels: [], blockedBy: [], findingsDoc: null, ...o }) as Ticket)
  storeMod.saveStore(store)
  return project
}
const stored = () => storeMod.loadStore().projects.find((p) => p.key === 'PROJ-9')!

beforeEach(() => {
  dispatch.mockReset().mockResolvedValue({ agent: 'outcome-PROJ-9', paneId: 'pane-1', sessionId: 'sess-1' })
  agents.mockReset().mockResolvedValue(new Map([['outcome-PROJ-9', 'working']]))
  herdrJson.mockReset().mockResolvedValue({})
  prompt.mockClear()
})

describe('Produce outcome, on the server', () => {
  it('reading the confirmation dispatches nothing', async () => {
    seed({}, [{ findingsDoc: finding('d1', 'DOC-1') }, { status: 'todo', pickedUpAt: null }])
    const view = await outcome.readResearchOutcome('PROJ-9')
    expect(view).toMatchObject({ instruction: 'Write a summary.', model: 'claude-opus-5-5', effort: 'high', blocker: null, running: null, records: [] })
    expect(view.findings.map((f) => `${f.docKey} ${f.title}`)).toEqual(['DOC-1 Token buckets'])
    expect(view.missing).toEqual([{ key: 'TICK-2', title: 'Q2', why: 'open' }])
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('dispatches nothing without the confirmation', async () => {
    seed()
    for (const body of [null, {}, { confirm: 'yes' }]) {
      await expect(outcome.startResearchOutcome('PROJ-9', body)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('on confirm dispatches one Opus session, ledgered as research-outcome, and marks it out', async () => {
    seed()
    // The real dispatch starts claude on the id it is handed and answers with it.
    dispatch.mockImplementationOnce(async (_p: unknown, _j: unknown, _t: unknown, opts: { sessionId: string }) => ({ agent: 'outcome-PROJ-9', paneId: 'pane-1', sessionId: opts.sessionId }))
    const res = await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    // The session id is minted before the dispatch, told to the session in its prompt, and used for its claude session.
    const minted = prompt.mock.calls[0]![2] as string
    expect(res).toEqual({ agent: 'outcome-PROJ-9', paneId: 'pane-1', sessionId: minted })
    expect(minted).toMatch(/^[0-9a-f-]{36}$/)
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ key: 'PROJ-9' }), 'outcome', `Produce the outcome of PROJ-9 as ${minted}`, {
      model: 'claude-opus-5-5',
      effort: 'high',
      session: { role: 'research-outcome' },
      sessionId: minted,
    })
    // The mark holds the id the prompt carried — the one its report will name.
    expect(stored().researchOutcomes?.running).toMatchObject({ agent: 'outcome-PROJ-9', paneId: 'pane-1', sessionId: minted })
  })

  it('answers 409 while a research run is on, while an outcome is out, with no instruction or no findings', async () => {
    seed({ auto: { ...newAutoLoop(AT), enabled: true, queue: 'research' } as Project['auto'] })
    await expect(outcome.startResearchOutcome('PROJ-9', { confirm: true })).rejects.toMatchObject({ statusCode: 409 })
    seed({ researchOutcomes: { running: { agent: 'outcome-PROJ-9', paneId: 'p', sessionId: 's', startedAt: AT }, records: [] } })
    await expect(outcome.startResearchOutcome('PROJ-9', { confirm: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/already out/) })
    seed({ research: { outcome: '' } })
    await expect(outcome.startResearchOutcome('PROJ-9', { confirm: true })).rejects.toMatchObject({ statusCode: 409 })
    seed({}, [{ status: 'todo' }])
    await expect(outcome.startResearchOutcome('PROJ-9', { confirm: true })).rejects.toMatchObject({ statusCode: 409 })
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('replaces a mark whose session herdr no longer lists', async () => {
    seed({ researchOutcomes: { running: { agent: 'outcome-gone', paneId: 'p', sessionId: 's', startedAt: AT }, records: [] } })
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('keeps the report — linked documents and projects — and a second keeps the first', async () => {
    seed()
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'p20', key: 'PROJ-20', title: 'Build the limiter', mode: 'standard', research: null, researchOutcomes: null, auto: null, createdAt: storeMod.now() })
    storeMod.saveStore(store)
    const first = await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', summary: 'A summary and a build.', documents: ['DOC-1'], projects: ['PROJ-20'] })
    expect(first.wasRunning).toBe(true)
    expect(first.record.products).toEqual([
      { kind: 'document', key: 'DOC-1', title: 'Token buckets', url: expect.stringMatching(/\/e\/doc-1-findings$/) },
      { kind: 'project', key: 'PROJ-20', title: 'Build the limiter', url: expect.stringMatching(/\/projects\/PROJ-20$/) },
    ])
    expect(stored().researchOutcomes?.running).toBeNull()
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', summary: 'Again.' })
    expect(stored().researchOutcomes?.records.map((r) => r.summary)).toEqual(['A summary and a build.', 'Again.'])
  })

  it('refuses a report naming nothing, or a project it made with auto mode on', async () => {
    seed()
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    await expect(outcome.recordResearchOutcome('PROJ-9', { documents: ['DOC-404'] })).rejects.toMatchObject({ statusCode: 400 })
    const store = storeMod.loadStore()
    store.projects.push({ ...store.projects[0]!, id: 'p21', key: 'PROJ-21', mode: 'standard', research: null, researchOutcomes: null, auto: { ...newAutoLoop(LATER), enabled: true }, createdAt: '2099-01-01T00:00:00.000Z' })
    storeMod.saveStore(store)
    await expect(outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', projects: ['PROJ-21'] })).rejects.toMatchObject({ statusCode: 409 })
    expect(stored().researchOutcomes?.running).not.toBeNull()
  })

  it('refuses a report naming a project it made with its integration branch cut, or a ticket in progress or picked up', async () => {
    seed()
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    const store = storeMod.loadStore()
    const made = { ...store.projects[0]!, mode: 'standard' as const, research: null, researchOutcomes: null, auto: null, createdAt: '2099-01-01T00:00:00.000Z' }
    store.projects.push({ ...made, id: 'p22', key: 'PROJ-22', integrationBranch: 'proj/PROJ-22-limiter' })
    store.projects.push({ ...made, id: 'p23', key: 'PROJ-23' })
    store.projects.push({ ...made, id: 'p24', key: 'PROJ-24' })
    store.tickets.push({ ...store.tickets[0]!, id: 't23', key: 'TICK-23', status: 'in_progress', pickedUpAt: null, projectId: 'p23' })
    store.tickets.push({ ...store.tickets[0]!, id: 't24', key: 'TICK-24', status: 'todo', pickedUpAt: null, projectId: 'p24' })
    storeMod.saveStore(store)
    await expect(outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', projects: ['PROJ-22'] })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/^PROJ-22 has its integration branch cut/) })
    await expect(outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', projects: ['PROJ-23'] })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/^PROJ-23 has TICK-23 in progress or picked up/) })
    expect(stored().researchOutcomes?.running).not.toBeNull()
    expect((await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', projects: ['PROJ-24'] })).record.products).toMatchObject([{ kind: 'project', key: 'PROJ-24' }])
  })

  it('cancelling clears the mark and closes the session\'s pane; earlier reports stay', async () => {
    seed()
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-1', summary: 'First.' })
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    expect(await outcome.cancelResearchOutcome('PROJ-9')).toBe(true)
    expect(herdrJson).toHaveBeenCalledWith(['pane', 'close', 'pane-1'])
    expect(stored().researchOutcomes).toMatchObject({ running: null, records: [{ summary: 'First.' }] })
    expect(await outcome.cancelResearchOutcome('PROJ-9')).toBe(false)
  })

  it('a cancelled session reporting after a restart neither clears nor restamps the live mark', async () => {
    seed()
    dispatch.mockResolvedValueOnce({ agent: 'outcome-PROJ-9', paneId: 'pane-a', sessionId: 'sess-a' })
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    await outcome.cancelResearchOutcome('PROJ-9')
    dispatch.mockResolvedValueOnce({ agent: 'outcome-PROJ-9', paneId: 'pane-b', sessionId: 'sess-b' })
    await outcome.startResearchOutcome('PROJ-9', { confirm: true })
    const live = stored().researchOutcomes!.running!
    expect(live.sessionId).toBe('sess-b')

    // Session A was cancelled but kept running, and reports anyway.
    const stale = await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-a', summary: 'From A.' })
    expect(stale.wasRunning).toBe(false)
    expect(stale.record).toMatchObject({ sessionId: 'sess-a', startedAt: '', summary: 'From A.' })
    expect(stored().researchOutcomes).toEqual({ running: live, records: [stale.record] })
    // The live session still blocks a third.
    await expect(outcome.startResearchOutcome('PROJ-9', { confirm: true })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringMatching(/already out/) })
    // A report naming no session is not the live one's either.
    expect((await outcome.recordResearchOutcome('PROJ-9', { summary: 'Unnamed.' })).wasRunning).toBe(false)
    expect(stored().researchOutcomes?.running).toEqual(live)

    // B's own report takes the mark off and is stamped from it.
    const mine = await outcome.recordResearchOutcome('PROJ-9', { session: 'sess-b', summary: 'From B.' })
    expect(mine.wasRunning).toBe(true)
    expect(mine.record).toMatchObject({ sessionId: 'sess-b', startedAt: live.startedAt })
    expect(stored().researchOutcomes?.running).toBeNull()
    expect(stored().researchOutcomes?.records.map((r) => r.summary)).toEqual(['From A.', 'Unnamed.', 'From B.'])
  })
})

describe('the outcome prompt', () => {
  const project = { key: 'PROJ-9', title: 'Rate limits', repo: '/tmp/shop', integrationBranch: '', prompts: {} }

  it('ends by telling the session its id and to send it back — whatever the layers say', () => {
    const text = resolveResearchOutcomePrompt(project, {}, undefined, 'sess-1')
    expect(text.endsWith(outcomeSessionNote('sess-1'))).toBe(true)
    expect(text).toContain('"session": "sess-1"')
    expect(text).toContain('{"session": "<your session id')
    const overridden = resolveResearchOutcomePrompt(project, { 'research:outcome': 'Just write a summary of {projectKey}.' }, undefined, 'sess-1')
    expect(overridden).toBe(`Just write a summary of PROJ-9. ${outcomeSessionNote('sess-1')}`)
  })
})
