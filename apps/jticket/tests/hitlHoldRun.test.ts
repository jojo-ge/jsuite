// Whole runs with a HITL ticket in them (TICK-2053): the run goes past one that
// holds nothing, and waits last for one that AFK work is blocked by. Each case
// drives the real tick (advanceAutoLoop) over the real store, the sessions
// played by `answer`, as in tests/oneFullSweepRun.test.ts.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { awaitedJob, humanWait, newAutoLoop, shipBlocker, type AutoLoop } from '../app/utils/autoLoop'
import { newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import { holdTickets } from '../app/utils/hitlHold'
import { planRunState, setupProblems } from '../app/utils/runSetupView'
import { openHitlTickets } from '../app/utils/stillToWalk'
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
  /** Tickets whose session is still working when dispatch returns: in progress, no PR yet, until `sessionEnds`. */
  slow: new Set<string>(),
  /** The findings each review files, in the order the reviews are asked for — none left = it files nothing. */
  reviews: [] as string[][],
  /** The fix ticket each merge sweep files for a red tip, in the order the sweeps go out — none left, or '' = green. */
  red: [] as string[],
  asked: new Map<string, string[]>(),
  /** What happens while the run waits on a job (awaitedJob), before that job answers. */
  meanwhile: null as null | ((job: string, run: AutoLoop) => void),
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
    if (sim.slow.has(key)) edit((store) => void (store.tickets.find((x) => x.key === key)!.status = 'in_progress'))
    else sessionEnds(key)
    return { agent: 'a-1' }
  })
  // The run's end: what it would push, and whether the tip's gate lets it.
  vi.stubGlobal('shipRun', async (id: string) => {
    sim.log.push(shipBlocker(auto(id).tipGate, tipSha()) ?? 'ship')
    return null
  })
  for (const [k, v] of Object.entries(await import('../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../server/utils/autoLoop')
  // The jButton's route (auto.post.ts), for Continue plan: the ticks are the test's own.
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getRouterParam', (event: { id: string }) => event.id)
  vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
  vi.stubGlobal('findByRef', (await import('../server/utils/ids')).findByRef)
  for (const k of ['autoModeBlocker', 'runPlanProblems', 'releaseReviewFindings', 'reviewInFor', 'setAutoMode'] as const) vi.stubGlobal(k, engine[k])
  vi.stubGlobal('advanceAutoLoop', async () => {})
  journal = await import('../server/utils/runJournal')
  return () => vi.useRealTimers()
})

beforeEach(() => {
  Object.assign(sim, { tip: 0, sessions: {}, slow: new Set(), reviews: [], red: [], asked: new Map(), meanwhile: null, log: [], prompts: {} })
  vi.setSystemTime(T0)
})

/** A ticket's session ends: the work done, its PR open. */
function sessionEnds(key: string) {
  edit((store) => {
    const t = store.tickets.find((x) => x.key === key)!
    t.status = 'done'
    sim.sessions[key]?.(store)
    store.prs.push({ id: `pr-${key}`, key: `PR-${store.prs.length + 1}`, ticketId: t.id, projectId: t.projectId, status: 'open' } as Store['prs'][number])
  })
}

