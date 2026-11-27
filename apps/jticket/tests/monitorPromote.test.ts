import { describe, expect, it } from 'vitest'
import {
  PROMOTE_LEVELS,
  coercePromoteLevel,
  levelCounts,
  planPromote,
  promoteBlocker,
  promoteDraft,
  promoteProjectTitle,
  promoteRows,
  promoteStanding,
  rowsAtLevel,
  type PromotedWork,
} from '../app/utils/monitorPromote'
import { isRecordOnly } from '../app/utils/reviewFindings'
import { promoteFindings, promotePlace, promotedWork } from '../server/utils/monitorPromote'
import { createMonitor, createMonitorRunProject, recordMonitorReport, runFindingTickets } from '../server/utils/monitors'
import type { Project, Store } from '../server/utils/store'

// Move to build: a monitor run's findings, filed as work on a build project by
// priority level. The findings stay on the run — they are its record.

const REPO = '/repo/acme'
const BASE = 'https://jticket.local'

const work = (over: Partial<PromotedWork> = {}): PromotedWork => ({ ticketId: 'w1', ticketKey: 'TICK-90', projectKey: 'PROJ-5', status: 'todo', finished: false, completedAt: null, ...over })
const finding = (key: string, priority: 'critical' | 'high' | 'medium' | 'low', fingerprint = key.toLowerCase()) => ({
  id: key,
  key,
  title: `Finding ${key}`,
  description: `**Priority:** ${priority}\n\nWhat is wrong.\n\n---\nA record, not work: the monitor MON-1 (Errors) reported this in its run [PROJ-11](${BASE}/projects/PROJ-11). Nothing in a monitor project is dispatched.`,
  monitorFinding: { monitor: 'MON-1', fingerprint, severity: 'high' as const, priority, state: 'new' as const, firstSeenAt: 't', firstSeenRun: 'PROJ-11' },
})
const none = () => null

describe('the level', () => {
  it('is one of four thresholds, most urgent first — all is low and up', () => {
    expect(PROMOTE_LEVELS.map((l) => [l.level, l.label])).toEqual([['critical', 'Critical only'], ['high', 'High and up'], ['medium', 'Medium and up'], ['low', 'All']])
    expect(['Critical', 'high', 'medium', 'low', 'all', 'ALL'].map(coercePromoteLevel)).toEqual(['critical', 'high', 'medium', 'low', 'low', 'low'])
    expect(coercePromoteLevel('info')).toBeNull()
    expect(coercePromoteLevel(undefined)).toBeNull()
  })

  it('takes in every finding at its priority and up', () => {
    const rows = promoteRows([finding('TICK-1', 'low'), finding('TICK-2', 'critical'), finding('TICK-3', 'medium'), finding('TICK-4', 'high')], none, 't')
    expect(rows.map((r) => r.key)).toEqual(['TICK-2', 'TICK-4', 'TICK-3', 'TICK-1'])
    expect(rowsAtLevel(rows, 'critical').map((r) => r.key)).toEqual(['TICK-2'])
    expect(rowsAtLevel(rows, 'high').map((r) => r.key)).toEqual(['TICK-2', 'TICK-4'])
    expect(rowsAtLevel(rows, 'medium').map((r) => r.key)).toEqual(['TICK-2', 'TICK-4', 'TICK-3'])
    expect(rowsAtLevel(rows, 'low')).toHaveLength(4)
    expect(levelCounts(rows)).toEqual({
      critical: { findings: 1, movable: 1 },
      high: { findings: 2, movable: 2 },
      medium: { findings: 3, movable: 3 },
      low: { findings: 4, movable: 4 },
    })
  })
})

