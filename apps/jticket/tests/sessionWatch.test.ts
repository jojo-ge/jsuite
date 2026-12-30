import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { coerceAutoLoop, newAutoLoop, planStep, retryStep, STALL_NUDGE_MS, type AutoLoop, type AutoWatch, type AutoWorld, type SessionPulse } from '../app/utils/autoLoop'
import { journalEvents } from '../app/utils/runJournal'
import type { Project, Store } from '../server/utils/store'
import { foldPulse, newPulseState } from '../server/utils/transcriptPulse'
import { TranscriptBuilder } from './fixtures/transcript'

// The watchdog reads each ticket session's transcript (TICK-1851): one
// waiting on its own background task is not checked in with, check-ins are
// counted, and a working one that has gone silent is interrupted.
//
// The rules are pure (watchStep, through planStep). The rest runs through the
// real tick over a real transcript file, with herdr played by `herdr` below.

const AT = '2026-12-30T10:00:00.000Z'
const T0 = Date.parse(AT)
const min = (m: number) => T0 + m * 60_000
const iso = (m: number) => new Date(min(m)).toISOString()

const implementing = (watch?: AutoWatch): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, phase: 'implementing', tickets: ['TICK-1'], dispatched: { 'TICK-1': AT }, agents: { 'TICK-1': 'tick-1' }, ...(watch ? { watch: { 'TICK-1': watch } } : {}) })
const world = (m: number, seen: 'working' | 'stopped' | 'gone', pulse?: Partial<SessionPulse>, tip?: string): AutoWorld => ({
  tickets: [{ key: 'TICK-1', status: 'in_progress', frontier: false, hitl: false, blockers: [], claimed: true }],
  prs: [],
  tip: 'sha-tip',
  review: null,
  now: min(m),
  agents: { 'TICK-1': seen },
  ...(pulse ? { pulses: { 'TICK-1': { background: 0, lastEntryAt: AT, turnOver: false, ...pulse } } } : {}),
  ...(tip ? { ticketTips: { 'TICK-1': tip } } : {}),
})
const stopped = (over: Partial<AutoWatch> = {}): AutoWatch => ({ stoppedSince: AT, nudgedAt: '', ...over })

