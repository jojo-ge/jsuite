import { describe, expect, it } from 'vitest'
import type { LocalPr, Project, Ticket } from '../app/composables/useTracker'
import { newAutoLoop, type AutoLoop } from '../app/utils/autoLoop'
import { newPlanStep, type PlanStepKind, type RunPlan } from '../app/utils/runPlan'
import { elapsed, projectReadiness, projectRun, readinessText, runSource, sortRuns } from '../app/utils/projectRuns'

// The Running page's reading of a project as a run: what counts as running,
// where the run is, what is in flight and when it stands still for the human.

const AT = '2026-11-27T22:00:00.000Z'

const ticket = (key: string, over: Partial<Ticket> = {}): Ticket => ({
  id: key.toLowerCase(),
  key,
  title: `Do ${key}`,
  description: '',
  acceptanceCriteria: [],
  type: 'task',
  status: 'todo',
  projectId: 'p1',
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
  createdAt: AT,
  updatedAt: AT,
  ...over,
})

const project = (over: Partial<Project> = {}): Project => ({
  id: 'p1',
  key: 'PROJ-1',
  title: 'Solo seasons',
  description: '',
  mode: 'standard',
  repo: '~/code/app',
  integrationBranch: 'proj/PROJ-1',
  integrationBase: '',
  starred: false,
  position: 0,
  hidden: false,
  share: null,
  prompts: {},
  createdAt: AT,
  updatedAt: AT,
  ...over,
})

const auto = (over: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), enabled: true, ...over })
const plan = (...kinds: PlanStepKind[]): RunPlan => ({ steps: kinds.map((kind, i) => newPlanStep({ steps: [] }, kind, { id: `s${i + 1}` })) })
const pr = (key: string, status: LocalPr['status'] = 'open'): LocalPr => ({
  id: key.toLowerCase(), key, title: key, description: '', ticketId: '', projectId: 'p1', headBranch: '', baseBranch: '',
  status, conflictFiles: [], mergeCommit: '', mergeParent: '', mergedAt: null, createdAt: AT, updatedAt: AT,
})

describe('projectRun — what counts as running', () => {
  it('is null for a project with nothing going on', () => {
    expect(projectRun(project(), [ticket('T-1'), ticket('T-2', { status: 'done' })], [])).toBeNull()
    // Auto mode that was on once, and is off now, is not a run.
    expect(projectRun(project({ auto: { ...auto(), enabled: false } }), [ticket('T-1')], [])).toBeNull()
  })

  it('never reads the TODO inbox as a run', () => {
    expect(projectRun(project({ mode: 'todo' }), [ticket('T-1', { status: 'in_progress' })], [])).toBeNull()
  })

  it('reads tickets launched by hand as a run with no steps', () => {
    const run = projectRun(project(), [ticket('T-1', { status: 'in_progress', pickedUpAt: '2026-11-27T21:50:00.000Z' }), ticket('T-2')], [])!
    expect(run.kind).toBe('sessions')
    expect(run.track).toEqual([])
    expect(run.inFlight.map((f) => f.ticket.key)).toEqual(['T-1'])
    expect(run.since).toBe('2026-11-27T21:50:00.000Z')
    expect(run.needsYou).toBe(false)
  })

  it('ignores a leftover in-progress ticket on a project marked done', () => {
    expect(projectRun(project({ doneAt: AT }), [ticket('T-1', { status: 'in_progress' })], [])).toBeNull()
  })

  it('reads a plan build, a ticket-plan draft or a retro out as a run — done project or not', () => {
    const build = { agent: 'runplan', paneId: 'p', startedAt: AT }
    expect(projectRun(project({ runPlanBuild: build }), [], [])).toMatchObject({ kind: 'job', kindLabel: 'Building run plan', since: AT })
    expect(projectRun(project({ ticketPlanBuild: build }), [], [])).toMatchObject({ kind: 'job', kindLabel: 'Drafting ticket plan' })
    const ready = { startedAt: AT, finishedAt: null, session: { agent: 'ready', paneId: 'p', startedAt: AT }, cuttingSince: null, sessionWhy: '', builds: [], adrs: [], sources: [], amended: [], summary: '' }
    expect(projectRun(project({ ticketPlanReady: ready }), [], [])).toMatchObject({ kind: 'job', kindLabel: 'Readying builds', since: AT })
    // It asks nothing: a build takes its slot when its run starts (TICK-2122).
    const doing = projectRun(project({ ticketPlanReady: ready }), [], [])!.doing
    expect(doing).toContain('amending the build tickets')
    expect(doing).not.toMatch(/slot|asks/)
    expect(projectRun(project({ ticketPlanReady: { ...ready, session: null, finishedAt: AT } }), [], [])).toBeNull()
    const retro = { running: { agent: 'retro', paneId: 'p', sessionId: 's', startedAt: AT }, reportedAt: null, sessionId: '', summary: '', findings: [] }
    expect(projectRun(project({ doneAt: AT, retro }), [ticket('T-1', { status: 'done' })], [])).toMatchObject({ kind: 'job', kindLabel: 'Retro' })
  })

  it('keeps a run whose every ticket is finished — a gate still waiting is not a done project', () => {
    const run = projectRun(
      project({ auto: auto({ phase: 'gate', plan: plan('implement', 'merge', 'gate'), cursor: 2 }) }),
      [ticket('T-1', { status: 'merged' })],
      [],
    )!
    expect(run.kind).toBe('plan')
    expect(run.needsYou).toBe(true)
  })
})