describe('a finding that was moved before', () => {
  it('is not moved again while its work ticket is open', () => {
    expect(promoteStanding(null, 't2')).toEqual({ movable: true, again: null })
    expect(promoteStanding(work(), 't2')).toEqual({ movable: false, again: null })
  })

  it('is moved again once that ticket was closed and a later run still found it', () => {
    const closed = work({ status: 'done', finished: true, completedAt: '2026-11-20T00:00:00Z' })
    expect(promoteStanding(closed, '2026-11-21T00:00:00Z')).toEqual({ movable: true, again: closed })
    // The run read the thing before the work was closed: it says nothing about whether the fix held.
    expect(promoteStanding(closed, '2026-11-19T00:00:00Z')).toEqual({ movable: false, again: null })
  })

  it('shows in the rows and the counts', () => {
    const rows = promoteRows([finding('TICK-1', 'high', 'a'), finding('TICK-2', 'high', 'b')], (fp) => (fp === 'a' ? work() : null), 't')
    expect(rows.map((r) => [r.key, r.movable, r.note])).toEqual([['TICK-1', false, 'already TICK-90 on PROJ-5'], ['TICK-2', true, '']])
    expect(levelCounts(rows).high).toEqual({ findings: 2, movable: 1 })
  })
})

describe('the plan', () => {
  const tickets = [finding('TICK-1', 'critical', 'a'), finding('TICK-2', 'high', 'b'), finding('TICK-3', 'low', 'c'), { id: 'n', key: 'TICK-4', title: 'A note', description: '' }]
  const plan = (level: Parameters<typeof planPromote>[0]['level'], keys: string[] | null, workFor: (fp: string) => PromotedWork | null = none) =>
    planPromote({ level, keys, tickets, workFor, runReportedAt: 't', projectKey: 'PROJ-11' })

  it('by level: every finding at it and up, most urgent first, notes left alone', () => {
    expect(plan('high', null).send.map((s) => s.source.key)).toEqual(['TICK-1', 'TICK-2'])
    expect(plan('low', null).send.map((s) => s.source.key)).toEqual(['TICK-1', 'TICK-2', 'TICK-3'])
    expect(plan('critical', null)).toMatchObject({ already: [], refused: [] })
  })

  it('by keys: the named findings; beside a level, only the named ones among it', () => {
    expect(plan(null, ['tick-3', 'TICK-3', 'TICK-1']).send.map((s) => s.source.key)).toEqual(['TICK-1', 'TICK-3'])
    const narrowed = plan('high', ['TICK-2', 'TICK-3', 'TICK-4', 'TICK-99'])
    expect(narrowed.send.map((s) => s.source.key)).toEqual(['TICK-2'])
    expect(narrowed.refused).toEqual([
      { key: 'TICK-3', why: 'its priority is low, below high' },
      { key: 'TICK-4', why: 'not a monitor finding — only findings are moved to a build' },
      { key: 'TICK-99', why: 'not a ticket on PROJ-11' },
    ])
  })

  it('files nothing for a finding whose work ticket is still open', () => {
    const p = plan('high', null, (fp) => (fp === 'a' ? work() : null))
    expect(p.send.map((s) => s.source.key)).toEqual(['TICK-2'])
    expect(p.already).toEqual([{ key: 'TICK-1', ticketKey: 'TICK-90' }])
  })
})

describe('the work ticket', () => {
  it('is an AFK bug that stands on its own: no record footer, a link back, its priority', () => {
    const draft = promoteDraft(finding('TICK-1', 'high'), { monitor: { key: 'MON-1', name: 'Errors' }, run: 'PROJ-11', base: BASE, agency: 'afk' })
    expect(draft).toMatchObject({ title: 'Finding TICK-1', type: 'bug', labels: ['afk', 'monitor:promoted', 'priority:high', 'severity:high'] })
    expect(draft.description).not.toContain('A record, not work')
    expect(draft.description).toContain('What is wrong.')
    expect(draft.description).toContain(`Moved from [TICK-1](${BASE}/tickets/TICK-1), a finding of the monitor MON-1 (Errors) in its run [PROJ-11](${BASE}/projects/PROJ-11).`)
    expect(draft.acceptanceCriteria).toEqual(['What the finding describes no longer stands: a run of MON-1 would not report it again'])
    // On a build it is ordinary work.
    expect(isRecordOnly({ labels: draft.labels }, 'standard')).toBe(false)
  })

  it('is HITL when the human wants to look first, and says when it is a second go', () => {
    const closed = work({ finished: true, status: 'done', completedAt: 't0' })
    const draft = promoteDraft(finding('TICK-1', 'high'), { monitor: { key: 'MON-1', name: 'Errors' }, run: 'PROJ-12', base: BASE, agency: 'hitl', again: closed })
    expect(draft.labels[0]).toBe('hitl')
    expect(draft.description).toContain('It was moved before as TICK-90 (PROJ-5), which was closed — the run still found it.')
  })
})