describe('watchStep with a transcript', () => {
  it('a stopped session with a background task running is not checked in with, and its clock restarts when the task ends', () => {
    const waiting = { background: 1, turnOver: true }
    expect(planStep(implementing(), world(0, 'stopped', waiting))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: AT, set: { background: true } })
    expect(planStep(implementing(stopped()), world(10, 'stopped', waiting))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: AT, set: { background: true } })
    const w = stopped({ background: true })
    expect(planStep(implementing(w), world(400, 'stopped', waiting))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(w), world(400, 'stopped', { turnOver: true }))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: iso(400), set: { background: false } })
    const ended = stopped({ stoppedSince: iso(400), background: false })
    expect(planStep(implementing(ended), world(409, 'stopped', { turnOver: true }))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(ended), world(410, 'stopped', { turnOver: true }))).toEqual({ kind: 'nudge', key: 'TICK-1' })
    // A task that went with its session holds nothing.
    expect(planStep(implementing(w), world(400, 'gone'))).toMatchObject({ kind: 'forceClose' })
  })

  it('the count starts again once it is seen working past its answer, or its branch has moved', () => {
    const counted = { nudgedAt: iso(30), checkIns: 3, tip: 'sha-a' }
    // Working moments after the check-in: that is its answer.
    expect(planStep(implementing(stopped(counted)), world(31, 'working'))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: '' })
    expect(planStep(implementing(stopped({ ...counted, stoppedSince: '' })), world(31, 'working'))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(stopped({ ...counted, stoppedSince: '' })), world(32, 'working'))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: '', set: { checkIns: 0 } })

    expect(planStep(implementing(stopped(counted)), world(35, 'stopped', undefined, 'sha-a'))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(stopped(counted)), world(35, 'stopped', undefined, 'sha-b'))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: AT, set: { checkIns: 0, tip: 'sha-b' } })
  })

  it('a working session silent for 20 minutes is interrupted, and not again within 20', () => {
    const working = (over: Partial<AutoWatch> = {}) => implementing({ stoppedSince: '', nudgedAt: '', ...over })
    expect(planStep(working(), world(19, 'working', {}))).toMatchObject({ kind: 'wait' })
    expect(planStep(working(), world(20, 'working', {}))).toEqual({ kind: 'unstick', key: 'TICK-1', silentSince: AT })
    expect(planStep(working({ unstuckAt: iso(20) }), world(39, 'working', {}))).toMatchObject({ kind: 'wait' })
    expect(planStep(working({ unstuckAt: iso(20) }), world(40, 'working', {}))).toMatchObject({ kind: 'unstick' })
    // Its turn is over and its background agents run: it waits on them, not on a request.
    expect(planStep(working(), world(300, 'working', { background: 2, turnOver: true }))).toMatchObject({ kind: 'wait' })
    expect(planStep(working(), world(300, 'working', { background: 2 }))).toMatchObject({ kind: 'unstick' })
  })

  it('the machine\'s own sleep is not the session\'s silence', () => {
    // The lid shut at minute 5, opened at 30: a check it was running is still running.
    const woke = (m: number) => ({ ...world(m, 'working', { lastEntryAt: iso(5) }), wokeAt: min(30) })
    expect(planStep(implementing(), woke(30))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(), woke(49))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(), woke(50))).toMatchObject({ kind: 'unstick' })
  })

  it('Retry step starts a session\'s watch afresh, but not the 20 minutes since it was interrupted', () => {
    const paused = { ...implementing({ stoppedSince: '', nudgedAt: iso(1), checkIns: 2, unstuckAt: iso(20) }), paused: { reason: 'dispatch-failed' as const, detail: 'x', at: iso(21) } }
    const retried = retryStep(paused, world(23, 'working'), iso(23))
    expect(retried.watch).toEqual({ 'TICK-1': { stoppedSince: '', nudgedAt: '', unstuckAt: iso(20) } })
    expect(planStep(retried, world(23, 'working', {}))).toMatchObject({ kind: 'wait' })
  })

  it('a Figure-out queue\'s session, whose pane is the human\'s, is never typed into', () => {
    const grilling: AutoLoop = { ...implementing(), queue: 'figure-out' }
    expect(planStep(grilling, world(60, 'working', {})).kind).not.toBe('unstick')
  })

  it('with no readable transcript, it is watched by herdr\'s word alone', () => {
    expect(planStep(implementing(), world(300, 'working'))).toMatchObject({ kind: 'wait' })
    expect(planStep(implementing(), world(0, 'stopped'))).toEqual({ kind: 'watch', key: 'TICK-1', stoppedSince: AT })
    expect(planStep(implementing(stopped()), world(10, 'stopped'))).toEqual({ kind: 'nudge', key: 'TICK-1' })
  })

  it('what the watch holds survives a save and a load', () => {
    const w = { stoppedSince: AT, nudgedAt: iso(1), checkIns: 2, tip: 'sha-a', background: true, unstuckAt: iso(2) }
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(implementing(w))))!.watch).toEqual({ 'TICK-1': w })
    expect(coerceAutoLoop(JSON.parse(JSON.stringify(implementing(stopped()))))!.watch).toEqual({ 'TICK-1': stopped() })
  })
})