const prReview = (status: 'running' | 'done' | 'stopped', n = 1) => ({
  pr: { number: 12, title: 'Fix it', url: '', author: 'a', headRefName: 'fix', baseRefName: 'main', isDraft: false, state: 'OPEN', headSha: 'abc', fetchedAt: AT },
  runs: [{ n, status, headSha: 'abc', reviewKey: `rev-${n}`, startedAt: AT, endedAt: '' }],
})
const planReview = (status: 'running' | 'done' | 'stopped') => ({
  planProjectId: 'plan1',
  runs: [{ n: 1, status, reviewKey: 'prv-1', drafts: 3, builds: 1, startedAt: AT, endedAt: '' }],
})
const working = [ticket('T-1', { status: 'in_progress' })]
const job = { agent: 'runplan', paneId: 'p', startedAt: AT }

describe('runSource — the rule for what counts as a run, per project type', () => {
  for (const mode of ['standard', 'plan', 'predeploy'] as const) {
    it(`${mode}: auto mode, a job out, or tickets in progress by hand`, () => {
      expect(runSource(project({ mode }), [ticket('T-1')])).toBeNull()
      expect(runSource(project({ mode, auto: auto() }), [])).toMatchObject({ kind: 'auto' })
      expect(runSource(project({ mode, ticketPlanBuild: job }), [])).toMatchObject({ kind: 'job' })
      expect(runSource(project({ mode }), working)).toMatchObject({ kind: 'sessions' })
      expect(runSource(project({ mode, doneAt: AT }), working)).toBeNull()
    })
  }

  it('PR review: a review still out, its jButton fixing the findings, a retro, or fixes launched by hand', () => {
    expect(runSource(project({ mode: 'prreview', prReview: prReview('running', 2) }), [])).toEqual({ kind: 'review', subject: 'pr', reviewKey: 'rev-2', n: 2, since: AT })
    expect(runSource(project({ mode: 'prreview', prReview: prReview('done'), auto: auto() }), [])).toMatchObject({ kind: 'auto' })
    expect(runSource(project({ mode: 'prreview', prReview: prReview('done') }), working)).toMatchObject({ kind: 'sessions' })
    const retro = { running: { agent: 'retro', paneId: 'p', sessionId: 's', startedAt: AT }, reportedAt: null, sessionId: '', summary: '', findings: [] }
    expect(runSource(project({ mode: 'prreview', prReview: prReview('done'), retro }), [])).toMatchObject({ kind: 'job', label: 'Retro' })
    // A review that came back, or none yet, is not a run; nor is auto mode that was on once.
    expect(runSource(project({ mode: 'prreview', prReview: prReview('done') }), [ticket('T-1')])).toBeNull()
    expect(runSource(project({ mode: 'prreview', prReview: null }), [])).toBeNull()
    expect(runSource(project({ mode: 'prreview', prReview: prReview('stopped'), auto: { ...auto(), enabled: false } }), [])).toBeNull()
  })

  it('plan review: a review still out', () => {
    expect(runSource(project({ mode: 'planreview', planReview: planReview('running') }), [])).toEqual({ kind: 'review', subject: 'plan', reviewKey: 'prv-1', n: 1, since: AT })
    expect(runSource(project({ mode: 'planreview', planReview: planReview('done') }), [ticket('T-1')])).toBeNull()
    expect(runSource(project({ mode: 'planreview', planReview: null }), [])).toBeNull()
  })

  it("a plan's review of its own spec and ticket plan: a review still out", () => {
    expect(runSource(project({ mode: 'plan', planReview: planReview('running') }), [])).toEqual({ kind: 'review', subject: 'plan', reviewKey: 'prv-1', n: 1, since: AT })
    expect(runSource(project({ mode: 'plan', planReview: planReview('done') }), [])).toBeNull()
  })

  it('a build\'s record never reads as a review out', () => {
    expect(runSource(project({ prReview: prReview('running') }), [])).toBeNull()
  })

  it('monitor: never — its runs live on the Monitors page', () => {
    expect(runSource(project({ mode: 'monitor', auto: auto() }), working)).toBeNull()
  })

  it('TODO list: never', () => {
    expect(runSource(project({ mode: 'todo', auto: auto(), runPlanBuild: job }), working)).toBeNull()
  })
})

