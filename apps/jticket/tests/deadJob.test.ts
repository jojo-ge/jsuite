import { rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_GONE_MS,
  JOB_STALL_MS,
  REVIEW_STALL_MS,
  coerceAutoLoop,
  jobStep,
  newAutoLoop,
  planStep,
  retryStep,
  type AutoLoop,
  type AutoWorld,
} from '../app/utils/autoLoop'
import type { Review } from '../app/utils/reviewTypes'
import { journalEvents } from '../app/utils/runJournal'
import { newPlanStep, type RunPlan } from '../app/utils/runPlan'
import { deadReviewSessions, reviewSessionsSeen } from '../server/utils/reviewWatch'
import type { Project, Store } from '../server/utils/store'
import { TranscriptBuilder } from './fixtures/transcript'

// The one session a merge, review or report phase waits on (TICK-1849). Seven
// `phase-stalled` pauses held runs for 53.5 h in 30 days, every one on a
// session that was dead or late: a dead one is now dispatched again once by
// the loop itself, and a late report clears the pause it caused.
//
// The rules are pure (jobStep, retryStep). What they do to herdr runs through
// the real tick (advanceAutoLoop) over the real store in the worker's own data
// root, with herdr itself played by `herdr` below.

// A review's own dispatch is the review engine's (its panes, its store): here, only that it is asked.
vi.mock('../server/utils/reviewActions', () => ({
  createReview: vi.fn(),
  retryReviewer: async (key: string, n: number) => {
    herdr.log.push(`reviewer ${key} ${n}`)
    await herdr.onRetry?.()
  },
  retryTriage: async (key: string) => void herdr.log.push(`triage ${key}`),
}))
// Its panes are closed for real, over the same fake herdr.
vi.mock('../server/utils/herdr', () => ({
  herdrJson: (args: string[]) => (globalThis as any).herdrJson(args),
  invalidateHerdrState: () => {},
}))

const AT = '2026-12-29T10:00:00.000Z'
const T0 = Date.parse(AT)
const sec = (s: number) => T0 + s * 1000
const iso = (s: number) => new Date(sec(s)).toISOString()