describe('foldPulse — which background tasks still run', () => {
  const bash = (t: TranscriptBuilder, id = 'b1') => t.assistant(iso(0), { tools: [{ id: `tu-${id}`, name: 'Bash', input: {} }] }).result(iso(0), `tu-${id}`, `Command running in background with ID: ${id}.`, { toolUseResult: { stdout: '', backgroundTaskId: id } })
  const live = (t: TranscriptBuilder) => {
    const state = newPulseState()
    foldPulse(state, t.lines.join('\n'))
    return [...state.live]
  }
  const t = () => new TranscriptBuilder('s')
  const line = (b: TranscriptBuilder, o: object) => {
    b.lines.push(JSON.stringify(o))
    return b
  }
  const notice = (id: string, inner: string) => `<task-notification>\n<task-id>${id}</task-id>\n${inner}\n</task-notification>`

  it('a command, an agent and a Monitor count until their notice; an agent resumed counts again', () => {
    expect(live(bash(t()))).toEqual(['b1'])
    expect(live(bash(t()).notification(iso(5), 'tu-b1', 'b1'))).toEqual([])
    expect(live(bash(bash(t()), 'b2').notification(iso(5), 'tu-b1', 'b1'))).toEqual(['b2'])
    const agent = t().result(iso(0), 'tu', 'Async agent launched', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' } })
    expect(live(agent)).toEqual(['a1'])
    expect(live(t().result(iso(0), 'tu', 'Workflow launched', { toolUseResult: { status: 'async_launched', taskId: 'w1', taskType: 'local_workflow', runId: 'wf_1' } }))).toEqual(['w1'])
    // Queued while the session is mid-turn: the queue's line is the first to say it ended.
    line(agent, { type: 'queue-operation', operation: 'enqueue', timestamp: iso(5), content: notice('a1', '<status>completed</status>') })
    expect(live(agent)).toEqual([])
    expect(live(agent.result(iso(6), 'tu2', 'Resuming agent', { toolUseResult: { success: true, resumedAgentId: 'a1' } }))).toEqual(['a1'])
  })

  it('a Monitor\'s events don\'t end it, its expiry does, and TaskStop ends any task with no notice', () => {
    const monitor = t().result(iso(0), 'tu', 'Monitor started', { toolUseResult: { taskId: 'm1', timeoutMs: 1_800_000, persistent: false } })
    line(monitor, { type: 'queue-operation', operation: 'enqueue', timestamp: iso(1), content: notice('m1', '<event>unit passed</event>') })
    expect(live(monitor)).toEqual(['m1'])
    line(monitor, { type: 'queue-operation', operation: 'enqueue', timestamp: iso(30), content: notice('m1', '<event>[Monitor expired after 30m with no events delivered.]</event>') })
    expect(live(monitor)).toEqual([])
    expect(live(bash(t()).result(iso(1), 'tu3', 'stopped', { toolUseResult: { message: 'Successfully stopped task: b1 (pnpm dev)', task_id: 'b1' } }))).toEqual([])
    // A task-list tool's `taskId` is no background task.
    expect(live(t().result(iso(0), 'tu', 'ok', { toolUseResult: { success: true, taskId: '1' } }))).toEqual([])
  })

  it('knows a turn that is over from one waiting on the model or a tool', () => {
    const state = newPulseState()
    const say = (o: object) => foldPulse(state, JSON.stringify(o))
    say({ type: 'assistant', timestamp: iso(1), message: { stop_reason: 'end_turn', content: [] } })
    expect(state).toMatchObject({ turnOver: true, lastEntryMs: min(1) })
    say({ type: 'user', timestamp: iso(2), message: { content: 'carry on' } })
    expect(state.turnOver).toBe(false)
    say({ type: 'assistant', timestamp: iso(3), message: { stop_reason: 'tool_use', content: [] } })
    expect(state.turnOver).toBe(false)
    say({ type: 'system', subtype: 'turn_duration', timestamp: iso(2) })
    // Entries are not written strictly in order: the newest stays the newest.
    expect(state).toMatchObject({ turnOver: true, lastEntryMs: min(3) })
    foldPulse(state, 'not json\n{"torn":')
    expect(state.lastEntryMs).toBe(min(3))
  })
})

// ── Through the tick ────────────────────────────────────────────────────────

const PROJECTS = join(process.env.JSUITE_DATA_DIR ?? '/tmp', `claude-projects-${process.pid}`)
const herdr = { status: 'working', log: [] as string[] }
let storeMod: typeof import('../server/utils/store')
let engine: typeof import('../server/utils/autoLoop')
let sessions: typeof import('../server/utils/sessions')
let branchTip = 'sha-a'
let seq = 0

beforeAll(async () => {
  vi.stubEnv('CLAUDE_PROJECTS_DIR', PROJECTS)
  storeMod = await import('../server/utils/store')
  sessions = await import('../server/utils/sessions')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('loadStore', storeMod.loadStore)
  vi.stubGlobal('saveStore', storeMod.saveStore)
  vi.stubGlobal('now', storeMod.now)
  vi.stubGlobal('branchOid', async () => branchTip)
  vi.stubGlobal('bridgeAgents', async () => [{ name: 'tick-1', agent_status: herdr.status }])
  vi.stubGlobal('herdrJson', async (args: string[]) => void herdr.log.push(args.join(' ')))
  vi.stubGlobal('submitPrompt', async (agent: string, text: string) => void herdr.log.push(`prompt ${agent} ${text}`))
  for (const [k, v] of Object.entries(await import('../server/utils/models'))) vi.stubGlobal(k, v)
  engine = await import('../server/utils/autoLoop')
})
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(PROJECTS, { recursive: true, force: true })
})
beforeEach(() => {
  herdr.status = 'working'
  herdr.log = []
  branchTip = 'sha-a'
})

