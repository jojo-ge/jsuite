// Whole runs with a HITL ticket in them (TICK-2053): the run goes past one that
// holds nothing, and waits last for one that AFK work is blocked by. Each case
// drives the real tick (advanceAutoLoop) over the real store, the sessions
// played by `answer`, as in tests/oneFullSweepRun.test.ts.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { awaitedJob, humanWait, newAutoLoop, shipBlocker, type AutoLoop } from '../app/utils/autoLoop'
import { newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import type { Project, Store, Ticket } from '../server/utils/store'

const AT = '2026-12-30T10:00:00.000Z'
const T0 = Date.parse(AT)
/** Filed while the run is on. */
const DURING = '2026-12-30T10:00:01.000Z'

/** What the case scripts, and what the run did, in order. */
const sim = {
  tip: 0,
  /** What a ticket's session does beside its own work, by ticket. */
  sessions: {} as Record<string, (store: Store) => void>,
  /** The findings each review files, in the order the reviews are asked for — none left = it files nothing. */
  reviews: [] as string[][],
  asked: new Map<string, string[]>(),
  /** `start T-1`, `merge T-1`, `review`, `final review`, `outcome report`, `ship`. */
  log: [] as string[],
  /** The hand-off each ticket's session was sent. */
  prompts: {} as Record<string, string>,
}
const tipSha = () => `sha-${sim.tip}`

vi.mock('../server/utils/reviewActions', () => ({
  createReview: vi.fn(async () => {
    const key = `r-${sim.asked.size + 1}`
    sim.asked.set(key, sim.reviews.shift() ?? [])
    sim.log.push(auto(projectId).final ? 'final review' : 'review')
    return { key }
  }),
  retryReviewer: vi.fn(),
  retryTriage: vi.fn(),
}))
vi.mock('../server/utils/reviewStore', async (actual) => ({
  ...(await actual<object>()),
  readReview: async (key: string) => ({ key, status: 'ticketed', reviewers: [], triage: {}, tickets: { ticketKeys: sim.asked.get(key) ?? [] } }),
  reviewHead: async () => '',
}))
vi.mock('../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), integrationDiffBase: async () => ({ ref: 'base' }) }))
vi.mock('../server/utils/integrationSync', async (actual) => ({ ...(await actual<object>()), commitOid: async () => 'sha-base' }))
vi.mock('../server/utils/herdr', () => ({ herdrJson: async () => ({ result: { panes: [], tabs: [] } }), invalidateHerdrState: () => {} }))

let storeMod: typeof import('../server/utils/store')
let engine: typeof import('../server/utils/autoLoop')
let journal: typeof import('../server/utils/runJournal')
const session = async () => ({ agent: 'a-1', paneId: 'p-1' })

beforeAll(async () => {
  storeMod = await import('../server/utils/store')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('branchOid', async () => tipSha())
  vi.stubGlobal('bridgeAgents', async () => [{ name: 'a-1', agent_status: 'working' }])
  vi.stubGlobal('herdrJson', async () => ({ result: { panes: [], tabs: [] } }))
  vi.stubGlobal('invalidateHerdrState', () => {})
  vi.stubGlobal('dispatchProjectSession', session)
  vi.stubGlobal('dispatchMergeSession', session)
  vi.stubGlobal('mergeSweepPrompt', () => 'Sweep.')
  vi.stubGlobal('localPrPrompt', () => '/jimplement')
  vi.stubGlobal('cutTicketBranch', async () => null)
  vi.stubGlobal('entityOwnership', () => ({}))
  for (const k of ['newId', 'nextKey', 'stampCompletion'] as const) vi.stubGlobal(k, storeMod[k])
  // A ticket's session: the work done, its PR open.
  vi.stubGlobal('dispatchTicketSession', async (_store: Store, { key }: Ticket, prompt: string) => {
    sim.log.push(`start ${key}`)
    sim.prompts[key] = prompt
    edit((store) => {
      const t = store.tickets.find((x) => x.key === key)!
      t.status = 'done'
      sim.sessions[key]?.(store)
      store.prs.push({ id: `pr-${key}`, key: `PR-${store.prs.length + 1}`, ticketId: t.id, projectId: t.projectId, status: 'open' } as Store['prs'][number])
    })
    return { agent: 'a-1' }
  })
  // The run's end: what it would push, and whether the tip's gate lets it.
  vi.stubGlobal('shipRun', async (id: string) => {
    sim.log.push(shipBlocker(auto(id).tipGate, tipSha()) ?? 'ship')
    return null
  })
  for (const [k, v] of Object.entries(await import('../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../server/utils/autoLoop')
  journal = await import('../server/utils/runJournal')
  return () => vi.useRealTimers()
})

beforeEach(() => {
  Object.assign(sim, { tip: 0, sessions: {}, reviews: [], asked: new Map(), log: [], prompts: {} })
  vi.setSystemTime(T0)
})

function edit(fn: (store: Store) => void) {
  const store = storeMod.loadStore() as Store
  fn(store)
  storeMod.saveStore(store)
}
const auto = (id: string) => (storeMod.loadStore() as Store).projects.find((p) => p.id === id)!.auto!

let projectId = ''
function ticket(key: string, patch: Partial<Ticket> = {}): Ticket {
  return {
    id: `id-${key}`, key, title: key, description: '', acceptanceCriteria: [], type: 'task', status: 'todo', projectId, assignee: '', labels: ['afk'],
    resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null, origin: '', owner: '',
    transfer: '', transferAt: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: AT, ...patch,
  } as Ticket
}

/** A run about to start: a plan (or null: the plain loop) over `tickets`. */
function seed(plan: RunPlan | null, tickets: () => Ticket[]): string {
  projectId = storeMod.newId('proj')
  edit((store) => {
    store.tickets = tickets()
    store.prs = []
    store.docs = []
    store.projects = [{ id: projectId, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, auto: { ...newAutoLoop(AT), enabled: true, plan } } as unknown as Project]
  })
  return projectId
}

const step = (kind: PlanStepKind, patch: Partial<PlanStep> = {}): PlanStep => newPlanStep({ steps: [] }, kind, { id: `s-${Math.random().toString(36).slice(2)}`, ...patch })
const implement = (...tickets: string[]) => step('implement', { tickets })
const merge = () => step('merge')
/** Whatever the run waits on answers: a sweep merges and reports, a report session reports, a review's tickets are filed. */
async function answer(id: string) {
  const a = auto(id)
  const job = awaitedJob(a)
  if (job === 'merge sweep') {
    const prs = [...a.prs]
    edit((store) => {
      for (const p of store.prs) {
        if (!prs.includes(p.key)) continue
        p.status = 'merged'
        const t = store.tickets.find((x) => x.id === p.ticketId)!
        t.status = 'merged'
        sim.log.push(`merge ${t.key}`)
      }
    })
    if (prs.length) sim.tip += 1
    edit((store) => void engine.recordMergeReport(store.projects[0]!, { unmerged: [], verify: { status: 'green', summary: 'ok' } }, tipSha()))
  } else if (job === 'slice report') {
    edit((store) => void Object.assign(store.projects[0]!.auto!, { slicedAt: AT, sliceDoc: 'DOC-1' }))
  } else if (job === 'outcome report') {
    sim.log.push('outcome report')
    edit((store) => void Object.assign(store.projects[0]!.auto!, { reportedAt: AT, reportDoc: 'DOC-2' }))
  } else if (job === 'review') {
    edit((store) => {
      for (const key of sim.asked.get(a.reviewKey!) ?? []) {
        if (!store.tickets.some((t) => t.key === key)) store.tickets.push(ticket(key, { labels: ['afk', 'review:finding'] }))
      }
    })
  }
}

let clock = 0
/** The run, tick by tick, until it turns itself off, or stands waiting on the human. */
async function walk(id: string): Promise<AutoLoop> {
  for (let n = 1; n < 300; n++) {
    vi.setSystemTime(T0 + ++clock * 5_000)
    await engine.advanceAutoLoop(id)
    const a = auto(id)
    if (!a.enabled || a.hitlWait) return a
    if (a.paused && a.paused.reason !== 'waiting-human') throw new Error(`paused: ${a.paused.reason} — ${a.paused.detail}`)
    await answer(id)
  }
  throw new Error(`the run never ended (phase ${auto(id).phase}): ${sim.log.join(', ')}`)
}

const store = () => storeMod.loadStore() as Store
const statusOf = (key: string) => store().tickets.find((t) => t.key === key)!.status
const finish = (key: string) => edit((s) => void Object.assign(s.tickets.find((t) => t.key === key)!, { status: 'done' }))
const hitl = (key: string, patch: Partial<Ticket> = {}) => ticket(key, { labels: ['hitl'], ...patch })
const behind = (key: string, ...blockers: string[]) => ticket(key, { blockedBy: blockers.map((b) => `id-${b}`) })
const waitsOn = (id: string) => humanWait(auto(id), engine.storeWorld(store(), store().projects[0]!).tickets)
const runEnd = (id: string) => journal.readJournal().filter((l) => l.projectId === id && l.kind === 'run-ended').at(-1)

describe('the six waits of DOC-392 — each run now goes on to its final review', () => {
  // Every one was a plan whose HITL ticket came last, blocked by the last AFK ticket, with nothing blocked by it.
  const plan = (...after: PlanStep[]): RunPlan => ({ steps: [implement('T-1'), merge(), implement('T-2'), ...after] })
  const tickets = () => [ticket('T-1'), hitl('T-2', { blockedBy: ['id-T-1'] })]
  const cases: Array<{ name: string; plan: () => RunPlan; during?: string[]; first?: string }> = [
    { name: 'PROJ-131 · TICK-373, pull a backup and walk the app', plan },
    { name: 'PROJ-159 · TICK-1677, walk through Fleet, with two AFK tickets filed before the wait', plan, during: ['T-7', 'T-8'] },
    { name: 'PROJ-160 · TICK-1682, walk through a real run', plan },
    { name: 'PROJ-158 · TICK-1672, two apps at once', plan },
    { name: 'PROJ-74 · TICK-1044, company details, with a review step behind it', plan: () => plan(step('review'), merge()), first: 'review' },
    { name: 'PROJ-161 · TICK-1688, make brain from the stub', plan },
  ]

  it.each(cases)('$name', async ({ plan, during = [], first }) => {
    sim.sessions['T-1'] = (s) => void s.tickets.push(...during.map((k) => ticket(k, { createdAt: DURING })))
    const id = seed(plan(), tickets)
    const end = await walk(id)
    expect(end).toMatchObject({ enabled: false, hitlWait: null, ended: { reason: 'plan-finished', hitl: ['T-2'] } })
    expect(statusOf('T-2')).toBe('todo')
    if (first) expect(sim.log).toContain(first)
    expect(sim.log.indexOf('final review')).toBeGreaterThan(during.length ? sim.log.indexOf('merge T-8') : sim.log.indexOf('merge T-1'))
    expect(sim.log.at(-1)).toBe('ship')
    expect(sim.log).not.toContain('outcome report')
  })

  it('and the same tickets under the jButton\'s loop', async () => {
    const id = seed(null, tickets)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete', hitl: ['T-2'] } })
    expect(sim.log).toEqual(['start T-1', 'merge T-1', 'review', 'final review', 'final review', 'ship'])
    expect(statusOf('T-2')).toBe('todo')
    // The journal's record of the end names what it went past.
    expect(runEnd(id)).toMatchObject({ detail: 'complete', data: { hitl: ['T-2'] } })
  })
})

describe('the jButton\'s loop with AFK work behind a HITL ticket', () => {
  it('does and merges everything else first, waits with the Launch button, then runs what was blocked', async () => {
    const id = seed(null, () => [ticket('T-1'), hitl('T-2'), behind('T-3', 'T-2'), behind('T-4', 'T-1')])
    expect(await walk(id)).toMatchObject({ enabled: true, phase: 'idle', paused: { reason: 'waiting-human' }, hitlWait: { tickets: ['T-2'] } })
    expect(sim.log.filter((l) => l !== 'review')).toEqual(['start T-1', 'merge T-1', 'start T-4', 'merge T-4'])
    expect(waitsOn(id)).toEqual({ tickets: ['T-2'], only: true })
    // The Launch button starts it on the run's own hand-off; the run goes on waiting.
    expect(await engine.launchHumanTickets(id, ['T-2'])).toMatchObject({ launched: [{ ticket: 'T-2' }], failed: [] })
    // The operator is at that pane: the run's own tickets are told to ask nothing, this one is not (TICK-2057).
    expect(sim.prompts['T-1']).toContain('decide, record, do not ask')
    expect(sim.prompts['T-2']).toBe('/jimplement')
    sim.log.length = 0
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete', hitl: [] } })
    // Its own PR lands before the work that waited for it starts.
    expect(sim.log.filter((l) => l !== 'review')).toEqual(['merge T-2', 'start T-3', 'merge T-3', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('turned off by hand while it waits, still names the open HITL tickets in its record', async () => {
    const id = seed(null, () => [hitl('T-2'), behind('T-3', 'T-2')])
    await walk(id)
    edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
    expect(runEnd(id)).toMatchObject({ detail: 'turned-off', data: { hitl: ['T-2'] } })
  })

  it('lands the PR of every ticket it waited for, one finished while a loop was on too', async () => {
    const code = (key: string) => edit((s) => {
      s.tickets.find((t) => t.key === key)!.status = 'done'
      s.prs.push({ id: `pr-${key}`, key: `PR-${s.prs.length + 1}`, ticketId: `id-${key}`, projectId, status: 'open' } as Store['prs'][number])
    })
    const id = seed(null, () => [ticket('T-1'), hitl('T-2'), hitl('T-5'), behind('T-3', 'T-2', 'T-5')])
    // T-2 is answered while T-1's session works; T-5 is what the run then waits on.
    sim.sessions['T-1'] = (s) => {
      s.tickets.find((t) => t.key === 'T-2')!.status = 'done'
      s.prs.push({ id: 'pr-T-2', key: 'PR-90', ticketId: 'id-T-2', projectId, status: 'open' } as Store['prs'][number])
    }
    expect((await walk(id)).hitlWait!.tickets).toEqual(['T-5'])
    code('T-5')
    await engine.advanceAutoLoop(id)
    expect(await walk(id)).toMatchObject({ enabled: false })
    expect(sim.log.indexOf('merge T-2')).toBeGreaterThan(-1)
    expect(sim.log.indexOf('merge T-2')).toBeLessThan(sim.log.indexOf('start T-3'))
    expect(sim.log.indexOf('merge T-5')).toBeGreaterThan(-1)
    expect(sim.log.indexOf('merge T-5')).toBeLessThan(sim.log.indexOf('start T-3'))
  })

  it('waits through a chain that runs through another project\'s ticket', async () => {
    const id = seed(null, () => [ticket('T-1'), hitl('T-2'), { ...behind('X-1', 'T-2'), projectId: 'other' }, behind('T-3', 'X-1')])
    expect((await walk(id)).hitlWait!.tickets).toEqual(['T-2'])
    expect(waitsOn(id)).toEqual({ tickets: ['T-2'], only: true })
  })

  it('waits through a chain of blockers', async () => {
    const id = seed(null, () => [hitl('T-2'), hitl('T-3', { blockedBy: ['id-T-2'] }), behind('T-4', 'T-3')])
    expect((await walk(id)).hitlWait!.tickets).toEqual(['T-2'])
    finish('T-2')
    vi.setSystemTime(T0 + ++clock * 5_000)
    await engine.advanceAutoLoop(id)
    expect(auto(id).hitlWait!.tickets).toEqual(['T-3'])
    finish('T-3')
    await engine.advanceAutoLoop(id)
    expect(await walk(id)).toMatchObject({ enabled: false })
    expect(statusOf('T-4')).toBe('merged')
  })

  /** A session that needs the operator: a HITL ticket with the question, and what is left of its work behind it (TICK-2057). */
  const asks = (s: Store) => void s.tickets.push(hitl('T-8', { createdAt: DURING }), { ...behind('T-9', 'T-8'), createdAt: DURING })

  it.each([
    { when: 'its loop', by: 'T-1', reviews: [], before: ['start T-1', 'merge T-1', 'start T-2', 'merge T-2'] },
    { when: 'the final review\'s fixes', by: 'T-20', reviews: [[], [], ['T-20']], before: ['start T-1', 'merge T-1', 'start T-2', 'merge T-2', 'final review', 'start T-20', 'merge T-20', 'final review'] },
  ])('a session files a HITL ticket and the AFK rest behind it during $when: the run waits last, runs the rest, then reviews and ships', async ({ by, reviews, before }) => {
    sim.sessions[by] = asks
    sim.reviews = reviews
    const id = seed(null, () => [ticket('T-1'), behind('T-2', 'T-1')])
    expect((await walk(id)).hitlWait!.tickets).toEqual(['T-8'])
    expect(sim.log.filter((l) => l !== 'review')).toEqual(before)
    expect(waitsOn(id)).toEqual({ tickets: ['T-8'], only: true })
    sim.log.length = 0
    finish('T-8')
    await engine.advanceAutoLoop(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(sim.log.filter((l) => l !== 'review')).toEqual(['start T-9', 'merge T-9', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('the same under a run plan: its final review over, the run waits, and the plain loop takes the rest', async () => {
    sim.sessions['T-20'] = asks
    sim.reviews = [['T-20']]
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1')])
    expect(await walk(id)).toMatchObject({ enabled: true, hitlWait: { tickets: ['T-8'] } })
    finish('T-8')
    await engine.advanceAutoLoop(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { hitl: [] } })
    expect(statusOf('T-9')).toBe('merged')
    expect(sim.log.at(-1)).toBe('ship')
  })

  it('a carryover of a ticket closed by force does not start before the HITL ticket that blocked it is finished', async () => {
    const id = seed(null, () => [hitl('T-2'), ticket('T-1', { status: 'in_progress', blockedBy: ['id-T-2'] })])
    let carry = ''
    edit((s) => void (carry = engine.forceCloseTicket(s, s.projects[0]!, 'T-1', 'its herdr session is gone')!.key))
    expect((await walk(id)).hitlWait!.tickets).toEqual(['T-2'])
    expect(sim.log).toEqual([])
    finish('T-2')
    await engine.advanceAutoLoop(id)
    await walk(id)
    expect(sim.log[0]).toBe(`start ${carry}`)
  })
})
