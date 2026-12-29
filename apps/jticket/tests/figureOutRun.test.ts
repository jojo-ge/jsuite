import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Project, Ticket } from '../app/composables/useTracker'
import {
  AGENT_GONE_MS,
  STALL_NUDGE_MS,
  adoptQueueSession,
  coerceAutoLoop,
  humanWait,
  planStep,
  QUEUE_KINDS,
  QUEUE_POLICY,
  soloQueue,
  startQueueRun,
  withQueueHistory,
  type AutoLoop,
  type AutoWorld,
  type AutoWorldTicket,
} from '../app/utils/autoLoop'
import { projectRun } from '../app/utils/projectRuns'
import {
  FIGURE_OUT_RUN_LABEL,
  figureOutRunBlocker,
  figureOutRunPick,
  figureOutRunSummary,
  figureOutRunView,
} from '../app/utils/figureOutRun'
import { journalEvents } from '../app/utils/runJournal'
import { STEP_SESSIONS_MAX } from '../app/utils/runPlan'
import { queueRunBodyProblem } from '../app/utils/queueRun'
import { figureOutTicketInstruction, handDispatchRefusal, handSessionsToAdopt, holdFigureOut } from '../server/utils/autoLoop'
import { FIGURE_OUT_RUN, figureOutPick, readFigureOutRun, startFigureOut, stopFigureOut } from '../server/utils/figureOutRun'
import { queueRunCalls } from '../server/utils/queueRun'
import type { Store } from '../server/utils/store'

// Grill Figure-outs: a plan project's one button. The queue is auto mode with
// `queue: 'figure-out'` — the loop's own tick and watchdog — over the plan's open
// Figure-out tickets, frozen when it starts, ONE grilling at a time.

const AT = '2026-12-03T10:00:00.000Z'
const LATER = '2026-12-03T10:30:00.000Z'
const KEYS = ['T-1', 'T-2', 'T-3']

// A Figure-out is HITL: the world reads it as held from agents, which this queue starts anyway.
function t(key: string, patch: Partial<AutoWorldTicket> = {}): AutoWorldTicket {
  return { key, status: 'todo', frontier: true, hitl: true, blockers: [], claimed: false, ...patch }
}
function world(tickets: AutoWorldTicket[], patch: Partial<AutoWorld> = {}): AutoWorld {
  return { tickets, prs: [], tip: null, review: null, now: Date.parse(AT), ...patch }
}
const run = (keys: string[] = KEYS, patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...startQueueRun('figure-out', null, keys, AT), ...patch })
const dispatched = (state: AutoLoop, keys: string[], at = AT): AutoLoop => ({ ...state, dispatched: { ...state.dispatched, ...Object.fromEntries(keys.map((k) => [k, at])) } })
const working = (key: string) => t(key, { status: 'in_progress', frontier: false, claimed: true })
const done = (key: string) => t(key, { status: 'done', frontier: false })

