// Whole runs, counted by their merge sweeps (TICK-1846): a run pays for the
// codebase's full gate once per tip it ships, not at every merge a later full
// sweep covers again. Each case drives the real tick (advanceAutoLoop) over the
// real store, from the first dispatch to the push. The sessions are played
// as tests/fixtures/wholeRun.ts says.
import { beforeEach, describe, expect, it } from 'vitest'
import { newAutoLoop, shipBlocker, type AutoLoop } from '../app/utils/autoLoop'
import { type PlanStep, type RunPlan } from '../app/utils/runPlan'
import { AT, auto, edit, implement, merge as mergeStep, seed as seedRun, sim, step, ticket, tipSha, walk as walkRun } from './fixtures/wholeRun'

/** A run about to start: a plan (or null: the plain loop) over these tickets. */
const seed = (plan: RunPlan | null, keys: string[], patch: Partial<AutoLoop> = {}) => seedRun(plan, () => keys.map((k) => ticket(k)), patch)
const merge = (verify: 'light' | 'full' = 'light') => mergeStep(verify)
function review(): PlanStep {
  const s = step('review')
  return { ...s, review: { ...s.review, arch: { model: 'opus', effort: 'high' } } }
}

/** The run, until it turns itself off — or is where `until` says: the level of each of its sweeps. */
async function walk(id: string, until: (a: AutoLoop) => boolean = () => false): Promise<string[]> {
  await walkRun(id, until)
  return sim.sweeps.map((s) => s.level)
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
