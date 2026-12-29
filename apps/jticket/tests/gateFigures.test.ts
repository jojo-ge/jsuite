import { describe, expect, it } from 'vitest'
import {
  DERIVED_THRESHOLDS,
  advanceDerived,
  collapseLockRuns,
  derivedCandidates,
  gateOfSuite,
  gateStats,
  lateCatches,
  matchLockRuns,
  recentGateRuns,
  wasteOf,
  wastedRuns,
  type GateRun,
  type LockRunLike,
  type SweepCheck,
} from '../app/utils/gateFigures'
import { gateIssueStatus, type GateIssue } from '../app/utils/gateIssues'
import { applyDerivedIssues } from '../server/utils/gateFigures'
import type { Store } from '../server/utils/store'

// The gate figures (TICK-1697–1702): a row per gate, wasted runs, late
// catches, the recent runs joined to the lock history, and the derived issues
// their figures open and close.

const T = (min: number) => new Date(Date.parse('2026-12-20T10:00:00.000Z') + min * 60_000).toISOString()

let n = 0
const run = (over: Partial<GateRun> = {}): GateRun => {
  const at = over.at ?? T(n)
  const wallMs = over.wallMs === undefined ? 60_000 : over.wallMs
  return {
    id: `s/${++n}`,
    sessionId: 's',
    at,
    endAt: new Date(Date.parse(at) + (wallMs ?? 0)).toISOString(),
    wallMs,
    gate: 'test',
    scope: 'filtered',
    command: 'pnpm vitest run a.test.ts',
    passed: true,
    failed: 0,
    timedOut: false,
    who: 'ticket',
    role: 'implement',
    ticketKey: 'TICK-1',
    projectKey: 'PROJ-1',
    cwd: '/repo/.worktrees/a',
    loop: 0,
    editsBefore: 3,
    causes: [],
    ...over,
  }
}

const lock = (over: Partial<LockRunLike> = {}): LockRunLike => ({ lock: 'verify', lockName: 'Verification', pid: 1, command: 'pnpm verify', dir: '/repo/.worktrees/a', project: '', ticket: '', queuedAt: T(0), acquiredAt: T(0), endedAt: T(5), waitMs: 0, heldMs: 300_000, ...over })

describe('wasted runs', () => {
  it('counts the same command again after a pass with no edit between', () => {
    const a = run({ at: T(0) })
    expect(wasteOf(run({ at: T(5) }), a)).toBe('rerun-after-pass')
    // An edit between: the second run checks new work.
    expect(wasteOf(run({ at: T(5), editsBefore: 4 }), a)).toBeNull()
    // Another command: not the same check.
    expect(wasteOf(run({ at: T(5), command: 'pnpm vitest run b.test.ts' }), a)).toBeNull()
  })

  it('counts a whole suite run in an auto run\'s ticket session; never a rerun after a failure', () => {
    expect(wasteOf(run({ loop: 2, scope: 'whole' }), null)).toBe('whole-in-auto')
    expect(wasteOf(run({ loop: 0, scope: 'whole' }), null)).toBeNull()
    expect(wasteOf(run({ loop: 2, scope: 'whole', gate: 'lint' }), null)).toBeNull()
    expect(wasteOf(run({ loop: 2, scope: 'whole', who: 'sweep' }), null)).toBeNull()
    const failed = run({ passed: false, loop: 2 })
    expect(wasteOf(run({ loop: 2, scope: 'whole' }), failed)).toBeNull()
    expect(wasteOf(run({}), failed)).toBeNull()
  })

  it('leaves out a whole run the codebase requires, but not the same one again after a pass', () => {
    const first = run({ loop: 2, scope: 'whole', command: './tnt test-unit', required: true })
    expect(wasteOf(first, null)).toBeNull()
    expect(wasteOf(run({ loop: 2, scope: 'whole', command: './tnt test-unit', required: true }), first)).toBe('rerun-after-pass')
  })

  it('reads each session and gate apart, in time order', () => {
    const runs = [run({ at: T(0), sessionId: 'a' }), run({ at: T(1), sessionId: 'b' }), run({ at: T(2), sessionId: 'a' }), run({ at: T(3), sessionId: 'a', gate: 'lint' })]
    expect(wastedRuns(runs).map((w) => w.run.at)).toEqual([T(2)])
  })
})