/** **Continue plan**, as the Run setup tab presses it: the route's own checks, then the run picked up where it stopped. */
async function continuePlan(id: string): Promise<AutoLoop> {
  const handler = (await import('../server/api/projects/[id]/auto.post')).default as unknown as (event: unknown) => Promise<AutoLoop>
  const auto = await handler({ id, body: { enabled: true, plan: true, resume: true } })
  // No fleet here: the run does not wait for a slot.
  edit((s) => void (s.projects[0]!.auto!.slotGate = null))
  return auto
}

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
    store.projects = [{ id: projectId, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, runPlan: plan, auto: { ...newAutoLoop(AT), enabled: true, plan } } as unknown as Project]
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
  if (job) sim.meanwhile?.(job, a)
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
    const red = sim.red.shift()
    if (red) edit((store) => void store.tickets.push(ticket(red, { labels: ['afk', 'auto-loop:tip-red'], createdAt: DURING })))
    const verify = red ? { status: 'red', summary: 'be: 1 failed', tickets: [red], failed: ['be'] } : { status: 'green', summary: 'ok' }
    edit((store) => void engine.recordMergeReport(store.projects[0]!, { unmerged: [], verify }, tipSha()))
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
    if (!a.enabled || a.hitlWait || (a.phase === 'gate' && !a.gatePassed)) return a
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

  it('leaves a review\'s advisory note out of its record, as the page\'s Still to walk box does (TICK-2145)', async () => {
    const note = () => hitl('T-6', { labels: ['hitl', 'review:advisory'] })
    const boxLists = () => openHitlTickets('standard', store().tickets).map((t) => t.key)
    // Ended by itself …
    const id = seed(null, () => [ticket('T-1'), note(), hitl('T-2')])
    expect((await walk(id)).ended).toMatchObject({ reason: 'complete', hitl: ['T-2'] })
    expect(boxLists()).toEqual(['T-2'])
    expect(runEnd(id)).toMatchObject({ data: { hitl: ['T-2'] } })
    // … and turned off by hand.
    const off = seed(null, () => [note(), hitl('T-2'), behind('T-3', 'T-2')])
    await walk(off)
    edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
    expect(auto(off).ended).toMatchObject({ reason: 'turned-off', hitl: ['T-2'] })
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

describe('a run plan goes past a step that waits for the operator, and finishes that work last (TICK-2079)', () => {
  // The example: A (T-1), B (T-2, blocked by A), C (T-3, independent). A's session needs an answer: it files
  // H (T-8, HITL) and R (T-9, what is left of A, behind H), adds R as a blocker of B, and marks A done.
  const asks = (s: Store) => {
    s.tickets.push(hitl('T-8', { createdAt: DURING }), { ...behind('T-9', 'T-8'), createdAt: DURING })
    s.tickets.find((t) => t.key === 'T-2')!.blockedBy.push('id-T-9')
  }
  const example = (...more: PlanStep[]): RunPlan => ({ steps: [implement('T-1'), merge(), implement('T-2'), merge(), ...more, implement('T-3'), merge()] })
  const abc = () => [ticket('T-1'), behind('T-2', 'T-1'), ticket('T-3')]
  const events = (id: string, kind: string) => journal.readJournal().filter((l) => l.projectId === id && l.kind === kind)
  const work = () => sim.log.filter((l) => l !== 'review')
  /** The operator answers in words: the ticket is done, with no code. */
  const answerH = async (id: string) => {
    finish('T-8')
    await engine.advanceAutoLoop(id)
  }

  it('the example: C runs and merges while H is open, the run waits on H with its Launch button, then runs R, merges it, and runs B', async () => {
    sim.sessions['T-1'] = asks
    const id = seed(example(), abc)
    const waiting = await walk(id)
    // Every step is done; B and R wait; H is still open.
    expect(waiting).toMatchObject({ enabled: true, phase: 'idle', cursor: 6, paused: { reason: 'waiting-human' }, hitlWait: { tickets: ['T-8'] }, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } })
    expect(sim.log).toEqual(['start T-1', 'merge T-1', 'start T-3', 'merge T-3'])
    expect(statusOf('T-8')).toBe('todo')
    expect(waiting.paused!.detail).toBe('every step of the plan is done: T-2, T-9 wait behind T-8 (HITL): work it and the run takes them up')
    // B's step was skipped, and the reason names the HITL ticket.
    expect(waiting.planLog[2]).toMatchObject({ kind: 'implement', aside: ['T-2'], skipped: 'T-2 waits behind T-8 (HITL) — set aside; the run takes it up after its last step' })
    expect(waitsOn(id)).toEqual({ tickets: ['T-8'], only: true })
    // The Launch button starts H on the run's own hand-off; here it is answered with code.
    sim.log.length = 0
    expect(await engine.launchHumanTickets(id, ['T-8'])).toMatchObject({ launched: [{ ticket: 'T-8' }], failed: [] })
    await engine.advanceAutoLoop(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete', hitl: [] } })
    // H's own PR lands, then R runs and merges before B starts; the final review reads the branch that holds it all,
    // and the push needs one green full sweep of that tip ('ship' is what shipBlocker lets through).
    expect(work()).toEqual(['start T-8', 'merge T-8', 'start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'final review', 'final review', 'outcome report', 'ship'])
    expect(auto(id).tipGate).toMatchObject({ status: 'green', scope: 'full', tip: tipSha() })
    // The journal: what was set aside, behind what, and what was taken up again.
    expect(events(id, 'tickets-set-aside').flatMap((e) => e.data!.tickets)).toEqual(expect.arrayContaining(['T-2', 'T-9']))
    expect(events(id, 'tickets-set-aside').map((e) => e.data!.behind)).toContainEqual({ 'T-2': ['T-8'] })
    expect(events(id, 'tickets-taken-up').map((e) => e.data!.tickets)).toEqual([['T-8'], ['T-9'], ['T-2']])
    // The plan's record keeps both.
    expect(auto(id).history.find((r) => r.plan)).toMatchObject({ takenUp: ['T-8', 'T-9', 'T-2'], plan: expect.arrayContaining([expect.objectContaining({ aside: ['T-2'] })]) })
    // Nothing of it is left: the finished run has nothing to continue.
    expect(auto(id).resume).toBeNull()
  })

  it('a review step between reads what landed and does not wait for the work set aside; a gate the operator added holds', async () => {
    sim.sessions['T-1'] = asks
    const id = seed(example(step('review'), step('gate')), abc)
    // It stands at the gate — past B's step and the review, with H still open and B not started.
    expect(await walk(id)).toMatchObject({ enabled: true, phase: 'gate', cursor: 5, hitlWait: null })
    expect(sim.log).toEqual(['start T-1', 'merge T-1', 'review'])
    expect(auto(id).planLog.map((r) => [r.kind, !!r.skipped])).toEqual([['implement', false], ['merge', false], ['implement', true], ['merge', true], ['review', false]])
    // Continue: C runs and merges, then the run waits on H.
    edit((s) => void engine.setAutoMode(s, s.projects[0]!, { continueGate: true }))
    expect(await walk(id)).toMatchObject({ enabled: true, cursor: 8, hitlWait: { tickets: ['T-8'] } })
    expect(sim.log).toEqual(['start T-1', 'merge T-1', 'review', 'start T-3', 'merge T-3'])
  })

  it('a later step takes in the set-aside tickets that block it, once their answer is in (TICK-2058)', async () => {
    sim.sessions['T-1'] = asks
    // T-4 waits for B. The answer comes early — in words, while C runs — and stops nothing.
    sim.sessions['T-3'] = (s) => void (s.tickets.find((t) => t.key === 'T-8')!.status = 'done')
    const id = seed({ steps: [...example().steps, implement('T-4'), merge()] }, () => [...abc(), behind('T-4', 'T-2')])
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-1', 'merge T-1', 'start T-3', 'merge T-3', 'start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'start T-4', 'merge T-4', 'final review', 'final review', 'outcome report', 'ship'])
    // T-4's step ran them itself, each landed before the next started: nothing was left for after the last step.
    const record = auto(id).history.find((r) => r.plan)!
    expect(record.plan!.find((r) => r.tickets.includes('T-4'))).toMatchObject({ skipped: '', tickets: ['T-4', 'T-2', 'T-9'], takenIn: ['T-2', 'T-9'] })
    expect(record).toMatchObject({ takenIn: ['T-2', 'T-9'] })
    expect(record.takenUp).toBeUndefined()
  })

  it.each([
    { name: 'that the plan left out, filed while the run was on', createdAt: DURING },
    { name: 'filed before the run', createdAt: '2026-12-01T00:00:00.000Z' },
  ])('after the answer the run also runs an AFK ticket $name, when the HITL ticket held it', async ({ createdAt }) => {
    // The plan holds only T-1. H and the ticket behind it are in no step.
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1'), hitl('T-8'), { ...behind('T-20', 'T-8'), createdAt }])
    expect(await walk(id)).toMatchObject({ enabled: true, cursor: 2, hitlWait: { tickets: ['T-8'] }, aside: { 'T-20': ['T-8'] } })
    expect(sim.log).toEqual(['start T-1', 'merge T-1'])
    await answerH(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete', hitl: [] } })
    expect(work()).toEqual(['start T-1', 'merge T-1', 'start T-20', 'merge T-20', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it.each([
    { how: 'launched by hand and in progress', patch: { status: 'in_progress', assignee: 'me' } as Partial<Ticket>, asks: false },
    { how: 'paused by hand', patch: { labels: ['afk', 'paused'] } as Partial<Ticket>, asks: true },
  ])('H answered while R also waits behind X, $how: the run does not end or push without R (TICK-2142)', async ({ patch, asks: pauses }) => {
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1'), hitl('T-8'), ticket('T-5', { status: 'in_progress', assignee: 'me' }), behind('T-9', 'T-8', 'T-5')])
    expect(await walk(id)).toMatchObject({ paused: { reason: 'waiting-human' }, hitlWait: { tickets: ['T-8'] }, aside: { 'T-9': ['T-8'] } })
    edit((s) => void Object.assign(s.tickets.find((t) => t.key === 'T-5')!, { status: 'todo', assignee: '', ...patch }))
    await answerH(id)
    for (let n = 0; n < 5; n++) await engine.advanceAutoLoop(id)
    expect(auto(id)).toMatchObject({ enabled: true, phase: 'idle', hitlWait: null, aside: { 'T-9': ['T-8'] } })
    // Waiting on the hand-launched ticket asks nothing of the operator; the paused one is named.
    if (pauses) expect(auto(id).paused).toMatchObject({ reason: 'waiting-human', detail: 'every step of the plan is done: T-9 was set aside, and waits behind T-5, paused by hand: unpause it first' })
    else expect(auto(id).paused).toBeNull()
    expect(sim.log).toEqual(['start T-1', 'merge T-1'])
    // X finishes: R runs and merges, and only then is the build reviewed and pushed.
    finish('T-5')
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(sim.log.slice(2)).toEqual(['start T-9', 'merge T-9', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('H and R filed, and H answered, while the last step works, R also behind X, paused by hand: the run does not end or push without R (TICK-2158)', async () => {
    // Both while the plan's last merge is out: no look between steps ever sees H open.
    sim.meanwhile = (job) => {
      if (job !== 'merge sweep' || store().tickets.some((t) => t.key === 'T-8')) return
      const at = new Date().toISOString()
      edit((s) => void s.tickets.push(hitl('T-8', { createdAt: at }), { ...behind('T-9', 'T-8', 'T-5'), createdAt: at }))
      edit((s) => void Object.assign(s.tickets.find((t) => t.key === 'T-8')!, { status: 'done', completedAt: at }))
    }
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1'), ticket('T-5', { labels: ['afk', 'paused'] })])
    for (let n = 0; n < 40 && auto(id).enabled && !auto(id).paused; n++) {
      vi.setSystemTime(T0 + ++clock * 5_000)
      await engine.advanceAutoLoop(id)
      await answer(id)
    }
    expect(auto(id)).toMatchObject({ enabled: true, cursor: 2, paused: { reason: 'waiting-human', detail: 'every step of the plan is done: T-9 was set aside, and waits behind T-5, paused by hand: unpause it first' } })
    expect(sim.log).toEqual(['start T-1', 'merge T-1'])
    finish('T-5')
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(sim.log.slice(2)).toEqual(['start T-9', 'merge T-9', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('the same during the final review, which is no step of the plan: the run waits and names X, then runs R and ships (TICK-2159)', async () => {
    sim.meanwhile = (job) => {
      if (job !== 'review' || store().tickets.some((t) => t.key === 'T-8')) return
      const at = new Date().toISOString()
      edit((s) => void s.tickets.push(hitl('T-8', { createdAt: at }), { ...behind('T-9', 'T-8', 'T-5'), createdAt: at }))
      edit((s) => void Object.assign(s.tickets.find((t) => t.key === 'T-8')!, { status: 'done', completedAt: at }))
    }
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1'), ticket('T-5', { labels: ['afk', 'paused'] })])
    for (let n = 0; n < 60 && auto(id).enabled && !auto(id).paused; n++) {
      vi.setSystemTime(T0 + ++clock * 5_000)
      await engine.advanceAutoLoop(id)
      await answer(id)
    }
    expect(auto(id)).toMatchObject({ enabled: true, plan: null, paused: { reason: 'waiting-human', detail: 'T-5 is paused by hand, and nothing else can start — unpause and the loop carries on' } })
    expect(sim.log).not.toContain('ship')
    finish('T-5')
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(statusOf('T-9')).toBe('merged')
    expect(sim.log.at(-1)).toBe('ship')
  })

  describe('sent back to wait by its final review, it still passes by what the plan left out (TICK-2160)', () => {
    const paused = (key: string) => ticket(key, { labels: ['afk', 'paused'] })
    /** During the final review a session files T-8 (HITL) and T-2 behind it, once. */
    const filesHeldWork = (...more: Array<() => Ticket[]>) => {
      sim.meanwhile = (job) => {
        if (job !== 'review' || store().tickets.some((t) => t.key === 'T-8')) return
        edit((s) => void s.tickets.push(hitl('T-8', { createdAt: DURING }), { ...behind('T-2', 'T-8'), createdAt: DURING }, ...more.flatMap((f) => f())))
      }
    }
    const plan = (): RunPlan => ({ steps: [implement('T-1'), merge()] })

    it('T-8 answered and T-2 merged, it ends and pushes past T-7, paused by hand all along', async () => {
      filesHeldWork()
      const id = seed(plan(), () => [ticket('T-1'), paused('T-7')])
      expect(await walk(id)).toMatchObject({ enabled: true, plan: null, hitlWait: { tickets: ['T-8'] }, afterPlan: { 'T-2': ['T-8'] } })
      // The wait names the held work alone.
      expect(auto(id).paused!.detail).not.toContain('T-7')
      await answerH(id)
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'plan-finished' } })
      expect(statusOf('T-2')).toBe('merged')
      expect(statusOf('T-7')).toBe('todo')
      expect(work().slice(0, 4)).toEqual(['start T-1', 'merge T-1', 'final review', 'final review'])
      expect(work().slice(4)).toEqual(['start T-2', 'merge T-2', 'final review', 'final review', 'ship'])
    })

    it('without T-8 and T-2 it ends the same way', async () => {
      const id = seed(plan(), () => [ticket('T-1'), paused('T-7')])
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'plan-finished' } })
      expect(sim.log.at(-1)).toBe('ship')
    })

    it('nor does it wait for a ticket that is behind T-7 and that no HITL ticket held', async () => {
      filesHeldWork(() => [{ ...behind('T-3', 'T-7'), createdAt: DURING }])
      const id = seed(plan(), () => [ticket('T-1'), paused('T-7')])
      await walk(id)
      await answerH(id)
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'plan-finished' } })
      expect([statusOf('T-2'), statusOf('T-3')]).toEqual(['merged', 'todo'])
      expect(sim.log.at(-1)).toBe('ship')
    })

    it('but T-2 is waited for when it is paused while T-8 holds it: the run names it, not T-7, and runs it once unpaused', async () => {
      filesHeldWork()
      const id = seed(plan(), () => [ticket('T-1'), paused('T-7')])
      await walk(id)
      const label = (key: string, labels: string[]) => edit((s) => void (s.tickets.find((t) => t.key === key)!.labels = labels))
      label('T-2', ['afk', 'paused'])
      await answerH(id)
      await engine.advanceAutoLoop(id)
      expect(auto(id)).toMatchObject({ enabled: true, paused: { reason: 'waiting-human', detail: 'T-2 is paused by hand, and nothing else can start — unpause and the loop carries on' } })
      expect(sim.log).not.toContain('ship')
      label('T-2', ['afk'])
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'plan-finished' } })
      expect(statusOf('T-2')).toBe('merged')
      expect(sim.log.at(-1)).toBe('ship')
    })

    it('and the jButton\'s loop still waits for Unpause on T-7', async () => {
      const id = seed(null, () => [ticket('T-1'), paused('T-7')])
      for (let n = 0; n < 60 && !auto(id).paused; n++) {
        vi.setSystemTime(T0 + ++clock * 5_000)
        await engine.advanceAutoLoop(id)
        await answer(id)
      }
      expect(auto(id)).toMatchObject({ enabled: true, afterPlan: null, paused: { detail: expect.stringContaining('T-7 is paused by hand') } })
    })
  })

  it('past the last step it waits only while a HITL ticket holds AFK work', async () => {
    // H holds nothing: the plan ends past it, reviewed and pushed.
    const id = seed({ steps: [implement('T-1'), merge()] }, () => [ticket('T-1'), hitl('T-8')])
    expect(await walk(id)).toMatchObject({ enabled: false, hitlWait: null, ended: { reason: 'plan-finished', hitl: ['T-8'] } })
    expect(events(id, 'tickets-set-aside')).toEqual([])
  })

  it.each([
    { how: 'turned off (Unlock & stop)', stop: (s: Store) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }), reason: 'turned-off' },
    { how: 'asked to stop', stop: (s: Store) => void engine.setAutoMode(s, s.projects[0]!, { stopRequested: true }), reason: 'stopped' },
  ])('a run $how during the wait and continued with Continue plan still has the tickets set aside, and finishes them', async ({ stop, reason }) => {
    sim.sessions['T-1'] = asks
    const plan = example()
    const id = seed(plan, abc)
    await walk(id)
    edit(stop)
    // A stop asked for takes effect once the tip it ends on has had its full gate.
    const stopped = await walk(id)
    expect(stopped).toMatchObject({ enabled: false, ended: { reason }, resume: { cursor: 6, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } } })
    expect(statusOf('T-2')).toBe('todo')
    // Continue plan, through its route: the saved plan, picked up where the run stopped — past its last step.
    sim.log.length = 0
    expect(await continuePlan(id)).toMatchObject({ enabled: true, cursor: 6, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } })
    expect(await walk(id)).toMatchObject({ enabled: true, cursor: 6, hitlWait: { tickets: ['T-8'] } })
    expect(sim.log).toEqual([])
    await answerH(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'final review', 'final review', 'outcome report', 'ship'])
    // The run finished what it set aside: nothing is left to continue.
    await expect(continuePlan(id)).rejects.toMatchObject({ statusCode: 409 })
  })

  /** The example, asked to stop while A's session works: it stops after step 1, before the step R blocks. */
  async function stoppedMidPlan(): Promise<string> {
    sim.sessions['T-1'] = (s) => {
      asks(s)
      engine.setAutoMode(s, s.projects[0]!, { stopRequested: true })
    }
    const id = seed(example(), abc)
    const stopped = await walk(id)
    expect(stopped).toMatchObject({ enabled: false, ended: { reason: 'stopped' }, resume: { aside: { 'T-9': ['T-8'] } } })
    expect(stopped.resume!.cursor).toBeLessThan(3)
    expect(statusOf('T-2')).toBe('todo')
    sim.log.length = 0
    return id
  }
  /** What the Run setup tab finds wrong with the plan, which is what its Continue plan button waits on. */
  const tabProblems = () => {
    const { projects, tickets } = store()
    const p = projects[0]!
    const keyOf = new Map(tickets.map((t) => [t.id, t.key]))
    return setupProblems(p.runPlan!, planRunState(p.auto, p.runPlan!), tickets.map((t) => ({ key: t.key, status: t.status, blockedBy: t.blockedBy.map((b) => keyOf.get(b)!) })), holdTickets(p.mode, tickets, tickets, p.share ?? null))
  }

  it('stopped before the step its set-aside work blocks: Continue plan goes on, sets that step aside, and finishes it last (TICK-2143)', async () => {
    const id = await stoppedMidPlan()
    expect(tabProblems()).toEqual([])
    expect(await continuePlan(id)).toMatchObject({ enabled: true, aside: { 'T-9': ['T-8'] } })
    // As the run that was never stopped: C runs and merges, then it waits on H.
    expect(await walk(id)).toMatchObject({ enabled: true, cursor: 6, hitlWait: { tickets: ['T-8'] }, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } })
    expect(work().filter((l) => l !== 'merge T-1')).toEqual(['start T-3', 'merge T-3'])
    sim.log.length = 0
    await answerH(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('the same for a run turned off mid-step: turning it off records what waits for the operator (TICK-2143)', async () => {
    sim.sessions['T-1'] = (s) => {
      asks(s)
      engine.setAutoMode(s, s.projects[0]!, { enabled: false })
    }
    const id = seed(example(), abc)
    expect((await walk(id)).resume).toMatchObject({ cursor: 0, aside: { 'T-9': ['T-8'] } })
    expect(tabProblems()).toEqual([])
    sim.log.length = 0
    await continuePlan(id)
    expect(await walk(id)).toMatchObject({ enabled: true, cursor: 6, hitlWait: { tickets: ['T-8'] }, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } })
    expect(work()).toEqual(['merge T-1', 'start T-3', 'merge T-3'])
  })

  it('and with H answered after Continue plan, before the run\'s first tick: R is the run\'s already, so nothing stands still (TICK-2143)', async () => {
    sim.sessions['T-1'] = (s) => {
      asks(s)
      engine.setAutoMode(s, s.projects[0]!, { enabled: false })
    }
    const id = seed(example(), abc)
    await walk(id)
    sim.log.length = 0
    expect(await continuePlan(id)).toMatchObject({ aside: { 'T-9': ['T-8'] } })
    finish('T-8')
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    // B's step takes R in, now that it is free (TICK-2058): R lands, then B starts — before C's step.
    expect(work()).toEqual(['merge T-1', 'start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'start T-3', 'merge T-3', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('the same with H answered while the run was stopped (TICK-2143)', async () => {
    const id = await stoppedMidPlan()
    finish('T-8')
    expect(tabProblems()).toEqual([])
    await continuePlan(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work().filter((l) => l !== 'merge T-1')).toEqual(['start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'start T-3', 'merge T-3', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('still refuses Continue plan when a later step is blocked by open work nothing holds (TICK-2143)', async () => {
    const id = await stoppedMidPlan()
    edit((s) => {
      s.tickets.push(ticket('T-30'))
      s.tickets.find((t) => t.key === 'T-3')!.blockedBy.push('id-T-30')
    })
    expect(tabProblems().map((p) => p.message)).toEqual([expect.stringContaining('T-3 is blocked by T-30, which is open and not in the plan')])
    await expect(continuePlan(id)).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('T-3 is blocked by T-30') })
  })

  describe('the held blocker sits in a step still to come (TICK-2147)', () => {
    // A's session files H (T-8) and makes the planned C (T-4) wait on it, and the planned B (T-2) on C. The run stops before both.
    const files = (s: Store) => {
      s.tickets.push(hitl('T-8', { createdAt: DURING }))
      s.tickets.find((t) => t.key === 'T-4')!.blockedBy.push('id-T-8')
      s.tickets.find((t) => t.key === 'T-2')!.blockedBy.push('id-T-4')
    }
    const layouts: Array<{ layout: string; steps: () => PlanStep[]; refusal: string }> = [
      { layout: 'in a later step', steps: () => [implement('T-2'), merge(), implement('T-4'), merge()], refusal: 'runs later' },
      { layout: 'in the same step', steps: () => [implement('T-2', 'T-4'), merge()], refusal: 'runs in the same step' },
      { layout: 'in an earlier step with no merge between', steps: () => [implement('T-4'), implement('T-2'), merge()], refusal: 'put a merge step between them' },
    ]
    const stops = {
      'asked to stop': (s: Store) => void engine.setAutoMode(s, s.projects[0]!, { stopRequested: true }),
      'turned off mid-step': (s: Store) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }),
    }
    const tickets = () => [ticket('T-1'), ticket('T-2'), ticket('T-3'), ticket('T-4')]
    /** [A] merge [T-3] merge, then the layout — stopped while A's session works. */
    async function stopped(steps: PlanStep[], how: keyof typeof stops, atWork = files): Promise<string> {
      sim.sessions['T-1'] = (s) => {
        atWork(s)
        stops[how](s)
      }
      const id = seed({ steps: [implement('T-1'), merge(), implement('T-3'), merge(), ...steps] }, tickets)
      expect(await walk(id)).toMatchObject({ enabled: false })
      expect([statusOf('T-2'), statusOf('T-3'), statusOf('T-4')]).toEqual(['todo', 'todo', 'todo'])
      sim.log.length = 0
      return id
    }
    /** C ran once and its PR landed before B started, and the build shipped with nothing left over. */
    const inOrder = (id: string) => {
      expect(work().filter((l) => /T-[24]$/.test(l))).toEqual(['start T-4', 'merge T-4', 'start T-2', 'merge T-2'])
      expect(sim.log.at(-1)).toBe('ship')
      expect(auto(id)).toMatchObject({ enabled: false, resume: null, ended: { reason: 'complete', hitl: [] } })
    }
    const cases = layouts.flatMap((l) => (Object.keys(stops) as Array<keyof typeof stops>).map((how) => ({ ...l, how })))

    it.each(cases)('$layout, a run $how, H still open: Continue plan goes on, waits last, and then runs C before B', async ({ steps, how }) => {
      const id = await stopped(steps(), how)
      expect(tabProblems()).toEqual([])
      expect(await continuePlan(id)).toMatchObject({ enabled: true, aside: { 'T-4': ['T-8'] } })
      expect(await walk(id)).toMatchObject({ enabled: true, phase: 'idle', hitlWait: { tickets: ['T-8'] }, aside: { 'T-2': ['T-8'], 'T-4': ['T-8'] } })
      expect(work().filter((l) => l.startsWith('start'))).toEqual(['start T-3'])
      await answerH(id)
      await walk(id)
      inOrder(id)
    })

    it.each(cases)('$layout, a run $how, H answered after Continue plan and before B\'s step', async ({ steps, how }) => {
      const id = await stopped(steps(), how)
      await continuePlan(id)
      sim.sessions['T-3'] = (s) => void (s.tickets.find((t) => t.key === 'T-8')!.status = 'done')
      await walk(id)
      expect(sim.log.indexOf('start T-3')).toBeLessThan(sim.log.indexOf('start T-4'))
      inOrder(id)
    })

    it.each(cases)('$layout, a run $how, H answered while the run was stopped', async ({ steps, how }) => {
      const id = await stopped(steps(), how)
      finish('T-8')
      expect(tabProblems()).toEqual([])
      await continuePlan(id)
      await walk(id)
      inOrder(id)
    })

    it.each(layouts)('$layout, H and the blockers filed while the run was stopped, and H answered before the first tick', async ({ steps }) => {
      const id = await stopped(steps(), 'asked to stop', () => {})
      edit(files)
      expect(tabProblems()).toEqual([])
      expect(await continuePlan(id)).toMatchObject({ aside: { 'T-4': ['T-8'] } })
      finish('T-8')
      await walk(id)
      inOrder(id)
    })

    it.each(layouts)('$layout, H answered with code before B\'s step: its PR lands first, then C\'s, then B starts', async ({ steps }) => {
      const id = await stopped(steps(), 'asked to stop')
      await continuePlan(id)
      sim.sessions['T-3'] = (s) => {
        s.tickets.find((t) => t.key === 'T-8')!.status = 'done'
        s.prs.push({ id: 'pr-T-8', key: 'PR-90', ticketId: 'id-T-8', projectId, status: 'open' } as Store['prs'][number])
      }
      await walk(id)
      expect(sim.log.indexOf('merge T-8')).toBeGreaterThan(-1)
      expect(sim.log.indexOf('merge T-8')).toBeLessThan(sim.log.indexOf('start T-4'))
      inOrder(id)
    })

    it.each(layouts)('$layout, held by no HITL ticket: still refused', async ({ steps, refusal }) => {
      const id = await stopped(steps(), 'asked to stop', (s) => void s.tickets.find((t) => t.key === 'T-2')!.blockedBy.push('id-T-4'))
      expect(tabProblems().map((p) => p.message)).toEqual([expect.stringContaining(refusal)])
      await expect(continuePlan(id)).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining(refusal) })
    })

    it('the HITL ticket itself in a later step than the ticket it blocks, handed to agents after Continue plan', async () => {
      sim.sessions['T-1'] = (s) => stops['turned off mid-step'](s)
      const id = seed({ steps: [implement('T-1'), merge(), implement('T-3'), merge(), implement('T-2'), merge(), implement('T-4'), merge()] }, () => [ticket('T-1'), behind('T-2', 'T-4'), ticket('T-3'), hitl('T-4')])
      await walk(id)
      sim.log.length = 0
      expect(await continuePlan(id)).toMatchObject({ aside: { 'T-4': [] } })
      edit((s) => void (s.tickets.find((t) => t.key === 'T-4')!.labels = ['afk']))
      await walk(id)
      inOrder(id)
    })

    it('a run that was never stopped does not stand at B\'s step either, when H is answered before it', async () => {
      sim.sessions['T-1'] = files
      sim.sessions['T-3'] = (s) => void (s.tickets.find((t) => t.key === 'T-8')!.status = 'done')
      const id = seed({ steps: [implement('T-1'), merge(), implement('T-3'), merge(), ...layouts[0]!.steps()] }, tickets)
      await walk(id)
      inOrder(id)
    })
  })

  it('refuses Continue plan for a run stopped past its last step with nothing set aside', async () => {
    const plan: RunPlan = { steps: [implement('T-1'), merge()] }
    const id = seed(plan, () => [ticket('T-1')])
    const ended = await walk(id)
    expect(ended).toMatchObject({ enabled: false, resume: null })
    // A resume point past the last step that holds no set-aside work (one an older run left) continues nothing.
    const planLog = ended.history.find((r) => r.plan)!.plan!
    edit((s) => void (s.projects[0]!.auto!.resume = { plan, cursor: 2, planLog, checkpoints: {}, lastSliceDoc: '', ungated: [], aside: {}, stoppedAt: AT }))
    await expect(continuePlan(id)).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('already ran') })
  })

  it('turned off in the middle of a round over set-aside work: Continue plan waits for the session still out, lands its PR, and runs the rest', async () => {
    sim.sessions['T-1'] = asks
    // R's session is still working when the run is turned off; it finishes, with its PR open, only after Continue plan.
    sim.slow.add('T-9')
    const plan = example()
    const id = seed(plan, abc)
    await walk(id)
    await answerH(id)
    for (let n = 0; n < 3 && statusOf('T-9') !== 'in_progress'; n++) await engine.advanceAutoLoop(id)
    expect(statusOf('T-9')).toBe('in_progress')
    edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
    await engine.advanceAutoLoop(id)
    expect(auto(id)).toMatchObject({ enabled: false, resume: { cursor: 6, aside: { 'T-2': ['T-8'], 'T-9': ['T-8'] } } })
    sim.log.length = 0
    await continuePlan(id)
    // It waits for the session — no second one, and no end of the run.
    for (let n = 0; n < 4; n++) await engine.advanceAutoLoop(id)
    expect(auto(id)).toMatchObject({ enabled: true, cursor: 6, phase: 'idle' })
    expect(sim.log).toEqual([])
    sessionEnds('T-9')
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['merge T-9', 'start T-2', 'merge T-2', 'final review', 'final review', 'outcome report', 'ship'])
  })

  it('answered while the run was stopped: Continue plan takes the set-aside tickets up, though nothing holds them any more', async () => {
    sim.sessions['T-1'] = asks
    const plan = example()
    const id = seed(plan, abc)
    await walk(id)
    edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
    await engine.advanceAutoLoop(id)
    finish('T-8')
    sim.log.length = 0
    await continuePlan(id)
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-9', 'merge T-9', 'start T-2', 'merge T-2', 'final review', 'final review', 'outcome report', 'ship'])
  })
})

