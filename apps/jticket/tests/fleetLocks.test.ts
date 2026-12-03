import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FleetEnvView, FleetRecord } from '../app/utils/fleet'
import {
  advanceLockRuns,
  cleanFleetLocks,
  cleanLockRun,
  durationStats,
  formatDuration,
  joinFleetLocks,
  lockStats,
  LOCK_SAMPLE_GAP_MS,
  placeOfDir,
  spreadOf,
  type FleetLock,
  type FleetLockRun,
  type OpenLockRun,
} from '../app/utils/fleetLocks'
import { checkFleetRecord, cleanFleetRecord } from '../app/utils/fleet'
import { readLockRuns, runLocksCommand, sampleRepoLocks } from '../server/utils/fleetLocks'

const T = (min: number, sec = 0) => new Date(Date.UTC(2026, 11, 3, 7, min, sec)).toISOString()

const locks = (list: unknown[]): FleetLock[] => {
  const res = cleanFleetLocks({ locks: list })
  if (!res.ok) throw new Error(res.error)
  return res.locks
}

function envView(over: Partial<FleetEnvView>): FleetEnvView {
  return {
    id: 'main', name: 'main', kind: 'main', exists: true, dir: '/r', branch: '', dirty: null, status: 'up', summary: '', url: '',
    facts: [], services: [], logs: [], actions: [], children: [], project: null, ticket: null, flags: [], ...over,
  }
}

describe('what a locks command prints', () => {
  it('fills in what was left out and orders the waiters by when they asked', () => {
    const [lock] = locks([{
      id: 'machine',
      holder: { pid: 10, command: 'verification-sweep --all', dir: '/r', queuedAt: T(0), acquiredAt: T(1), step: 'test-be', stepStartedAt: T(2) },
      waiting: [{ pid: 12, queuedAt: T(4) }, { pid: 11, queuedAt: Date.parse(T(3)) }, { pid: 10, queuedAt: T(0) }],
    }])
    expect(lock).toMatchObject({ id: 'machine', name: 'machine', order: 'any', holder: { pid: 10, step: 'test-be', stepStartedAt: T(2) } })
    // Epoch ms is read as a time; the holder listed again as a waiter is dropped.
    expect(lock!.waiting.map((w) => [w.pid, w.queuedAt, w.command])).toEqual([[11, T(3), 'pid 11'], [12, T(4), 'pid 12']])
  })

  it('names the first problem', () => {
    expect(cleanFleetLocks({})).toMatchObject({ ok: false })
    expect(cleanFleetLocks({ locks: [{ id: 'bad id' }] })).toMatchObject({ ok: false, error: expect.stringContaining('not a valid id') })
    expect(cleanFleetLocks({ locks: [{ id: 'a' }, { id: 'a' }] })).toMatchObject({ ok: false, error: expect.stringContaining('twice') })
    expect(cleanFleetLocks({ locks: [{ id: 'a', holder: { pid: 1 } }] })).toMatchObject({ ok: false, error: expect.stringContaining('queuedAt') })
    expect(cleanFleetLocks({ locks: [{ id: 'a', waiting: [{ queuedAt: T(0) }] }] })).toMatchObject({ ok: false, error: expect.stringContaining('pid') })
  })

  it('is an optional third command of the record', () => {
    expect(checkFleetRecord({ state: ['s'] })).toMatchObject({ ok: true, record: { locks: [] } })
    expect(checkFleetRecord({ state: ['s'], locks: ['node', 'locks.mjs'] })).toMatchObject({ ok: true, record: { locks: ['node', 'locks.mjs'] } })
    expect(checkFleetRecord({ state: ['s'], locks: 'node locks.mjs' })).toMatchObject({ ok: false })
    expect(cleanFleetRecord({ state: ['s'] })).toMatchObject({ locks: [] })
  })
})

