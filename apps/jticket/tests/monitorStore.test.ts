import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  createMonitor,
  createMonitorRunProject,
  deleteMonitor,
  deleteMonitorRun,
  endMonitorRun,
  findMonitor,
  monitorRuns,
  monitorView,
  monitorsOfRepo,
  previousRunFindings,
  recordMonitorReport,
  runFindingTickets,
  writeMonitorFields,
} from '../server/utils/monitors'
import type { Store } from '../server/utils/store'

// Monitors on the store: a monitor record, the projects its runs are, and the
// finding tickets a run's report becomes. Rules: tests/monitors.test.ts.

const repo = mkdtempSync(join(tmpdir(), 'jticket-monitor-'))
writeFileSync(join(repo, 'sentry.properties'), 'org=acme\n')
afterAll(() => rmSync(repo, { recursive: true, force: true }))

const BASE = 'https://jticket.local'
const store = (): Store =>
  ({
    projects: [],
    tickets: [],
    docs: [],
    prs: [],
    repos: [],
    shares: [],
    promptDefaults: {},
    graphs: [],
    monitors: [],
    counters: { project: 10, ticket: 50, doc: 0, pr: 0, graph: 0, monitor: 0 },
  }) as Store

const ready = (s: Store) => {
  const made = createMonitor(s, repo, { name: 'Errors', purpose: 'prod errors', recipe: '## Check\n1. look', sources: ['sentry.properties'], verified: true }, 't0')
  if (!made.ok) throw new Error(made.error)
  return made.monitor
}

/** One whole run: its project, then its report. */
function run(s: Store, monitor: ReturnType<typeof ready>, at: string, body: unknown) {
  const project = createMonitorRunProject(s, monitor, at)
  const res = recordMonitorReport(s, project, body, BASE, at)
  if (!res.ok) throw new Error(res.error)
  return { project, result: res.result }
}

describe('creating a monitor', () => {
  it('makes a draft from only what it should watch, keyed MON-n in its codebase', () => {
    const s = store()
    const made = createMonitor(s, repo, { purpose: 'droplet health and disk' }, 't0')
    expect(made).toMatchObject({ ok: true, monitor: { key: 'MON-1', repo, name: 'Droplet health and disk', recipe: '', verified: false, setup: null } })
    expect(monitorsOfRepo(s, repo)).toHaveLength(1)
    expect(findMonitor(s, 'MON-1')?.purpose).toBe('droplet health and disk')
    expect(monitorView(s, findMonitor(s, 'MON-1')!, null)).toMatchObject({ state: 'draft', runs: [], runCount: 0, lastRun: null, running: null })
  })

  it('needs a purpose or a recipe, and takes no key when it is refused', () => {
    const s = store()
    expect(createMonitor(s, repo, { name: 'x' }, 't0')).toMatchObject({ ok: false, error: expect.stringMatching(/purpose.*or recipe/) })
    expect(createMonitor(s, repo, { purpose: 'p', sources: ['../outside'] }, 't0')).toMatchObject({ ok: false, error: expect.stringMatching(/not a file inside the repo/) })
    expect(s.counters.monitor).toBe(0)
    expect(s.monitors).toEqual([])
  })

  it('hashes its sources, so a changed one marks it stale', () => {
    const s = store()
    const monitor = ready(s)
    expect(monitor.sources).toEqual([{ path: 'sentry.properties', hash: expect.stringMatching(/^[0-9a-f]{16}$/) }])
    expect(monitorView(s, monitor, null).state).toBe('ready')
    writeFileSync(join(repo, 'sentry.properties'), 'org=other\n')
    expect(monitorView(s, monitor, null)).toMatchObject({ state: 'stale', changed: ['sentry.properties'] })
    // Rewriting the recipe is writing it against the files as they are now.
    writeMonitorFields(monitor, { recipe: '## Check\n1. look again' }, 't1')
    expect(monitorView(s, monitor, null).state).toBe('ready')
  })
})

describe("the setup session's write", () => {
  it('fills a draft, takes the setup mark off, and is unverified unless it says so', () => {
    const s = store()
    const made = createMonitor(s, repo, { purpose: 'prod errors' }, 't0')
    if (!made.ok) throw new Error(made.error)
    const monitor = made.monitor
    monitor.setup = { agent: 'monitor-setup-MON-1', paneId: 'p1', sessionId: 's1', startedAt: 't0' }
    expect(monitorView(s, monitor, new Map([['monitor-setup-MON-1', 'working']])).settingUp).toBe(true)
    expect(monitorView(s, monitor, new Map()).settingUp).toBe(false)

    expect(writeMonitorFields(monitor, { tool: 'Sentry', recipe: '## Check', access: 'sentry-cli' }, 't1')).toBeNull()
    expect(monitor).toMatchObject({ tool: 'Sentry', recipe: '## Check', verified: false, setup: null, updatedAt: 't1', purpose: 'prod errors' })
    writeMonitorFields(monitor, { recipe: '## Check v2', verified: true }, 't2')
    expect(monitor.verified).toBe(true)
    // A rename alone keeps the recipe and its verification.
    writeMonitorFields(monitor, { name: 'Production errors' }, 't3')
    expect(monitor).toMatchObject({ name: 'Production errors', recipe: '## Check v2', verified: true })
  })
})