describe('late catches', () => {
  const sweep = (over: Partial<SweepCheck> = {}): SweepCheck => ({ at: T(0), projectKey: 'PROJ-1', runId: 'r1', status: 'green', failed: [], tickets: [], prs: [], summary: '', ...over })

  it('reads a suite name as its gate', () => {
    expect(gateOfSuite('backend')).toBe('test')
    expect(gateOfSuite('e2e')).toBe('e2e')
    expect(gateOfSuite('lint')).toBe('lint')
    expect(gateOfSuite('typecheck')).toBe('typecheck')
    expect(gateOfSuite('check')).toBe('guards')
    expect(gateOfSuite('nonsense')).toBe('')
  })

  it('counts the red sweeps naming a gate over the sweeps that ran, with the tickets and PRs they blamed', () => {
    const sweeps = [sweep(), sweep({ status: 'red', failed: ['backend', 'e2e'], tickets: ['TICK-9'], prs: ['PR-3'] }), sweep({ status: 'red', failed: ['backend'] }), sweep({ status: 'skipped' })]
    const late = lateCatches(sweeps)
    expect(late.sweeps).toBe(3)
    expect(late.byGate.test).toHaveLength(2)
    expect(late.byGate.e2e).toEqual([expect.objectContaining({ suites: ['e2e'], tickets: ['TICK-9'], prs: ['PR-3'] })])
    expect(late.byGate.lint).toEqual([])
  })
})

describe('a row per gate', () => {
  it('counts runs, outcomes, durations, scope and minutes per ticket', () => {
    const runs = [
      run({ wallMs: 60_000 }),
      run({ wallMs: 120_000, passed: false, ticketKey: 'TICK-2', scope: 'whole' }),
      run({ wallMs: null, passed: null }),
      run({ gate: 'lint', wallMs: 10_000 }),
    ]
    const test = gateStats(runs).find((g) => g.gate === 'test')!
    expect(test).toMatchObject({ runs: 3, passed: 1, failed: 1, unknown: 1, redRate: 0.5, whole: 1, filtered: 2, totalMinutes: 3, tickets: 2, minutesPerTicket: 1.5 })
    expect(test.medianMs).not.toBeNull()
    expect(gateStats(runs).find((g) => g.gate === 'build')).toMatchObject({ runs: 0, redRate: null, medianMs: null })
  })

  it("adds a shared duration to the minutes, and leaves it out of how long the gate takes", () => {
    const runs = [run({ wallMs: 60_000 }), run({ wallMs: 600_000, call: { at: T(0), wallMs: 1_200_000, n: 1, of: 2 } })]
    expect(gateStats(runs).find((g) => g.gate === 'test')).toMatchObject({ runs: 2, totalMinutes: 11, medianMs: 60_000, p90Ms: 60_000 })
    expect(recentGateRuns(runs, []).map((r) => [r.wallMs, r.shared])).toEqual(expect.arrayContaining([[60_000, false], [600_000, true]]))
  })

  it('carries each gate\'s top causes: cause, failures, sessions, example, last seen', () => {
    const cause = (id: string) => ({ kind: 'lint-rule' as const, id, file: 'a.ts', excerpt: `fired ${id}` })
    const runs = [
      run({ gate: 'lint', passed: false, sessionId: 'a', causes: [cause('no-unused-vars'), cause('no-console')] }),
      run({ gate: 'lint', passed: false, sessionId: 'b', causes: [cause('no-unused-vars')] }),
      run({ gate: 'lint', passed: true, sessionId: 'c', causes: [cause('ignored-when-green')] }),
    ]
    const causes = gateStats(runs).find((g) => g.gate === 'lint')!.causes
    expect(causes.map((c) => [c.id, c.failures, c.sessions])).toEqual([
      ['no-unused-vars', 2, 2],
      ['no-console', 1, 1],
    ])
    expect(causes[0]).toMatchObject({ example: 'fired no-unused-vars', files: ['a.ts'] })
  })
})