describe('a HITL ticket answered with code while the run works: its PR lands before the ticket it blocks starts (TICK-2141)', () => {
  // H is T-8, and T-2 is blocked by it. `answers` finishes H with its PR open.
  const answers = () => {
    sim.log.push('answer T-8')
    sessionEnds('T-8')
  }
  const once = (when: (job: string, run: AutoLoop) => boolean) => (job: string, run: AutoLoop) => {
    if (sim.log.includes('answer T-8') || !when(job, run)) return
    answers()
  }
  const passGate = () => edit((s) => void engine.setAutoMode(s, s.projects[0]!, { continueGate: true }))
  const tick = async (n: number) => {
    for (; n > 0; n--) {
      vi.setSystemTime(T0 + ++clock * 5_000)
      await engine.advanceAutoLoop(projectId)
    }
  }
  const landsFirst = (blocked: string) => {
    expect(sim.log).toContain('merge T-8')
    expect(sim.log).toContain(`start ${blocked}`)
    expect(sim.log.indexOf('answer T-8')).toBeLessThan(sim.log.indexOf('merge T-8'))
    expect(sim.log.indexOf('merge T-8')).toBeLessThan(sim.log.indexOf(`start ${blocked}`))
    expect(sim.log.filter((l) => l === `start ${blocked}`)).toHaveLength(1)
    expect(sim.log.at(-1)).toBe('ship')
    expect([statusOf('T-8'), statusOf(blocked)]).toEqual(['merged', 'merged'])
    expect(auto(projectId).ended!.hitl).toEqual([])
  }
  const tickets = (first: string) => () => [ticket(first), hitl('T-8'), behind('T-2', 'T-8')]

  it('answered at a gate between its step and the step it blocks', async () => {
    const id = seed({ steps: [implement('T-1'), merge(), implement('T-8'), merge(), step('gate'), implement('T-2'), merge()] }, tickets('T-1'))
    expect(await walk(id)).toMatchObject({ phase: 'gate', aside: { 'T-8': [] } })
    answers()
    passGate()
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-2')
    expect(auto(id).history.find((r) => r.plan)!.plan!.find((r) => r.aside?.includes('T-2'))).toMatchObject({ skipped: expect.stringContaining('T-2 waits for the pull request of T-8 to land') })
  })

  it('answered during a review', async () => {
    sim.meanwhile = once((job) => job === 'review')
    const id = seed({ steps: [implement('T-1'), merge(), implement('T-8'), merge(), step('review'), implement('T-2'), merge()] }, tickets('T-1'))
    expect(await walk(id)).toMatchObject({ enabled: false })
    expect(sim.log.indexOf('answer T-8')).toBeLessThan(sim.log.indexOf('final review'))
    landsFirst('T-2')
  })

  it('answered while a later step\'s merge sweep is out', async () => {
    sim.meanwhile = once((job) => job === 'merge sweep' && statusOf('T-3') === 'done')
    const id = seed({ steps: [implement('T-8'), merge(), implement('T-3'), merge(), implement('T-2'), merge()] }, tickets('T-3'))
    expect(await walk(id)).toMatchObject({ enabled: false })
    expect(sim.log.indexOf('answer T-8')).toBeLessThan(sim.log.indexOf('merge T-3'))
    landsFirst('T-2')
  })

  it('answered while another ticket of the blocked one\'s own step runs', async () => {
    sim.slow.add('T-3')
    const id = seed({ steps: [implement('T-8'), merge(), implement('T-3', 'T-2'), merge()] }, tickets('T-3'))
    for (let n = 0; n < 10 && statusOf('T-3') !== 'in_progress'; n++) await tick(1)
    expect(statusOf('T-3')).toBe('in_progress')
    answers()
    await tick(3)
    expect(sim.log).toEqual(['start T-3', 'answer T-8'])
    sessionEnds('T-3')
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-2')
  })

  it('held by no step of the plan, answered at a gate', async () => {
    const id = seed({ steps: [implement('T-1'), merge(), step('gate'), implement('T-2'), merge()] }, tickets('T-1'))
    expect(await walk(id)).toMatchObject({ phase: 'gate' })
    answers()
    passGate()
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-2')
  })

  /** T-1's session files H and R (T-9), what is left of its work, behind H. */
  const files = (s: Store) => void s.tickets.push(hitl('T-8', { createdAt: DURING }), { ...behind('T-9', 'T-8'), createdAt: DURING })

  it.each([
    { run: 'the jButton\'s loop, during its review', plan: null, by: 'T-1', during: 'review', reviews: [] },
    { run: 'the jButton\'s loop, during its final review', plan: null, by: 'T-20', during: 'merge sweep', reviews: [[], [], ['T-20']] },
    { run: 'a run plan, during its final review', plan: { steps: [implement('T-1'), merge()] }, by: 'T-20', during: 'merge sweep', reviews: [['T-20']] },
  ] as Array<{ run: string; plan: RunPlan | null; by: string; during: string; reviews: string[][] }>)('a stray behind it, in $run', async ({ plan, by, during, reviews }) => {
    sim.sessions[by] = files
    sim.reviews = reviews.map((r) => [...r])
    sim.meanwhile = once((job) => job === during && store().tickets.some((t) => t.key === 'T-8'))
    const id = seed(plan, () => [ticket('T-1')])
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-9')
  })

  it('a stray behind it, in a run plan, before the step that filed it is over', async () => {
    sim.sessions['T-1'] = files
    // The step's other session is still out when the answer comes: the run is never between steps with R held.
    sim.sessions['T-3'] = (s) => {
      sim.log.push('answer T-8')
      s.tickets.find((t) => t.key === 'T-8')!.status = 'done'
      s.prs.push({ id: 'pr-T-8', key: 'PR-90', ticketId: 'id-T-8', projectId, status: 'open' } as Store['prs'][number])
    }
    const id = seed({ steps: [implement('T-1', 'T-3'), merge()] }, () => [ticket('T-1'), ticket('T-3')])
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-9')
  })

  it('an orchestrator\'s queue reads the blocked ticket as held', () => {
    const own = ['T-2', 'T-4', 'T-5', 'T-6']
    const plan: RunPlan = { steps: [step('implement', { tickets: own, groups: [own] }), merge()] }
    const id = seed(plan, () => [hitl('T-8'), behind('T-2', 'T-8'), ...own.slice(1).map((k) => ticket(k))])
    edit((s) => void Object.assign(s.projects[0]!.auto!, { phase: 'implementing', tickets: own }))
    answers()
    const states = () => Object.fromEntries(engine.orchestratorQueue(store(), store().projects.find((p) => p.id === id)!).tickets.map((t) => [t.key, t.state]))
    expect(states()).toEqual({ 'T-2': 'held', 'T-4': 'waiting', 'T-5': 'waiting', 'T-6': 'waiting' })
    edit((s) => void (s.prs[0]!.status = 'merged'))
    expect(states()['T-2']).toBe('waiting')
  })

  it('a group that only waits gets its orchestrator once the answer frees it, not before', async () => {
    const one = ['T-2', 'T-4', 'T-5', 'T-6']
    const two = ['T-12', 'T-13', 'T-14', 'T-15']
    const plan: RunPlan = { steps: [step('implement', { tickets: [...one, ...two], groups: [one, two] }), merge()] }
    const id = seed(plan, () => [hitl('T-8'), ...one.map((k) => ticket(k)), ...two.map((k) => behind(k, 'T-8'))])
    edit((s) => void Object.assign(s.projects[0]!.auto!, { phase: 'implementing', tickets: [...one, ...two] }))
    const ticks = async (n: number) => {
      while (n--) {
        vi.setSystemTime(T0 + ++clock * 5_000)
        await engine.advanceAutoLoop(id)
      }
      return auto(id).orchestrators.map((o) => ({ tickets: o.tickets, runs: o.runs }))
    }
    expect(await ticks(4)).toEqual([{ tickets: one, runs: 1 }, { tickets: two, runs: 0 }])
    finish('T-8')
    expect(await ticks(2)).toEqual([{ tickets: one, runs: 1 }, { tickets: two, runs: 1 }])
  })

  it('a stray behind it, filed while the outcome report is written', async () => {
    sim.meanwhile = once((job) => {
      if (job !== 'outcome report') return false
      edit(files)
      return true
    })
    const id = seed(null, () => [ticket('T-1')])
    expect(await walk(id)).toMatchObject({ enabled: false })
    landsFirst('T-9')
  })
})

