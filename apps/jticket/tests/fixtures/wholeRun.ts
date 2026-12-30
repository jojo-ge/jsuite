// Whole runs, for the specs that walk one (hitlHoldRun, oneFullSweepRun): the
// real tick (advanceAutoLoop) over the real store, from the first dispatch to
// the push, with the sessions played by `answer` — a ticket's session finishes
// it with a PR, a sweep merges what it was handed, a review files what the case
// scripted. Importing this file sets the mocks, the globals and the clock up
// for the spec; what the engine reads next is stubbed here, once.
import { beforeAll, beforeEach, vi } from 'vitest'
import { awaitedJob, newAutoLoop, shipBlocker, type AutoLoop } from '../../app/utils/autoLoop'
import { newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../../app/utils/runPlan'
import type { Project, Store, Ticket } from '../../server/utils/store'

export const AT = '2026-12-30T10:00:00.000Z'
export const T0 = Date.parse(AT)
/** Filed while the run is on. */
export const DURING = '2026-12-30T10:00:01.000Z'

export interface Sweep {
  level: string
  phase: string
  gate: boolean
  prs: string[]
  /** The integration tip its report was made on. */
  tip: string
}
/** A review's finding: its ticket, and the file it names when the case needs one. */
type Finding = string | { key: string; file?: string }
const findingKey = (f: Finding) => (typeof f === 'string' ? f : f.key)

/** What the case scripts, and what the run did, in order. */
export const sim = {
  tip: 0,
  /** Where the branch's own work starts. */
  base: 'sha-base' as string | null,
  /** What a ticket's session does beside its own work, by ticket. */
  sessions: {} as Record<string, (store: Store) => void>,
  /** Tickets whose session is still working when dispatch returns: in progress, no PR yet, until `sessionEnds`. */
  slow: new Set<string>(),
  /** The findings each review files, in the order the reviews are asked for — none left = it files nothing. */
  reviews: [] as Finding[][],
  /** Sweeps (by number, from 1) that report red, with the fix ticket they file. */
  red: {} as Record<number, string>,
  /** Full sweeps report `skipped`: the codebase's gate can't run here. */
  noGate: false,
  asked: new Map<string, Finding[]>(),
  /** Called before each tick. */
  before: null as null | ((id: string) => void),
  /** What happens while the run waits on a job (awaitedJob), before that job answers. */
  meanwhile: null as null | ((job: string, run: AutoLoop) => void),
  /** `start T-1`, `merge T-1`, `review`, `final review`, `outcome report`, `ship`. */
  log: [] as string[],
  /** The hand-off each ticket's session was sent. */
  prompts: {} as Record<string, string>,
  sweeps: [] as Sweep[],
  shipped: [] as Array<{ tip: string; blocker: string | null }>,
}
export const tipSha = () => `sha-${sim.tip}`

vi.mock('../../server/utils/reviewActions', () => ({
  createReview: vi.fn(async () => {
    const key = `r-${sim.asked.size + 1}`
    sim.asked.set(key, sim.reviews.shift() ?? [])
    sim.log.push(auto(projectId).final ? 'final review' : 'review')
    return { key }
  }),
  retryReviewer: vi.fn(),
  retryTriage: vi.fn(),
}))
vi.mock('../../server/utils/reviewStore', async (actual) => ({
  ...(await actual<object>()),
  readReview: async (key: string) => ({ key, status: 'ticketed', reviewers: [], triage: {}, tickets: { ticketKeys: (sim.asked.get(key) ?? []).map(findingKey) } }),
  reviewHead: async () => '',
}))
vi.mock('../../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), integrationDiffBase: async () => ({ ref: 'base' }) }))
vi.mock('../../server/utils/integrationSync', async (actual) => ({ ...(await actual<object>()), commitOid: async () => sim.base }))
vi.mock('../../server/utils/herdr', () => ({ herdrJson: async () => ({ result: { panes: [], tabs: [] } }), invalidateHerdrState: () => {} }))

export let storeMod: typeof import('../../server/utils/store')
export let engine: typeof import('../../server/utils/autoLoop')
export let journal: typeof import('../../server/utils/runJournal')
const session = async () => ({ agent: 'a-1', paneId: 'p-1' })

beforeAll(async () => {
  storeMod = await import('../../server/utils/store')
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
    const blocker = shipBlocker(auto(id).tipGate, tipSha())
    sim.shipped.push({ tip: tipSha(), blocker })
    sim.log.push(blocker ?? 'ship')
    return null
  })
  for (const [k, v] of Object.entries(await import('../../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../../server/utils/autoLoop')
  // The jButton's route (auto.post.ts), for Continue plan: the ticks are the test's own.
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getRouterParam', (event: { id: string }) => event.id)
  vi.stubGlobal('readBody', async (event: { body: unknown }) => event.body)
  vi.stubGlobal('findByRef', (await import('../../server/utils/ids')).findByRef)
  for (const k of ['autoModeBlocker', 'runPlanProblems', 'releaseReviewFindings', 'reviewInFor', 'setAutoMode'] as const) vi.stubGlobal(k, engine[k])
  vi.stubGlobal('advanceAutoLoop', async () => {})
  journal = await import('../../server/utils/runJournal')
  return () => vi.useRealTimers()
})

beforeEach(() => {
  Object.assign(sim, { tip: 0, base: 'sha-base', sessions: {}, slow: new Set(), reviews: [], red: {}, noGate: false, asked: new Map(), before: null, meanwhile: null, log: [], prompts: {}, sweeps: [], shipped: [] })
  vi.setSystemTime(T0)
})

/** A ticket's session ends: the work done, its PR open. */
export function sessionEnds(key: string) {
  edit((store) => {
    const t = store.tickets.find((x) => x.key === key)!
    t.status = 'done'
    sim.sessions[key]?.(store)
    store.prs.push({ id: `pr-${key}`, key: `PR-${store.prs.length + 1}`, ticketId: t.id, projectId: t.projectId, status: 'open' } as Store['prs'][number])
  })
}

/** **Continue plan**, as the Run setup tab presses it: the route's own checks, then the run picked up where it stopped. */
export async function continuePlan(id: string): Promise<AutoLoop> {
  const handler = (await import('../../server/api/projects/[id]/auto.post')).default as unknown as (event: unknown) => Promise<AutoLoop>
  const auto = await handler({ id, body: { enabled: true, plan: true, resume: true } })
  // No fleet here: the run does not wait for a slot.
  edit((s) => void (s.projects[0]!.auto!.slotGate = null))
  return auto
}

export function edit(fn: (store: Store) => void) {
  const store = storeMod.loadStore() as Store
  fn(store)
  storeMod.saveStore(store)
}
export const auto = (id: string) => (storeMod.loadStore() as Store).projects.find((p) => p.id === id)!.auto!

export let projectId = ''
export function ticket(key: string, patch: Partial<Ticket> = {}): Ticket {
  return {
    id: `id-${key}`, key, title: key, description: '', acceptanceCriteria: [], type: 'task', status: 'todo', projectId, assignee: '', labels: ['afk'],
    resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null, origin: '', owner: '',
    transfer: '', transferAt: '', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: AT, ...patch,
  } as Ticket
}

/** A run about to start: a plan (or null: the plain loop) over `tickets`. */
export function seed(plan: RunPlan | null, tickets: () => Ticket[], patch: Partial<AutoLoop> = {}): string {
  projectId = storeMod.newId('proj')
  edit((store) => {
    store.tickets = tickets()
    store.prs = []
    store.docs = []
    store.projects = [{ id: projectId, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, runPlan: plan, auto: { ...newAutoLoop(AT), enabled: true, plan, ...patch } } as unknown as Project]
  })
  return projectId
}

export const step = (kind: PlanStepKind, patch: Partial<PlanStep> = {}): PlanStep => newPlanStep({ steps: [] }, kind, { id: `s-${Math.random().toString(36).slice(2)}`, ...patch })
export const implement = (...tickets: string[]) => step('implement', { tickets })
export const merge = (verify?: 'light' | 'full') => step('merge', verify ? { verify } : {})

/** Whatever the run waits on answers: a sweep merges and reports, a report session reports, a review's tickets are filed. */
export async function answer(id: string) {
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
    const red = sim.red[sim.sweeps.length + 1]
    sim.sweeps.push({ level: a.mergeVerify, phase: a.phase, gate: a.gateSweep, prs, tip: tipSha() })
    if (red) edit((store) => void store.tickets.push(ticket(red, { labels: ['afk', 'auto-loop:tip-red'], createdAt: DURING })))
    const ran = red ? { status: 'red', summary: 'be: 1 failed', tickets: [red], failed: ['be'] } : { status: 'green', summary: 'ok' }
    const verify = sim.noGate && a.mergeVerify === 'full' ? { status: 'skipped', summary: 'docker down' } : ran
    edit((store) => void engine.recordMergeReport(store.projects[0]!, { unmerged: [], verify }, tipSha()))
  } else if (job === 'slice report') {
    edit((store) => void Object.assign(store.projects[0]!.auto!, { slicedAt: AT, sliceDoc: 'DOC-1' }))
  } else if (job === 'outcome report') {
    sim.log.push('outcome report')
    edit((store) => void Object.assign(store.projects[0]!.auto!, { reportedAt: AT, reportDoc: 'DOC-2' }))
  } else if (job === 'review') {
    edit((store) => {
      for (const f of sim.asked.get(a.reviewKey!) ?? []) {
        const key = findingKey(f)
        if (store.tickets.some((t) => t.key === key)) continue
        store.tickets.push(ticket(key, { labels: ['afk', 'review:finding'], ...(typeof f === 'object' && f.file ? { finding: { file: f.file } as Ticket['finding'] } : {}) }))
      }
    })
  }
}

let clock = 0
/** The clock moves on by one tick. */
export function passTime() {
  vi.setSystemTime(T0 + ++clock * 5_000)
}

/** The run, tick by tick, until it turns itself off — or is where `until` says, by default standing on the human. */
export async function walk(id: string, until: (a: AutoLoop) => boolean = (a) => !!a.hitlWait || (a.phase === 'gate' && !a.gatePassed)): Promise<AutoLoop> {
  for (let n = 1; n < 300; n++) {
    passTime()
    sim.before?.(id)
    await engine.advanceAutoLoop(id)
    const a = auto(id)
    if (!a.enabled || until(a)) return a
    if (a.paused && a.paused.reason !== 'waiting-human') throw new Error(`paused: ${a.paused.reason} — ${a.paused.detail}`)
    await answer(id)
  }
  throw new Error(`the run never ended (phase ${auto(id).phase}): ${sim.log.join(', ')}; sweeps ${sim.sweeps.map((s) => s.level).join(', ')}`)
}