/** A run with TICK-1 in flight, its session dispatched as `tick-1` with this transcript (none = no file). */
function seed(transcript?: TranscriptBuilder) {
  const store = storeMod.loadStore() as Store
  const id = storeMod.newId('proj')
  const sessionId = `session-${++seq}`
  store.prs = []
  store.docs = []
  store.projects = [{ id, key: 'PROJ-9', title: 'Build', description: '', mode: 'standard', repo: '/tmp', integrationBranch: 'proj/PROJ-9', integrationBase: '', share: null, prompts: {}, vars: {}, createdAt: AT, updatedAt: AT, auto: implementing() } as unknown as Project]
  store.tickets = [{ id: storeMod.newId('tick'), key: 'TICK-1', projectId: id, title: 'T', description: '', status: 'in_progress', type: 'task', labels: ['afk'], assignee: 'claude', blockedBy: [], acceptanceCriteria: [], comments: [], resolution: '', branch: 'tick/TICK-1', createdAt: AT, updatedAt: AT } as any]
  storeMod.saveStore(store)
  sessions.saveSessions([sessions.sessionRow({ id: sessionId, role: 'implement', projectId: id, projectKey: 'PROJ-9', repo: '/tmp', cwd: '/tmp', ticketKey: 'TICK-1', agent: 'tick-1', dispatchedAt: AT })])
  // The ledger is re-read when its mtime moves; two saves can share one.
  utimesSync(sessions.SESSIONS_FILE, new Date(T0 + seq * 1000), new Date(T0 + seq * 1000))
  const path = join(PROJECTS, '-tmp', `${sessionId}.jsonl`)
  mkdirSync(join(PROJECTS, '-tmp'), { recursive: true })
  if (transcript) writeFileSync(path, transcript.lines.join('\n') + '\n')
  return { id, path }
}
const auto = (id: string) => (storeMod.loadStore() as Store).projects.find((p) => p.id === id)!.auto!
async function tick(id: string, m: number) {
  vi.setSystemTime(min(m))
  const before = structuredClone(auto(id))
  const step = await engine.advanceAutoLoop(id)
  return { step: step?.kind, events: journalEvents(before, auto(id), iso(m)) }
}

const waitingOnCheck = () =>
  new TranscriptBuilder('s')
    .prompt(AT, '/jimplement TICK-1')
    .assistant(iso(1), { tools: [{ id: 'tu1', name: 'Bash', input: { command: './tnt check', run_in_background: true } }] })
    .result(iso(1), 'tu1', 'Command running in background with ID: b1.', { toolUseResult: { stdout: '', backgroundTaskId: 'b1' } })
    .assistant(iso(2), { text: 'Waiting for the check.' })