describe('a step takes in the ticket that blocks it, or the run pauses and names it (TICK-2058)', () => {
  // The run that stood for 3.8 hours (DOC-393): TICK-1084 (T-84) is in the plan; TICK-1097 (T-97) blocks it and is in no step.
  const plan = (): RunPlan => ({ steps: [implement('T-84'), merge()] })
  const work = () => sim.log.filter((l) => l !== 'review')
  const events = (id: string, kind: string) => journal.readJournal().filter((l) => l.projectId === id && l.kind === kind)
  /** Every merge sweep the run sends: its level, its PRs' tickets, and the PRs it names as not yet through the full gate. */
  const sweeps = () => {
    const out: Array<{ level: string; landing: boolean; tickets: string[]; ungated: number }> = []
    sim.meanwhile = (job, run) => {
      if (job !== 'merge sweep') return
      const s = store()
      const keys = run.prs.map((k) => s.tickets.find((t) => t.id === s.prs.find((p) => p.key === k)!.ticketId)!.key)
      out.push({ level: run.mergeVerify, landing: run.landing, tickets: keys, ungated: run.ungated.length })
    }
    return out
  }
  /** One tick at a time, for a run `walk` would refuse to go past: a pause. */
  const ticks = async (id: string, until: (a: AutoLoop) => boolean) => {
    for (let n = 0; n < 12; n++) {
      vi.setSystemTime(T0 + ++clock * 5_000)
      await engine.advanceAutoLoop(id)
      if (until(auto(id))) break
    }
    return auto(id)
  }
  const retry = () => edit((s) => void engine.setAutoMode(s, s.projects[0]!, { retry: true }))

  it('the case of TICK-1097 and TICK-1084: the run starts the outside ticket, merges its pull request, then starts the blocked ticket', async () => {
    const sent = sweeps()
    let tipAtStart = -1
    sim.sessions['T-84'] = () => void (tipAtStart = sim.tip)
    const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97')])
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-97', 'merge T-97', 'start T-84', 'merge T-84', 'final review', 'final review', 'outcome report', 'ship'])
    // The blocked ticket's branch is cut from a tip that holds the merged code.
    expect(tipAtStart).toBe(1)
    // That merge ran inside the step, at the light level; the next sweeps are told its pull request until a full one has run.
    expect(sent[0]).toEqual({ level: 'light', landing: true, tickets: ['T-97'], ungated: 0 })
    expect(sent[1]).toMatchObject({ landing: false, tickets: ['T-84'], ungated: 1 })
    expect(sent.at(-1)).toMatchObject({ level: 'full', ungated: 2 })
    expect(auto(id).ungated).toEqual([])
    // The journal names the ticket taken in, with what it blocks, in its step; the run's record keeps it.
    expect(events(id, 'tickets-taken-in')).toMatchObject([{ detail: 'T-97', data: { tickets: ['T-97'], blocks: { 'T-97': ['T-84'] } } }])
    const record = auto(id).history.find((r) => r.plan)!
    expect(record).toMatchObject({ takenIn: ['T-97'] })
    expect(record.plan![0]).toMatchObject({ tickets: ['T-84', 'T-97'], takenIn: ['T-97'], skipped: '' })
    // Nothing was set aside, and nobody was waited on.
    expect(record.plan!.some((r) => r.aside?.length)).toBe(false)
    expect(events(id, 'paused')).toEqual([])
  })

  it('the same for a chain of two: each pull request lands before the next ticket of the chain starts', async () => {
    const sent = sweeps()
    const id = seed(plan(), () => [behind('T-84', 'T-97'), behind('T-97', 'T-96'), ticket('T-96')])
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-96', 'merge T-96', 'start T-97', 'merge T-97', 'start T-84', 'merge T-84', 'final review', 'final review', 'outcome report', 'ship'])
    expect(sent.slice(0, 2)).toEqual([
      { level: 'light', landing: true, tickets: ['T-96'], ungated: 0 },
      { level: 'light', landing: true, tickets: ['T-97'], ungated: 1 },
    ])
    expect(events(id, 'tickets-taken-in')).toMatchObject([{ data: { tickets: ['T-96', 'T-97'], blocks: { 'T-96': ['T-84'], 'T-97': ['T-84'] } } }])
  })

  it('a red tip after that merge is fixed on the path every sweep has, and the step goes on from the fixed tip', async () => {
    const sent = sweeps()
    sim.red = ['T-99']
    const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97')])
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work().slice(0, 6)).toEqual(['start T-97', 'merge T-97', 'start T-99', 'merge T-99', 'start T-84', 'merge T-84'])
    expect(sent.slice(0, 3).map((s) => s.tickets)).toEqual([['T-97'], ['T-99'], ['T-84']])
    expect(sim.log.at(-1)).toBe('ship')
    // The step's record keeps the fix beside the ticket taken in.
    expect(auto(id).history.find((r) => r.plan)!.plan![0]).toMatchObject({ tickets: ['T-84', 'T-97'], takenIn: ['T-97'], fixTickets: ['T-99'] })
  })

  it('a ticket taken in that finishes with no pull request frees the blocked ticket at once', async () => {
    sim.slow.add('T-97')
    const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97')])
    await ticks(id, () => statusOf('T-97') === 'in_progress')
    expect(auto(id)).toMatchObject({ phase: 'implementing', tickets: ['T-84', 'T-97'], takenIn: { 'T-97': ['T-84'] } })
    // The step waits for it: the blocked ticket is not started beside it.
    await ticks(id, () => false)
    expect(sim.log).toEqual(['start T-97'])
    finish('T-97')
    expect(await walk(id)).toMatchObject({ enabled: false })
    expect(work().slice(0, 3)).toEqual(['start T-97', 'start T-84', 'merge T-84'])
  })

  it('a chain that ends in a HITL ticket of the project: nothing is taken in, the tickets are set aside, and the plan goes on', async () => {
    const steps = [implement('T-84'), merge(), implement('T-3'), merge()]
    const id = seed({ steps }, () => [behind('T-84', 'T-97'), behind('T-97', 'T-8'), hitl('T-8'), ticket('T-3')])
    expect(await walk(id)).toMatchObject({ enabled: true, hitlWait: { tickets: ['T-8'] }, aside: { 'T-84': ['T-8'], 'T-97': ['T-8'] }, takenIn: {} })
    // The step did not pause the run: the rest of the plan ran, and the run waits last.
    expect(work()).toEqual(['start T-3', 'merge T-3'])
    expect(events(id, 'tickets-taken-in')).toEqual([])
    expect(events(id, 'paused').map((e) => e.data?.reason)).toEqual(['waiting-human'])
  })

  it.each([
    { name: 'paused by hand', blocker: () => ticket('T-97', { labels: ['afk', 'paused'] }), key: 'T-97', why: 'which is paused by hand', way: 'unpaused or finished' },
    { name: 'in another project', blocker: () => ({ ...ticket('X-5'), projectId: 'other' }), key: 'X-5', why: "which this run can't start (another project's ticket, or not this side's)", way: 'finished' },
  ])('a blocker $name: the run pauses with a reason of its own that names both tickets, and Retry step goes on once the blocker is finished', async ({ blocker, key, why, way }) => {
    const id = seed(plan(), () => [behind('T-84', key), blocker()])
    const paused = await ticks(id, (a) => !!a.paused)
    expect(paused).toMatchObject({ enabled: true, phase: 'implementing', paused: { reason: 'blocked-outside', detail: `the step can start nothing: T-84 waits behind ${key}, ${why} — Retry step goes on once ${key} is ${way}` }, hitlWait: null, takenIn: {} })
    expect(sim.log).toEqual([])
    // The journal has the pause, with its reason.
    expect(events(id, 'paused')).toMatchObject([{ detail: paused.paused!.detail, data: { reason: 'blocked-outside' } }])
    // Retry step with the blocker still open: the same pause again.
    retry()
    expect(auto(id).paused).toBeNull()
    expect(await ticks(id, (a) => !!a.paused)).toMatchObject({ paused: { reason: 'blocked-outside' } })
    // …and with it finished, the run goes on to its end.
    finish(key)
    retry()
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work().slice(0, 2)).toEqual(['start T-84', 'merge T-84'])
  })

  it('a blocker paused by hand, then unpaused: Retry step takes it in', async () => {
    const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97', { labels: ['afk', 'paused'] })])
    expect(await ticks(id, (a) => !!a.paused)).toMatchObject({ paused: { reason: 'blocked-outside' } })
    edit((s) => void (s.tickets.find((t) => t.key === 'T-97')!.labels = ['afk']))
    retry()
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work().slice(0, 4)).toEqual(['start T-97', 'merge T-97', 'start T-84', 'merge T-84'])
  })

  it('a stop asked while the taken-in ticket works: its merge is still light, the step finishes, and the run ends on the full gate', async () => {
    const sent = sweeps()
    sim.sessions['T-97'] = (s) => void engine.setAutoMode(s, s.projects[0]!, { stopRequested: true })
    const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97')])
    const end = await walk(id)
    expect(end).toMatchObject({ enabled: false })
    expect(work().slice(0, 3)).toEqual(['start T-97', 'merge T-97', 'start T-84'])
    expect(sent[0]).toEqual({ level: 'light', landing: true, tickets: ['T-97'], ungated: 0 })
    // Whatever the run still sweeps before it ends is the full gate, and it ships only on that.
    expect(sent.slice(1).map((s) => s.level)).toEqual(sent.slice(1).map(() => 'full'))
    expect(sent.length).toBeGreaterThan(1)
    expect(sim.log.at(-1)).toBe('ship')
  })

  it('a HITL ticket answered while the step works: the AFK ticket it freed is taken in, not left for the end of the plan', async () => {
    // T-84 waits for T-97, which waits for H (T-8). T-1 is in the step too, and H is answered — in words — while it works.
    sim.sessions['T-1'] = (s) => void (s.tickets.find((t) => t.key === 'T-8')!.status = 'done')
    const id = seed({ steps: [implement('T-1', 'T-84'), merge()] }, () => [ticket('T-1'), behind('T-84', 'T-97'), behind('T-97', 'T-8'), hitl('T-8')])
    expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
    expect(work()).toEqual(['start T-1', 'start T-97', 'merge T-97', 'start T-84', 'merge T-1', 'merge T-84', 'final review', 'final review', 'outcome report', 'ship'])
    expect(auto(id).history.find((r) => r.plan)).toMatchObject({ takenIn: ['T-97'] })
  })

  describe('a HITL ticket of the step behind an AFK ticket outside it (TICK-2150)', () => {
    const waiting = (key: string, ...blockers: string[]) => hitl(key, { blockedBy: blockers.map((b) => `id-${b}`) })

    it('the run starts the outside ticket, merges its pull request inside the step, and goes past the HITL ticket', async () => {
      const sent = sweeps()
      const id = seed({ steps: [implement('T-8'), implement('T-3'), merge()] }, () => [waiting('T-8', 'T-97'), ticket('T-97'), ticket('T-3')])
      expect(await walk(id)).toMatchObject({ enabled: false })
      expect(work()).toEqual(['start T-97', 'merge T-97', 'start T-3', 'merge T-3', 'final review', 'final review', 'ship'])
      expect(sent[0]).toEqual({ level: 'light', landing: true, tickets: ['T-97'], ungated: 0 })
      expect(statusOf('T-8')).toBe('todo')
      expect(events(id, 'tickets-taken-in')).toMatchObject([{ data: { tickets: ['T-97'], blocks: { 'T-97': ['T-8'] } } }])
      expect(events(id, 'paused')).toEqual([])
      expect(events(id, 'hitl-waiting')).toEqual([])
    })

    it('with AFK work behind the HITL ticket, the run waits for it after its last step, once the outside ticket has landed', async () => {
      const id = seed({ steps: [implement('T-8', 'T-9'), merge(), implement('T-3'), merge()] }, () => [waiting('T-8', 'T-97'), behind('T-9', 'T-8'), ticket('T-97'), ticket('T-3')])
      expect(await walk(id)).toMatchObject({ enabled: true, hitlWait: { tickets: ['T-8'] } })
      // Told once, at the end: not as the step that took the ticket in is left.
      expect(work()).toEqual(['start T-97', 'merge T-97', 'start T-3', 'merge T-3'])
      expect(events(id, 'hitl-waiting')).toHaveLength(1)
      expect(events(id, 'hitl-answered')).toEqual([])
      finish('T-8')
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
      expect(work().slice(4, 6)).toEqual(['start T-9', 'merge T-9'])
    })

    it('Continue plan lands the pull request also when the operator finished the HITL ticket while the run was off', async () => {
      sim.slow.add('T-97')
      const id = seed({ steps: [implement('T-8'), merge(), implement('T-3'), merge()] }, () => [waiting('T-8', 'T-97'), ticket('T-97'), ticket('T-3')])
      await ticks(id, () => statusOf('T-97') === 'in_progress')
      edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
      sessionEnds('T-97')
      finish('T-8')
      await continuePlan(id)
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
      expect(work().slice(0, 4)).toEqual(['start T-97', 'merge T-97', 'start T-3', 'merge T-3'])
      expect(store().prs.filter((p) => p.status !== 'merged')).toEqual([])
    })

    it('a taken-in ticket that gains another project\'s blocker does not pause the run: the step lets it go', async () => {
      // T-8 waits for T-97, which waits for T-96: both are taken in. X-5 is put in front of T-97 while T-96 works.
      sim.sessions['T-96'] = (s) => {
        s.tickets.push({ ...ticket('X-5'), projectId: 'other' })
        s.tickets.find((t) => t.key === 'T-97')!.blockedBy.push('id-X-5')
      }
      const id = seed({ steps: [implement('T-8'), implement('T-3'), merge()] }, () => [waiting('T-8', 'T-97'), behind('T-97', 'T-96'), ticket('T-96'), ticket('T-3')])
      await walk(id)
      expect(work().slice(0, 4)).toEqual(['start T-96', 'merge T-96', 'start T-3', 'merge T-3'])
      expect(events(id, 'paused')).toEqual([])
    })

    it.each([
      { name: 'paused by hand', blocker: () => ticket('T-97', { labels: ['afk', 'paused'] }), key: 'T-97' },
      { name: 'in another project', blocker: () => ({ ...ticket('X-5'), projectId: 'other' }), key: 'X-5' },
    ])('a blocker $name does not pause the run: it goes past the HITL ticket', async ({ blocker, key }) => {
      const id = seed({ steps: [implement('T-8', 'T-3'), merge()] }, () => [waiting('T-8', key), blocker(), ticket('T-3')])
      // `walk` throws on a pause that is not the wait for the operator.
      await walk(id)
      expect(work().slice(0, 2)).toEqual(['start T-3', 'merge T-3'])
      expect(auto(id).takenIn).toEqual({})
      expect(events(id, 'paused')).toEqual([])
    })
  })

  describe('stopped after the step took a ticket in', () => {
    const tabProblems = () => {
      const { projects, tickets } = store()
      const p = projects[0]!
      const keyOf = new Map(tickets.map((t) => [t.id, t.key]))
      return setupProblems(p.runPlan!, planRunState(p.auto, p.runPlan!), tickets.map((t) => ({ key: t.key, status: t.status, blockedBy: t.blockedBy.map((b) => keyOf.get(b)!) })), holdTickets(p.mode, tickets, tickets, p.share ?? null))
    }
    const stopped = async () => {
      sim.slow.add('T-97')
      const id = seed(plan(), () => [behind('T-84', 'T-97'), ticket('T-97')])
      await ticks(id, () => statusOf('T-97') === 'in_progress')
      edit((s) => void engine.setAutoMode(s, s.projects[0]!, { enabled: false }))
      await engine.advanceAutoLoop(id)
      return id
    }

    it('Continue plan goes on: the check does not refuse the step for the blocker the engine took in', async () => {
      const id = await stopped()
      expect(auto(id)).toMatchObject({ enabled: false, resume: { cursor: 0, takenIn: { 'T-97': ['T-84'] } } })
      expect(tabProblems()).toEqual([])
      sim.log.length = 0
      expect(await continuePlan(id)).toMatchObject({ enabled: true, cursor: 0, takenIn: { 'T-97': ['T-84'] } })
      // Its session is still out: the run waits for it, starts no second one, and does not start the blocked ticket.
      await ticks(id, () => false)
      expect(sim.log).toEqual([])
      expect(auto(id)).toMatchObject({ phase: 'implementing', tickets: ['T-84', 'T-97'] })
      sessionEnds('T-97')
      expect(await walk(id)).toMatchObject({ enabled: false, ended: { reason: 'complete' } })
      expect(work().slice(0, 3)).toEqual(['merge T-97', 'start T-84', 'merge T-84'])
      // Each run's journal names it: the continued run says it again for what it carries over, as it does for set-aside work.
      expect(events(id, 'tickets-taken-in').map((e) => e.data?.tickets)).toEqual([['T-97'], ['T-97']])
      expect(new Set(events(id, 'tickets-taken-in').map((e) => e.runId)).size).toBe(2)
    })

    it('the same shape in a plan that a person or a planner saves is still refused', async () => {
      const id = await stopped()
      const s = store()
      const p = s.projects[0]!
      const refusal = [expect.objectContaining({ message: expect.stringContaining('T-84 is blocked by T-97, which is open and not in the plan') })]
      // The check a save and Start plan run: no run holds the blocker.
      expect(engine.runPlanProblems(s, p, p.runPlan!)).toEqual(refusal)
      // …and Continue plan from a stop that took nothing in.
      expect(engine.runPlanProblems(s, p, p.runPlan!, 0, {})).toEqual(refusal)
      expect(engine.runPlanProblems(s, p, p.runPlan!, 0, {}, auto(id).resume!.takenIn)).toEqual([])
      // Start from the top is the saved plan's own check too.
      const handler = (await import('../server/api/projects/[id]/auto.post')).default as unknown as (event: unknown) => Promise<AutoLoop>
      await expect(handler({ id, body: { enabled: true, plan: true } })).rejects.toMatchObject({ statusCode: 409, statusMessage: expect.stringContaining('T-84 is blocked by T-97') })
    })
  })
})
