import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Project, Ticket } from '../app/composables/useTracker'
import {
  AGENT_GONE_MS,
  STALL_NUDGE_MS,
  coerceAutoLoop,
  humanWait,
  newAutoLoop,
  planStep,
  researchStep,
  retryStep,
  startQueueRun,
  withQueueHistory,
  type AutoLoop,
  type AutoStep,
  type AutoWorld,
  type AutoWorldTicket,
} from '../app/utils/autoLoop'
import { projectRun, runSource } from '../app/utils/projectRuns'
import { queueRunBodyProblem } from '../app/utils/queueRun'
import {
  RESEARCH_SESSIONS_MAX,
  dismissResearchFollowUps,
  lastResearchRun,
  researchRunBlocker,
  researchRunConfirm,
  researchRunEndText,
  researchRunPick,
  researchRunSummary,
  researchRunView,
  researchStandingStillText,
  type ResearchRunTicket,
} from '../app/utils/researchRun'
import { journalEvents } from '../app/utils/runJournal'
import { doneBlocker } from '../app/utils/projectDone'
import type { Store } from '../server/utils/store'

// Run research: a research project's one button. The run is auto mode with
// `research` set — the loop's own tick, queue and watchdog — over a ticket
// set frozen when it starts, 4 sessions at once, with nothing after it.

const AT = '2026-11-30T10:00:00.000Z'
const LATER = '2026-11-30T10:30:00.000Z'
const END = '2026-11-30T11:00:00.000Z'
const KEYS = ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6']

function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: false, blockers: [], claimed: false, ...patch }
}
/** A world with no integration branch — a research project has none. */
function world(tickets: AutoWorldTicket[], patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets, prs: [], tip: null, review: null, now: Date.parse(AT), ...patch }
}
const run = (keys: string[] = KEYS, patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...startQueueRun('research', null, keys, AT), ...patch })
/** `state` after the engine applied a dispatch step: each key claimed, as dispatchTickets does. */
const dispatched = (state: AutoLoop, keys: string[], at = AT): AutoLoop => ({ ...state, dispatched: { ...state.dispatched, ...Object.fromEntries(keys.map((k) => [k, at])) } })
const working = (key: string) => t(key, { status: 'in_progress', frontier: false, claimed: true })
const done = (key: string) => t(key, { status: 'done', frontier: false })

describe('starting a research run', () => {
  it('is auto mode on, already in its one phase, over the set it was given — in key order', () => {
    const state = startQueueRun('research', null, ['T-10', 'T-2', 'T-9'], AT)
    expect(state).toMatchObject({ enabled: true, queue: 'research', phase: 'implementing', tickets: ['T-2', 'T-9', 'T-10'], stopRequested: false, plan: null, ended: null })
    expect(state.orchestration.mode).toBe('sessions')
    expect(state.loopStartedAt).toBe(AT)
  })

  it('numbers itself after the project\'s last run and never inherits an orchestrated setting', () => {
    const prev = withQueueHistory(run(['T-1']), END)
    const next = startQueueRun('research', { ...prev, enabled: false, orchestration: { ...prev.orchestration, mode: 'orchestrated' } }, ['T-7'], LATER)
    expect(next.loop).toBe(2)
    expect(next.orchestration.mode).toBe('sessions')
    expect(next.history).toHaveLength(1)
  })

  it('survives the store round trip as a research run', () => {
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(run())))?.queue).toBe('research')
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(newAutoLoop(AT))))?.queue).toBeNull()
  })

  it('loads a run and its history stored with the old research boolean as the same kind', () => {
    const { queue: _q, ...stored } = JSON.parse(JSON.stringify(run()))
    const old = coerceAutoLoop({ ...stored, research: true, history: [{ loop: 1, tickets: ['T-1'], fixTickets: [], research: true, reviewKey: null, startedAt: AT, endedAt: END }] })!
    expect(old.queue).toBe('research')
    expect(old.history[0]).toEqual({ loop: 1, tickets: ['T-1'], fixTickets: [], queue: 'research', reviewKey: null, startedAt: AT, endedAt: END })
    // `queue` names the kind when present; with neither, it is no queue run.
    expect(coerceAutoLoop({ ...stored, queue: 'figure-out', research: true })!.queue).toBe('figure-out')
    expect(coerceAutoLoop({ ...stored, queue: 'bogus' })!.queue).toBeNull()
    // An ended run stored the old way still reads as the last research run.
    const ended = coerceAutoLoop({ ...stored, enabled: false, research: false, history: [{ loop: 1, tickets: ['T-1'], fixTickets: [], research: true, reviewKey: null, startedAt: AT, endedAt: END }] })
    expect(lastResearchRun(ended, [])).toMatchObject({ n: 1, tickets: ['T-1'] })
  })

  it('takes every open ticket that is this machine\'s to run, in key order', () => {
    const picked = researchRunPick([
      { key: 'T-10', status: 'todo', ours: true },
      { key: 'T-2', status: 'in_progress', ours: true },
      { key: 'T-3', status: 'done', ours: true },
      { key: 'T-4', status: 'merged', ours: true },
      { key: 'T-5', status: 'todo', ours: false },
      { key: 'T-9', status: 'todo', ours: true },
    ])
    expect(picked).toEqual(['T-2', 'T-9', 'T-10'])
  })
})