describe('the lock history beside the runs', () => {
  it('matches a run to the lock run that overlaps it in the same tree, the nearest start winning', () => {
    const r = run({ at: T(1), wallMs: 4 * 60_000 })
    const near = lock({ queuedAt: T(1), endedAt: T(5) })
    const far = lock({ pid: 2, queuedAt: T(-10), endedAt: T(2) })
    expect(matchLockRuns([r], [far, near]).get(r.id)).toBe(near)
  })

  it('gives a lock to the gate of a several-gate call that it names', () => {
    // Two gates of one call: the lock is the one's it names, whichever share of the time it falls in.
    const lint = run({ at: T(0), wallMs: 300_000, gate: 'lint', command: 'pnpm lint', call: { at: T(0), wallMs: 600_000, n: 1, of: 2 } })
    const check = run({ at: T(5), wallMs: 300_000, gate: 'guards', command: './tnt check --scoped > c.log 2>&1', call: { at: T(0), wallMs: 600_000, n: 2, of: 2 } })
    const held = lock({ queuedAt: T(1), endedAt: T(3), command: 'check --scoped' })
    expect([...matchLockRuns([lint, check], [held]).keys()]).toEqual([check.id])
    expect(matchLockRuns([lint, check], [{ ...held, command: 'wt-sync' }]).size).toBe(0)
    // The first gate's lock, asked for after its share of the call but inside the call.
    const first = { ...check, at: lint.at, endAt: lint.endAt, call: lint.call }
    const late = { ...held, queuedAt: T(8), endedAt: T(10) }
    expect(matchLockRuns([first], [late]).get(first.id)).toBe(late)
  })

  it('matches nothing without overlap, or in another tree', () => {
    const r = run({ at: T(10), wallMs: 60_000 })
    expect(matchLockRuns([r], [lock({ queuedAt: T(0), endedAt: T(5) })]).size).toBe(0)
    expect(matchLockRuns([r], [lock({ queuedAt: T(9), endedAt: T(12), dir: '/elsewhere' })]).size).toBe(0)
    // A run inside the lock's tree matches; one lock run serves one agent run.
    const a = run({ at: T(9), cwd: '/repo/.worktrees/a/apps/web' })
    const b = run({ at: T(9.5), cwd: '/repo/.worktrees/a' })
    const m = matchLockRuns([a, b], [lock({ queuedAt: T(9), endedAt: T(12) })])
    expect([...m.keys()]).toEqual([a.id])
  })

  it('reads one process holding two locks as one run, and allows a short slack for a backgrounded run', () => {
    const outer = lock({ lock: 'machine', lockName: 'Machine lock', pid: 7, queuedAt: T(0), acquiredAt: T(2), endedAt: T(10), waitMs: 120_000, heldMs: 480_000 })
    const inner = lock({ lock: 'slot-1', lockName: 'Slot 1 lock', pid: 7, queuedAt: T(2), acquiredAt: T(2), endedAt: T(10), waitMs: 0, heldMs: 480_000 })
    const other = lock({ pid: 8, queuedAt: T(20), endedAt: T(25) })
    const one = collapseLockRuns([inner, other, outer])
    expect(one).toHaveLength(2)
    expect(one[0]).toMatchObject({ pid: 7, lockName: 'Machine lock + Slot 1 lock', queuedAt: T(0), acquiredAt: T(2), endedAt: T(10), waitMs: 120_000, heldMs: 480_000 })
    // A run sent to the background reads as a moment; its lock is taken a few seconds later.
    const bg = run({ at: T(19.9), wallMs: 0 })
    expect(matchLockRuns([bg], [other]).get(bg.id)).toBe(other)
    expect(recentGateRuns([], [inner, outer])).toHaveLength(1)
  })

  it('lists the latest runs newest first, an unmatched lock run marked as no agent\'s', () => {
    const r = run({ at: T(1) })
    const held = lock({ queuedAt: T(1), endedAt: T(2), waitMs: 30_000, heldMs: 30_000 })
    const byHand = lock({ pid: 9, queuedAt: T(20), acquiredAt: T(21), endedAt: T(30), dir: '/repo' , command: 'pnpm test' })
    const rows = recentGateRuns([r], [held, byHand])
    expect(rows.map((x) => x.source)).toEqual(['lock', 'agent'])
    expect(rows[0]).toMatchObject({ outcome: 'unknown', command: 'pnpm test', at: T(21) })
    expect(rows[0]!.note).toMatch(/Not an agent/)
    expect(rows[1]).toMatchObject({ outcome: 'passed', lock: { waitMs: 30_000, heldMs: 30_000 } })
    expect(recentGateRuns(Array.from({ length: 80 }, (_, i) => run({ at: T(i) })), [])).toHaveLength(50)
  })
})