describe('the Figure-out queue — the engine', () => {
  it('starts on, in its one phase, over the set in key order', () => {
    const s = startQueueRun('figure-out', null, ['T-10', 'T-2', 'T-1'], AT)
    expect(s).toMatchObject({ enabled: true, queue: 'figure-out', phase: 'implementing', tickets: ['T-1', 'T-2', 'T-10'] })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(s)))!.queue).toBe('figure-out')
    // A queue stored with the boolean it was once told apart by loads as the same kind.
    const { queue: _q, ...stored } = JSON.parse(JSON.stringify(s))
    expect(coerceAutoLoop({ ...stored, figureOut: true })!.queue).toBe('figure-out')
  })

  it('starts the first Figure-out — and only one, HITL as it is', () => {
    expect(planStep(run(), world(KEYS.map((k) => t(k))))).toEqual({ kind: 'dispatchTickets', keys: ['T-1'] })
  })

  it('starts nothing more while a grilling is out, then the next once it is done', () => {
    const one = dispatched(run(), ['T-1'])
    expect(planStep(one, world([working('T-1'), t('T-2'), t('T-3')]))).toMatchObject({ kind: 'wait' })
    expect(planStep(one, world([done('T-1'), t('T-2'), t('T-3')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
  })

  it('waits for a ticket of its set launched by hand before starting another', () => {
    expect(planStep(run(), world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait' })
  })

  it('passes over a blocked ticket and starts the next free one', () => {
    expect(planStep(run(), world([t('T-1', { frontier: false }), t('T-2'), t('T-3')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
  })

  it('passes over a ticket paused after the queue started', () => {
    expect(planStep(run(), world([t('T-1', { paused: true }), t('T-2'), t('T-3')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
  })

  it('ends when every one of its tickets is finished — a ticket filed since is not its', () => {
    expect(planStep(dispatched(run(), KEYS), world([...KEYS.map(done), t('T-9')]))).toEqual({ kind: 'complete' })
  })

  it('records a stopped grilling as asking and never checks in with it', () => {
    const one = dispatched(run(), ['T-1'])
    const asking = { ...world([working('T-1'), t('T-2')]), agents: { 'T-1': 'stopped' as const } }
    expect(planStep(one, asking)).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
    const long = { ...one, watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    const later = { ...asking, now: Date.parse(AT) + STALL_NUDGE_MS * 3 }
    expect(planStep(long, later)).toMatchObject({ kind: 'wait' })
  })

  it('hands a gone session to forceClose (held server side), then moves on past the held ticket', () => {
    const one = { ...dispatched(run(), ['T-1']), watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    const gone = { ...world([working('T-1'), t('T-2')]), agents: { 'T-1': 'gone' as const }, now: Date.parse(AT) + AGENT_GONE_MS }
    expect(planStep(one, gone)).toMatchObject({ kind: 'forceClose', key: 'T-1' })
    // Held (holding put it back to todo): the queue moves on past it…
    const held = { ...one, gated: ['T-1'] }
    expect(planStep(held, world([t('T-1'), t('T-2')]))).toEqual({ kind: 'dispatchTickets', keys: ['T-2'] })
    // …but launched again by the human it is in progress, and holds the queue: one grilling at a time.
    expect(planStep(held, world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait' })
    expect(humanWait(held, [{ key: 'T-1', status: 'in_progress', hitl: true, blockers: [] }])).toBeNull()
  })

  it('Stop starts nothing further and ends once the grilling in flight is finished', () => {
    const stopping = { ...dispatched(run(), ['T-1']), stopRequested: true }
    expect(planStep(stopping, world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait' })
    expect(planStep(stopping, world([done('T-1'), t('T-2')]))).toEqual({ kind: 'turnOff' })
    expect(planStep({ ...run(), stopRequested: true }, world(KEYS.map((k) => t(k))))).toEqual({ kind: 'turnOff' })
  })

  it('Stop waits for a ticket of its set in progress by hand — a held one launched again included', () => {
    const held = { ...dispatched(run(), ['T-1']), gated: ['T-1'], stopRequested: true }
    expect(planStep(held, world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait', pending: ['T-1'] })
    expect(planStep({ ...run(), stopRequested: true }, world([working('T-2'), t('T-1')]))).toMatchObject({ kind: 'wait', pending: ['T-2'] })
    expect(planStep(held, world([done('T-1'), t('T-2')]))).toEqual({ kind: 'turnOff' })
  })

  it('takes a held Figure-out launched again on as its session in flight: watched, flagged, held again when it goes', () => {
    const held = { ...dispatched(run(), ['T-1']), gated: ['T-1'], agents: { 'T-1': 'tick-1' }, watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    const relaunched = structuredClone(held)
    expect(adoptQueueSession(relaunched, 'T-1', 'tick-1-2', LATER)).toBe(true)
    expect(relaunched).toMatchObject({ gated: [], dispatched: { 'T-1': LATER }, agents: { 'T-1': 'tick-1-2' }, watch: {} })
    // Once is enough; a ticket outside the set is never taken on.
    expect(adoptQueueSession(relaunched, 'T-1', 'tick-1-2', LATER)).toBe(false)
    expect(adoptQueueSession(relaunched, 'T-9', 'tick-9', LATER)).toBe(false)
    // In flight: no Launch button, the queue holds, and a Stop waits for it.
    expect(humanWait(relaunched, [{ key: 'T-1', status: 'todo', hitl: true, blockers: [] }])).toBeNull()
    expect(planStep(relaunched, world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait' })
    expect(planStep({ ...relaunched, stopRequested: true }, world([working('T-1'), t('T-2')]))).toMatchObject({ kind: 'wait', pending: ['T-1'] })
    // Watched: a grilling that asks is recorded as asking…
    expect(planStep(relaunched, { ...world([working('T-1'), t('T-2')]), agents: { 'T-1': 'stopped' } })).toEqual({ kind: 'watch', key: 'T-1', stoppedSince: AT })
    // …and one that goes with the ticket open is handed to forceClose, which holds it for the human again.
    const gone = { ...relaunched, watch: { 'T-1': { stoppedSince: AT, nudgedAt: '' } } }
    expect(planStep(gone, { ...world([working('T-1'), t('T-2')]), agents: { 'T-1': 'gone' }, now: Date.parse(AT) + AGENT_GONE_MS })).toMatchObject({ kind: 'forceClose', key: 'T-1' })
  })

  it('says it waits on you only for a held ticket not launched again', () => {
    const held = { ...dispatched(run(), ['T-1']), gated: ['T-1'] }
    const relaunched = planStep(held, world([working('T-1'), t('T-2')])) as { note?: string }
    expect(relaunched.note).toContain('T-1 in progress, launched by hand')
    expect(relaunched.note).not.toContain('waiting on you')
  })

  it('a failed dispatch holds the queue until Retry', () => {
    const paused = { ...run(), paused: { reason: 'dispatch-failed' as const, detail: 'T-1: herdr down', at: AT } }
    expect(planStep(paused, world(KEYS.map((k) => t(k))))).toMatchObject({ kind: 'wait', note: 'T-1: herdr down' })
  })

  it('waits on the human only for a held ticket — never the ones it starts itself', () => {
    const tickets = KEYS.map((k) => ({ key: k, status: 'todo' as const, hitl: true, blockers: [] }))
    expect(humanWait(dispatched(run(), ['T-1']), tickets)).toBeNull()
    expect(humanWait({ ...dispatched(run(), ['T-1']), gated: ['T-1'] }, tickets)).toEqual({ tickets: ['T-1'], only: false })
  })

  it('leaves a history record and journals its kind', () => {
    const ended = withQueueHistory(run(), LATER)
    expect(ended.history.at(-1)).toMatchObject({ queue: 'figure-out', tickets: KEYS })
    const events = journalEvents(null, run(), AT)
    expect(events.find((e) => e.kind === 'run-started')).toMatchObject({ detail: 'figure-out', data: { kind: 'figure-out', tickets: KEYS } })
  })
})

describe('QUEUE_POLICY — what the engine reads instead of the kind', () => {
  it('one row per kind: research runs four at once and checks in; a Figure-out queue runs one and holds what a gone session left', () => {
    expect(Object.keys(QUEUE_POLICY).sort()).toEqual([...QUEUE_KINDS].sort())
    expect(QUEUE_POLICY.research).toMatchObject({ sessions: STEP_SESSIONS_MAX, branchless: true, ships: false, checkIn: true, gone: 'close', ownsAfk: true, waitsOn: 'hitl' })
    expect(QUEUE_POLICY['figure-out']).toMatchObject({ sessions: 1, branchless: true, ships: false, checkIn: false, gone: 'hold', ownsAfk: false, waitsOn: 'held' })
  })

  it('soloQueue holds a queue run to its kind\'s sessions and the frontier', () => {
    const tickets = ['T-1', 'T-2', 'T-3'].map((key) => ({ key, status: 'todo' as const, frontier: key !== 'T-3', hitl: false, blockers: [], claimed: false }))
    expect(soloQueue(run(['T-1', 'T-2', 'T-3']), { tickets }, ['T-1', 'T-2', 'T-3'])).toEqual({ ready: ['T-1'], queued: ['T-2'] })
    expect(soloQueue(startQueueRun('research', null, ['T-1', 'T-2', 'T-3'], AT), { tickets }, ['T-1', 'T-2', 'T-3'])).toEqual({ ready: ['T-1', 'T-2'], queued: [] })
  })
})

describe('the Figure-out queue — its rules', () => {
  const pt = (key: string, patch: Partial<Parameters<typeof figureOutRunPick>[0][number]> = {}) => ({ key, status: 'todo', figureOut: true, paused: false, ours: true, ...patch })

  it('picks the open Figure-outs that are ours and not paused, in key order', () => {
    expect(figureOutRunPick([pt('T-10'), pt('T-2'), pt('T-3', { status: 'done' }), pt('T-4', { figureOut: false }), pt('T-5', { paused: true }), pt('T-6', { ours: false })])).toEqual(['T-2', 'T-10'])
  })

  it('is refused on every other project type, while a run is on, and with nothing to grill', () => {
    const plan = { key: 'PROJ-1', mode: 'plan', repo: '~/code/x' }
    expect(figureOutRunBlocker(plan, 'plan', 2)).toBeNull()
    for (const mode of ['standard', 'research', 'prreview', 'planreview', 'predeploy', 'todo', 'monitor']) {
      expect(figureOutRunBlocker({ ...plan, mode }, mode, 2)).toContain(`${FIGURE_OUT_RUN_LABEL} works a plan's Figure-out tickets`)
    }
    expect(figureOutRunBlocker({ ...plan, auto: { enabled: true } }, 'plan', 2)).toContain('already on')
    expect(figureOutRunBlocker({ ...plan, repo: '' }, 'plan', 2)).toContain('no repo')
    expect(figureOutRunBlocker({ ...plan, share: { side: 'joiner' } }, 'plan', 2)).toContain('shared with you')
    expect(figureOutRunBlocker(plan, 'plan', 0)).toContain('no open Figure-out')
  })

  it('starts only on an empty body', () => {
    const calls = queueRunCalls(FIGURE_OUT_RUN)
    expect(calls).toEqual(['stop', 'retry'])
    expect(queueRunBodyProblem(undefined, calls)).toBeNull()
    expect(queueRunBodyProblem({}, calls)).toBeNull()
    expect(queueRunBodyProblem({ stop: true }, calls)).toBeNull()
    expect(queueRunBodyProblem({ retry: true }, calls)).toBeNull()
    expect(queueRunBodyProblem({ stpo: true }, calls)).toContain('unknown field')
    expect(queueRunBodyProblem({ dismiss: true }, calls)).toContain('unknown field dismiss — send {} to start, {stop: true|false} or {retry: true}')
    expect(queueRunBodyProblem({ stop: 'yes' }, calls)).toContain('true or false')
    expect(queueRunBodyProblem({ stop: true, retry: true }, calls)).toContain('one of stop and retry at a time')
    expect(queueRunBodyProblem([], calls)).toContain('JSON object')
  })

  it('reads the grilling out — asking or not — and what is queued and held', () => {
    const tickets = [{ key: 'T-1', status: 'done' as const, frontier: false }, { key: 'T-2', status: 'in_progress' as const, frontier: false }, { key: 'T-3', status: 'todo' as const, frontier: true }]
    const state = { ...dispatched(run(), ['T-1', 'T-2']), agents: { 'T-2': 'tick-2' }, watch: { 'T-2': { stoppedSince: LATER, nudgedAt: '' } } }
    const view = figureOutRunView(state, tickets)!
    expect(view).toMatchObject({ finished: ['T-1'], current: { key: 'T-2', agent: 'tick-2', asking: true, askingSince: LATER }, queued: ['T-3'], held: [], needsYou: true, standingStill: false })
    expect(figureOutRunSummary(view)).toBe('1 of 3 grilled · T-2 asking you · 1 queued')
    expect(figureOutRunView({ ...state, queue: 'research' }, tickets)).toBeNull()
  })

  it('reads a held ticket launched again as in progress — not held — and once taken on as the grilling, asking or gone', () => {
    const tickets = [{ key: 'T-1', status: 'in_progress' as const, frontier: false }, { key: 'T-2', status: 'todo' as const, frontier: true }]
    const held = { ...dispatched(run(['T-1', 'T-2']), ['T-1']), gated: ['T-1'] }
    // Launched again, before the run took its session on: by hand, as the engine reads it.
    expect(figureOutRunView(held, tickets)).toMatchObject({ current: null, byHand: ['T-1'], held: [], queued: ['T-2'], needsYou: false, standingStill: false })
    expect(figureOutRunSummary(figureOutRunView(held, tickets)!)).toBe('0 of 2 grilled · T-1 launched by hand · 1 queued')
    // Taken on: the run's grilling, flagged as waiting on you when it asks.
    const relaunched = structuredClone(held)
    adoptQueueSession(relaunched, 'T-1', 'tick-1-2', LATER)
    expect(figureOutRunView(relaunched, tickets)).toMatchObject({ current: { key: 'T-1', agent: 'tick-1-2', asking: false }, byHand: [], held: [] })
    const asking = { ...relaunched, watch: { 'T-1': { stoppedSince: LATER, nudgedAt: '' } } }
    expect(figureOutRunView(asking, tickets)).toMatchObject({ current: { key: 'T-1', asking: true }, needsYou: true })
    // Gone and held again (back to todo): held for you, and with nothing else to start, waiting on you.
    const again = { ...relaunched, gated: ['T-1'] }
    expect(figureOutRunView(again, [{ key: 'T-1', status: 'todo', frontier: true }, { key: 'T-2', status: 'done', frontier: false }])).toMatchObject({ current: null, held: ['T-1'], needsYou: true })
  })

  it('leads with the grilling that asks when a relaunched one runs beside the queue\'s own', () => {
    const tickets = [{ key: 'T-1', status: 'in_progress' as const, frontier: false }, { key: 'T-2', status: 'in_progress' as const, frontier: false }]
    const both = { ...dispatched(run(['T-1', 'T-2']), ['T-1', 'T-2']), watch: { 'T-2': { stoppedSince: LATER, nudgedAt: '' } } }
    expect(figureOutRunView(both, tickets)).toMatchObject({ current: { key: 'T-2', asking: true }, needsYou: true })
  })

  it('stands still when what is left is blocked, and needs you when only held tickets are left', () => {
    const blocked = figureOutRunView(run(['T-1']), [{ key: 'T-1', status: 'todo', frontier: false }])!
    expect(blocked.standingStill).toBe(true)
    const held = figureOutRunView({ ...dispatched(run(['T-1']), ['T-1']), gated: ['T-1'] }, [{ key: 'T-1', status: 'todo', frontier: true }])!
    expect(figureOutRunView(run(['T-1']), [{ key: 'T-1', status: 'todo', frontier: true, paused: true }])!.standingStill).toBe(true)
    expect(held).toMatchObject({ current: null, held: ['T-1'], needsYou: true, standingStill: false })
  })
})

describe('the Running page — a plan\'s Figure-out queue as a run', () => {
  const ticket = (key: string, over: Partial<Ticket> = {}): Ticket => ({
    id: key.toLowerCase(), key, title: `Figure out: ${key}`, description: '', acceptanceCriteria: [], type: 'decision', status: 'todo', projectId: 'p1',
    assignee: '', labels: ['hitl'], resolution: '', blockedBy: [], comments: [], branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null,
    origin: '', owner: '', transfer: '', transferAt: '', createdAt: AT, updatedAt: AT, ...over,
  } as Ticket)
  const project = (auto: AutoLoop | null): Project => ({
    id: 'p1', key: 'PROJ-1', title: 'Accounts', description: '', mode: 'plan', repo: '~/code/x', integrationBranch: '', integrationBase: '',
    starred: false, position: 0, hidden: false, share: null, prompts: {}, createdAt: AT, updatedAt: AT, auto,
  } as Project)

  it('has a card while the queue runs', () => {
    const state = dispatched(run(), ['T-1'])
    const card = projectRun(project(state), [ticket('T-1', { status: 'in_progress' }), ticket('T-2'), ticket('T-3')], [])!
    expect(card).toMatchObject({ kind: 'figure-out', kindLabel: 'Figure-out queue', where: '0 of 3 grilled', phaseLabel: 'Grilling', needsYou: false, attention: null })
    expect(card.inFlight.map((f) => [f.ticket.key, f.state])).toEqual([['T-1', 'working']])
    expect(card.queued.map((q) => q.ticket.key)).toEqual(['T-2', 'T-3'])
    expect(card.track.map((s) => s.state)).toEqual(['current', 'todo', 'todo'])
  })

  it('is flagged as waiting on you while the grilling asks', () => {
    const state = { ...dispatched(run(), ['T-1']), watch: { 'T-1': { stoppedSince: LATER, nudgedAt: '' } } }
    const card = projectRun(project(state), [ticket('T-1', { status: 'in_progress' }), ticket('T-2'), ticket('T-3')], [])!
    expect(card).toMatchObject({ phaseLabel: 'Asking you', needsYou: true, attention: { kind: 'asking', blocking: true, since: LATER } })
    expect(card.inFlight.map((f) => [f.ticket.key, f.state])).toEqual([['T-1', 'stopped']])
  })

  it('offers a held ticket for launch, standing still on you when nothing else can start', () => {
    const state = { ...dispatched(run(['T-1']), ['T-1']), gated: ['T-1'] }
    const card = projectRun(project(state), [ticket('T-1')], [])!
    expect(card.attention).toMatchObject({ kind: 'hitl', blocking: true })
    expect(card.waiting.map((w) => w.ticket.key)).toEqual(['T-1'])
  })

  it('has no card once the queue is off', () => {
    expect(projectRun(project({ ...run(), enabled: false }), [ticket('T-1')], [])).toBeNull()
  })
})

describe('the Figure-out queue — server side', () => {
  // Nitro's auto-imports, as the server utils see them.
  beforeAll(() => {
    vi.stubGlobal('createError', (e: { statusCode: number; statusMessage: string }) => Object.assign(new Error(e.statusMessage), e))
    vi.stubGlobal('now', () => AT)
    vi.stubGlobal('newId', () => 'cmt-1')
    vi.stubGlobal('entityOwnership', () => ({ origin: '', owner: '' }))
  })
  const ticket = (key: string, over: Record<string, unknown> = {}) => ({
    id: `id-${key}`, key, title: `Figure out: ${key}`, description: '', acceptanceCriteria: [], type: 'decision', status: 'todo', projectId: 'p1',
    assignee: '', labels: ['hitl'], resolution: '', blockedBy: [], comments: [] as any[], branch: '', prompt: '', promptMode: '', completedAt: null, pickedUpAt: null,
    origin: '', owner: '', transfer: '', transferAt: '', plannedFor: null, createdAt: AT, updatedAt: AT, ...over,
  })
  const store = (mode = 'plan', tickets = [ticket('T-2'), ticket('T-1'), ticket('T-3', { title: 'Read the auth code', type: 'research', labels: ['afk'] }), ticket('T-4', { plannedFor: 'n1' })]) =>
    ({ projects: [{ id: 'p1', key: 'PROJ-1', mode, repo: '~/code/x', share: null, auto: null, updatedAt: AT }], tickets, prs: [] } as unknown as Store)

  it('picks the plan\'s open Figure-outs — not its supporting tickets or drafts — and starts on them', () => {
    const s = store()
    const p = s.projects[0]!
    expect(figureOutPick(s, p)).toEqual(['T-1', 'T-2'])
    expect(readFigureOutRun(s, p)).toMatchObject({ project: 'PROJ-1', run: null, blocked: null, wouldRun: ['T-1', 'T-2'] })
    const auto = startFigureOut(s, p)
    expect(auto).toMatchObject({ enabled: true, queue: 'figure-out', tickets: ['T-1', 'T-2'] })
    expect(() => startFigureOut(s, p)).toThrow(/already on/)
    expect(stopFigureOut(p).stopRequested).toBe(true)
  })

  it('refuses every other project type', () => {
    for (const mode of ['standard', 'research', 'prreview']) {
      const s = store(mode)
      expect(() => startFigureOut(s, s.projects[0]!)).toThrow(/works a plan's Figure-out tickets/)
      expect(() => readFigureOutRun(s, s.projects[0]!)).toThrow(/only a plan project/)
      expect(() => stopFigureOut(s.projects[0]!)).toThrow(/only a plan project/)
    }
  })

  it('holds a gone grilling\'s ticket open for the human, once', () => {
    const s = store()
    const p = s.projects[0]!
    const auto = startQueueRun('figure-out', null, ['T-1'], AT)
    const t1 = s.tickets.find((x) => x.key === 'T-1')!
    Object.assign(t1, { status: 'in_progress', assignee: 'claude' })
    expect(holdFigureOut(s, p, auto, 'T-1', 'its herdr session is gone')).toBe('held')
    expect(holdFigureOut(s, p, auto, 'T-1', 'its herdr session is gone')).toBe('none')
    // The gone session's claim goes with it: back to todo, unassigned, for the human to launch.
    expect(t1).toMatchObject({ status: 'todo', assignee: '' })
    expect(t1.comments).toHaveLength(1)
    expect(auto.gated).toEqual(['T-1'])
  })

  it('takes on the tickets of its set in progress by hand: under the session herdr lists, else the default name the watchdog reads as gone', () => {
    const auto = { ...startQueueRun('figure-out', null, ['T-1', 'T-2', 'T-3', 'T-4'], AT), dispatched: { 'T-1': AT, 'T-4': AT }, gated: ['T-1'], agents: { 'T-4': 't-4' } }
    const tickets: Array<Pick<Ticket, 'key' | 'status'>> = [
      { key: 'T-1', status: 'in_progress' }, // held, launched again from the board
      { key: 'T-2', status: 'in_progress' }, // launched by hand before the queue reached it
      { key: 'T-3', status: 'todo' }, // queued: not taken on
      { key: 'T-4', status: 'in_progress' }, // the run's own grilling: already its
    ]
    expect(handSessionsToAdopt(auto, tickets, new Map([['t-1-2', 'working'], ['t-4', 'working']]))).toEqual([['T-1', 't-1-2'], ['T-2', 't-2']])
    // Taken on with no session herdr lists: the watchdog finds it gone and, past AGENT_GONE_MS, holds it for the human.
    const adopted = structuredClone(auto)
    for (const [k, a] of handSessionsToAdopt(auto, tickets, new Map())) adoptQueueSession(adopted, k, a, AT)
    const w = { ...world([working('T-1'), working('T-2'), t('T-3'), working('T-4')]), agents: { 'T-2': 'gone' as const }, now: Date.parse(AT) + AGENT_GONE_MS }
    expect(planStep({ ...adopted, watch: { 'T-2': { stoppedSince: AT, nudgedAt: '' } } }, w)).toMatchObject({ kind: 'forceClose', key: 'T-2' })
  })

  it('never refuses a hand dispatch of the plan\'s supporting tickets, and tells the grilling how to end', () => {
    expect(handDispatchRefusal({ auto: startQueueRun('figure-out', null, ['T-1'], AT) } as any, 'dispatch')).toBeNull()
    const line = figureOutTicketInstruction('T-1', 'PROJ-1')
    expect(line).toContain('one at a time')
    expect(line).toContain('decision doc')
    expect(line).not.toContain('\n')
  })
})