describe('a run', () => {
  it('is its own monitor project, running until it reports', () => {
    const s = store()
    const monitor = ready(s)
    const project = createMonitorRunProject(s, monitor, '2026-11-21T10:00:00.000Z')
    expect(project).toMatchObject({ key: 'PROJ-11', mode: 'monitor', repo, monitorRun: { monitorId: monitor.id, monitorKey: 'MON-1', status: 'running', reportedAt: null } })
    expect(project.title).toMatch(/^MON-1 Errors · /)
    const view = monitorView(s, monitor, new Map())
    expect(view).toMatchObject({ runCount: 1, lastRun: null, running: { project: 'PROJ-11', status: 'running', live: false } })
  })

  it("files its report's findings as record tickets, all new on a first run", () => {
    const s = store()
    const monitor = ready(s)
    const { project, result } = run(s, monitor, '2026-11-21T10:00:00.000Z', {
      status: 'alert',
      summary: 'Two errors.',
      findings: [
        { fingerprint: 'sentry:A', severity: 'low', title: 'Slow query' },
        { fingerprint: 'sentry:B', severity: 'high', title: 'TypeError in checkout', url: 'https://sentry.test/B', where: 'production' },
      ],
    })
    expect(result).toMatchObject({ status: 'alert', comparedTo: '', gone: [], dropped: 0, wasRunning: true })
    expect(result.findings.map((f) => [f.ticket, f.fingerprint, f.state])).toEqual([['TICK-51', 'sentry:b', 'new'], ['TICK-52', 'sentry:a', 'new']])
    const tickets = runFindingTickets(s, project)
    expect(tickets[0]).toMatchObject({
      title: 'TypeError in checkout',
      type: 'bug',
      status: 'todo',
      projectId: project.id,
      labels: ['hitl', 'monitor:finding', 'monitor:new', 'priority:high', 'severity:high'],
      monitorFinding: { monitor: 'MON-1', fingerprint: 'sentry:b', severity: 'high', priority: 'high', state: 'new', firstSeenRun: 'PROJ-11', url: 'https://sentry.test/B', where: 'production' },
    })
    expect(project.monitorRun).toMatchObject({ status: 'alert', summary: 'Two errors.', reportedAt: '2026-11-21T10:00:00.000Z' })
    expect(monitorView(s, monitor, null)).toMatchObject({ running: null, lastRun: { project: 'PROJ-11', status: 'alert', findings: 2, fresh: 2, recurring: 0, gone: 0, worst: 'high' } })
  })

  it('marks what the run before had as recurring, and what it no longer reports as gone', () => {
    const s = store()
    const monitor = ready(s)
    run(s, monitor, '2026-11-20T10:00:00.000Z', { findings: [{ fingerprint: 'a', severity: 'high', title: 'A' }, { fingerprint: 'b', severity: 'low', title: 'B' }] })
    const second = run(s, monitor, '2026-11-21T10:00:00.000Z', { findings: [{ fingerprint: 'A', severity: 'high', title: 'A, reworded' }, { fingerprint: 'c', severity: 'medium', title: 'C' }] })
    expect(second.result).toMatchObject({ status: 'alert', comparedTo: 'PROJ-11', gone: [{ fingerprint: 'b', title: 'B', severity: 'low' }] })
    expect(second.result.findings.map((f) => [f.fingerprint, f.state])).toEqual([['a', 'recurring'], ['c', 'new']])
    const recurring = runFindingTickets(s, second.project).find((t) => t.monitorFinding.fingerprint === 'a')!
    expect(recurring.monitorFinding).toMatchObject({ state: 'recurring', firstSeenAt: '2026-11-20T10:00:00.000Z', firstSeenRun: 'PROJ-11' })
    expect(recurring.labels).toContain('monitor:recurring')
    // Each run keeps its own tickets: the first run's are untouched.
    expect(runFindingTickets(s, monitorRuns(s, monitor)[1]!)).toHaveLength(2)
    expect(monitorView(s, monitor, null).lastRun).toMatchObject({ project: 'PROJ-12', findings: 2, fresh: 1, recurring: 1, gone: 1 })
  })

  it('compares past a run that could not run, which itself has nothing gone', () => {
    const s = store()
    const monitor = ready(s)
    run(s, monitor, '2026-11-19T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }] })
    const failed = run(s, monitor, '2026-11-20T10:00:00.000Z', { status: 'error', summary: 'sentry-cli is logged out', findings: [] })
    expect(failed.result).toMatchObject({ status: 'error', comparedTo: '', gone: [] })
    expect(previousRunFindings(s, monitor).run?.key).toBe('PROJ-11')
    const third = run(s, monitor, '2026-11-21T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }] })
    expect(third.result.findings[0]).toMatchObject({ state: 'recurring' })
    expect(third.result.comparedTo).toBe('PROJ-11')
    // The page's "last run" is the newest report, even one that could not run.
    expect(monitorView(s, monitor, null).lastRun?.project).toBe('PROJ-13')
  })

  it('lets a second report of the same run replace the first, ticket for ticket', () => {
    const s = store()
    const monitor = ready(s)
    const { project } = run(s, monitor, '2026-11-21T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }, { fingerprint: 'b', title: 'B' }] })
    const [a] = runFindingTickets(s, project)
    const again = recordMonitorReport(s, project, { status: 'warn', findings: [{ fingerprint: 'a', severity: 'low', title: 'A, clearer' }, { fingerprint: 'c', title: 'C' }] }, BASE, '2026-11-21T10:05:00.000Z')
    if (!again.ok) throw new Error(again.error)
    expect(again.result.wasRunning).toBe(false)
    const after = runFindingTickets(s, project)
    expect(after.map((t) => [t.key, t.title])).toEqual([[a!.key, 'A, clearer'], ['TICK-53', 'C']])
    expect(after[0]!.labels).toContain('severity:low')
  })

  it("tags each finding with the priority the run triaged it as, and hands it to the next run", () => {
    const s = store()
    const monitor = ready(s)
    const first = run(s, monitor, '2026-11-20T10:00:00.000Z', {
      findings: [
        { fingerprint: 'cve-1', severity: 'critical', priority: 'low', priorityWhy: 'dev-only dependency', title: 'CVE in a build tool' },
        { fingerprint: 'disk', severity: 'medium', priority: 'critical', title: 'Disk at 97% on db-1' },
      ],
    })
    // Most urgent first, whatever the severities say.
    expect(first.result.findings.map((f) => [f.fingerprint, f.priority, f.severity])).toEqual([['disk', 'critical', 'medium'], ['cve-1', 'low', 'critical']])
    const [disk, cve] = runFindingTickets(s, first.project)
    expect(disk!.labels).toEqual(['hitl', 'monitor:finding', 'monitor:new', 'priority:critical', 'severity:medium'])
    expect(cve!.monitorFinding.priority).toBe('low')
    expect(cve!.description).toContain('**Priority:** low — dev-only dependency · **Severity:** critical')
    expect(previousRunFindings(s, monitor).findings.map((f) => [f.fingerprint, f.priority])).toEqual([['disk', 'critical'], ['cve-1', 'low']])
    // A re-triage in a second report of the run replaces the tag.
    const again = recordMonitorReport(s, first.project, { findings: [{ fingerprint: 'disk', severity: 'medium', priority: 'high', title: 'Disk at 97% on db-1' }] }, BASE, '2026-11-20T10:05:00.000Z')
    if (!again.ok) throw new Error(again.error)
    expect(runFindingTickets(s, first.project)[0]!.labels).toEqual(['hitl', 'monitor:finding', 'monitor:new', 'priority:high', 'severity:medium'])
  })

  it('refuses a report for a project that is not a monitor run, or with no findings list', () => {
    const s = store()
    const monitor = ready(s)
    const project = createMonitorRunProject(s, monitor, 't1')
    expect(recordMonitorReport(s, project, { status: 'ok' }, BASE, 't2')).toMatchObject({ ok: false, status: 400 })
    expect(project.monitorRun.status).toBe('running')
    expect(recordMonitorReport(s, { ...project, mode: 'standard' }, { findings: [] }, BASE, 't2')).toMatchObject({ ok: false, status: 409 })
  })

  it('can end without reporting — cancelled, or its session gone', () => {
    const s = store()
    const monitor = ready(s)
    const project = createMonitorRunProject(s, monitor, 't1')
    endMonitorRun(project, 'cancelled', '', 't2')
    expect(project.monitorRun).toMatchObject({ status: 'cancelled', reportedAt: null })
    expect(monitorView(s, monitor, null)).toMatchObject({ running: null, lastRun: null, runCount: 1 })
  })
})

describe('deleting', () => {
  it('a run takes its finding tickets with it and orphans what a human added', () => {
    const s = store()
    const monitor = ready(s)
    const { project } = run(s, monitor, '2026-11-21T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }] })
    s.tickets.push({ ...s.tickets[0]!, id: 'note', key: 'TICK-99', title: 'my note', monitorFinding: undefined })
    deleteMonitorRun(s, project, 't9')
    expect(s.projects).toEqual([])
    expect(s.tickets.map((t) => [t.key, t.projectId])).toEqual([['TICK-99', null]])
    expect(s.monitors).toHaveLength(1)
  })

  it('a monitor takes every run of it, and leaves the codebase’s others', () => {
    const s = store()
    const monitor = ready(s)
    const other = createMonitor(s, repo, { purpose: 'hygiene' }, 't0')
    if (!other.ok) throw new Error(other.error)
    run(s, monitor, '2026-11-20T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }] })
    run(s, monitor, '2026-11-21T10:00:00.000Z', { findings: [{ fingerprint: 'a', title: 'A' }] })
    expect(deleteMonitor(s, monitor, 't9').sort()).toEqual(['PROJ-11', 'PROJ-12'])
    expect(s.projects).toEqual([])
    expect(s.tickets).toEqual([])
    expect(s.monitors.map((m) => m.key)).toEqual(['MON-2'])
  })
})