describe('projectRun — a review out', () => {
  it('reads a PR review with its review out as a Review run that needs nobody', () => {
    const run = projectRun(project({ mode: 'prreview', prReview: prReview('running', 2) }), [], [])!
    expect(run).toMatchObject({ kind: 'review', kindLabel: 'Review', phaseLabel: 'Reviewing', where: 'Review 2', reviewKey: 'rev-2', since: AT, needsYou: false, attention: null })
    expect(run.track).toEqual([])
  })

  it('reads a plan review the same way, with no step count on its first review', () => {
    const run = projectRun(project({ mode: 'planreview', planReview: planReview('running') }), [], [])!
    expect(run).toMatchObject({ kind: 'review', where: '', reviewKey: 'prv-1' })
    expect(run.doing).toMatch(/plan/)
  })

  it('reads a PR review project\'s jButton as the loop it is', () => {
    const run = projectRun(project({ mode: 'prreview', prReview: prReview('done'), auto: auto({ phase: 'implementing' }) }), [], [])!
    expect(run).toMatchObject({ kind: 'loop', kindLabel: 'jButton', reviewKey: '' })
  })
})

describe('projectRun — the jButton loop', () => {
  const tickets = [
    ticket('T-1'),
    ticket('T-2'),
    ticket('T-3'),
    ticket('T-4', { status: 'done' }),
    ticket('T-5', { labels: ['hitl'] }),
    // What makes the run wait for T-5: AFK work behind it.
    ticket('T-6', { blockedBy: ['t-5'] }),
  ]
  const implementing = auto({
    loop: 3,
    phase: 'implementing',
    phaseStartedAt: '2026-11-27T21:40:00.000Z',
    tickets: ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'],
    dispatched: { 'T-1': '2026-11-27T21:41:00.000Z', 'T-2': '2026-11-27T21:42:00.000Z', 'T-4': '2026-11-27T21:41:30.000Z' },
    watch: { 'T-2': { stoppedSince: '2026-11-27T21:55:00.000Z', nudgedAt: '' } },
  })

  it('splits the phase into in flight, stopped, queued and waiting on you', () => {
    const run = projectRun(project({ auto: implementing }), tickets, [])!
    expect(run).toMatchObject({ kind: 'loop', kindLabel: 'jButton', where: 'Loop 3', phaseLabel: 'Implementing', since: '2026-11-27T21:40:00.000Z' })
    expect(run.inFlight.map((f) => [f.ticket.key, f.state])).toEqual([['T-1', 'working'], ['T-2', 'stopped']])
    expect(run.inFlight[1]!.stoppedSince).toBe('2026-11-27T21:55:00.000Z')
    // One waiting on its own background task says so: it isn't checked in with.
    const waiting = { ...implementing, watch: { 'T-2': { ...implementing.watch['T-2']!, background: true } } }
    expect([run, projectRun(project({ auto: waiting }), tickets, [])!].map((r) => r.inFlight[1]!.background)).toEqual([undefined, true])
    expect(run.queued.map((q) => q.ticket.key)).toEqual(['T-3'])
    expect(run.waiting.map((w) => w.ticket.key)).toEqual(['T-5'])
    expect(run.doing).toBe('2 running, 1 queued, 1 waiting on you of 5 tickets.')
  })

  it('marks the loop phase in progress on its five-step track', () => {
    const run = projectRun(project({ auto: implementing }), tickets, [])!
    expect(run.track.map((s) => s.state)).toEqual(['current', 'todo', 'todo', 'todo', 'todo'])
    const fixing = projectRun(project({ auto: auto({ phase: 'fixing', fixTickets: ['T-1'] }) }), tickets, [])!
    expect(fixing.track.map((s) => s.state)).toEqual(['done', 'done', 'done', 'current', 'todo'])
    const between = projectRun(project({ auto: auto({ phase: 'idle' }) }), tickets, [])!
    expect(between.track.every((s) => s.state === 'todo')).toBe(true)
  })

  it('reads a finished build\'s final review as its own six-step track, not a loop', () => {
    const final = { base: 'sha-base', after: 'loop' as const, report: true, startedAt: AT }
    const run = projectRun(project({ auto: auto({ phase: 'reviewing', final, reviewKey: 'R-2', archReviewKey: 'R-1' }) }), tickets, [])!
    expect(run).toMatchObject({ kind: 'loop', where: 'Final review', phaseLabel: 'Reviewing' })
    expect(run.track.map((s) => s.state)).toEqual(['done', 'done', 'done', 'current', 'todo', 'todo'])
    expect(run.doing).toContain('whole branch against its base')
    // A plan's final review runs past its last step: still the plan's run.
    const afterPlan = projectRun(project({ auto: auto({ phase: 'arch-reviewing', final: { ...final, after: 'plan' } }) }), tickets, [])!
    expect(afterPlan).toMatchObject({ kind: 'plan', kindLabel: 'Run plan', where: 'Final review' })
    expect(afterPlan.track[0]).toEqual({ label: 'Architecture review', state: 'current' })
  })

  it('a HITL ticket beside running ones asks for you without standing the run still', () => {
    const run = projectRun(project({ auto: implementing }), tickets, [])!
    expect(run.attention).toMatchObject({ kind: 'hitl', title: 'Needs you', blocking: false })
    expect(run.needsYou).toBe(false)
  })

  it('stands still once only HITL tickets are left in the phase', () => {
    const left = tickets.map((t) => (t.labels.includes('hitl') || t.key === 'T-6' ? t : { ...t, status: 'done' as const }))
    const run = projectRun(project({ auto: implementing }), left, [])!
    expect(run.attention).toMatchObject({ kind: 'hitl', title: 'Waiting on you', blocking: true })
    expect(run.needsYou).toBe(true)
  })

  it('stands still on HITL tickets the engine found nothing else can move past — the rest blocked behind them', () => {
    const blocked = tickets.map((t) => (t.labels.includes('hitl') ? t : { ...t, status: 'todo' as const }))
    const waits = (hitlWait: AutoLoop['hitlWait']) => projectRun(project({ auto: { ...implementing, dispatched: {}, hitlWait } }), blocked, [])!
    const hitl = blocked.filter((t) => t.labels.includes('hitl')).map((t) => t.key)
    expect(waits(null).attention).toMatchObject({ kind: 'hitl', title: 'Needs you', blocking: false })
    const still = waits({ tickets: hitl, since: AT })
    expect(still.attention).toMatchObject({ kind: 'hitl', title: 'Waiting on you', blocking: true })
    expect(still.attention!.detail).toContain('can move')
    expect(still.needsYou).toBe(true)
  })

  it('does not wait on a HITL ticket nothing is blocked by', () => {
    const run = projectRun(project({ auto: implementing }), tickets.filter((t) => t.key !== 'T-6'), [])!
    expect(run).toMatchObject({ attention: null, needsYou: false, waiting: [] })
  })

  it('shows a HITL ticket the run goes past once someone works it by hand', () => {
    const byHand = tickets.filter((t) => t.key !== 'T-6').map((t) => (t.key === 'T-5' ? { ...t, status: 'in_progress' as const } : t))
    const run = projectRun(project({ auto: implementing }), byHand, [])!
    expect(run.inFlight.map((f) => f.ticket.key)).toContain('T-5')
    expect(run.attention).toBeNull()
  })

  it('offers no launch for a holder another project\'s ticket still blocks', () => {
    const left = [ticket('T-5', { labels: ['hitl'], blockedBy: ['x-1'] }), ticket('T-6', { blockedBy: ['t-5'] })]
    const paused = auto({ phase: 'idle', paused: { reason: 'waiting-human', detail: 'x', at: AT } })
    expect(projectRun(project({ auto: paused }), left, [], [...left, ticket('X-1', { projectId: 'p2' })])!.attention).toMatchObject({ kind: 'paused' })
  })

  it('between loops, paused on the HITL ticket that holds the work left, offers its launch', () => {
    const left = tickets.slice(3)
    const paused = auto({ phase: 'idle', paused: { reason: 'waiting-human', detail: 'T-6 waits behind T-5 (HITL)', at: AT } })
    const run = projectRun(project({ auto: paused }), left, [])!
    expect(run.attention).toMatchObject({ kind: 'hitl', title: 'Waiting on you', detail: 'T-6 waits behind T-5 (HITL)', blocking: true, retryable: false })
    expect(run.waiting.map((w) => w.ticket.key)).toEqual(['T-5'])
    expect(run.needsYou).toBe(true)
  })

  it('an AFK "Figure out: …" ticket waits on you like a HITL one — the loop never takes it (TICK-1223)', () => {
    const figureOut = [ticket('T-1', { status: 'done' }), ticket('T-2', { title: 'Figure out: account deletion', labels: ['afk'] }), ticket('T-3', { blockedBy: ['t-2'] })]
    const run = projectRun(project({ auto: auto({ phase: 'implementing', tickets: ['T-1', 'T-2'] }) }), figureOut, [])!
    expect(run.waiting.map((w) => w.ticket.key)).toEqual(['T-2'])
    expect(run.attention).toMatchObject({ kind: 'hitl', title: 'Waiting on you', blocking: true })
    expect(run.needsYou).toBe(true)
  })

  it('counts a ticket launched by hand beside the run as in flight', () => {
    const run = projectRun(project({ auto: implementing }), [...tickets, ticket('T-9', { status: 'in_progress' })], [])!
    expect(run.inFlight.map((f) => f.ticket.key)).toEqual(['T-1', 'T-2', 'T-9'])
  })

  it('lists the PRs a merge sweep is landing', () => {
    const merging = auto({ phase: 'merging', prs: ['PR-1', 'PR-2', 'PR-9'], mergeDispatchedAt: AT })
    const run = projectRun(project({ auto: merging }), tickets, [pr('PR-2', 'merged'), pr('PR-1'), pr('PR-7')])!
    // In the sweep's order; a PR the store no longer has is left out.
    expect(run.prs.map((p) => p.key)).toEqual(['PR-1', 'PR-2'])
    expect(run.doing).toBe('Merge sweep landing 3 PRs, then the full gate on the tip.')
    expect(run.inFlight).toEqual([])
  })

  it('a pause stands the run still: Retry step is the way out, unless it clears itself', () => {
    const paused = (reason: 'dispatch-failed' | 'waiting-human') =>
      projectRun(project({ auto: auto({ phase: 'merging', paused: { reason, detail: 'herdr is down', at: AT } }) }), tickets, [])!
    expect(paused('dispatch-failed')).toMatchObject({ needsYou: true, doing: 'herdr is down', attention: { kind: 'paused', title: 'Paused', retryable: true, since: AT } })
    expect(paused('waiting-human').attention).toMatchObject({ kind: 'paused', title: 'Waiting on you', retryable: false })
  })

  it('carries a stop request and the orchestrators seen stopped', () => {
    const stopped = { tickets: ['T-1'], dispatchedAt: AT, agent: 'orch-1', paneId: 'p', runs: 1, watch: { stoppedSince: AT, nudgedAt: '' } }
    const run = projectRun(project({ auto: auto({ ...implementing, stopRequested: true, orchestrators: [stopped, { ...stopped, watch: { stoppedSince: '', nudgedAt: '' } }] }) }), tickets, [])!
    expect(run.stopRequested).toBe(true)
    expect(run.orchestratorsStopped).toBe(1)
  })

  it('counts only the orchestrators with a session: a group that waits for the human has none yet', () => {
    const out = { tickets: ['T-1'], dispatchedAt: AT, agent: 'orch-1', paneId: 'p', runs: 1, watch: { stoppedSince: '', nudgedAt: '' } }
    const run = projectRun(project({ auto: auto({ ...implementing, orchestrators: [out, { ...out, dispatchedAt: '', agent: '', paneId: '', runs: 0 }] }) }), tickets, [])!
    expect(run.doing).toContain('through 1 orchestrator.')
  })
})