describe('derived issues', () => {
  const REPO = '/repo'
  const store = () => ({ projects: [], tickets: [], counters: {}, gateIssues: [] }) as unknown as Store
  const whole = (passed: boolean, i: number) => run({ scope: 'whole', passed, at: T(i), sessionId: `w${i}` })
  const candidates = (runs: GateRun[], sweeps: SweepCheck[] = []) => derivedCandidates(gateStats(runs, sweeps), runs)
  const statusOf = (e: GateIssue) => gateIssueStatus(e, { state: null })
  const reds = Array.from({ length: DERIVED_THRESHOLDS.neverGreenWholeRuns }, (_, i) => whole(false, i))

  it('opens never-green once a gate has the threshold of whole runs and no green one, and closes when one is green', () => {
    const s = store()
    expect(applyDerivedIssues(s, REPO, candidates(reds.slice(0, -1)), T(100))).toBe(0)
    expect(applyDerivedIssues(s, REPO, candidates(reds), T(100))).toBe(1)
    const e = s.gateIssues![0]!
    expect(e).toMatchObject({ key: expect.stringMatching(/^GI-/), family: 'derived', gate: 'test' })
    expect(e.derived).toMatchObject({ kind: 'never-green', figure: 5, threshold: 5, over: true })
    expect(statusOf(e)).toBe('open')
    // Unchanged: no save.
    expect(applyDerivedIssues(s, REPO, candidates(reds), T(110))).toBe(0)
    // A green whole run: recovered, closed by itself.
    expect(applyDerivedIssues(s, REPO, candidates([...reds, whole(true, 9)]), T(120))).toBe(1)
    expect(statusOf(e)).toBe('fixed')
    expect(e.history.map((h) => h.event)).toEqual(['crossed', 'recovered'])
  })

  it('reopens on a later crossing with its history kept, and a dismissal lapses on recovery', () => {
    const s = store()
    applyDerivedIssues(s, REPO, candidates(reds), T(100))
    const e = s.gateIssues![0]!
    e.dismissedAt = T(101)
    expect(statusOf(e)).toBe('dismissed')
    // Still over: it stays dismissed (out of the count).
    applyDerivedIssues(s, REPO, candidates([...reds, whole(false, 7)]), T(102))
    expect(statusOf(e)).toBe('dismissed')
    applyDerivedIssues(s, REPO, candidates([whole(true, 1)]), T(110))
    expect(e.dismissedAt).toBeNull()
    expect(applyDerivedIssues(s, REPO, candidates(reds), T(130))).toBe(1)
    expect(s.gateIssues).toHaveLength(1)
    expect(statusOf(e)).toBe('open')
    expect(e.history.map((h) => h.event)).toEqual(['crossed', 'recovered', 'crossed'])
    expect(e.history.at(-1)!.detail).toMatch(/^again: /)
  })

  it('opens recurring-cause for a lint rule or type error in the threshold of sessions — never for a test file', () => {
    const cause = { kind: 'lint-rule' as const, id: 'no-unused-vars', file: 'a.ts', excerpt: '' }
    const testFile = { kind: 'test-file' as const, id: 'a.test.ts', file: 'a.test.ts', excerpt: '' }
    const runs = Array.from({ length: DERIVED_THRESHOLDS.recurringCauseSessions }, (_, i) => run({ gate: 'lint', passed: false, sessionId: `c${i}`, causes: [cause, testFile] }))
    const s = store()
    applyDerivedIssues(s, REPO, candidates(runs), T(100))
    const opened = s.gateIssues!.map((e) => [e.derived!.kind, e.gate, e.derived!.cause])
    expect(opened).toContainEqual(['recurring-cause', 'lint', 'no-unused-vars'])
    expect(opened.filter(([k]) => k === 'recurring-cause')).toHaveLength(1)
    // Under the line (one fewer session): it closes.
    applyDerivedIssues(s, REPO, candidates(runs.slice(1)), T(110))
    expect(statusOf(s.gateIssues!.find((e) => e.derived!.kind === 'recurring-cause')!)).toBe('fixed')
  })

  it('opens caught-late when a gate is red at the threshold of merge sweeps', () => {
    const red = (i: number): SweepCheck => ({ at: T(i), projectKey: 'PROJ-1', runId: `r${i}`, status: 'red', failed: ['e2e'], tickets: [], prs: [], summary: '' })
    const s = store()
    applyDerivedIssues(s, REPO, candidates([], [red(1), red(2)]), T(100))
    expect(s.gateIssues).toHaveLength(0)
    applyDerivedIssues(s, REPO, candidates([], [red(1), red(2), red(3)]), T(100))
    expect(s.gateIssues!.map((e) => [e.derived!.kind, e.gate, e.derived!.figure])).toEqual([['caught-late', 'e2e', 3]])
  })

  it('reads a figure the window no longer gives as zero', () => {
    const s = store()
    applyDerivedIssues(s, REPO, candidates(reds), T(100))
    applyDerivedIssues(s, REPO, [], T(200))
    expect(s.gateIssues![0]!.derived).toMatchObject({ over: false, figure: 0 })
    // Another codebase's entries are left alone.
    applyDerivedIssues(s, '/other', [], T(300))
    expect(s.gateIssues![0]!.derived!.evaluatedAt).toBe(T(200))
    expect(advanceDerived(s.gateIssues![0]!, null, T(400))).toEqual({ event: 'held', changed: false })
  })
})