const loop = (patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, ...patch })
const world = (patch: Partial<AutoWorld> = {}): AutoWorld => ({ tickets: [], prs: [], tip: 'sha-tip', base: null, review: null, now: T0, ...patch })
const plan = { steps: (['implement', 'merge', 'implement'] as const).map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}`, tickets: kind === 'implement' ? [`T-${i}`] : [] })) } as RunPlan

const slicing = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'slice-reporting', plan, cursor: 2, sliceFrom: 'sha-0', sliceDispatchedAt: AT, sliceAgent: 'slice-report-proj-9', slicePane: 'p-1', ...patch })
const merging = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'merging', plan, cursor: 1, prs: ['PR-1'], mergeDispatchedAt: AT, mergeVerify: 'full', mergeAgent: 'merge-proj-9', mergePane: 'p-1', ...patch })
const reporting = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'reporting', reportDispatchedAt: AT, reportAgent: 'outcome-report-proj-9', reportPane: 'p-1', ...patch })
const reviewing = (patch: Partial<AutoLoop> = {}) => loop({ phase: 'reviewing', baseSha: 'sha-0', reviewRequestedAt: AT, reviewKey: 'r1', ...patch })
const deadSince = (s: number, retriedAt = '') => ({ jobWatch: { phaseAt: AT, deadSince: iso(s), retriedAt, why: '' } })

describe('jobStep — is the session a phase waits on dead?', () => {
  it('a report session gone or stopped is noted, waited on for AGENT_GONE_MS, then retried', () => {
    for (const state of [slicing(), reporting()]) {
      for (const job of ['gone', 'stopped'] as const) {
        expect(planStep(state, world({ job, now: sec(30) }))).toEqual({ kind: 'watchJob', deadSince: iso(30) })
        const seen = { ...state, ...deadSince(30) }
        expect(planStep(seen, world({ job, now: sec(30) + AGENT_GONE_MS - 1 }))).toMatchObject({ kind: 'wait' })
        expect(planStep(seen, world({ job, now: sec(30) + AGENT_GONE_MS }))).toMatchObject({ kind: 'retryJob' })
      }
    }
  })

  it('a merge sweep or review is retried only when gone; stopped, it may be waiting on its own run and has the clock', () => {
    for (const state of [merging(), reviewing()]) {
      const w = { review: { status: 'reviewing', ticketKeys: [] }, now: sec(600) }
      expect(planStep({ ...state, ...deadSince(30) }, world({ ...w, job: 'gone' }))).toMatchObject({ kind: 'retryJob' })
      expect(planStep(state, world({ ...w, job: 'stopped' }))).toMatchObject({ kind: 'wait' })
      // Seen gone, then there after all: the note comes off and nothing is retried.
      expect(planStep({ ...state, ...deadSince(30) }, world({ ...w, job: 'stopped' }))).toEqual({ kind: 'watchJob', deadSince: '' })
    }
  })

  it('the second failure of the same step pauses the run as phase-stalled; a new phase, or Retry step, starts afresh', () => {
    const twice = slicing(deadSince(200, iso(100)))
    const step = planStep(twice, world({ job: 'gone', now: sec(260) }))
    expect(step).toMatchObject({ kind: 'pause', reason: 'phase-stalled', detail: expect.stringContaining('failed a second time') })
    const paused = { ...twice, paused: { reason: 'phase-stalled' as const, detail: 'x', at: iso(260) } }
    const again = { ...retryStep(paused, { tickets: [] }, iso(300)), sliceDispatchedAt: iso(301) }
    expect(jobStep(again, { job: 'gone', now: sec(400) })).toEqual({ kind: 'watchJob', deadSince: iso(400) })
    // The watch a merge phase left behind says nothing about the next one.
    expect(jobStep({ ...merging(), phaseStartedAt: iso(500), ...deadSince(200, iso(100)) }, { job: 'gone', now: sec(600) })).toEqual({ kind: 'watchJob', deadSince: iso(600) })
  })

  it('leaves alone a session it knows nothing of, and one whose report is in', () => {
    expect(planStep(slicing(), world({ now: sec(300) }))).toMatchObject({ kind: 'wait' })
    // herdr went quiet after it was seen dead: the minute starts again once herdr answers.
    expect(planStep(slicing(deadSince(0)), world({ now: sec(300) }))).toEqual({ kind: 'watchJob', deadSince: '' })
    expect(jobStep(slicing({ slicedAt: AT, ...deadSince(0) }), { job: 'gone', now: sec(300) })).toBeNull()
    expect(jobStep(merging({ mergeReportedAt: AT, ...deadSince(0) }), { job: 'gone', now: sec(300) })).toBeNull()
  })

  it('found dead after a long sleep, it is retried rather than paused by the clock', () => {
    const now = T0 + 8 * 3_600_000
    expect(planStep(slicing(), world({ job: 'gone', now }))).toMatchObject({ kind: 'watchJob' })
    const seen = slicing({ jobWatch: { phaseAt: AT, deadSince: new Date(now).toISOString(), retriedAt: '', why: '' } })
    expect(planStep(seen, world({ job: 'gone', now: now + 5000 }))).toMatchObject({ kind: 'wait' })
    expect(planStep(seen, world({ job: 'gone', now: now + AGENT_GONE_MS }))).toMatchObject({ kind: 'retryJob' })
  })

  it('survives a save and a load', () => {
    const state = slicing(deadSince(5, iso(1)))
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(state)))).toMatchObject({ jobWatch: state.jobWatch, sliceAgent: 'slice-report-proj-9', slicePane: 'p-1' })
    expect(coerceAutoLoop({ jobWatch: 'x' })!.jobWatch).toBeNull()
  })
})

describe('a review\'s sessions', () => {
  const reviewer = (n: number, over = {}) => ({ n, docKey: `d${n}`, status: 'running' as const, agent: `jr${n}`, paneId: `p-${n}`, ...over })
  const review = (over: Partial<Review>): Review => ({ status: 'reviewing', reviewers: [reviewer(1), reviewer(2)], triage: { docKey: 't', status: 'waiting' }, ...over }) as Review
  const herdr = (...names: string[]) => new Map(names.map((n) => [n, 'idle']))

  it('is gone when any session it still needs is — a finished reviewer\'s is not one', () => {
    expect(reviewSessionsSeen(review({}), herdr('jr1', 'jr2'))).toBe('working')
    expect(reviewSessionsSeen(review({}), herdr('jr1'))).toBe('gone')
    expect(deadReviewSessions(review({}), herdr('jr1'))).toEqual([{ n: 2, agent: 'jr2', paneId: 'p-2' }])
    expect(reviewSessionsSeen(review({ reviewers: [reviewer(1), reviewer(2, { status: 'done' })] }), herdr('jr1'))).toBe('working')
  })

  it('watches the consensus session once the reviewers are in, and never one that did not start', () => {
    expect(deadReviewSessions(review({ reviewers: [reviewer(1), reviewer(2, { status: 'failed' })] }), herdr('jr1'))).toEqual([])
    const triaging = review({ status: 'triaging', triage: { docKey: 't', status: 'running', agent: 'jrt' } })
    expect(reviewSessionsSeen(triaging, herdr('jrt'))).toBe('working')
    expect(deadReviewSessions(triaging, herdr())).toEqual([{ n: null, agent: 'jrt', paneId: '' }])
    // Queued, or between sessions: nothing is known yet.
    expect(reviewSessionsSeen(review({ status: 'triaging' }), herdr())).toBeUndefined()
    expect(reviewSessionsSeen(review({ status: 'ticketed' }), herdr())).toBeUndefined()
  })
})

// ── Through the tick ────────────────────────────────────────────────────────

const PROJECTS = join(process.env.JSUITE_DATA_DIR ?? '/tmp', `claude-projects-dead-job-${process.pid}`)
let storeMod: typeof import('../server/utils/store')
let engine: typeof import('../server/utils/autoLoop')
/** herdr: its agents (name → status), its panes, and everything asked of it, in order. */
const herdr = { agents: new Map<string, string>(), tabs: [] as Array<{ tab_id: string; label: string }>, panes: [] as Array<{ pane_id: string; label: string; tab_id?: string; agent_status?: string }>, log: [] as string[], prompts: [] as string[], onRetry: null as null | (() => Promise<void>) }

async function dispatch(project: Project, job: string, prompt: string) {
  const n = herdr.prompts.push(prompt)
  const pane_id = `p-new-${n}`
  const agent = `${job.replaceAll(' ', '-')}-${n}`
  herdr.log.push(`dispatch ${job}`)
  herdr.panes.push({ pane_id, label: `${project.key} · ${job}` })
  herdr.agents.set(agent, 'working')
  return { agent, paneId: pane_id }
}

beforeAll(async () => {
  vi.stubEnv('CLAUDE_PROJECTS_DIR', PROJECTS)
  storeMod = await import('../server/utils/store')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('branchOid', async () => 'sha-tip')
  vi.stubGlobal('bridgeAgents', async () => [...herdr.agents].map(([name, agent_status]) => ({ name, agent_status })))
  vi.stubGlobal('herdrJson', async (args: string[]) => {
    if (args[1] === 'list') return { result: { panes: herdr.panes, tabs: herdr.tabs } }
    herdr.log.push(args.join(' '))
    herdr.panes = herdr.panes.filter((p) => p.pane_id !== args[2])
  })
  vi.stubGlobal('invalidateHerdrState', () => {})
  vi.stubGlobal('dispatchProjectSession', dispatch)
  vi.stubGlobal('dispatchMergeSession', (project: Project, prompt: string) => dispatch(project, 'merge', prompt))
  vi.stubGlobal('mergeSweepPrompt', () => 'Sweep.')
  vi.stubGlobal('entityOwnership', () => ({}))
  for (const [k, v] of Object.entries(await import('../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../server/utils/autoLoop')
  return () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    rmSync(PROJECTS, { recursive: true, force: true })
  }
})

function seed(auto: AutoLoop): string {
  const store = storeMod.loadStore() as Store
  const id = storeMod.newId('proj')
  store.tickets = []
  store.prs = []
  store.docs = []
  store.projects = [{ id, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, auto } as unknown as Project]
  storeMod.saveStore(store)
  return id
}
const auto = (id: string) => (storeMod.loadStore() as Store).projects.find((p) => p.id === id)!.auto!
/** One tick `s` seconds in, and the journal events its saves made of it. */
async function tick(id: string, s: number) {
  vi.setSystemTime(sec(s))
  const before = structuredClone(auto(id))
  const step = await engine.advanceAutoLoop(id)
  return { step: step?.kind, events: journalEvents(before, auto(id), iso(s)) }
}

beforeEach(() => {
  herdr.agents.clear()
  herdr.panes = []
  herdr.tabs = []
  herdr.onRetry = null
  herdr.log = []
  herdr.prompts = []
  vi.setSystemTime(T0)
})

describe('a dead session, through the loop', () => {
  it.each([
    ['slice report', slicing, 'sliceDispatchedAt'],
    ['outcome report', reporting, 'reportDispatchedAt'],
  ] as const)('a %s agent seen gone is dispatched again once — its pane closed first — and journaled; the second time pauses', async (job, state, at) => {
    const id = seed(state())
    // claude exited: herdr lists no agent, its shell's pane is still there.
    herdr.panes = [{ pane_id: 'p-1', label: `PROJ-9 · ${job}` }]
    expect(await tick(id, 10)).toMatchObject({ step: 'watchJob' })
    expect(await tick(id, 40)).toMatchObject({ step: 'wait' })
    const retried = await tick(id, 70)
    expect(retried.step).toBe('retryJob')
    expect(retried.events).toMatchObject([{ kind: 'job-retried', detail: expect.stringContaining(job), data: { job, why: expect.stringContaining('gone'), agent: `${job.replace(' ', '-')}-proj-9` } }])
    await tick(id, 74)
    expect(herdr.log).toEqual(['pane close p-1', `dispatch ${job}`])
    expect(auto(id)).toMatchObject({ [at]: iso(74), paused: null })
    // The new session works on: nothing more happens…
    expect(await tick(id, 200)).toMatchObject({ step: 'wait', events: [] })
    // …until it dies too.
    herdr.agents.clear()
    await tick(id, 210)
    expect(await tick(id, 270)).toMatchObject({ step: 'pause' })
    expect(auto(id).paused).toMatchObject({ reason: 'phase-stalled' })
    await tick(id, 400)
    expect(herdr.log).toHaveLength(2)
  })

  it('a merge agent seen gone is retried once, as a re-sweep; one seen stopped is not', async () => {
    const id = seed(merging())
    herdr.panes = [{ pane_id: 'p-1', label: 'PROJ-9 · merge' }]
    herdr.agents.set('merge-proj-9', 'idle')
    await tick(id, 10)
    await tick(id, 300)
    expect(await tick(id, 3000)).toMatchObject({ step: 'wait', events: [] })
    expect(herdr.log).toEqual([])

    herdr.agents.clear()
    await tick(id, 3010)
    expect(await tick(id, 3070)).toMatchObject({ step: 'retryJob', events: [{ kind: 'job-retried', data: { job: 'merge sweep' } }] })
    await tick(id, 3074)
    expect(herdr.log).toEqual(['pane close p-1', 'dispatch merge'])
    expect(herdr.prompts[0]).toContain('An earlier sweep of these PRs went silent')
    herdr.agents.clear()
    await tick(id, 3100)
    expect(await tick(id, 3160)).toMatchObject({ step: 'pause' })
  })

  // TICK-2108: a sweep starts the gate in the background and ends its turn, so herdr may call it idle while the gate runs.
  describe('Retry step, over a sweep that stopped', () => {
    const waiting = (sessionId: string) =>
      new TranscriptBuilder(sessionId)
        .prompt(AT, 'Sweep.')
        .assistant(iso(1), { tools: [{ id: 'tu1', name: 'Bash', input: { command: './tnt check', run_in_background: true } }] })
        .result(iso(1), 'tu1', 'Command running in background with ID: b1.', { toolUseResult: { stdout: '', backgroundTaskId: 'b1' } })
    let ledgers = 0
    /** A run Retry step was pressed on, its old sweep `status` in herdr, dispatched as `sessionId` with this transcript (none = no file). */
    async function retried(sessionId: string, status: string, transcript?: TranscriptBuilder) {
      const { saveSessions, sessionRow, SESSIONS_FILE } = await import('../server/utils/sessions')
      const id = seed(merging({ mergeDispatchedAt: '', resweep: true }))
      saveSessions([sessionRow({ id: sessionId, role: 'merge', projectId: id, projectKey: 'PROJ-9', repo: '/tmp', cwd: '/tmp', agent: 'merge-proj-9', dispatchedAt: AT })])
      // The ledger is re-read when its mtime moves; two saves can share one.
      utimesSync(SESSIONS_FILE, new Date(sec(++ledgers)), new Date(sec(ledgers)))
      transcript?.write(join(PROJECTS, '-tmp'))
      if (status !== 'gone') herdr.agents.set('merge-proj-9', status)
      herdr.panes = [{ pane_id: 'p-1', label: 'PROJ-9 · merge', agent_status: status }]
      await tick(id, 6000)
    }

    it.each(['idle', 'done', 'blocked'])('%s with its background gate still running: the pane is left, and the new sweep is told', async (status) => {
      const session = `sweep-waiting-${status}`
      await retried(session, status, waiting(session))
      expect(herdr.log).toEqual(['dispatch merge'])
      expect(herdr.prompts[0]).toContain('(herdr agent merge-proj-9) is still working or waiting on a check it started')
    })

    it.each([
      ['its background gate ended', 'sweep-ended', 'idle', waiting('sweep-ended').notification(iso(5), 'tu1', 'b1')],
      ['no readable transcript', 'sweep-unread', 'idle', undefined],
      ['gone, its task with it', 'sweep-gone', 'gone', waiting('sweep-gone')],
    ])('%s: the pane is closed', async (_why, session, status, transcript) => {
      await retried(session, status, transcript)
      expect(herdr.log).toEqual(['pane close p-1', 'dispatch merge'])
      expect(herdr.prompts[0]).not.toContain('herdr agent merge-proj-9')
    })
  })

  it('a review keeps its key and has only its dead sessions replaced, each pane closed first', async () => {
    const reviews = await import('../server/utils/reviewStore')
    const reviewer = (n: number) => ({ n, docKey: `d${n}`, status: 'running', agent: `jr${n}`, paneId: `p-${n}` })
    await reviews.writeReview({ format: 'j-review', key: 'r1', status: 'reviewing', reviewers: [reviewer(1), reviewer(2)], triage: { docKey: 't', status: 'waiting' }, createdAt: AT, updatedAt: AT } as unknown as Review)
    const id = seed(reviewing())
    herdr.agents.set('jr1', 'idle')
    herdr.tabs = [{ tab_id: 't-1', label: 'review r1' }]
    herdr.panes = [1, 2].map((n) => ({ pane_id: `p-${n}`, label: `reviewer ${n}`, tab_id: 't-1' }))
    await tick(id, 10)
    expect(await tick(id, 70)).toMatchObject({ step: 'retryJob', events: [{ kind: 'job-retried', data: { job: 'review', reviewKey: 'r1' } }] })
    expect(herdr.log).toEqual(['pane close p-2', 'reviewer r1 2'])
    expect(auto(id)).toMatchObject({ reviewKey: 'r1', reviewRequestedAt: AT, phaseStartedAt: iso(70) })
    // The replacement died as well.
    await tick(id, 80)
    expect(await tick(id, 140)).toMatchObject({ step: 'pause' })
    expect(herdr.log).toHaveLength(2)
  })

  it('a reviewer whose replacement did not start pauses the run at once', async () => {
    const reviews = await import('../server/utils/reviewStore')
    const review = { format: 'j-review', key: 'r2', status: 'reviewing', reviewers: [{ n: 1, docKey: 'd1', status: 'running', agent: 'jr1', paneId: 'p-1' }], triage: { docKey: 't', status: 'waiting' }, createdAt: AT, updatedAt: AT } as unknown as Review
    await reviews.writeReview(review)
    herdr.onRetry = () => reviews.writeReview({ ...review, reviewers: [{ ...review.reviewers[0]!, status: 'failed', error: 'no pane' }] })
    const id = seed(reviewing({ reviewKey: 'r2' }))
    await tick(id, 10)
    expect(await tick(id, 70)).toMatchObject({ step: 'retryJob' })
    expect(auto(id).paused).toMatchObject({ reason: 'review-failed', detail: expect.stringContaining('no pane') })
  })

  it('leaves a pane someone is working in', async () => {
    const id = seed(slicing({ sliceDispatchedAt: '' }))
    herdr.panes = [{ pane_id: 'p-1', label: 'PROJ-9 · slice report', agent_status: 'working' }]
    await tick(id, 10)
    expect(herdr.log).toEqual(['dispatch slice report'])
  })

  it('closes no pane but the one it was given: an id another session has now is left alone', async () => {
    const id = seed(slicing({ sliceDispatchedAt: '' }))
    herdr.panes = [{ pane_id: 'p-1', label: 'TICK-4 · something else' }]
    await tick(id, 10)
    expect(herdr.log).toEqual(['dispatch slice report'])
  })

  it('herdr down, or a session never recorded, is left to the clock', async () => {
    const id = seed(slicing({ sliceAgent: '' }))
    expect(await tick(id, 300)).toMatchObject({ step: 'wait' })
    expect(await tick(id, JOB_STALL_MS / 1000 + 1)).toMatchObject({ step: 'pause' })
  })
})

describe('a report that lands after the run gave up on it', () => {
  const paused = { reason: 'phase-stalled' as const, detail: 'silent', at: iso(700) }
  /** Land a report through the server's record function, as the route does: record, then save. It only stamps the report. */
  function land(id: string, record: (store: Store, project: Project) => unknown) {
    vi.setSystemTime(sec(899))
    const store = storeMod.loadStore() as Store
    record(store, store.projects.find((p) => p.id === id)!)
    storeMod.saveStore(store)
    expect(auto(id).paused).toEqual(paused)
  }
  function withDoc(id: string) {
    const store = storeMod.loadStore() as Store
    store.docs = [{ id: storeMod.newId('doc'), key: 'DOC-5', projectId: id, title: 'Report', labels: [], documentKey: '', createdAt: AT, updatedAt: AT } as any]
    storeMod.saveStore(store)
  }
  const cleared = (lateReport: string) => expect.arrayContaining([expect.objectContaining({ kind: 'resumed', detail: expect.stringContaining(`late ${lateReport}`), data: { reason: 'phase-stalled', ms: 200_000, lateReport } })])

  it('a merge report clears the pause, the journal says it did, and the next tick moves on', async () => {
    const id = seed(merging({ paused }))
    land(id, (_s, p) => engine.recordMergeReport(p, { sweep: AT, unmerged: [], verify: { status: 'green', summary: 'gate', tickets: [] } }, 'sha-tip'))
    expect(await tick(id, 900)).toEqual({ step: 'resumeStalled', events: cleared('merge sweep') })
    expect(auto(id).paused).toBeNull()
    expect(await tick(id, 901)).toMatchObject({ step: 'nextPlanStep' })
  })

  it('so does a slice report', async () => {
    const id = seed(slicing({ paused }))
    withDoc(id)
    land(id, (s, p) => engine.recordSliceReport(s, p, { doc: 'DOC-5', job: AT }))
    expect(await tick(id, 900)).toEqual({ step: 'resumeStalled', events: cleared('slice report') })
    expect(await tick(id, 901)).toMatchObject({ step: 'sliceDone' })
    expect(auto(id)).toMatchObject({ paused: null, lastSliceDoc: 'DOC-5', phase: 'idle' })
  })

  it('and an outcome report', async () => {
    const id = seed(reporting({ paused }))
    withDoc(id)
    land(id, (s, p) => engine.recordOutcomeReport(s, p, { doc: 'DOC-5', job: AT }))
    expect(await tick(id, 900)).toEqual({ step: 'resumeStalled', events: cleared('outcome report') })
    expect(auto(id)).toMatchObject({ paused: null, reportDoc: 'DOC-5' })
    expect(planStep(auto(id), world({ now: sec(901) }))).toEqual({ kind: 'complete' })
  })

  it("and a review's verdict, which lands in the review store: past the limit it is applied, not waited out again", async () => {
    const reviews = await import('../server/utils/reviewStore')
    const write = (status: string, ticketKeys: string[]) => reviews.writeReview({ format: 'j-review', key: 'r9', status, reviewers: [], triage: { docKey: 't', status: 'done' }, tickets: { ticketKeys } } as unknown as Review)
    await write('triaging', [])
    const id = seed(reviewing({ paused, reviewKey: 'r9' }))
    const late = REVIEW_STALL_MS / 1000 + 600
    expect(await tick(id, late)).toMatchObject({ step: 'wait' })
    expect(auto(id).paused).toEqual(paused)
    await write('ticketed', ['T-7'])
    const { step, events } = await tick(id, late + 10)
    expect(step).toBe('resumeStalled')
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'resumed', data: expect.objectContaining({ lateReport: 'review' }) })]))
    expect(await tick(id, late + 20)).toMatchObject({ step: 'enterFix' })
    // The architectural pass waits on its review the same way; a pause of another kind is the human's.
    const verdict = { review: { status: 'ticketed', ticketKeys: ['T-7'] }, now: sec(late) }
    expect(planStep(reviewing({ paused, phase: 'arch-reviewing' }), world(verdict))).toEqual({ kind: 'resumeStalled' })
    expect(planStep(reviewing({ paused: { ...paused, reason: 'review-failed' } }), world(verdict))).toMatchObject({ kind: 'wait' })
    expect(planStep(reviewing({ paused }), world({ review: 'missing', now: sec(late) }))).toMatchObject({ kind: 'wait' })
    // A verdict in just past the limit, with its reviewers' panes closed: neither the clock nor the dead session pauses over it.
    expect(planStep(reviewing(deadSince(30, iso(20))), world({ ...verdict, job: 'gone' }))).toMatchObject({ kind: 'enterFix' })
  })

  it('Retry step with a landed report keeps its doc and dispatches nothing', () => {
    // A run stored before late reports cleared the pause: landed, and still paused.
    const slice = retryStep(slicing({ paused, slicedAt: iso(650), sliceDoc: 'DOC-5' }), { tickets: [] }, iso(900))
    expect(slice).toMatchObject({ paused: null, sliceDoc: 'DOC-5', slicedAt: iso(650), sliceDispatchedAt: AT })
    expect(planStep(slice, world({ now: sec(901) }))).toMatchObject({ kind: 'sliceDone' })
    const outcome = retryStep(reporting({ paused, reportedAt: iso(650), reportDoc: 'DOC-6' }), { tickets: [] }, iso(900))
    expect(outcome).toMatchObject({ paused: null, reportDoc: 'DOC-6' })
    expect(planStep(outcome, world({ now: sec(901) }))).toEqual({ kind: 'complete' })
  })

  it('Retry step on a review whose verdict is in applies it; on any other, asks again', async () => {
    const reviews = await import('../server/utils/reviewStore')
    await reviews.writeReview({ format: 'j-review', key: 'r3', status: 'ticketed', reviewers: [], triage: { docKey: 't', status: 'done' }, tickets: { ticketKeys: ['T-7'] } } as unknown as Review)
    const state = reviewing({ paused, reviewKey: 'r3' })
    const reviewIn = await engine.reviewInFor({ auto: state } as Project)
    expect(reviewIn).toBe('r3')
    const kept = retryStep(state, { tickets: [], reviewIn }, iso(900))
    expect(planStep(kept, world({ now: sec(901), review: { status: 'ticketed', ticketKeys: ['T-7'] } }))).toEqual({ kind: 'enterFix', tickets: ['T-7'] })
    await reviews.writeReview({ format: 'j-review', key: 'r3', status: 'reviewing', reviewers: [] } as unknown as Review)
    expect(await engine.reviewInFor({ auto: state } as Project)).toBeNull()
    expect(retryStep(state, { tickets: [], reviewIn: null }, iso(900))).toMatchObject({ reviewKey: null, reviewRequestedAt: '' })
  })

  it('a report from another step or a replaced session is refused and leaves the pause in place', () => {
    const id = seed(slicing({ paused, sliceDispatchedAt: iso(80) }))
    withDoc(id)
    const store = storeMod.loadStore() as Store
    const project = store.projects.find((p) => p.id === id)!
    expect(() => engine.recordSliceReport(store, project, { doc: 'DOC-5', job: AT })).toThrow(/replaced/)
    expect(() => engine.recordOutcomeReport(store, project, { doc: 'DOC-5' })).toThrow(/no auto-loop outcome report/)
    expect(() => engine.recordMergeReport(project, { unmerged: [] })).toThrow(/no auto-loop merge sweep/)
    expect(project.auto).toMatchObject({ paused, slicedAt: '', sliceDoc: '' })
    const sweep = { key: 'PROJ-9', auto: merging({ paused, mergeDispatchedAt: iso(80) }) } as Project
    expect(() => engine.recordMergeReport(sweep, { sweep: AT, unmerged: [] })).toThrow(/replaced/)
    expect(sweep.auto!.paused).toEqual(paused)
    const outcome = { key: 'PROJ-9', auto: reporting({ paused, reportDispatchedAt: iso(80) }) } as Project
    expect(() => engine.recordOutcomeReport(store, outcome, { doc: 'DOC-5', job: AT })).toThrow(/replaced/)
    expect(outcome.auto!.paused).toEqual(paused)
  })

  it('clears no pause of another kind', () => {
    const project = { key: 'PROJ-9', auto: merging({ paused: { ...paused, reason: 'dispatch-failed' } }) } as Project
    expect(engine.recordMergeReport(project, { unmerged: [] }).paused).toMatchObject({ reason: 'dispatch-failed' })
  })

  it('Retry step pressed on it is not journaled as a late report', () => {
    const before = slicing({ paused })
    const [resumed] = journalEvents(before, retryStep(before, { tickets: [] }, iso(900)), iso(900)).filter((e) => e.kind === 'resumed')
    expect(resumed).toMatchObject({ detail: 'phase-stalled' })
    expect(resumed!.data).not.toHaveProperty('lateReport')
  })
})