describe('researchStep — the queue', () => {
  it('holds the run to four sessions: 6 open tickets dispatch 4, in key order', () => {
    expect(RESEARCH_SESSIONS_MAX).toBe(4)
    const step = planStep(run(), world(KEYS.map((k) => t(k))))
    expect(step).toEqual({ kind: 'dispatchTickets', keys: ['T-1', 'T-2', 'T-3', 'T-4'] })
  })

  it('queues the rest while four are in flight, and says so', () => {
    const state = dispatched(run(), ['T-1', 'T-2', 'T-3', 'T-4'])
    const step = planStep(state, world([...['T-1', 'T-2', 'T-3', 'T-4'].map(working), t('T-5'), t('T-6')]))
    expect(step).toMatchObject({ kind: 'wait', pending: KEYS })
    expect((step as Extract<AutoStep, { kind: 'wait' }>).note).toBe('T-5, T-6 queued — start as a session frees')
  })

  it('starts the 5th and then the 6th, in key order, as sessions finish', () => {
    let state = dispatched(run(), ['T-1', 'T-2', 'T-3', 'T-4'])
    // One session finishes: one slot, and the next in key order takes it.
    let step = planStep(state, world([working('T-1'), done('T-2'), working('T-3'), working('T-4'), t('T-5'), t('T-6')]))
    expect(step).toEqual({ kind: 'dispatchTickets', keys: ['T-5'] })
    state = dispatched(state, ['T-5'])
    // Nothing more until another one finishes.
    expect(planStep(state, world([working('T-1'), done('T-2'), working('T-3'), working('T-4'), working('T-5'), t('T-6')])).kind).toBe('wait')
    step = planStep(state, world([working('T-1'), done('T-2'), working('T-3'), done('T-4'), working('T-5'), t('T-6')]))
    expect(step).toEqual({ kind: 'dispatchTickets', keys: ['T-6'] })
  })

  it('orders the queue by ticket number, not by string', () => {
    const state = run(['T-9', 'T-10', 'T-11', 'T-12', 'T-100', 'T-13'])
    expect(planStep(state, world(state.tickets.map((k) => t(k))))).toEqual({ kind: 'dispatchTickets', keys: ['T-9', 'T-10', 'T-11', 'T-12'] })
  })

  it('never dispatches a HITL or paused ticket of its set — it waits on it, and the page is told', () => {
    const state = run(['T-1', 'T-2'])
    const tickets = [t('T-1', { hitl: true }), t('T-2')]
    expect(planStep(state, world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
    const after = dispatched(state, ['T-2'])
    const waiting = planStep(after, world([t('T-1', { hitl: true }), done('T-2')]))
    expect(waiting).toMatchObject({ kind: 'wait', pending: ['T-1'], note: 'waiting on you for T-1 (HITL or paused)' })
    expect(humanWait(after, [t('T-1', { hitl: true }), done('T-2')])).toEqual({ tickets: ['T-1'], only: true })
  })

  it('holds a blocked or already-claimed ticket until it is free, and lets a later one go first', () => {
    const state = run(['T-1', 'T-2', 'T-3'])
    const tickets = [t('T-1', { frontier: false }), t('T-2', { status: 'in_progress', frontier: false, claimed: true }), t('T-3')]
    expect(planStep(state, world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-3'] })
    const after = dispatched(state, ['T-3'])
    expect(planStep(after, world([tickets[0]!, tickets[1]!, working('T-3')]))).toMatchObject({ kind: 'wait', note: 'T-1, T-2 are blocked or already claimed — dispatched once free' })
    // Its blocker lands: it is on the frontier now, and a session is free.
    expect(planStep(after, world([t('T-1'), tickets[1]!, working('T-3')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-1'] })
  })

  it('stays out of the way of a pause until it is retried, and a retry hands unclaimed tickets out again', () => {
    const paused = dispatched(run(['T-1', 'T-2']), ['T-1'])
    const state: AutoLoop = { ...paused, paused: { reason: 'dispatch-failed', detail: 'T-2: herdr is not running', at: AT } }
    const tickets = [t('T-1'), t('T-2')]
    expect(planStep(state, world(tickets))).toMatchObject({ kind: 'wait', note: 'T-2: herdr is not running' })
    // T-1 was claimed by the run but its session never started (still todo, unassigned): it goes out again.
    const retried = retryStep(state, { tickets }, LATER)
    expect(retried.paused).toBeNull()
    expect(planStep(retried, world(tickets))).toEqual({ kind: 'dispatchTickets', keys: ['T-1', 'T-2'] })
  })
})

describe('researchStep — a pause holds the queue, nothing else', () => {
  const paused = (state: AutoLoop): AutoLoop => ({ ...state, paused: { reason: 'dispatch-failed', detail: 'T-3: herdr is not running', at: AT } })

  it('still watches the sessions already out', () => {
    const state = paused(dispatched(run(['T-1', 'T-2', 'T-3']), ['T-1', 'T-2']))
    const step = planStep(state, world([working('T-1'), working('T-2'), t('T-3')], { agents: { 'T-1': 'stopped' } }))
    expect(step).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
  })

  it('can still be stopped: with nothing in flight the run ends', () => {
    const state = { ...paused(run(['T-1', 'T-2'])), stopRequested: true }
    expect(planStep(state, world([t('T-1'), t('T-2')]))).toEqual({ kind: 'turnOff' })
  })

  it('still ends once every ticket is finished', () => {
    const state = paused(dispatched(run(['T-1']), ['T-1']))
    expect(planStep(state, world([done('T-1')]))).toEqual({ kind: 'complete' })
  })
})

describe('researchStep — the frozen ticket set', () => {
  it('never dispatches a ticket filed after the run started, even with sessions free', () => {
    const state = dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2'])
    // T-7 is a follow-up an agent filed mid-run: open, on the frontier, two sessions free.
    const step = planStep(state, world([working('T-1'), working('T-2'), t('T-7')]))
    expect(step).toMatchObject({ kind: 'wait', pending: ['T-1', 'T-2'] })
    expect(state.tickets).toEqual(['T-1', 'T-2'])
  })

  it('reads the world only for its own tickets from the first tick on', () => {
    const state = run(['T-2'])
    expect(planStep(state, world([t('T-1'), t('T-2'), t('T-3')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
  })

  it('ends with the follow-up still open: it was never the run\'s to finish', () => {
    const state = dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2'])
    expect(planStep(state, world([done('T-1'), done('T-2'), t('T-7'), t('T-8')]))).toEqual({ kind: 'complete' })
  })
})

describe('researchStep — the end of the run', () => {
  it('ends once every one of its tickets is finished, and nothing follows', () => {
    const state = dispatched(run(), KEYS)
    const allDone = world(KEYS.map((k) => t(k, { status: k === 'T-3' ? 'merged' : 'done', frontier: false })))
    // Not a merge, a review, an outcome report or another loop — the run is over.
    expect(planStep(state, allDone)).toEqual({ kind: 'complete' })
  })

  it('does not end while one of its tickets is open, whoever is working it', () => {
    const state = dispatched(run(['T-1', 'T-2']), ['T-1'])
    // T-2 was already in progress by hand when the run started: waited on, not started twice.
    const step = planStep(state, world([done('T-1'), t('T-2', { status: 'in_progress', frontier: false, claimed: true })]))
    expect(step).toMatchObject({ kind: 'wait', pending: ['T-2'] })
  })

  it('counts a ticket deleted mid-run as finished', () => {
    const state = dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2'])
    expect(planStep(state, world([done('T-1')]))).toEqual({ kind: 'complete' })
  })

  it('needs no integration branch, and looks for no PR', () => {
    const state = dispatched(run(['T-1']), ['T-1'])
    const step = planStep(state, world([done('T-1')], { tip: null, prs: [{ key: 'PR-1', ticketKey: 'T-1', status: 'open' }] }))
    expect(step).toEqual({ kind: 'complete' })
  })

  it('leaves a history record of the set it ran over, marked as research', () => {
    const state = { ...dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2']), forced: ['T-2'] }
    const closed = withQueueHistory(state, END)
    expect(closed.history).toEqual([{ loop: 1, tickets: ['T-1', 'T-2'], fixTickets: [], forced: ['T-2'], queue: 'research', reviewKey: null, startedAt: AT, endedAt: END }])
    // Any other run is left as it is.
    const plain = { ...newAutoLoop(AT), enabled: true }
    expect(withQueueHistory(plain, END)).toBe(plain)
  })
})

describe('researchStep — Stop', () => {
  it('starts no further ticket, even with sessions free', () => {
    const state = { ...dispatched(run(), ['T-1', 'T-2']), stopRequested: true }
    const step = planStep(state, world([working('T-1'), working('T-2'), t('T-3'), t('T-4'), t('T-5'), t('T-6')]))
    expect(step).toMatchObject({ kind: 'wait', pending: ['T-1', 'T-2'] })
    expect((step as Extract<AutoStep, { kind: 'wait' }>).note).toContain('no further ticket starts')
  })

  it('leaves the sessions in flight alone and ends once they have finished', () => {
    const state = { ...dispatched(run(), ['T-1', 'T-2']), stopRequested: true }
    const rest = [t('T-3'), t('T-4'), t('T-5'), t('T-6')]
    expect(planStep(state, world([done('T-1'), working('T-2'), ...rest])).kind).toBe('wait')
    expect(planStep(state, world([done('T-1'), done('T-2'), ...rest]))).toEqual({ kind: 'turnOff' })
  })

  it('ends at once when nothing is in flight — HITL tickets the run was waiting on are not its sessions', () => {
    const state = { ...run(['T-1', 'T-2']), stopRequested: true }
    expect(planStep(state, world([t('T-1', { hitl: true }), t('T-2')]))).toEqual({ kind: 'turnOff' })
  })

  it('still watches the sessions it has out', () => {
    const state = { ...dispatched(run(['T-1', 'T-2']), ['T-1']), stopRequested: true }
    const step = planStep(state, world([working('T-1'), t('T-2')], { agents: { 'T-1': 'stopped' } }))
    expect(step).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
  })
})

describe('researchStep — the watchdog is the loop\'s own', () => {
  const state = dispatched(run(['T-1']), ['T-1'])
  const now = Date.parse(AT)

  it('notes a stopped session, then checks in with it after the stall limit and again each time it passes', () => {
    expect(planStep(state, world([working('T-1')], { agents: { 'T-1': 'stopped' } }))).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
    const watched = { ...state, watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    expect(planStep(watched, world([working('T-1')], { agents: { 'T-1': 'stopped' }, now: now + STALL_NUDGE_MS - 1 })).kind).toBe('wait')
    expect(planStep(watched, world([working('T-1')], { agents: { 'T-1': 'stopped' }, now: now + STALL_NUDGE_MS }))).toEqual({ kind: 'nudge', key: 'T-1' })
  })

  it('never closes the ticket of a session that is still there', () => {
    const watched = { ...state, watch: { 'T-1': { stoppedSince: AT, nudgedAt: new Date(now + STALL_NUDGE_MS).toISOString() } } }
    const step = planStep(watched, world([working('T-1')], { agents: { 'T-1': 'stopped' }, now: now + STALL_NUDGE_MS + 60_000 }))
    expect(step.kind).toBe('wait')
  })

  it('deals with a ticket only once its session is gone', () => {
    const watched = { ...state, watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    expect(planStep(watched, world([working('T-1')], { agents: { 'T-1': 'gone' }, now: now + AGENT_GONE_MS - 1 })).kind).toBe('wait')
    expect(planStep(watched, world([working('T-1')], { agents: { 'T-1': 'gone' }, now: now + AGENT_GONE_MS }))).toMatchObject({ kind: 'forceClose', key: 'T-1' })
  })

  it('leaves alone a ticket it did not start, and one herdr says nothing about', () => {
    const mixed = dispatched(run(['T-1', 'T-2']), ['T-1'])
    const step = planStep(mixed, world([working('T-1'), t('T-2', { status: 'in_progress', frontier: false, claimed: true })], { agents: { 'T-2': 'gone' } }))
    expect(step.kind).toBe('wait')
  })

  it('is what planStep answers for a research run, whatever else the state says', () => {
    const w = world([working('T-1')])
    expect(planStep(state, w)).toEqual(researchStep(state, w))
  })
})

describe('researchRunBlocker — who may press Run research', () => {
  const research = { key: 'PROJ-9', mode: 'research', repo: '/code/shop', auto: null, share: null }

  it('lets a research project with an open ticket start', () => {
    expect(researchRunBlocker(research, 'research', 6, 6)).toBeNull()
  })

  it.each(['standard', 'plan', 'predeploy', 'prreview', 'planreview', 'monitor', 'todo'])('refuses a %s project', (mode) => {
    expect(researchRunBlocker({ ...research, mode }, mode, 3, 3)).toContain('PROJ-9 is a')
  })

  it('refuses a second run while one is on', () => {
    expect(researchRunBlocker({ ...research, auto: { enabled: true } }, 'research', 3, 3)).toContain('already on')
  })

  it('refuses with no open ticket, and says so', () => {
    expect(researchRunBlocker(research, 'research', 0, 0)).toBe('PROJ-9 has no open ticket — there is nothing to research')
  })

  it('refuses when no open ticket is this machine\'s, a project with no repo, and the peer\'s side of a share', () => {
    expect(researchRunBlocker(research, 'research', 2, 0)).toContain('other side of the share')
    expect(researchRunBlocker({ ...research, repo: '' }, 'research', 2, 2)).toContain('no repo')
    expect(researchRunBlocker({ ...research, share: { side: 'joiner' } }, 'research', 2, 2)).toContain('shared with you')
  })

  it('words the confirmation around the four-session cap', () => {
    expect(researchRunConfirm('PROJ-9', 6)).toContain('4 at once, the other 2 queued in key order')
    expect(researchRunConfirm('PROJ-9', 1)).toContain('over its 1 open ticket?')
    expect(researchRunConfirm('PROJ-9', 3)).not.toContain('queued in key order')
  })

  it('names the research run when Mark done is refused during one', () => {
    expect(doneBlocker({ key: 'PROJ-9', mode: 'research', auto: { enabled: true } })).toContain('research run is on')
  })
})

describe('queueRunBodyProblem (Run research\'s calls) — only an empty body starts a run', () => {
  const calls = ['stop', 'retry', 'dismiss'] as const
  it.each([undefined, null, '', {}, { stop: true }, { stop: false }, { retry: true }, { dismiss: true }])('accepts %j', (body) => {
    expect(queueRunBodyProblem(body, calls)).toBeNull()
  })

  it.each([
    [{ stop: 'true' }, 'stop must be true or false'],
    [{ retry: false }, 'retry must be true'],
    [{ dismiss: 1 }, 'dismiss must be true'],
    [{ stopp: true }, 'unknown field stopp'],
    [{ stop: true, retry: true }, 'one of stop, retry and dismiss at a time'],
    ['{stop: true', 'must be a JSON object'],
    [[], 'must be a JSON object'],
  ])('refuses %j rather than starting a run', (body, why) => {
    expect(queueRunBodyProblem(body, calls)).toContain(why)
  })

  it('words its refusals as Run research always has', () => {
    expect(queueRunBodyProblem([], calls)).toBe('the body must be a JSON object: {} to start, {stop: true|false}, {retry: true} or {dismiss: true}')
    expect(queueRunBodyProblem({ go: 1 }, calls)).toBe('unknown field go — send {} to start, {stop: true|false}, {retry: true} or {dismiss: true}')
    expect(queueRunBodyProblem({ stop: true, retry: true }, calls)).toBe('send one of stop, retry and dismiss at a time (got stop, retry)')
  })
})

describe('researchRunView — what the strip shows', () => {
  const rt = (key: string, patch: Partial<ResearchRunTicket> = {}): ResearchRunTicket => ({ key, status: 'todo', hitl: false, frontier: true, createdAt: '2026-11-30T09:00:00.000Z', ...patch })
  const flying = (key: string) => rt(key, { status: 'in_progress', frontier: false })

  it('is null with no research run on', () => {
    expect(researchRunView(null, [])).toBeNull()
    expect(researchRunView({ ...newAutoLoop(AT), enabled: true }, [])).toBeNull()
    expect(researchRunView({ ...run(), enabled: false }, [])).toBeNull()
  })

  it('counts finished, in flight and queued, and flags a stopped session', () => {
    const state: AutoLoop = {
      ...dispatched(run(), ['T-1', 'T-2', 'T-3', 'T-4', 'T-5']),
      watch: { 'T-3': { stoppedSince: LATER, nudgedAt: '' }, 'T-4': { stoppedSince: '', nudgedAt: '' } },
    }
    const view = researchRunView(state, [rt('T-1', { status: 'done', frontier: false }), flying('T-2'), flying('T-3'), flying('T-4'), flying('T-5'), rt('T-6')])!
    expect(view.finished).toEqual(['T-1'])
    expect(view.inFlight.map((f) => f.key)).toEqual(['T-2', 'T-3', 'T-4', 'T-5'])
    expect(view.inFlight.filter((f) => f.stopped)).toEqual([{ key: 'T-3', since: AT, stopped: true, stoppedSince: LATER, nudgedAt: '' }])
    expect(view.queued).toEqual(['T-6'])
    expect(view).toMatchObject({ max: 4, stopping: false, startedAt: AT, held: [], waiting: [], paused: null })
    expect(researchRunSummary(view)).toBe('1 of 6 finished · 4 in flight · 1 queued')
    // The Running card's line: no finished count (the card shows it apart), the stopped session flagged.
    expect(researchRunSummary(view, 'card')).toBe('4 sessions in flight (1 stopped), 1 queued')
  })

  it('tells queued from held from waiting on the operator', () => {
    const state = dispatched(run(['T-1', 'T-2', 'T-3', 'T-4']), ['T-1'])
    const view = researchRunView(state, [flying('T-1'), rt('T-2', { frontier: false }), rt('T-3', { hitl: true }), rt('T-4')])!
    expect(view.queued).toEqual(['T-4'])
    expect(view.held).toEqual(['T-2'])
    expect(view.waiting).toEqual(['T-3'])
    expect(researchRunSummary(view)).toBe('0 of 4 finished · 1 in flight · 1 queued · 1 blocked or claimed · 1 waiting on you')
    expect(researchRunSummary(view, 'card')).toBe('1 session in flight, 1 queued, 1 blocked or claimed, 1 waiting on you')
  })

  it('says when the run stands still: what is left waits on a ticket it does not run', () => {
    // T-1's session was gone: the run closed it, and T-2 is now blocked by the carryover (not in the set).
    const state = { ...dispatched(run(['T-1', 'T-2']), ['T-1']), forced: ['T-1'] }
    const view = researchRunView(state, [rt('T-1', { status: 'done', frontier: false }), rt('T-2', { frontier: false }), rt('T-50', { createdAt: LATER })])!
    expect(view).toMatchObject({ held: ['T-2'], standingStill: ['T-2'], needsYou: true })
    expect(researchStandingStillText(view)).toContain('T-2 is blocked by a ticket this run doesn\'t run')
    expect(researchStandingStillText(view)).toContain('Stop the run')
  })

  it('is not standing still while anything can still move', () => {
    const blocked = rt('T-2', { frontier: false })
    // A session is in flight (it may be the blocker).
    expect(researchRunView(dispatched(run(['T-1', 'T-2']), ['T-1']), [flying('T-1'), blocked])).toMatchObject({ standingStill: [], needsYou: false })
    // Somebody is working the held ticket by hand.
    expect(researchRunView(run(['T-2']), [rt('T-2', { status: 'in_progress', frontier: false })])).toMatchObject({ held: ['T-2'], standingStill: [], needsYou: false })
    // A ticket is queued.
    expect(researchRunView(run(['T-1', 'T-2']), [rt('T-1'), blocked])).toMatchObject({ standingStill: [], needsYou: false })
  })

  it('needs the operator when it is paused, or when only HITL tickets are left to move it', () => {
    const hitl = rt('T-1', { hitl: true })
    expect(researchRunView(run(['T-1', 'T-2']), [hitl, rt('T-2', { frontier: false })])).toMatchObject({ waiting: ['T-1'], held: ['T-2'], standingStill: [], needsYou: true })
    expect(researchRunView(dispatched(run(['T-1', 'T-2']), ['T-2']), [hitl, flying('T-2')])!.needsYou).toBe(false)
    const paused = { ...run(['T-1']), paused: { reason: 'dispatch-failed' as const, detail: 'herdr is not running', at: AT } }
    expect(researchRunView(paused, [rt('T-1')])!.needsYou).toBe(true)
  })

  it('leaves a ticket filed during the run out of every count', () => {
    const state = dispatched(run(['T-1']), ['T-1'])
    const view = researchRunView(state, [flying('T-1'), rt('T-7', { createdAt: LATER })])!
    expect(view.tickets).toEqual(['T-1'])
    expect([...view.queued, ...view.held, ...view.waiting]).toEqual([])
  })

  it('says what a stopping run will not start', () => {
    const state = { ...dispatched(run(), ['T-1', 'T-2']), stopRequested: true }
    const view = researchRunView(state, [flying('T-1'), flying('T-2'), rt('T-3'), rt('T-4'), rt('T-5'), rt('T-6')])!
    expect(view.stopping).toBe(true)
    expect(researchRunSummary(view)).toBe('0 of 6 finished · 2 in flight · 4 not started')
    expect(researchRunSummary(view, 'card')).toBe('2 sessions in flight, 4 not started')
  })
})

describe('the run that ended — follow-ups wait for the operator', () => {
  const rt = (key: string, patch: Partial<ResearchRunTicket> = {}): ResearchRunTicket => ({ key, status: 'done', hitl: false, frontier: false, createdAt: '2026-11-30T09:00:00.000Z', ...patch })
  const ended = (reason: 'complete' | 'stopped' | 'turned-off' = 'complete'): AutoLoop => {
    const closed = withQueueHistory(dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2']), END)
    return { ...newAutoLoop(END, closed), enabled: false, ended: { reason, at: END } }
  }

  it('is null while a run is on and before the first one', () => {
    expect(lastResearchRun(run(), [])).toBeNull()
    expect(lastResearchRun(null, [])).toBeNull()
    expect(lastResearchRun(newAutoLoop(AT), [])).toBeNull()
  })

  it('names the open tickets filed while it was on — and only those', () => {
    const last = lastResearchRun(ended(), [
      rt('T-1'),
      rt('T-2'),
      rt('T-7', { status: 'todo', createdAt: LATER }),
      rt('T-8', { status: 'done', createdAt: LATER }),
      rt('T-9', { status: 'todo', createdAt: '2026-11-30T11:30:00.000Z' }),
      rt('T-10', { status: 'todo', createdAt: '2026-11-30T09:30:00.000Z' }),
    ])!
    expect(last.followUps).toEqual(['T-7'])
    expect(last).toMatchObject({ n: 1, reason: 'complete', finished: ['T-1', 'T-2'], unfinished: [], needsYou: true, dismissed: false })
    expect(researchRunEndText(last)).toBe('Finished — all 2 tickets')
  })

  it('asks for nothing when no ticket was filed during it', () => {
    expect(lastResearchRun(ended(), [rt('T-1'), rt('T-2')])).toMatchObject({ followUps: [], needsYou: false })
  })

  it('stops asking once dismissed, and a second dismiss changes nothing', () => {
    const tickets = [rt('T-1'), rt('T-2'), rt('T-7', { status: 'todo', createdAt: LATER })]
    const seen = dismissResearchFollowUps(ended(), LATER)
    expect(lastResearchRun(seen, tickets)).toMatchObject({ followUps: ['T-7'], dismissed: true, needsYou: false })
    expect(dismissResearchFollowUps(seen, END)).toBe(seen)
  })

  it('says how a stopped run ended, with what it left open', () => {
    const last = lastResearchRun(ended('stopped'), [rt('T-1'), rt('T-2', { status: 'todo' })])!
    expect(last.unfinished).toEqual(['T-2'])
    expect(researchRunEndText(last)).toBe('Stopped where you asked — 1 of 2 finished')
  })
})

describe('the Running page — a research project as a run', () => {
  const ticket = (key: string, over: Partial<Ticket> = {}): Ticket => ({
    id: key.toLowerCase(),
    key,
    title: `Research ${key}`,
    description: '',
    acceptanceCriteria: [],
    type: 'research',
    status: 'todo',
    projectId: 'p9',
    assignee: '',
    labels: ['afk'],
    resolution: '',
    blockedBy: [],
    comments: [],
    branch: '',
    prompt: '',
    promptMode: '',
    completedAt: null,
    pickedUpAt: null,
    origin: '',
    owner: '',
    transfer: '',
    transferAt: '',
    createdAt: '2026-11-30T09:00:00.000Z',
    updatedAt: AT,
    ...over,
  } as Ticket)
  const project = (auto: AutoLoop | null, over: Partial<Project> = {}): Project => ({
    id: 'p9',
    key: 'PROJ-9',
    title: 'Rate limits',
    description: '',
    mode: 'research',
    repo: '~/code/shop',
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: 0,
    hidden: false,
    share: null,
    prompts: {},
    createdAt: AT,
    updatedAt: AT,
    auto,
    ...over,
  } as Project)

  it('has a card while its run is on: finished, in flight, queued — a stopped session flagged', () => {
    const state: AutoLoop = { ...dispatched(run(['T-1', 'T-2', 'T-3']), ['T-1', 'T-2']), watch: { 'T-2': { stoppedSince: LATER, nudgedAt: '' } } }
    const tickets = [ticket('T-1', { status: 'done' }), ticket('T-2', { status: 'in_progress' }), ticket('T-3')]
    const card = projectRun(project(state), tickets, [])!
    expect(card).toMatchObject({ kind: 'research', kindLabel: 'Research run', where: '1 of 3 finished', phaseLabel: 'Researching', needsYou: false, track: [], prs: [] })
    expect(card.inFlight.map((f) => [f.ticket.key, f.state])).toEqual([['T-2', 'stopped']])
    expect(card.queued.map((q) => q.ticket.key)).toEqual(['T-3'])
    expect(card.doing).toContain('1 session in flight (1 stopped), 1 queued')
  })

  it('says it is stopping once Stop was pressed', () => {
    const state = { ...dispatched(run(['T-1', 'T-2']), ['T-1']), stopRequested: true }
    const card = projectRun(project(state), [ticket('T-1', { status: 'in_progress' }), ticket('T-2')], [])!
    expect(card).toMatchObject({ phaseLabel: 'Stopping', stopRequested: true })
    expect(card.doing).toContain('1 not started')
  })

  it('is flagged as waiting on the operator once the run has ended with tickets filed during it', () => {
    const closed = withQueueHistory(dispatched(run(['T-1']), ['T-1']), END)
    const off: AutoLoop = { ...newAutoLoop(END, closed), enabled: false, ended: { reason: 'complete', at: END } }
    const tickets = [ticket('T-1', { status: 'done' }), ticket('T-7', { createdAt: LATER })]
    expect(runSource(project(off), tickets)).toMatchObject({ kind: 'research-ended' })
    const card = projectRun(project(off), tickets, [])!
    expect(card).toMatchObject({ kind: 'research', phaseLabel: 'Run ended', needsYou: true, followUps: ['T-7'] })
    expect(card.attention).toMatchObject({ kind: 'follow-ups', title: '1 ticket filed during the run', blocking: true })
    // Dismissed, pruned, or with nothing filed: no card.
    expect(projectRun(project(dismissResearchFollowUps(off, END)), tickets, [])).toBeNull()
    expect(projectRun(project(off), [ticket('T-1', { status: 'done' })], [])).toBeNull()
    expect(projectRun(project(off), [ticket('T-1', { status: 'done' }), ticket('T-7', { createdAt: LATER, status: 'done' })], [])).toBeNull()
  })

  it('counts as the strip does: a blocked ticket is not queued, and a run with nothing left to start is flagged', () => {
    const state = { ...dispatched(run(['T-1', 'T-2']), ['T-1']), forced: ['T-1'] }
    const carry = ticket('T-50', { id: 't50', createdAt: LATER })
    const tickets = [ticket('T-1', { status: 'done' }), ticket('T-2', { blockedBy: ['t50'] }), carry]
    const card = projectRun(project(state), tickets, [])!
    expect(card.queued).toEqual([])
    expect(card.attention).toMatchObject({ kind: 'standing-still', title: 'Standing still', blocking: true })
    expect(card.needsYou).toBe(true)
    expect(card.doing).toContain('0 queued, 1 blocked or claimed')
  })

  it('is waiting on the operator when a HITL ticket is all that can move it, even with a ticket blocked behind it', () => {
    const tickets = [ticket('T-1', { labels: ['hitl'] }), ticket('T-2', { blockedBy: ['t-1'] })]
    const card = projectRun(project(run(['T-1', 'T-2'])), tickets, [])!
    expect(card.attention).toMatchObject({ kind: 'hitl', blocking: true })
    expect(card.needsYou).toBe(true)
    expect(card.waiting.map((w) => w.ticket.key)).toEqual(['T-1'])
  })

  it('asks nothing of the operator about a project they marked done', () => {
    const closed = withQueueHistory(dispatched(run(['T-1']), ['T-1']), END)
    const off: AutoLoop = { ...newAutoLoop(END, closed), enabled: false, ended: { reason: 'complete', at: END } }
    const tickets = [ticket('T-1', { status: 'done' }), ticket('T-7', { createdAt: LATER })]
    expect(projectRun(project(off, { doneAt: END } as Partial<Project>), tickets, [])).toBeNull()
  })

  it('has no card before its first run', () => {
    expect(projectRun(project(null), [ticket('T-1')], [])).toBeNull()
  })
})

describe('the run journal — a research run is a run', () => {
  it('journals its start with the frozen set, its dispatches, and its end with no push', () => {
    const started = run(['T-1', 'T-2'])
    const first = journalEvents(null, started, AT)
    expect(first.map((e) => e.kind)).toEqual(['run-started'])
    expect(first[0]).toMatchObject({ detail: 'research', data: { kind: 'research', tickets: ['T-1', 'T-2'] } })

    const out = { ...dispatched(started, ['T-1']), agents: { 'T-1': 'tick-1' } }
    expect(journalEvents(started, out, AT)).toMatchObject([{ kind: 'dispatched', ticket: 'T-1' }])

    const off: AutoLoop = { ...newAutoLoop(END, withQueueHistory(out, END)), enabled: false, ended: { reason: 'complete', at: END }, shipped: null }
    const last = journalEvents(out, off, END)
    expect(last.map((e) => e.kind)).toEqual(['loop-finished', 'run-ended'])
    expect(last[1]).toMatchObject({ detail: 'complete' })
  })
})

describe('server — starting, stopping and reading a run', () => {
  let api: typeof import('../server/utils/researchRun')
  let engine: typeof import('../server/utils/autoLoop')
  beforeAll(async () => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    api = await import('../server/utils/researchRun')
    engine = await import('../server/utils/autoLoop')
  })
  const stubCreateError = () => vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    stubCreateError()
  })

  const statusOf = (fn: () => unknown) => {
    try {
      fn()
    } catch (err) {
      return [(err as { statusCode?: number }).statusCode, (err as Error).message]
    }
    return [200, '']
  }
  const tk = (key: string, over: Record<string, unknown> = {}) => ({
    id: key.toLowerCase(), key, title: key, projectId: 'p-r', status: 'todo', assignee: '', labels: ['afk'], blockedBy: [], owner: '', origin: '', transfer: '', plannedFor: null, createdAt: '2026-11-30T09:00:00.000Z', ...over,
  })
  function fixture(tickets = KEYS.map((k) => tk(k)), mode = 'research') {
    const project = { id: 'p-r', key: 'PROJ-9', title: 'Rate limits', mode, repo: '/code/shop', integrationBranch: '', share: null, auto: null, updatedAt: AT } as unknown as Store['projects'][number]
    const store = { projects: [project], tickets, prs: [], docs: [] } as unknown as Store
    return { store, project }
  }

  it('starts a run over every open ticket, the set fixed at the press', () => {
    const { store, project } = fixture([tk('T-10'), tk('T-2'), tk('T-3', { status: 'done' }), tk('T-4', { status: 'in_progress', assignee: 'claude' })])
    const auto = api.startResearch(store, project)
    expect(auto).toMatchObject({ enabled: true, queue: 'research', phase: 'implementing', tickets: ['T-2', 'T-4', 'T-10'] })
    expect(project.auto).toBe(auto)
    // A ticket filed now is not in it.
    store.tickets.push(tk('T-11') as never)
    expect(project.auto!.tickets).toEqual(['T-2', 'T-4', 'T-10'])
    expect(api.readResearchRun(store, project).run).toMatchObject({ tickets: ['T-2', 'T-4', 'T-10'], finished: [], queued: ['T-2', 'T-10'], held: ['T-4'] })
  })

  it('dispatches an AFK "Figure out: …" ticket — a question to research, not the human\'s work', () => {
    const { store, project } = fixture([tk('T-1', { title: 'Figure out: pricing model' }), tk('T-2', { title: 'Figure out: the tiers', labels: ['hitl'] })])
    const state = api.startResearch(store, project)
    const seen = engine.storeWorld(store, project).tickets
    expect(seen.map((x) => [x.key, x.hitl])).toEqual([['T-1', false], ['T-2', true]])
    expect(api.researchRunTickets(store, project).map((x) => [x.key, x.hitl])).toEqual([['T-1', false], ['T-2', true]])
    expect(planStep(state, world(seen))).toEqual({ kind: 'dispatchTickets', keys: ['T-1'] })
  })

  it('leaves a build waiting on an AFK Figure-out ticket, as on a HITL one', () => {
    const { store, project } = fixture([tk('T-1', { title: 'Figure out: pricing model' }), tk('T-2'), tk('T-3', { blockedBy: ['t-1'] })], 'standard')
    const seen = engine.storeWorld(store, project).tickets
    expect(seen.map((x) => [x.key, x.hitl])).toEqual([['T-1', true], ['T-2', false], ['T-3', false]])
    const build: AutoLoop = { ...newAutoLoop(AT), enabled: true, phase: 'implementing', tickets: ['T-1', 'T-2'] }
    expect(humanWait(build, seen)).toEqual({ tickets: ['T-1'], only: false })
  })

  it('answers 409 while a run is on', () => {
    const { store, project } = fixture()
    api.startResearch(store, project)
    expect(statusOf(() => api.startResearch(store, project))).toEqual([409, 'a research run is already on for PROJ-9 — let it finish, or Stop it first'])
  })

  it('answers 409 with no open ticket, saying so', () => {
    const { store, project } = fixture([tk('T-1', { status: 'done' }), tk('T-2', { status: 'merged' })])
    expect(statusOf(() => api.startResearch(store, project))).toEqual([409, 'PROJ-9 has no open ticket — there is nothing to research'])
    expect(project.auto).toBeNull()
  })

  it.each(['standard', 'plan', 'predeploy', 'prreview', 'planreview', 'monitor', 'todo'])('refuses a %s project on every call', (mode) => {
    const { store, project } = fixture(undefined, mode)
    for (const call of [() => api.startResearch(store, project), () => api.stopResearch(project), () => api.readResearchRun(store, project), () => api.dismissResearch(store, project)]) {
      expect(statusOf(call)[0]).toBe(409)
    }
    expect(project.auto).toBeNull()
  })

  it('Stop asks the run to stop and changes nothing else; with no run on it is a 409', () => {
    const { store, project } = fixture()
    expect(statusOf(() => api.stopResearch(project))).toEqual([409, 'no research run is on for PROJ-9 — press Run research first'])
    const started = api.startResearch(store, project)
    const stopping = api.stopResearch(project)
    expect(stopping).toMatchObject({ enabled: true, stopRequested: true, tickets: started.tickets, dispatched: {} })
    expect(api.stopResearch(project, false).stopRequested).toBe(false)
  })

  it('takes dismiss besides stop and retry — the calls its POST parses', async () => {
    const { queueRunCalls } = await import('../server/utils/queueRun')
    expect(queueRunCalls(api.RESEARCH_RUN)).toEqual(['stop', 'retry', 'dismiss'])
  })

  it('dismisses the last run\'s follow-ups, and refuses with no ended run', () => {
    const { store, project } = fixture([tk('T-1', { status: 'done' }), tk('T-7', { createdAt: LATER })])
    expect(statusOf(() => api.dismissResearch(store, project))[0]).toBe(409)
    const closed = withQueueHistory(dispatched(run(['T-1']), ['T-1']), END)
    project.auto = { ...newAutoLoop(END, closed), enabled: false, ended: { reason: 'complete', at: END } }
    expect(api.readResearchRun(store, project)).toMatchObject({ run: null, last: { followUps: ['T-7'], needsYou: true }, blocked: null, wouldRun: ['T-7'] })
    api.dismissResearch(store, project)
    expect(api.readResearchRun(store, project).last).toMatchObject({ followUps: ['T-7'], needsYou: false })
  })

  it('keeps auto mode (the jButton, loops, run plans) refused on a research project', () => {
    const { store, project } = fixture()
    expect(engine.autoModeBlocker(store, project)).toContain('research project')
  })

  it('hands its sessions a rider and a check-in in research\'s terms: findings, no PR, no check', () => {
    const rider = engine.researchTicketInstruction('TICK-42', 'PROJ-9')
    expect(rider).toContain('finish with TICK-42 marked done')
    expect(rider).toContain('findings document')
    expect(rider).toContain('not picked up by this run')
    const nudge = engine.researchNudgePrompt('TICK-42', 'PROJ-9')
    expect(nudge).toContain('TICK-42 is still open')
    expect(nudge).toContain('The run will not close TICK-42 for you')
    for (const text of [rider, nudge]) {
      expect(text).not.toMatch(/\bPR\b|\/jimplement|typecheck|merge sweep/)
      expect(text).not.toContain('\n')
    }
  })

  it('closes a gone session\'s ticket in the run\'s name, the rest carried over as a ticket the run does not pick up', () => {
    vi.stubGlobal('now', () => END)
    const { store, project } = fixture([tk('T-1', { status: 'in_progress', assignee: 'claude', description: '', acceptanceCriteria: [], type: 'research', comments: [], resolution: '', branch: '', prompt: '', promptMode: '' })])
    vi.stubGlobal('newId', (kind: string) => `${kind}-new`)
    vi.stubGlobal('nextKey', () => 'T-50')
    vi.stubGlobal('entityOwnership', () => ({ origin: '', owner: '' }))
    vi.stubGlobal('stampCompletion', () => END)
    const carry = engine.forceCloseTicket(store, project, 'T-1', 'its herdr session is gone')!
    expect(carry).toMatchObject({ key: 'T-50', type: 'research', status: 'todo' })
    expect(carry.description).toContain('Carried over by the research run')
    expect(store.tickets[0]).toMatchObject({ status: 'done' })
  })

  it('pins its sessions to Opus 5.6 high unless the environment says otherwise', async () => {
    vi.resetModules()
    vi.stubEnv('JTICKET_RESEARCH_MODEL', '')
    vi.stubEnv('JTICKET_RESEARCH_EFFORT', '')
    const plain = await import('../server/utils/models')
    expect([plain.RESEARCH_MODEL, plain.RESEARCH_EFFORT]).toEqual(['claude-opus-5-6', 'high'])
    vi.resetModules()
    vi.stubEnv('JTICKET_RESEARCH_MODEL', 'claude-sonnet-5-6')
    vi.stubEnv('JTICKET_RESEARCH_EFFORT', 'medium')
    const pinned = await import('../server/utils/models')
    expect([pinned.RESEARCH_MODEL, pinned.RESEARCH_EFFORT]).toEqual(['claude-sonnet-5-6', 'medium'])
  })
})