describe('placing a run in the fleet', () => {
  const project = { key: 'PROJ-9', title: 'nine', done: false }
  const ticket = { key: 'TICK-4', title: 'four', status: 'in_progress', finished: false, projectKey: 'PROJ-9' }
  const fleet = [
    envView({ id: 'main', name: 'main', dir: '/r' }),
    envView({
      id: 'slot-1', name: 'slot 1', dir: '/r/.worktrees/slot-1', project,
      children: [
        envView({ id: 'slot-1/a', name: 'a', dir: '/r/.worktrees/slot-1/.worktrees/a' }),
        envView({ id: 'slot-1/b', name: 'b', dir: '/r/.worktrees/slot-1/.worktrees/b', ticket }),
      ],
    }),
    envView({ id: 'slot-2', exists: false, dir: '/r/.worktrees/slot-2' }),
  ]

  it('is the deepest environment the checkout is, or sits inside', () => {
    expect(placeOfDir(fleet, '/r/.worktrees/slot-1/')).toMatchObject({ env: 'slot-1', rootName: '', project })
    expect(placeOfDir(fleet, '/r/.worktrees/elsewhere')).toMatchObject({ env: 'main', project: null })
    expect(placeOfDir(fleet, '/other')).toBeNull()
    expect(placeOfDir(fleet, '')).toBeNull()
  })

  it("names a sandbox and the checkout it sits in, but gives it only its own branch's project or ticket", () => {
    expect(placeOfDir(fleet, '/r/.worktrees/slot-1/.worktrees/a')).toMatchObject({ env: 'slot-1/a', envName: 'a', rootName: 'slot 1', project: null, ticket: null })
    expect(placeOfDir(fleet, '/r/.worktrees/slot-1/.worktrees/b/')).toMatchObject({ env: 'slot-1/b', rootName: 'slot 1', project: null, ticket })
  })

  it('never places a run in a free slot', () => {
    expect(placeOfDir(fleet, '/r/.worktrees/slot-2/x')).toMatchObject({ env: 'main' })
  })
})