describe("a command's scope", () => {
  it('reads a positional path or a variable after the verb as a filtered run', async () => {
    const { namesTarget } = await import('../server/utils/verification')
    expect(namesTarget('bin/test-fe.ts layers/ui/app/components/Core/RangeCalendar/ > /tmp/x.log 2>&1')).toBe(true)
    expect(namesTarget('bin/test-unit.ts $spec > $L-$name.log 2>&1')).toBe(true)
    expect(namesTarget('./tnt test-fe ${=FILES} > $S/all.log 2>&1')).toBe(true)
    expect(namesTarget('./tnt test-fe "${SPECS[@]}" > $S/fe.log 2>&1')).toBe(true)
    expect(namesTarget('./tnt test-be > $S/hand.log 2>&1')).toBe(false)
    expect(namesTarget('pnpm vitest run src/cart/')).toBe(true)
    expect(namesTarget('bin/test-be.ts "$@" > $L-$name.log 2>&1')).toBe(true)
    // The script itself, a redirect target, a flag, what follows a pipe: no target.
    expect(namesTarget('bin/check.ts > /tmp/check.log 2>&1')).toBe(false)
    expect(namesTarget('node bin/test.ts')).toBe(false)
    expect(namesTarget('bin/test-unit.ts > /tmp/u5.log 2>&1')).toBe(false)
    expect(namesTarget('tnt verification-sweep > sweep.log 2>&1')).toBe(false)
    expect(namesTarget('pnpm test --reporter=dot | tee /tmp/out.log')).toBe(false)
    expect(namesTarget('docker compose -p wt -f docker-compose.wt.yml exec -T -e CI=1 app pnpm vitest run')).toBe(false)
  })
})