describe('projectRun — a run plan', () => {
  const steps = plan('implement', 'merge', 'implement', 'gate')

  it('says which step it is on and marks it on the plan\'s own track', () => {
    const run = projectRun(project({ auto: auto({ phase: 'merging-fixes', plan: steps, cursor: 1, prs: ['PR-1'] }) }), [], [pr('PR-1')])!
    expect(run).toMatchObject({ kind: 'plan', kindLabel: 'Run plan', where: 'Step 2 of 4', phaseLabel: 'Merging fixes' })
    expect(run.track).toEqual([
      { label: 'Implement', state: 'done' },
      { label: 'Merge', state: 'current' },
      { label: 'Implement', state: 'todo' },
      { label: 'Gate', state: 'todo' },
    ])
  })

  it('a gate waits for Continue with the step\'s note, until it is passed', () => {
    const gated = { steps: steps.steps.map((s) => (s.kind === 'gate' ? { ...s, note: 'Check the migration first.' } : s)) }
    const at = auto({ phase: 'gate', plan: gated, cursor: 3, phaseStartedAt: '2026-11-08T12:39:43.198Z' })
    const run = projectRun(project({ auto: at }), [], [])!
    expect(run.attention).toEqual({ kind: 'gate', title: 'Gate — waiting for Continue', detail: 'Check the migration first.', since: '2026-11-08T12:39:43.198Z', blocking: true, retryable: false })
    expect(run.needsYou).toBe(true)
    expect(projectRun(project({ auto: { ...at, gatePassed: true } }), [], [])!.attention).toBeNull()
  })

  describe('work set aside behind a HITL ticket (TICK-2079)', () => {
    // T-2 waits for T-9, which waits for the HITL ticket T-8; T-3 is another step's and independent.
    const two = { steps: [newPlanStep({ steps: [] }, 'implement', { id: 's1', tickets: ['T-2'] }), newPlanStep({ steps: [] }, 'merge', { id: 's2' }), newPlanStep({ steps: [] }, 'implement', { id: 's3', tickets: ['T-3'] }), newPlanStep({ steps: [] }, 'merge', { id: 's4' })] }
    const board = (h: Ticket['status'] = 'todo') => [ticket('T-8', { labels: ['hitl'], status: h }), ticket('T-9', { blockedBy: ['t-8'] }), ticket('T-2', { blockedBy: ['t-9'] }), ticket('T-3', { status: 'in_progress' })]
    const aside = { 'T-2': ['T-8'], 'T-9': ['T-8'] }

    it('while later steps run, the card names the HITL ticket and the tickets that wait behind it — and asks for nobody', () => {
      const run = projectRun(project({ auto: auto({ plan: two, cursor: 2, phase: 'implementing', tickets: ['T-3'], dispatched: { 'T-3': AT }, aside }) }), board(), [])!
      expect(run.aside).toBe('T-2, T-9 wait behind T-8 (HITL): the run does everything else first, and waits for it after its last step.')
      expect(run).toMatchObject({ where: 'Step 3 of 4', needsYou: false, attention: null })
    })

    it('past the last step it waits on you, with the HITL ticket\'s launch', () => {
      const detail = 'every step of the plan is done: T-2, T-9 wait behind T-8 (HITL) — work it and the run takes them up'
      const waiting = auto({ plan: two, cursor: 4, phase: 'idle', aside, paused: { reason: 'waiting-human', detail, at: AT } })
      const run = projectRun(project({ auto: waiting }), board().slice(0, 3), [])!
      expect(run).toMatchObject({ where: 'After the last step', needsYou: true, doing: detail })
      expect(run.attention).toMatchObject({ kind: 'hitl', title: 'Waiting on you', detail, blocking: true })
      expect(run.waiting.map((w) => w.ticket.key)).toEqual(['T-8'])
      // The pause already says it: no second sentence.
      expect(run.aside).toBeUndefined()
      expect(run.track.every((s) => s.state === 'done')).toBe(true)
    })

    it('after the answer, the card says which set-aside tickets the round is running', () => {
      const round = auto({ plan: two, cursor: 4, phase: 'fixing', strayRound: true, fixTickets: ['T-9'], takenUp: ['T-9'], dispatched: { 'T-9': AT }, aside })
      const run = projectRun(project({ auto: round }), [ticket('T-8', { labels: ['hitl'], status: 'done' }), ticket('T-9', { status: 'in_progress' }), ticket('T-2', { blockedBy: ['t-9'] })], [])!
      expect(run).toMatchObject({ where: 'After the last step', doing: 'After the last step: a round of its own over T-9, taken up again — run, then merged.', needsYou: false })
      expect(run.aside).toBeUndefined()
    })

    it('a run with nothing set aside carries no such sentence', () => {
      expect(projectRun(project({ auto: auto({ plan: two, cursor: 2, phase: 'implementing', tickets: ['T-3'] }) }), [ticket('T-3', { status: 'in_progress' })], [])!.aside).toBeUndefined()
    })
  })

  it('shows the outcome report as the one last phase, without the plan\'s steps', () => {
    const run = projectRun(project({ auto: auto({ phase: 'reporting', plan: steps, cursor: 3 }) }), [], [])!
    expect(run).toMatchObject({ kind: 'plan', kindLabel: 'Run plan', where: '' })
    expect(run.track).toEqual([{ label: 'Outcome report', state: 'current' }])
  })
})

