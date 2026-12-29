// Whole runs, counted by their merge sweeps (TICK-1846): a run pays for the
// codebase's full gate once per tip it ships, not at every merge a later full
// sweep covers again. Each case drives the real tick (advanceAutoLoop) over the
// real store, from the first dispatch to the push. The sessions are played by
// `answer` below: a ticket's session finishes it with a PR, a sweep merges what
// it was handed, a review files what the case scripted.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { awaitedJob, newAutoLoop, shipBlocker, type AutoLoop } from '../app/utils/autoLoop'
import { newPlanStep, type PlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import type { Project, Store, Ticket } from '../server/utils/store'

const AT = '2026-12-30T10:00:00.000Z'
const T0 = Date.parse(AT)

interface Sweep {
  level: string
  phase: string
  gate: boolean
  prs: string[]
  /** The integration tip its report was made on. */
  tip: string
}
/** What the case scripts, and what the run did. */
const sim = {
  tip: 0,
  base: 'sha-base' as string | null,
  /** The findings each review files, in the order the reviews are asked for — none left = it files nothing. */
  reviews: [] as Array<Array<{ key: string; file?: string }>>,
  asked: new Map<string, Array<{ key: string; file?: string }>>(),
  /** Sweeps (by number, from 1) that report red, with the fix ticket they file. */
  red: {} as Record<number, string>,
  /** Full sweeps report `skipped`: the codebase's gate can't run here. */
  noGate: false,
  /** Called before each tick. */
  before: null as null | ((id: string) => void),
  sweeps: [] as Sweep[],
  shipped: [] as Array<{ tip: string; blocker: string | null }>,
}
const tipSha = () => `sha-${sim.tip}`

vi.mock('../server/utils/reviewActions', () => ({
  createReview: vi.fn(async () => {
    const key = `r-${sim.asked.size + 1}`
    sim.asked.set(key, sim.reviews.shift() ?? [])
    return { key }
  }),
  retryReviewer: vi.fn(),
  retryTriage: vi.fn(),
}))
vi.mock('../server/utils/reviewStore', async (actual) => ({
  ...(await actual<object>()),
  readReview: async (key: string) => ({ key, status: 'ticketed', reviewers: [], triage: {}, tickets: { ticketKeys: (sim.asked.get(key) ?? []).map((f) => f.key) } }),
  reviewHead: async () => '',
}))
vi.mock('../server/utils/integrationBase', async (actual) => ({ ...(await actual<object>()), integrationDiffBase: async () => ({ ref: 'base' }) }))
vi.mock('../server/utils/integrationSync', async (actual) => ({ ...(await actual<object>()), commitOid: async () => sim.base }))
vi.mock('../server/utils/herdr', () => ({ herdrJson: async () => ({ result: { panes: [], tabs: [] } }), invalidateHerdrState: () => {} }))

let storeMod: typeof import('../server/utils/store')
let engine: typeof import('../server/utils/autoLoop')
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
  // A ticket's session: the work done, its PR open.
  vi.stubGlobal('dispatchTicketSession', async (_store: Store, { key }: Ticket) => {
    edit((store) => {
      const t = store.tickets.find((x) => x.key === key)!
      t.status = 'done'
      store.prs.push({ id: `pr-${key}`, key: `PR-${store.prs.length + 1}`, ticketId: t.id, projectId: t.projectId, status: 'open' } as Store['prs'][number])
    })
    return { agent: 'a-1' }
  })
  // The run's end: what it would push, and whether the tip's gate lets it.
  vi.stubGlobal('shipRun', async (id: string) => {
    sim.shipped.push({ tip: tipSha(), blocker: shipBlocker(auto(id).tipGate, tipSha()) })
    return null
  })
  for (const [k, v] of Object.entries(await import('../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../server/utils/autoLoop')
  return () => vi.useRealTimers()
})

beforeEach(() => {
  Object.assign(sim, { tip: 0, base: 'sha-base', reviews: [], asked: new Map(), red: {}, noGate: false, before: null, sweeps: [], shipped: [] })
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
function seed(plan: RunPlan | null, tickets: string[], patch: Partial<AutoLoop> = {}): string {
  projectId = storeMod.newId('proj')
  edit((store) => {
    store.tickets = tickets.map((k) => ticket(k))
    store.prs = []
    store.docs = []
    store.projects = [{ id: projectId, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, auto: { ...newAutoLoop(AT), enabled: true, plan, ...patch } } as unknown as Project]
  })
  return projectId
}

const step = (kind: PlanStepKind, patch: Partial<PlanStep> = {}): PlanStep => newPlanStep({ steps: [] }, kind, { id: `s-${Math.random().toString(36).slice(2)}`, ...patch })
const implement = (...tickets: string[]) => step('implement', { tickets })
const merge = (verify: 'light' | 'full' = 'light') => step('merge', { verify })
function review(): PlanStep {
  const s = step('review')
  return { ...s, review: { ...s.review, arch: { model: 'opus', effort: 'high' } } }
}

/** Whatever the run waits on answers: a sweep merges and reports, a report session reports, a review's tickets are filed. */
async function answer(id: string) {
  const a = auto(id)
  const job = awaitedJob(a)
  if (job === 'merge sweep') {
    const prs = [...a.prs]
    const red = sim.red[sim.sweeps.length + 1]
    edit((store) => {
      for (const p of store.prs) {
        if (!prs.includes(p.key)) continue
        p.status = 'merged'
        store.tickets.find((t) => t.id === p.ticketId)!.status = 'merged'
      }
      if (red) store.tickets.push(ticket(red))
    })
    if (prs.length) sim.tip += 1
    sim.sweeps.push({ level: a.mergeVerify, phase: a.phase, gate: a.gateSweep, prs, tip: tipSha() })
    edit((store) => {
      const ran = red ? { status: 'red', summary: 'be: 1 failed', tickets: [red], failed: ['be'] } : { status: 'green', summary: 'ok' }
      const verify = sim.noGate && a.mergeVerify === 'full' ? { status: 'skipped', summary: 'docker down' } : ran
      engine.recordMergeReport(store.projects[0]!, { unmerged: [], verify }, tipSha())
    })
  } else if (job === 'slice report') {
    edit((store) => void Object.assign(store.projects[0]!.auto!, { slicedAt: AT, sliceDoc: 'DOC-1' }))
  } else if (job === 'outcome report') {
    edit((store) => void Object.assign(store.projects[0]!.auto!, { reportedAt: AT, reportDoc: 'DOC-2' }))
  } else if (job === 'review') {
    const findings = sim.asked.get(a.reviewKey!) ?? []
    edit((store) => {
      for (const f of findings) {
        if (store.tickets.some((t) => t.key === f.key)) continue
        store.tickets.push(ticket(f.key, { labels: ['afk', 'review:finding'], ...(f.file ? { finding: { file: f.file } as Ticket['finding'] } : {}) }))
      }
    })
  }
}

/** The run, tick by tick, until it turns itself off — or is where `until` says. */
async function walk(id: string, until?: (a: AutoLoop) => boolean): Promise<string[]> {
  for (let n = 1; n < 300; n++) {
    vi.setSystemTime(T0 + n * 5_000)
    sim.before?.(id)
    await engine.advanceAutoLoop(id)
    const a = auto(id)
    if (!a.enabled || until?.(a)) return sim.sweeps.map((s) => s.level)
    if (a.paused) throw new Error(`paused: ${a.paused.reason} — ${a.paused.detail}`)
    await answer(id)
  }
  throw new Error(`the run never ended (phase ${auto(id).phase}, sweeps ${sim.sweeps.map((s) => s.level).join(', ')})`)
}

/** The run shipped, on a tip whose own last sweep was full and green — and that was its only full one. */
function expectOneFullSweepOnTheShippedTip() {
  const full = sim.sweeps.filter((s) => s.level === 'full')
  expect(full).toHaveLength(1)
  expect(full[0]).toBe(sim.sweeps.at(-1))
  expect(sim.shipped).toEqual([{ tip: full[0]!.tip, blocker: null }])
}

/** Turned off by hand where it is, then the jButton: a fresh run over the same branch — `moved`: its tip moved in between, outside a sweep. */
function offThenJButton(id: string, { moved = false } = {}) {
  if (moved) sim.tip += 1
  edit((store) => {
    const p = store.projects[0]!
    p.auto = { ...newAutoLoop(AT, { ...p.auto!, enabled: false }), enabled: true }
  })
  expect(auto(id)).toMatchObject({ ungated: [], plan: null, tipGate: { status: 'green', scope: 'light' } })
}

describe('a run turned off after its light merge leaves the gate to the next one', () => {
  const light = () => sim.sweeps.at(-1)?.level === 'light'

  it('a plan turned off in its final review: the jButton reviews the build and gates the tip before it ships', async () => {
    const id = seed({ steps: [implement('T-1'), merge()] }, ['T-1'])
    await walk(id, (a) => !!a.final)
    offThenJButton(id)
    expect(await walk(id)).toEqual(['light', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })

  it('a plain loop turned off in its review, with no final review to come: the gate sweep still goes out', async () => {
    sim.base = null
    const id = seed(null, ['T-1'])
    await walk(id, (a) => a.phase === 'reviewing' && light())
    offThenJButton(id)
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })

  // TICK-2138: a sync, a commit or a PR merged by hand moves the tip off the one the light check was made on.
  it('a plan turned off in its final review, and the tip moved since: the gate still runs before it ships', async () => {
    const id = seed({ steps: [implement('T-1'), merge()] }, ['T-1'])
    await walk(id, (a) => !!a.final)
    offThenJButton(id, { moved: true })
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(sim.sweeps.at(-1)!.tip).toBe('sha-2')
    expectOneFullSweepOnTheShippedTip()
  })

  it('a plain loop turned off in its review, and the tip moved since: the same', async () => {
    sim.base = null
    const id = seed(null, ['T-1'])
    await walk(id, (a) => a.phase === 'reviewing' && light())
    offThenJButton(id, { moved: true })
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [], tip: 'sha-2' })
    expectOneFullSweepOnTheShippedTip()
  })

  it('…and when that gate cannot run, it is tried once and the push is refused — again after the tip moves again', async () => {
    sim.base = null
    sim.noGate = true
    const id = seed(null, ['T-1'])
    await walk(id, (a) => a.phase === 'reviewing' && light())
    offThenJButton(id, { moved: true })
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(auto(id)).toMatchObject({ enabled: false, tipGate: { status: 'skipped', owed: true } })
    expect(sim.shipped).toEqual([{ tip: 'sha-2', blocker: expect.stringContaining('skipped') }])
    sim.tip += 1
    expect(shipBlocker(auto(id).tipGate, tipSha())).toContain('no full gate run on it since')
  })
})

describe('a plan run', () => {
  const twoSlices = () => ({ steps: [implement('T-1'), merge(), implement('T-2'), merge('full')] }) as RunPlan

  it('that ends in a final review runs one full sweep: the review\'s last fix merge, on the tip it ships', async () => {
    sim.reviews = [[{ key: 'T-10' }], [{ key: 'T-11' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'full'])
    expect(sim.sweeps.map((s) => s.phase)).toEqual(['merging', 'merging', 'arch-merging', 'merging-fixes'])
    expect(sim.sweeps.at(-1)!.gate).toBe(false)
    expectOneFullSweepOnTheShippedTip()
  })

  it('whose final review leaves nothing after the architectural fixes gets its gate sweep before it ships', async () => {
    sim.reviews = [[{ key: 'T-10' }], []]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'full'])
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })

  it('that ends with no final review runs its owed gate sweep in full before it ships', async () => {
    sim.base = null
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'full'])
    expect(sim.asked.size).toBe(0)
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })

  it('whose last merge\'s light check is red fixes it on a failed-suites merge, and still ships on one full sweep', async () => {
    sim.red = { 2: 'T-20' }
    sim.reviews = [[], [{ key: 'T-11' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'failed', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })

  it('a red architectural fix merge in the final review: its fixes run only what failed, then one full sweep', async () => {
    sim.red = { 3: 'T-20' }
    sim.reviews = [[{ key: 'T-10' }], [{ key: 'T-11' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'failed', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })

  it('held same-file fixes: the round that leaves one for the next is light, the last round full', async () => {
    sim.reviews = [[], [{ key: 'T-11', file: 'a.ts' }, { key: 'T-12', file: 'a.ts' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'full'])
    expect(sim.sweeps.slice(2).map((s) => s.prs.length)).toEqual([1, 1])
    expectOneFullSweepOnTheShippedTip()
  })

  it('a red light round with a held fix still to go: both land together, on the one full sweep', async () => {
    sim.red = { 3: 'T-20' }
    sim.reviews = [[], [{ key: 'T-11', file: 'a.ts' }, { key: 'T-12', file: 'a.ts' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'full'])
    expect(sim.sweeps.at(-1)!.prs).toHaveLength(2)
    expectOneFullSweepOnTheShippedTip()
  })

  it('strays filed before it ends merge light, and the final review carries the gate', async () => {
    // Filed by T-2's session, in no step.
    let filed = false
    sim.before = (id) => {
      if (filed || auto(id).cursor < 4 || auto(id).phase !== 'idle') return
      filed = true
      edit((store) => void store.tickets.push(ticket('T-30', { createdAt: new Date(Date.now()).toISOString() })))
    }
    sim.reviews = [[], [{ key: 'T-11' }]]
    expect(await walk(seed(twoSlices(), ['T-1', 'T-2']))).toEqual(['light', 'light', 'light', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })
})

describe('a plan\'s review step with both passes', () => {
  // No final review (its base does not resolve), so every sweep counted is the plan's own.
  beforeEach(() => void (sim.base = null))
  const reviewed = () => ({ steps: [implement('T-1'), merge(), review()] }) as RunPlan

  it('runs one full sweep: its last fix merge', async () => {
    sim.reviews = [[{ key: 'T-10' }], [{ key: 'T-11' }]]
    expect(await walk(seed(reviewed(), ['T-1']))).toEqual(['light', 'light', 'full'])
    expect(sim.sweeps.map((s) => s.phase)).toEqual(['merging', 'arch-merging', 'merging-fixes'])
    expect(sim.sweeps.at(-1)!.gate).toBe(false)
    expectOneFullSweepOnTheShippedTip()
  })

  it('whose reviews file no fix ticket gets one full gate sweep before the run ships', async () => {
    expect(await walk(seed(reviewed(), ['T-1']))).toEqual(['light', 'full'])
    expect(sim.asked.size).toBe(2)
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })

  it('whose architectural pass alone files one: light, then the gate sweep', async () => {
    sim.reviews = [[{ key: 'T-10' }], []]
    expect(await walk(seed(reviewed(), ['T-1']))).toEqual(['light', 'light', 'full'])
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })
})

describe('a plain loop round', () => {
  beforeEach(() => void (sim.base = null))

  it('runs one full sweep, not two: its review\'s fix merge', async () => {
    sim.reviews = [[{ key: 'T-11' }]]
    expect(await walk(seed(null, ['T-1']))).toEqual(['light', 'full'])
    expect(sim.sweeps.map((s) => s.phase)).toEqual(['merging', 'merging-fixes'])
    expectOneFullSweepOnTheShippedTip()
  })

  it('whose review files nothing runs one gate sweep before the loop ends', async () => {
    expect(await walk(seed(null, ['T-1']))).toEqual(['light', 'full'])
    expect(sim.sweeps.at(-1)).toMatchObject({ gate: true, prs: [] })
    expectOneFullSweepOnTheShippedTip()
  })

  it('a one-loop run does the same — the loop it stops at the end of still has its review ahead', async () => {
    sim.reviews = [[{ key: 'T-11' }]]
    expect(await walk(seed(null, ['T-1', 'T-2'], { once: true, only: ['T-1'] }))).toEqual(['light', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })

  it('with held same-file tickets sweeps every fix round in full', async () => {
    sim.reviews = [[{ key: 'T-11', file: 'a.ts' }, { key: 'T-12', file: 'a.ts' }]]
    expect(await walk(seed(null, ['T-1']))).toEqual(['light', 'full', 'full'])
    expect(sim.shipped).toEqual([{ tip: sim.sweeps.at(-1)!.tip, blocker: null }])
  })

  it('a red light merge rides into the review\'s fixes, whose merge is full', async () => {
    sim.red = { 1: 'T-20' }
    expect(await walk(seed(null, ['T-1']))).toEqual(['light', 'full'])
    expectOneFullSweepOnTheShippedTip()
  })
})

describe('a plain loop whose gate sweep cannot run its check', () => {
  beforeEach(() => void (sim.noGate = true))
  const gateSweeps = () => sim.sweeps.filter((s) => s.gate)

  /** The run turned itself off, its push refused for want of a full gate. */
  function expectEndedUnshipped(id: string) {
    expect(auto(id)).toMatchObject({ enabled: false, paused: null })
    expect(sim.shipped).toEqual([{ tip: tipSha(), blocker: expect.any(String) }])
  }

  it('a one-loop run sends it once, then ends with its push refused', async () => {
    const id = seed(null, ['T-1'], { once: true })
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(gateSweeps()).toHaveLength(1)
    expectEndedUnshipped(id)
  })

  it('a build whose base does not resolve does the same', async () => {
    sim.base = null
    const id = seed(null, ['T-1'])
    expect(await walk(id)).toEqual(['light', 'full'])
    expect(gateSweeps()).toHaveLength(1)
    expectEndedUnshipped(id)
  })

  it('the jButton pressed again after a refused push tries the gate once more, and ends', async () => {
    const id = seed(null, ['T-1'])
    // The loop's own gate sweep, then the final review's at its end.
    expect(await walk(id)).toEqual(['light', 'full', 'full'])
    expectEndedUnshipped(id)
    Object.assign(sim, { sweeps: [], shipped: [] })
    offThenJButton(id)
    expect(await walk(id)).toEqual(['full'])
    expect(gateSweeps()).toHaveLength(1)
    expectEndedUnshipped(id)
  })

  it('a later loop of the run that merges work gets a gate sweep of its own', async () => {
    sim.base = null
    const id = seed(null, ['T-1'])
    // Filed between the loops; by then the gate can run again.
    sim.before = () => {
      if (sim.sweeps.length !== 2 || auto(id).phase !== 'idle' || !sim.noGate) return
      sim.noGate = false
      edit((store) => void store.tickets.push(ticket('T-2')))
    }
    expect(await walk(id)).toEqual(['light', 'full', 'light', 'full'])
    expect(gateSweeps()).toHaveLength(2)
    expect(sim.shipped).toEqual([{ tip: sim.sweeps.at(-1)!.tip, blocker: null }])
  })
})