describe('where findings go', () => {
  it('only a reported monitor run offers the move', () => {
    const run = { status: 'warn' as const, reportedAt: 't' }
    expect(promoteBlocker({ key: 'PROJ-1', mode: 'monitor', monitorRun: run })).toBeNull()
    expect(promoteBlocker({ key: 'PROJ-1', mode: 'monitor', monitorRun: { status: 'running', reportedAt: null } })).toMatch(/still running/)
    expect(promoteBlocker({ key: 'PROJ-1', mode: 'monitor', monitorRun: { status: 'cancelled', reportedAt: null } })).toMatch(/never reported/)
    expect(promoteBlocker({ key: 'PROJ-1', mode: 'standard' })).toMatch(/only a monitor run/)
  })

  it('a new build project, named after the monitor, the level and the day', () => {
    expect(promoteProjectTitle({ name: 'Aikido Scan' }, 'high', '2026-11-28T10:00:00.000Z')).toBe('Aikido Scan fixes — high and up · 2026-11-28')
    expect(promoteProjectTitle({ name: 'Aikido Scan' }, 'low', '2026-11-28T10:00:00.000Z')).toBe('Aikido Scan fixes — all · 2026-11-28')
    expect(promoteProjectTitle({ name: 'Aikido Scan' }, null, '2026-11-28T10:00:00.000Z')).toBe('Aikido Scan fixes · 2026-11-28')
  })
})

// ── On the store ────────────────────────────────────────────────────────────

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

/** A build that was already there — a move never files into one. */
const existing = (s: Store, key: string): Project => {
  const p = { id: `id-${key}`, key, title: `Build ${key}`, description: '', mode: 'standard', repo: REPO, share: null, prompts: {}, createdAt: 't', updatedAt: 't' } as Project
  s.projects.push(p)
  return p
}
const builds = (s: Store) => s.projects.filter((p) => p.mode === 'standard')
const move = (s: Store, project: Project, body: Parameters<typeof promoteFindings>[2], at: string) => {
  const res = promoteFindings(s, project, body, at, BASE)
  if (!res.ok) throw new Error(res.error)
  return res.result
}

function setup() {
  const s = store()
  const made = createMonitor(s, REPO, { name: 'Errors', purpose: 'prod errors', recipe: '## Check\n1. look' }, 't0')
  if (!made.ok) throw new Error(made.error)
  return { s, monitor: made.monitor }
}

function run(s: Store, monitor: Parameters<typeof createMonitorRunProject>[1], at: string, findings: unknown[]) {
  const project = createMonitorRunProject(s, monitor, at)
  const res = recordMonitorReport(s, project, { findings }, BASE, at)
  if (!res.ok) throw new Error(res.error)
  return project
}

const FOUR = [
  { fingerprint: 'a', severity: 'critical', title: 'A' },
  { fingerprint: 'b', severity: 'high', title: 'B' },
  { fingerprint: 'c', severity: 'medium', title: 'C' },
  { fingerprint: 'd', severity: 'info', title: 'D' },
]