describe('sortRuns', () => {
  it('puts the runs standing still for you first, then the manual order', () => {
    const run = (key: string, position: number | null, gate: boolean) =>
      projectRun(project({ id: key, key, position, auto: auto(gate ? { phase: 'gate', plan: plan('gate') } : { phase: 'reviewing' }) }), [], [])!
    const sorted = sortRuns([run('PROJ-1', 0, false), run('PROJ-2', 2, true), run('PROJ-3', 1, false), run('PROJ-4', null, true)])
    expect(sorted.map((r) => r.project.key)).toEqual(['PROJ-4', 'PROJ-2', 'PROJ-1', 'PROJ-3'])
  })
})

describe('projectReadiness — what it would take to start a project that isn\'t running', () => {
  const read = (tickets: Ticket[]) => {
    const r = projectReadiness(project(), tickets, tickets)
    return [r.state, readinessText(r)]
  }

  it('is ready while an AFK ticket sits on the frontier', () => {
    expect(read([ticket('T-1'), ticket('T-2'), ticket('T-3', { labels: ['hitl'] })])).toEqual(['ready', '2 ready to run'])
  })
  it('needs you when the frontier is only HITL or paused tickets', () => {
    expect(read([ticket('T-1', { labels: ['hitl'] })])).toEqual(['needs-you', '1 needs you first'])
    expect(read([ticket('T-1', { labels: ['hitl'] }), ticket('T-2', { labels: ['afk', 'paused'] })])).toEqual(['needs-you', '2 need you first'])
    expect(read([ticket('T-1', { title: 'Figure out: account deletion', labels: ['afk'] })])).toEqual(['needs-you', '1 needs you first'])
  })
  it('is blocked when every open ticket waits on another — a HITL ticket behind a blocker included', () => {
    const elsewhere = ticket('X-1', { id: 'x1', projectId: 'other' })
    const mine = [ticket('T-1', { blockedBy: ['x1'] }), ticket('T-2', { labels: ['hitl'], blockedBy: ['x1'] })]
    const r = projectReadiness(project(), mine, [...mine, elsewhere])
    expect([r.state, readinessText(r)]).toEqual(['blocked', '2 blocked'])
  })
  it('is idle when the open tickets are claimed, and empty with nothing open', () => {
    expect(read([ticket('T-1', { assignee: 'claude' })])).toEqual(['idle', 'nothing to start'])
    expect(read([ticket('T-1', { status: 'merged' })])).toEqual(['empty', ''])
    expect(read([])).toEqual(['empty', ''])
  })
})

describe('elapsed', () => {
  const now = Date.parse('2026-11-27T22:00:00.000Z')
  it('reads to the minute, then hours, then days', () => {
    expect(elapsed('2026-11-27T21:59:40.000Z', now)).toBe('now')
    expect(elapsed('2026-11-27T21:43:00.000Z', now)).toBe('17m')
    expect(elapsed('2026-11-27T19:50:00.000Z', now)).toBe('2h 10m')
    expect(elapsed('2026-11-08T12:39:43.198Z', now)).toBe('19d')
  })
  it('is empty for no date, or one that isn\'t', () => {
    expect(elapsed('', now)).toBe('')
    expect(elapsed(null, now)).toBe('')
    expect(elapsed('soon', now)).toBe('')
  })
})
