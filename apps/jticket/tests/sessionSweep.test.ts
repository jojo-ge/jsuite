import { describe, expect, it } from 'vitest'
import {
  advanceQuiet,
  CLOSED_LOG_MAX,
  humanPane,
  quietKey,
  SWEEP_GRACE_MS,
  SWEEP_HUMAN_IDLE_MS,
  sweepVerdict,
  taskState,
  withClosed,
  type ClosedSession,
  type SweepInput,
  type SweepPane,
  type SweepProject,
  type SweepRow,
  type SweepTicket,
  type SweepWorld,
  type TaskState,
} from '../app/utils/sessionSweep'

// The rules that decide which herdr panes jTicket closes: a session's pane
// goes only once its task is finished by jTicket's own records AND it has sat
// quiet for the wait — never because it merely stopped.

const T0 = Date.parse('2026-12-10T01:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

const row = (over: Partial<SweepRow> = {}): SweepRow => ({
  id: 'S1',
  role: 'implement',
  ticketKey: 'TICK-1',
  tickets: ['TICK-1'],
  projectKey: 'PROJ-1',
  dispatchedAt: iso(T0),
  agent: 'tick-1',
  source: 'dispatch',
  loop: 0,
  stepKind: '',
  ...over,
})

const world = (over: { tickets?: SweepTicket[]; projects?: SweepProject[]; monitorSetups?: string[]; tourAgents?: string[]; connectedAt?: Record<string, string> } = {}): SweepWorld => ({
  tickets: new Map((over.tickets ?? []).map((t) => [t.key, t])),
  projects: new Map((over.projects ?? [{ key: 'PROJ-1', mode: 'standard' }]).map((p) => [p.key, p])),
  monitorSetups: new Set(over.monitorSetups ?? []),
  tourAgents: new Set(over.tourAgents ?? []),
  connectedAt: new Map(Object.entries(over.connectedAt ?? {})),
})

const ticket = (over: Partial<SweepTicket> = {}): SweepTicket => ({ key: 'TICK-1', status: 'done', completedAt: iso(T0 + 5 * MIN), labels: [], title: 'Do the thing', ...over })

describe('taskState — a ticket session', () => {
  it('is active while its ticket is open, however long the session has been stopped', () => {
    for (const status of ['todo', 'in_progress']) {
      expect(taskState(row(), 'p1', world({ tickets: [ticket({ status, completedAt: null })] }))).toEqual({ state: 'active', why: 'TICK-1 is still open' })
    }
  })

  it('is finished once the ticket is done or merged, at the moment it closed', () => {
    for (const status of ['done', 'merged']) {
      expect(taskState(row(), 'p1', world({ tickets: [ticket({ status })] }))).toEqual({ state: 'finished', at: iso(T0 + 5 * MIN), human: false, what: 'TICK-1 is finished' })
    }
  })

  it('is unknown when the ticket is gone from jTicket — nothing says the work is over', () => {
    expect(taskState(row(), 'p1', world()).state).toBe('unknown')
  })

  it('marks a pane the human works in: a HITL ticket, a Figure-out, any ticket of a plan or the TODO list', () => {
    const human = (t: Partial<SweepTicket>, projects?: SweepProject[]) => (taskState(row(), 'p1', world({ tickets: [ticket(t)], projects })) as Extract<TaskState, { state: 'finished' }>).human
    expect(human({})).toBe(false)
    expect(human({ labels: ['hitl'] })).toBe(true)
    expect(human({ title: 'Figure out: which queue' })).toBe(true)
    expect(human({}, [{ key: 'PROJ-1', mode: 'plan' }])).toBe(true)
    expect(human({}, [{ key: 'PROJ-1', mode: 'todo' }])).toBe(true)
  })

  it('reads a research run\'s "Figure out: …" as a question to research, not the human\'s', () => {
    expect(humanPane('research', { title: 'Figure out: how X works' })).toBe(false)
    expect(humanPane('research', { labels: ['hitl'] })).toBe(true)
  })

  it('finishes a batch only when every ticket it covers is finished', () => {
    const batch = row({ role: 'batch', ticketKey: '', tickets: ['TICK-1', 'TICK-2'] })
    const one = ticket()
    expect(taskState(batch, 'p1', world({ tickets: [one, ticket({ key: 'TICK-2', status: 'in_progress', completedAt: null })] }))).toEqual({ state: 'active', why: 'TICK-2 is still open' })
    const done = taskState(batch, 'p1', world({ tickets: [one, ticket({ key: 'TICK-2', completedAt: iso(T0 + 9 * MIN), labels: ['hitl'] })] }))
    expect(done).toEqual({ state: 'finished', at: iso(T0 + 9 * MIN), human: true, what: 'TICK-1, TICK-2 are finished' })
  })
})

describe('taskState — the loop\'s own jobs', () => {
  const project = (auto: SweepProject['auto']): SweepWorld => world({ projects: [{ key: 'PROJ-1', mode: 'standard', auto }] })

  it('keeps the merge sweep that is out, and finishes it when its report lands', () => {
    const merge = row({ role: 'merge', ticketKey: '', tickets: [], agent: 'merge-proj-1', loop: 2, dispatchedAt: iso(T0 + 1000) })
    expect(taskState(merge, 'p1', project({ enabled: true, tipGate: { at: iso(T0 - MIN), sweepOut: iso(T0) } }))).toEqual({ state: 'active', why: 'its merge report has not landed' })
    expect(taskState(merge, 'p1', project({ enabled: true, tipGate: { at: iso(T0 + 20 * MIN), sweepOut: '' } }))).toEqual({ state: 'finished', at: iso(T0 + 20 * MIN), human: false, what: 'its merge report is in' })
  })

  it('finishes a sweep that was replaced: the one out now went out after it', () => {
    const old = row({ role: 'merge', ticketKey: '', tickets: [], loop: 2, dispatchedAt: iso(T0 + 1000) })
    expect(taskState(old, 'p1', project({ enabled: true, tipGate: { at: iso(T0 - MIN), sweepOut: iso(T0 + 95 * MIN) } })).state).toBe('finished')
  })

  it('leaves a merge started by hand alone until a report lands after it — it may be waiting on the gate', () => {
    const hand = row({ role: 'merge', ticketKey: '', tickets: [], loop: 0 })
    expect(taskState(hand, 'p1', project(null)).state).toBe('unknown')
    expect(taskState(hand, 'p1', project({ tipGate: { at: iso(T0 - MIN), sweepOut: '' } })).state).toBe('unknown')
    expect(taskState(hand, 'p1', project({ tipGate: { at: iso(T0 + 30 * MIN), sweepOut: '' } })).state).toBe('finished')
  })

  it('keeps a slice or outcome report until it reports, and finishes it when the run is turned off', () => {
    const slice = row({ role: 'slice-report', ticketKey: '', tickets: [], dispatchedAt: iso(T0 + 1000) })
    expect(taskState(slice, 'p1', project({ enabled: true, sliceDispatchedAt: iso(T0), slicedAt: '' })).state).toBe('active')
    expect(taskState(slice, 'p1', project({ enabled: true, sliceDispatchedAt: iso(T0), slicedAt: iso(T0 + 4 * MIN) }))).toMatchObject({ state: 'finished', at: iso(T0 + 4 * MIN) })
    expect(taskState(slice, 'p1', project({ enabled: false, sliceDispatchedAt: iso(T0), slicedAt: '' })).state).toBe('finished')

    const report = row({ role: 'outcome-report', ticketKey: '', tickets: [], dispatchedAt: iso(T0 + 1000) })
    expect(taskState(report, 'p1', project({ enabled: true, reportDispatchedAt: iso(T0), reportedAt: '' })).state).toBe('active')
    // The run ended on the report: auto is off, the report is in.
    expect(taskState(report, 'p1', project({ enabled: false, reportDispatchedAt: iso(T0), reportedAt: iso(T0 + 6 * MIN) }))).toMatchObject({ state: 'finished', at: iso(T0 + 6 * MIN) })
  })

  it('keeps an orchestrator the run still lists, by pane or by name', () => {
    const orch = row({ role: 'orchestrate', ticketKey: '', tickets: [], agent: 'orchestrate-proj-1' })
    expect(taskState(orch, 'p9', project({ enabled: true, orchestrators: [{ agent: 'orchestrate-proj-1', paneId: 'p9' }] })).state).toBe('active')
    expect(taskState(orch, 'p9', project({ enabled: true, orchestrators: [{ agent: 'other', paneId: 'p9' }] })).state).toBe('active')
    expect(taskState(orch, 'p9', project({ enabled: true, orchestrators: [{ agent: 'orchestrate-2-proj-1', paneId: 'p3' }] })).state).toBe('finished')
    expect(taskState(orch, 'p9', project({ enabled: false, orchestrators: [{ agent: 'orchestrate-proj-1', paneId: 'p9' }] })).state).toBe('finished')
  })
})

describe('taskState — one-off jobs', () => {
  const job = (role: string, over: Partial<SweepRow> = {}) => row({ role, ticketKey: '', tickets: [], ...over })
  const on = (p: Partial<SweepProject>) => world({ projects: [{ key: 'PROJ-1', mode: 'research', ...p }] })

  it('reads the running mark: named → active, gone → finished', () => {
    expect(taskState(job('research-outcome'), 'p1', on({ researchOutcomes: { running: { sessionId: 'S1' } } })).state).toBe('active')
    expect(taskState(job('research-outcome'), 'p1', on({ researchOutcomes: { running: null } })).state).toBe('finished')
    // A newer session holds the mark: this one was replaced.
    expect(taskState(job('research-outcome'), 'p1', on({ researchOutcomes: { running: { sessionId: 'S2' } } })).state).toBe('finished')

    expect(taskState(job('retro'), 'p1', on({ retro: { running: { sessionId: 'S1' }, reportedAt: null } })).state).toBe('active')
    expect(taskState(job('retro'), 'p1', on({ retro: { running: null, reportedAt: iso(T0 + 8 * MIN) } }))).toMatchObject({ state: 'finished', at: iso(T0 + 8 * MIN), human: false })
  })

  it('treats the sessions that ask in their pane as the human\'s once they report', () => {
    const agent = 'run-plan-proj-1'
    expect(taskState(job('runplan-build', { agent }), 'p1', on({ runPlanBuild: { agent, paneId: 'p1' } })).state).toBe('active')
    expect(taskState(job('runplan-build', { agent }), 'p1', on({ runPlanBuild: null }))).toMatchObject({ state: 'finished', human: true })
    expect(taskState(job('ticketplan-build', { agent }), 'p1', on({ ticketPlanBuild: { agent, paneId: 'p1' } })).state).toBe('active')
    expect(taskState(job('ticketplan-build', { agent }), 'p1', on({}))).toMatchObject({ state: 'finished', human: true })
    expect(taskState(job('plan-ready', { agent }), 'p1', on({ ticketPlanReady: { session: { agent, paneId: 'p1' } } })).state).toBe('active')
    expect(taskState(job('plan-ready', { agent }), 'p1', on({ ticketPlanReady: { session: null, finishedAt: iso(T0 + 3 * MIN) } }))).toMatchObject({ state: 'finished', human: true, at: iso(T0 + 3 * MIN) })
  })

  it('reads a monitor run off its project, and a setup off the monitor\'s mark', () => {
    const run = job('monitor-run', { agent: 'monitor-proj-1' })
    expect(taskState(run, 'p1', on({ monitorRun: { status: 'running', session: { agent: 'monitor-proj-1' } } })).state).toBe('active')
    expect(taskState(run, 'p1', on({ monitorRun: { status: 'ok', session: { agent: 'monitor-proj-1' }, reportedAt: iso(T0 + 2 * MIN) } }))).toMatchObject({ state: 'finished', at: iso(T0 + 2 * MIN) })

    const setup = job('monitor-setup', { projectKey: '', agent: 'monitor-setup-mon-1' })
    expect(taskState(setup, 'p1', world({ monitorSetups: ['S1'] })).state).toBe('active')
    expect(taskState(setup, 'p1', world())).toMatchObject({ state: 'finished', human: true })
    expect(taskState(job('monitor-setup', { projectKey: '', agent: 'monitor-discover' }), 'p1', world()).state).toBe('unknown')
  })

  it('keeps a tour until it is posted, and a connect until its link lands', () => {
    expect(taskState(job('tour', { agent: 'tour-proj-1-x' }), 'p1', world({ tourAgents: ['tour-proj-1-x'] })).state).toBe('active')
    expect(taskState(job('tour', { agent: 'tour-proj-1-x' }), 'p1', world()).state).toBe('finished')

    const connect = job('worktree')
    expect(taskState(connect, 'p1', world()).state).toBe('unknown')
    // A link from before this session says nothing about it.
    expect(taskState(connect, 'p1', world({ connectedAt: { 'PROJ-1': iso(T0 - MIN) } })).state).toBe('unknown')
    expect(taskState(connect, 'p1', world({ connectedAt: { 'PROJ-1': iso(T0 + 2 * MIN) } }))).toMatchObject({ state: 'finished', at: iso(T0 + 2 * MIN) })
    // A kickoff or a fleet setup belongs to no project.
    expect(taskState(job('worktree', { projectKey: '' }), 'p1', world()).state).toBe('unknown')
  })

  it('never judges a review\'s sessions — the review watcher closes those', () => {
    for (const role of ['review', 'arch-review', 'review-triage', 'review-consensus', 'other', 'pr-assess']) {
      expect(taskState(job(role), 'p1', world()).state).toBe('unknown')
    }
  })
})

describe('advanceQuiet', () => {
  const k = quietKey('jticket', 'p1', 'S1')

  it('starts a clock when a pane is first seen quiet and keeps it while it stays so', () => {
    const a = advanceQuiet({}, [{ key: k, status: 'done' }], T0)
    expect(a).toEqual({ [k]: T0 })
    expect(advanceQuiet(a, [{ key: k, status: 'idle' }], T0 + 5 * MIN)).toEqual({ [k]: T0 })
  })

  it('drops the clock the moment the pane works or asks, so quiet starts over', () => {
    const a = advanceQuiet({}, [{ key: k, status: 'done' }], T0)
    for (const status of ['working', 'blocked']) expect(advanceQuiet(a, [{ key: k, status }], T0 + MIN)).toEqual({})
    const back = advanceQuiet(advanceQuiet(a, [{ key: k, status: 'working' }], T0 + MIN), [{ key: k, status: 'done' }], T0 + 2 * MIN)
    expect(back).toEqual({ [k]: T0 + 2 * MIN })
  })

  it('forgets a pane that is gone, and keys a new session in the same pane apart', () => {
    const a = advanceQuiet({}, [{ key: k, status: 'done' }], T0)
    expect(advanceQuiet(a, [], T0 + MIN)).toEqual({})
    const k2 = quietKey('jticket', 'p1', 'S2')
    expect(advanceQuiet(a, [{ key: k2, status: 'idle' }], T0 + MIN)).toEqual({ [k2]: T0 + MIN })
  })
})

describe('sweepVerdict', () => {
  const pane = (over: Partial<SweepPane> = {}): SweepPane => ({ session: 'jticket', paneId: 'p1', sessionId: 'S1', status: 'done', verified: true, ...over })
  const done = (over: Partial<Extract<TaskState, { state: 'finished' }>> = {}): TaskState => ({ state: 'finished', at: iso(T0 + 5 * MIN), human: false, what: 'TICK-1 is finished', ...over })
  const input = (over: Partial<SweepInput> = {}): SweepInput => ({
    pane: pane(),
    row: row(),
    task: done(),
    quietSince: T0 + 5 * MIN,
    reopened: false,
    dispatchSession: 'jticket',
    now: T0 + 5 * MIN + SWEEP_GRACE_MS,
    ...over,
  })

  it('closes a finished, quiet pane once the grace has passed — and not a second before', () => {
    expect(sweepVerdict(input())).toEqual({ action: 'close', reason: 'TICK-1 is finished and its session was quiet for 10 minutes' })
    const early = sweepVerdict(input({ now: T0 + 5 * MIN + SWEEP_GRACE_MS - 1 }))
    expect(early).toMatchObject({ action: 'keep', dueAt: T0 + 5 * MIN + SWEEP_GRACE_MS })
  })

  it('never closes a session whose ticket is still open, however long it has been stopped', () => {
    // Stopped for three hours waiting on a test run in the background.
    const v = sweepVerdict(input({ task: { state: 'active', why: 'TICK-1 is still open' }, quietSince: T0, now: T0 + 180 * MIN }))
    expect(v).toEqual({ action: 'keep', why: 'TICK-1 is still open' })
  })

  it('never closes a pane that is working or asking, even with its task finished long ago', () => {
    expect(sweepVerdict(input({ pane: pane({ status: 'working' }), quietSince: null, now: T0 + 600 * MIN }))).toEqual({ action: 'keep', why: 'it is still working' })
    expect(sweepVerdict(input({ pane: pane({ status: 'blocked' }), quietSince: null, now: T0 + 600 * MIN }))).toEqual({ action: 'keep', why: 'it is asking a question' })
  })

  it('runs the grace from the task finishing when the session went quiet before that', () => {
    // Quiet since T0 (waiting on its tests), the ticket closed at T0+40m: the grace starts there.
    const at = T0 + 40 * MIN
    const base = { quietSince: T0, task: done({ at: iso(at) }) }
    expect(sweepVerdict(input({ ...base, now: at + SWEEP_GRACE_MS - 1 })).action).toBe('keep')
    expect(sweepVerdict(input({ ...base, now: at + SWEEP_GRACE_MS })).action).toBe('close')
  })

  it('runs the grace from the pane going quiet when it worked on after its ticket closed', () => {
    const quietSince = T0 + 20 * MIN
    expect(sweepVerdict(input({ quietSince, now: quietSince + SWEEP_GRACE_MS - 1 })).action).toBe('keep')
    expect(sweepVerdict(input({ quietSince, now: quietSince + SWEEP_GRACE_MS })).action).toBe('close')
  })

  it('gives a pane the human works in thirty minutes of idle, not ten', () => {
    const task = done({ human: true })
    const quietSince = T0 + 5 * MIN
    expect(sweepVerdict(input({ task, quietSince, now: quietSince + SWEEP_GRACE_MS })).action).toBe('keep')
    expect(sweepVerdict(input({ task, quietSince, now: quietSince + SWEEP_HUMAN_IDLE_MS - 1 })).action).toBe('keep')
    expect(sweepVerdict(input({ task, quietSince, now: quietSince + SWEEP_HUMAN_IDLE_MS }))).toEqual({ action: 'close', reason: 'TICK-1 is finished and its session was quiet for 30 minutes' })
  })

  it('keeps a HITL pane whose ticket is still open, idle or not', () => {
    const v = sweepVerdict(input({ task: { state: 'active', why: 'TICK-1 is still open' }, quietSince: T0, now: T0 + 24 * 60 * MIN }))
    expect(v.action).toBe('keep')
  })

  it('waits out the grace from the dispatch when nothing says when the task finished', () => {
    const task = done({ at: '' })
    expect(sweepVerdict(input({ task, quietSince: T0 - 60 * MIN, now: T0 + SWEEP_GRACE_MS - 1 })).action).toBe('keep')
    expect(sweepVerdict(input({ task, quietSince: T0 - 60 * MIN, now: T0 + SWEEP_GRACE_MS })).action).toBe('close')
  })

  it('leaves alone what is not jTicket\'s to close', () => {
    const late = { now: T0 + 600 * MIN }
    expect(sweepVerdict(input({ ...late, row: null }))).toMatchObject({ action: 'keep', why: 'jTicket did not dispatch it' })
    expect(sweepVerdict(input({ ...late, row: row({ source: 'adopted' }) })).action).toBe('keep')
    expect(sweepVerdict(input({ ...late, reopened: true }))).toMatchObject({ action: 'keep', why: 'you reopened it — yours to close' })
    expect(sweepVerdict(input({ ...late, pane: pane({ verified: false }) })).action).toBe('keep')
    expect(sweepVerdict(input({ ...late, pane: pane({ session: 'default' }) })).action).toBe('keep')
    expect(sweepVerdict(input({ ...late, task: { state: 'unknown', why: 'a merge started by hand leaves no record of finishing' } }))).toEqual({ action: 'keep', why: 'a merge started by hand leaves no record of finishing' })
    expect(sweepVerdict(input({ ...late, task: null })).action).toBe('keep')
    expect(sweepVerdict(input({ ...late, quietSince: null })).action).toBe('keep')
  })
})

describe('withClosed', () => {
  const entry = (sessionId: string, at = iso(T0)): ClosedSession => ({ sessionId, paneId: 'p1', at, reason: 'r', role: 'implement', ticketKey: 'TICK-1', projectKey: 'PROJ-1' })

  it('keeps one entry per session — the latest close', () => {
    const log = withClosed(withClosed([], entry('A')), entry('B'))
    expect(withClosed(log, entry('A', iso(T0 + MIN))).map((c) => [c.sessionId, c.at])).toEqual([['B', iso(T0)], ['A', iso(T0 + MIN)]])
  })

  it('caps the log, dropping the oldest', () => {
    let log: ClosedSession[] = []
    for (let i = 0; i < CLOSED_LOG_MAX + 5; i++) log = withClosed(log, entry(`S${i}`))
    expect(log).toHaveLength(CLOSED_LOG_MAX)
    expect(log[0]!.sessionId).toBe('S5')
  })
})
