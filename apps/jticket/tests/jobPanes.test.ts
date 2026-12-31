import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JOB_PANE_IDLE_MS, jobPaneOver, type JobFacts, type JobPane } from '../app/utils/jobPanes'

const SENT = '2026-12-31T10:00:00.000Z'
const LATER = '2026-12-31T10:05:00.000Z'
const pane = (over: Partial<JobPane> = {}): JobPane => ({ paneId: 'w1:p1', role: 'worktree', dispatchedAt: SENT, stoppedFor: JOB_PANE_IDLE_MS, focused: false, background: 0, ...over })
const facts = (over: Partial<JobFacts> = {}): JobFacts => ({ planBuildPane: '', linkedAt: LATER, toldAt: '', slotWait: false, ...over })

describe('jobPaneOver', () => {
  it('a run plan builder is done once its mark is off', () => {
    const p = pane({ role: 'runplan-build' })
    expect(jobPaneOver(p, facts({ planBuildPane: 'w1:p1' }))).toBe(false)
    expect(jobPaneOver(p, facts())).toBe(true)
    // Another build is out: this one is the leftover of the one before.
    expect(jobPaneOver(p, facts({ planBuildPane: 'w1:p9' }))).toBe(true)
  })

  it('a connect session is done once the branch was linked after it was sent', () => {
    expect(jobPaneOver(pane(), facts())).toBe(true)
    expect(jobPaneOver(pane(), facts({ linkedAt: '' }))).toBe(false)
    expect(jobPaneOver(pane(), facts({ linkedAt: '2026-12-30T10:00:00.000Z' }))).toBe(false)
  })

  it('a connect session told of another slot owes a new link, and one a run may still use stays', () => {
    expect(jobPaneOver(pane(), facts({ toldAt: '2026-12-31T10:06:00.000Z' }))).toBe(false)
    expect(jobPaneOver(pane(), facts({ toldAt: '2026-12-31T10:04:00.000Z' }))).toBe(true)
    expect(jobPaneOver(pane(), facts({ slotWait: true }))).toBe(false)
  })

  it('never one at work or asking, just stopped, focused, or with something still running', () => {
    expect(jobPaneOver(pane({ stoppedFor: null }), facts())).toBe(false)
    expect(jobPaneOver(pane({ stoppedFor: JOB_PANE_IDLE_MS - 1 }), facts())).toBe(false)
    expect(jobPaneOver(pane({ focused: true }), facts())).toBe(false)
    expect(jobPaneOver(pane({ background: 1 }), facts())).toBe(false)
  })

  it("leaves every other session's pane alone", () => {
    for (const role of ['implement', 'merge', 'retro', 'other', 'toString']) expect(jobPaneOver(pane({ role }), facts())).toBe(false)
  })
})

const joined = vi.fn()
const pulse = vi.fn()
vi.mock('@jsuite/herdr', () => ({ herdrSessionName: () => 'jticket' }))
vi.mock('../server/utils/herdrBridge', () => ({ joinedPanes: () => joined() }))
vi.mock('../server/utils/transcriptPulse', () => ({ readPulse: (id: string) => pulse(id) }))

describe('closeFinishedJobPanes', () => {
  const herdrJson = vi.fn(async (_args: string[]) => ({}))
  let project: any
  let panes: any[]
  let mod: typeof import('../server/utils/jobPanes')
  let live: typeof import('../server/utils/connectLive')

  const put = (paneId: string, role: string, over: any = {}) => ({
    session: 'jticket',
    sessionId: `s-${paneId}`,
    projectKey: 'PROJ-7',
    row: { role, dispatchedAt: SENT, agent: `${role}-proj-7` },
    ...over,
    pane: { paneId, status: 'idle', seq: 1, focused: false, ...over.pane },
  })
  const closed = () => herdrJson.mock.calls.map(([a]) => a[2])

  beforeEach(async () => {
    vi.resetModules()
    herdrJson.mockClear()
    pulse.mockReset().mockReturnValue(null)
    project = { key: 'PROJ-7', repo: '/r', integrationBranch: 'proj/7', runPlanBuild: null, auto: null, vars: {} }
    panes = [put('p1', 'worktree'), put('p2', 'runplan-build')]
    joined.mockImplementation(() => panes)
    vi.stubGlobal('loadStore', () => ({ projects: [project] }))
    vi.stubGlobal('projectRepoPath', (p: any) => p.repo)
    vi.stubGlobal('findKnownRepo', () => ({ worktreeLinks: [{ branch: 'proj/7', linkedAt: LATER }] }))
    vi.stubGlobal('herdrJson', herdrJson)
    vi.stubGlobal('invalidateHerdrState', () => {})
    vi.stubGlobal('now', () => '2026-12-31T10:10:00.000Z')
    mod = await import('../server/utils/jobPanes')
    live = await import('../server/utils/connectLive')
  })
  afterEach(() => vi.unstubAllGlobals())

  it('closes both, with no run on, once they have been stopped long enough', async () => {
    expect(await mod.closeFinishedJobPanes(0)).toBe(0)
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS - 1)).toBe(0)
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(2)
    expect(herdrJson.mock.calls.map(([a]) => a)).toEqual([['pane', 'close', 'p1'], ['pane', 'close', 'p2']])
  })

  it('starts the wait over when the session took another turn', async () => {
    await mod.closeFinishedJobPanes(0)
    panes = [put('p1', 'worktree', { pane: { seq: 3 } }), put('p2', 'runplan-build', { pane: { status: 'working' } })]
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
    expect(await mod.closeFinishedJobPanes(2 * JOB_PANE_IDLE_MS)).toBe(1)
    expect(closed()).toEqual(['p1'])
  })

  it("keeps a builder that hasn't reported, a run's slot wait, and a session with a task running", async () => {
    project.runPlanBuild = { paneId: 'p2' }
    project.auto = { enabled: true, slotGate: {} }
    await mod.closeFinishedJobPanes(0)
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
    project.runPlanBuild = null
    project.auto = null
    pulse.mockReturnValue({ background: 1 })
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
  })

  it('leaves panes of another herdr session, and ones jTicket never sent', async () => {
    panes = [put('p1', 'worktree', { session: 'default' }), put('p2', 'worktree', { row: null })]
    await mod.closeFinishedJobPanes(0)
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
  })

  it('never closes a connect session while one is being sent or told, nor before it answers what it was told', async () => {
    vi.stubGlobal('herdrAgents', async () => new Map([['worktree-proj-7', 'idle']]))
    let release = () => {}
    vi.stubGlobal('submitPrompt', () => new Promise<void>((r) => { release = r }))
    panes = [put('p1', 'worktree', { row: { role: 'worktree', dispatchedAt: SENT, agent: 'worktree-PROJ-7' } })]
    await mod.closeFinishedJobPanes(0)
    const telling = live.connectOnce(project, 'slot', '', async () => null)
    await vi.waitFor(() => expect(live.connectToldAt('worktree-proj-7')).not.toBe(''))
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
    release()
    await telling
    // Told at 10:10, linked at 10:05: the link is not its answer.
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
  })

  it('one that will not close is tried again', async () => {
    panes = [put('p2', 'runplan-build')]
    await mod.closeFinishedJobPanes(0)
    herdrJson.mockRejectedValueOnce(new Error('busy'))
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS)).toBe(0)
    expect(await mod.closeFinishedJobPanes(JOB_PANE_IDLE_MS + 1)).toBe(1)
  })
})