describe('moving a run’s findings to a build', () => {
  it('makes a new build project for the level and up, and leaves the findings on the run', () => {
    const { s, monitor } = setup()
    const old = existing(s, 'PROJ-5')
    const project = run(s, monitor, '2026-11-21T10:00:00.000Z', FOUR)
    const res = move(s, project, { level: 'high' }, '2026-11-21T10:30:00.000Z')
    expect(res).toMatchObject({ project: { key: 'PROJ-12', title: 'Errors fixes — high and up · 2026-11-21', url: '/projects/PROJ-12' }, level: 'high', already: [], refused: [] })
    expect(res.sent.map((x) => [x.key, x.ticketKey, x.priority])).toEqual([['TICK-51', 'TICK-55', 'critical'], ['TICK-52', 'TICK-56', 'high']])

    // A build of the run's codebase, made for this move — the one that was already there is untouched.
    const made = s.projects.find((p) => p.key === 'PROJ-12')!
    expect(made).toMatchObject({ mode: 'standard', repo: REPO, integrationBranch: '', share: null })
    expect(made.description).toContain(`found in its run [${project.key}](${BASE}/projects/${project.key}): its findings at high and up, 2 tickets.`)
    expect(s.tickets.filter((t) => t.projectId === old.id)).toHaveLength(0)

    const tickets = s.tickets.filter((t) => t.projectId === made.id)
    expect(tickets.map((t) => [t.key, t.title, t.type, t.status, t.labels])).toEqual([
      ['TICK-55', 'A', 'bug', 'todo', ['afk', 'monitor:promoted', 'priority:critical', 'severity:critical']],
      ['TICK-56', 'B', 'bug', 'todo', ['afk', 'monitor:promoted', 'priority:high', 'severity:high']],
    ])
    expect(tickets[0]!.monitorFinding).toBeUndefined()

    // The run keeps all four findings — the next run still reads them — and two note the ticket they became.
    const findings = runFindingTickets(s, project)
    expect(findings).toHaveLength(4)
    expect(findings.map((t) => t.promoted?.ticketKey ?? null)).toEqual(['TICK-55', 'TICK-56', null, null])
    expect(findings[0]!.promoted).toMatchObject({ ticketId: tickets[0]!.id, projectId: made.id, at: '2026-11-21T10:30:00.000Z' })
  })

  it('makes a project per move, and moves nothing twice', () => {
    const { s, monitor } = setup()
    const project = run(s, monitor, '2026-11-21T10:00:00.000Z', FOUR)
    const first = move(s, project, { level: 'critical', title: '  Stop the bleeding  ' }, '2026-11-21T10:10:00.000Z')
    expect(first.project).toMatchObject({ key: 'PROJ-12', title: 'Stop the bleeding' })
    const all = move(s, project, { level: 'all', agency: 'hitl' }, '2026-11-21T10:20:00.000Z')
    expect(all.project).toMatchObject({ key: 'PROJ-13', title: 'Errors fixes — all · 2026-11-21' })
    expect(all.sent.map((x) => x.key)).toEqual(['TICK-52', 'TICK-53', 'TICK-54'])
    expect(all.already).toEqual([{ key: 'TICK-51', ticketKey: 'TICK-55' }])
    expect(builds(s).map((p) => [p.key, s.tickets.filter((t) => t.projectId === p.id).length])).toEqual([['PROJ-12', 1], ['PROJ-13', 3]])
    expect(s.tickets.find((t) => t.key === 'TICK-56')!.labels[0]).toBe('hitl')

    // Everything is moved: a third press files nothing and makes no empty project.
    const none = move(s, project, { level: 'all' }, '2026-11-21T13:00:00.000Z')
    expect(none).toMatchObject({ project: null, sent: [] })
    expect(none.already).toHaveLength(4)
    expect(builds(s)).toHaveLength(2)
  })

  it('knows a finding across runs by its fingerprint', () => {
    const { s, monitor } = setup()
    const first = run(s, monitor, '2026-11-20T10:00:00.000Z', FOUR.slice(0, 2))
    const made = move(s, first, { level: 'critical' }, '2026-11-20T11:00:00.000Z').project!
    const moved = s.tickets.find((t) => t.labels.includes('monitor:promoted'))!

    // The next run reports both again: the one already moved is not filed a second time.
    const second = run(s, monitor, '2026-11-21T10:00:00.000Z', FOUR.slice(0, 2))
    const place = promotePlace(s, second, '2026-11-21T10:30:00.000Z')
    expect(place.findings.map((f) => [f.title, f.movable, f.work?.ticketKey ?? null])).toEqual([['A', false, moved.key], ['B', true, null]])
    expect(place.counts.high).toEqual({ findings: 2, movable: 1 })
    expect(promotedWork(s, monitor.id).get('a')).toMatchObject({ ticketKey: moved.key, projectKey: made.key, finished: false })

    // Closed as fixed, and a run after that still finds it: the fix didn't take — it can go again.
    moved.status = 'done'
    moved.completedAt = '2026-11-21T12:00:00.000Z'
    expect(promotePlace(s, second, 't').findings[0]).toMatchObject({ movable: false, note: `fixed as ${moved.key} (${made.key}) since this run` })
    const third = run(s, monitor, '2026-11-22T10:00:00.000Z', FOUR.slice(0, 1))
    expect(promotePlace(s, third, 't').findings[0]).toMatchObject({ movable: true, note: `${moved.key} (${made.key}) was closed, and this run still found it` })
    const again = move(s, third, { level: 'critical' }, '2026-11-22T11:00:00.000Z')
    expect(again.sent).toHaveLength(1)
    expect(again.project!.key).not.toBe(made.key)
    expect(s.tickets.find((t) => t.key === again.sent[0]!.ticketKey)!.description).toContain(`It was moved before as ${moved.key} (${made.key}), which was closed`)

    // A work ticket someone moved to another project is still the work; one deleted counts for nothing.
    const elsewhere = existing(s, 'PROJ-99')
    const live = s.tickets.find((t) => t.key === again.sent[0]!.ticketKey)!
    live.projectId = elsewhere.id
    expect(promotePlace(s, third, 't').findings[0]).toMatchObject({ movable: false, work: { ticketKey: live.key, projectKey: 'PROJ-99' } })
    s.tickets = s.tickets.filter((t) => !t.labels.includes('monitor:promoted'))
    expect(promotePlace(s, third, 't').findings[0]).toMatchObject({ movable: true, work: null })
  })

  it('says what a move would work with: the findings, the counts and the new project’s title per level', () => {
    const { s, monitor } = setup()
    const project = run(s, monitor, '2026-11-21T10:00:00.000Z', FOUR)
    const place = promotePlace(s, project, '2026-11-28T10:00:00.000Z')
    expect(place).toMatchObject({ offered: true, monitor: { key: 'MON-1', name: 'Errors' } })
    expect(place.counts.low).toEqual({ findings: 4, movable: 4 })
    expect(place.titles).toEqual({
      critical: 'Errors fixes — critical only · 2026-11-28',
      high: 'Errors fixes — high and up · 2026-11-28',
      medium: 'Errors fixes — medium and up · 2026-11-28',
      low: 'Errors fixes — all · 2026-11-28',
    })
    expect('targets' in place).toBe(false)
  })

  it('refuses a request that names no level, or a project that is not a reported run — and makes nothing', () => {
    const { s, monitor } = setup()
    const other = existing(s, 'PROJ-5')
    const project = run(s, monitor, '2026-11-21T10:00:00.000Z', FOUR)
    const before = s.projects.length
    const ask = (body: Parameters<typeof promoteFindings>[2], p: Project = project) => promoteFindings(s, p, body, 't', BASE)
    expect(ask({})).toMatchObject({ ok: false, status: 400 })
    expect(ask({ level: 'urgent' })).toMatchObject({ ok: false, status: 400 })
    expect(ask({ level: 'high', agency: 'robots' })).toMatchObject({ ok: false, status: 400 })
    expect(ask({ level: 'high', title: 7 })).toMatchObject({ ok: false, status: 400 })
    expect(ask({ level: 'high' }, other)).toMatchObject({ ok: false, status: 409 })
    const running = createMonitorRunProject(s, monitor, 't9')
    expect(promotePlace(s, running, 't')).toMatchObject({ offered: false, why: expect.stringMatching(/still running/) })
    expect(ask({ level: 'high' }, running)).toMatchObject({ ok: false, status: 409 })
    // An old client's `to` is not a way in: the move still makes its own project.
    const res = promoteFindings(s, project, { level: 'critical', to: 'PROJ-5' } as never, '2026-11-21T11:00:00.000Z', BASE)
    if (!res.ok) throw new Error(res.error)
    expect(res.result.project!.key).not.toBe('PROJ-5')
    expect(s.tickets.filter((t) => t.projectId === other.id)).toHaveLength(0)
    expect(s.projects).toHaveLength(before + 2)
  })
})