describe('turning samples into runs', () => {
  const sample = (open: Record<string, OpenLockRun>, list: unknown[], at: string) => advanceLockRuns(open, joinFleetLocks(locks(list), []), at)

  it('follows a run from the queue through its steps to letting go', () => {
    const waiting = { id: 'machine', waiting: [{ pid: 7, command: 'verification-sweep', dir: '/r', queuedAt: T(0) }] }
    let s = sample({}, [waiting], T(0, 5))
    expect(s.open['machine:7']).toMatchObject({ acquiredAt: null, steps: [] })

    const holding = (step: string, stepStartedAt: string) => ({ id: 'machine', holder: { pid: 7, command: 'verification-sweep', dir: '/r', queuedAt: T(0), acquiredAt: T(10), step, stepStartedAt } })
    s = sample(s.open, [holding('test-unit', T(10))], T(10, 5))
    s = sample(s.open, [holding('test-unit', T(10))], T(11))
    s = sample(s.open, [holding('test-be', T(14))], T(14, 5))
    s = sample(s.open, [{ id: 'machine', holder: { ...holding('', '').holder, step: '' } }], T(20))
    s = sample(s.open, [{ id: 'machine', holder: { ...holding('', '').holder, step: '' } }], T(20, 55))
    expect(s.finished).toEqual([])
    expect(s.open['machine:7']!.steps).toEqual([
      { name: 'test-unit', startedAt: T(10), endedAt: T(14) },
      { name: 'test-be', startedAt: T(14), endedAt: T(20) },
    ])

    s = sample(s.open, [{ id: 'machine' }], T(21))
    expect(s.open).toEqual({})
    expect(s.finished).toEqual([expect.objectContaining({ pid: 7, ended: 'released', queuedAt: T(0), acquiredAt: T(10), endedAt: T(21), waitMs: 10 * 60_000, heldMs: 11 * 60_000 })])
  })

  it('records a run that left the queue without the lock', () => {
    let s = sample({}, [{ id: 'machine', waiting: [{ pid: 8, queuedAt: T(0) }] }], T(0, 5))
    s = sample(s.open, [{ id: 'machine' }], T(0, 30))
    expect(s.finished).toEqual([expect.objectContaining({ ended: 'left-queue', heldMs: null, waitMs: 30_000 })])
  })

  it('ends a run when it was last seen, when the sampler was away', () => {
    let s = sample({}, [{ id: 'm', holder: { pid: 9, queuedAt: T(0), acquiredAt: T(0), step: 'x', stepStartedAt: T(0) } }], T(5))
    s = sample(s.open, [{ id: 'm' }], new Date(Date.parse(T(5)) + LOCK_SAMPLE_GAP_MS + 1).toISOString())
    expect(s.finished[0]).toMatchObject({ endedAt: T(5), heldMs: 5 * 60_000, steps: [{ name: 'x', endedAt: T(5) }] })
  })

  it('keeps one run per lock, and tells a reused pid from the run before', () => {
    const both = [
      { id: 'machine', holder: { pid: 7, queuedAt: T(0), acquiredAt: T(0) } },
      { id: 'slot-1', holder: { pid: 7, queuedAt: T(0), acquiredAt: T(0) } },
    ]
    let s = sample({}, both, T(1))
    expect(Object.keys(s.open).sort()).toEqual(['machine:7', 'slot-1:7'])
    s = sample(s.open, [{ id: 'machine', waiting: [{ pid: 7, queuedAt: T(30) }] }, { id: 'slot-1' }], T(30, 5))
    expect(s.finished.map((r) => r.lock).sort()).toEqual(['machine', 'slot-1'])
    expect(s.open['machine:7']).toMatchObject({ queuedAt: T(30), acquiredAt: null })
  })

  it('reads a history line back, and refuses one that is not a run', () => {
    const run = { lock: 'm', pid: 1, queuedAt: T(0), endedAt: T(1), heldMs: 5, waitMs: 1, steps: [{ name: 'a', startedAt: T(0), endedAt: T(1) }, {}] }
    expect(cleanLockRun(run)).toMatchObject({ lock: 'm', lockName: 'm', ended: 'released', steps: [{ name: 'a' }] })
    expect(cleanLockRun({ lock: 'm' })).toBeNull()
  })
})