describe('a ticket session\'s transcript, through the loop', () => {
  it('a stopped session waiting on its background check is watched, not nudged, until the check ends', async () => {
    const { id, path } = seed(waitingOnCheck())
    herdr.status = 'idle'
    expect(await tick(id, 3)).toMatchObject({ step: 'watch', events: [{ kind: 'ticket-stopped' }] })
    expect(await tick(id, 14)).toMatchObject({ step: 'wait', events: [] })
    expect(await tick(id, 200)).toMatchObject({ step: 'wait', events: [] })
    // The notice lands in two writes; half a line says nothing yet.
    const notice = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(201), content: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>' }) + '\n'
    appendFileSync(path, notice.slice(0, 150))
    expect(await tick(id, 201)).toMatchObject({ step: 'wait' })
    appendFileSync(path, notice.slice(150))
    // The same stop, its clock restarted: not told twice.
    expect(await tick(id, 202)).toMatchObject({ step: 'watch', events: [] })
    expect(await tick(id, 211)).toMatchObject({ step: 'wait' })
    expect(herdr.log).toEqual([])
    expect(await tick(id, 212)).toMatchObject({ step: 'nudge', events: [{ kind: 'nudged', data: { checkIns: 1 } }] })
    expect(herdr.log).toHaveLength(1)
  })

  it('three check-ins with no progress count to three, tell nobody and pause nothing; a new commit starts the count again', async () => {
    const { storeEvents, noticeSnapshot } = await import('../app/utils/notifications')
    const { id } = seed(new TranscriptBuilder('s').prompt(AT, '/jimplement TICK-1').assistant(iso(1), { text: 'Stuck.' }))
    const snapshot = () => {
      const { projects, tickets } = storeMod.loadStore() as Store
      return noticeSnapshot(projects, tickets)
    }
    herdr.status = 'idle'
    await tick(id, 2)
    const quiet = snapshot()
    for (const [i, m] of [12, 23, 34].entries()) {
      expect(await tick(id, m)).toMatchObject({ step: 'nudge', events: [{ kind: 'nudged', data: { checkIns: i + 1 } }] })
      // It answers, and stops again.
      herdr.status = 'working'
      expect(await tick(id, m + 0.2)).toMatchObject({ step: 'watch', events: [] })
      herdr.status = 'idle'
      await tick(id, m + 0.5)
    }
    expect(auto(id)).toMatchObject({ paused: null, enabled: true, watch: { 'TICK-1': { checkIns: 3, tip: 'sha-a' } } })
    expect(storeEvents(quiet, snapshot())).toEqual([])

    branchTip = 'sha-b'
    expect(await tick(id, 35)).toMatchObject({ step: 'watch', events: [] })
    // None is stored as nothing.
    expect(auto(id).watch['TICK-1']).toEqual({ stoppedSince: iso(34.5), nudgedAt: iso(34), tip: 'sha-b' })
    await tick(id, 34.5 + STALL_NUDGE_MS / 60_000)
    expect(auto(id).watch['TICK-1']!.checkIns).toBe(1)
    // Working on, well past any answer.
    herdr.status = 'working'
    await tick(id, 60)
    expect(auto(id).watch['TICK-1']!.checkIns).toBeUndefined()
  })

  it('a working session silent for 20 minutes gets one esc and one continue, journalled, and not again within 20', async () => {
    const { id, path } = seed(new TranscriptBuilder('s').prompt(AT, '/jimplement TICK-1'))
    expect(await tick(id, 19)).toMatchObject({ step: 'wait' })
    expect(await tick(id, 20)).toMatchObject({ step: 'unstick', events: [{ kind: 'unstuck', ticket: 'TICK-1' }] })
    const once = ['agent send-keys tick-1 esc', 'prompt tick-1 continue']
    expect(herdr.log).toEqual(once)
    expect(await tick(id, 39)).toMatchObject({ step: 'wait', events: [] })
    expect(herdr.log).toEqual(once)
    // It took: entries again, so the next silence is counted from the last of them.
    appendFileSync(path, JSON.stringify({ type: 'assistant', timestamp: iso(39), message: { stop_reason: 'tool_use', content: [] } }) + '\n')
    expect(await tick(id, 45)).toMatchObject({ step: 'wait' })
    // A subagent of its writing is not silence.
    const sub = join(path.replace(/\.jsonl$/, ''), 'subagents', 'workflows', 'wf_1')
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(sub, 'agent-a1.jsonl'), '{}\n')
    utimesSync(join(sub, 'agent-a1.jsonl'), new Date(min(70)), new Date(min(70)))
    expect(await tick(id, 75)).toMatchObject({ step: 'wait' })
    expect(herdr.log).toEqual(once)
    expect(await tick(id, 90)).toMatchObject({ step: 'unstick' })
  })

  it('a session with no transcript is watched as before', async () => {
    const { id } = seed()
    expect(await tick(id, 300)).toMatchObject({ step: 'wait' })
    herdr.status = 'idle'
    expect(await tick(id, 301)).toMatchObject({ step: 'watch' })
    expect(await tick(id, 311)).toMatchObject({ step: 'nudge' })
  })
})