describe('what the history says', () => {
  const run = (over: Partial<FleetLockRun>): FleetLockRun => ({
    lock: 'machine', lockName: 'Machine suite lock', pid: 1, command: 'verification-sweep', dir: '', env: '', project: '', ticket: '',
    queuedAt: T(0), acquiredAt: T(0), steps: [], endedAt: T(10), waitMs: 0, heldMs: 10 * 60_000, ended: 'released', ...over,
  })

  it('takes nearest-rank quantiles, and calls a spread only with three runs or more', () => {
    expect(durationStats([])).toBeNull()
    const s = durationStats([5, 1, 3, 2, 4, 10, 6, 7, 8, 9])!
    expect(s).toEqual({ count: 10, median: 5, p90: 9, min: 1, max: 10 })
    expect(spreadOf(s)).toBeCloseTo(1.8)
    expect(spreadOf(durationStats([1, 2]))).toBeNull()
  })

  it('sums each lock and command up, steps in the order they run', () => {
    const steps = (unit: number, be: number) => [
      { name: 'test-unit', startedAt: T(0), endedAt: T(unit) },
      { name: 'test-be', startedAt: T(unit), endedAt: T(unit + be) },
    ]
    const runs = [
      run({ pid: 1, heldMs: 10 * 60_000, steps: steps(2, 8) }),
      run({ pid: 2, heldMs: 12 * 60_000, waitMs: 4 * 60_000, steps: steps(3, 9), acquiredAt: T(10), endedAt: T(22) }),
      run({ pid: 3, command: 'test-fe', heldMs: 5 * 60_000, acquiredAt: T(30), endedAt: T(35) }),
      run({ pid: 4, command: 'test-fe', acquiredAt: null, heldMs: null, waitMs: 60_000, ended: 'left-queue', endedAt: T(31) }),
      run({ lock: 'slot-1', lockName: 'Slot 1', pid: 5, command: 'check' }),
    ]
    const [slot, machine] = lockStats(runs, T(0), T(40), ['slot-1', 'machine'])
    expect(slot!.lock).toBe('slot-1')
    expect(machine).toMatchObject({ lock: 'machine', runs: 4, leftQueue: 1, wait: { max: 4 * 60_000 } })
    // Held 10 + 12 + 5 minutes of 40.
    expect(machine!.busy).toBeCloseTo(27 / 40)
    const [sweep, fe] = machine!.commands
    expect(sweep).toMatchObject({ command: 'verification-sweep', runs: 2, held: { median: 10 * 60_000, max: 12 * 60_000 } })
    expect(sweep!.steps.map((s) => [s.name, s.count, s.max])).toEqual([['test-unit', 2, 3 * 60_000], ['test-be', 2, 9 * 60_000]])
    expect(fe).toMatchObject({ command: 'test-fe', runs: 2, held: { count: 1 } })
  })

  it('counts only the part of a run inside the window as busy', () => {
    const [m] = lockStats([run({ acquiredAt: T(0), endedAt: T(20) })], T(10), T(30))
    expect(m!.busy).toBeCloseTo(0.5)
  })

  it('says durations the short way', () => {
    expect([formatDuration(42_400), formatDuration(13 * 60_000 + 7_000), formatDuration(65 * 60_000)]).toEqual(['42s', '13m 07s', '1h 05m'])
  })
})

describe('the locks command and the sampler', () => {
  const repo = () => realpathSync(mkdtempSync(join(tmpdir(), 'fleet-locks-')))
  const record = (locksArgv: string[]): FleetRecord => ({ state: ['true'], run: [], locks: locksArgv, notes: '', sources: [], verified: false, author: '', updatedAt: '' })

  it('runs the command in the repo and checks what it printed', async () => {
    const r = repo()
    writeFileSync(join(r, 'locks.json'), JSON.stringify({ locks: [{ id: 'machine' }] }))
    expect(await runLocksCommand(r, ['cat', 'locks.json'])).toMatchObject({ ok: true, locks: [{ id: 'machine', holder: null }] })
    expect(await runLocksCommand(r, ['cat', 'nope.json'])).toMatchObject({ ok: false, error: expect.stringContaining('failed') })
    writeFileSync(join(r, 'locks.json'), '{"locks": [{"id": "bad id"}]}')
    expect(await runLocksCommand(r, ['cat', 'locks.json'])).toMatchObject({ ok: false, error: expect.stringContaining('not a valid id') })
  })

  it('appends the runs that ended to the history, by the month they ended in', async () => {
    const r = repo()
    const file = join(r, 'locks.json')
    const rec = record(['cat', 'locks.json'])
    const holder = { pid: 3, command: 'test-be', dir: r, queuedAt: T(0), acquiredAt: T(1) }
    writeFileSync(file, JSON.stringify({ locks: [{ id: 'machine', holder }] }))
    expect(await sampleRepoLocks(r, rec, T(2), 0)).toEqual({ finished: 0, error: '' })
    writeFileSync(file, JSON.stringify({ locks: [{ id: 'machine' }] }))
    expect(await sampleRepoLocks(r, rec, T(2, 10), 0)).toEqual({ finished: 1, error: '' })
    expect(readLockRuns(r, T(0), T(30))).toEqual([expect.objectContaining({ pid: 3, command: 'test-be', heldMs: 70_000, waitMs: 60_000 })])
    expect(readLockRuns(r, T(3), T(30))).toEqual([])
  })
})
