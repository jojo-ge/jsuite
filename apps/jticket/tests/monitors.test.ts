import { describe, expect, it } from 'vitest'
import {
  MONITOR_PRIORITIES,
  atOrAbove,
  cleanMonitorFields,
  cleanMonitorReport,
  coerceMonitor,
  coerceMonitorRun,
  coercePriority,
  compareToPrevious,
  deriveRunStatus,
  findingPriority,
  isMonitorProject,
  monitorFindingDescription,
  monitorFindingLabels,
  monitorNameFrom,
  monitorRunBlocker,
  monitorRunTitle,
  monitorState,
  monitorsNeedingAttention,
  monitorsToRun,
  normalFingerprint,
  priorityFromSeverity,
  runAgo,
  runCountsText,
  titleFingerprint,
  withFindingPriority,
  type PreviousFinding,
} from '../app/utils/monitors'
import { isRecordOnly, recordOnlyError } from '../app/utils/reviewFindings'
import { projectTypeLabel, projectTypeNoun } from '../app/utils/projectType'
import { doneBlocker, retroBlocker } from '../app/utils/projectDone'
import { PROMPT_KIND_META, resolveMonitorPrompt, TICKET_PROMPT_KINDS } from '../app/utils/prompts'
import { coerceProjectMode } from '../server/utils/store'
import { autoModeBlocker } from '../server/utils/autoLoop'

// Monitors: a codebase's repeatable checks. These are the rules — what a
// monitor is, what a run's report becomes, and how a finding is told new from
// recurring. The store half is tests/monitorStore.test.ts.

describe('a monitor', () => {
  it('is a draft until it has a recipe, and stale once a file it rests on changed', () => {
    expect(monitorState({ recipe: '' }, [])).toBe('draft')
    expect(monitorState({ recipe: '  ' }, ['package.json'])).toBe('draft')
    expect(monitorState({ recipe: '## Check' }, [])).toBe('ready')
    expect(monitorState({ recipe: '## Check' }, ['sentry.properties'])).toBe('stale')
  })

  it('cannot run as a draft', () => {
    expect(monitorRunBlocker({ key: 'MON-1', recipe: '' })).toMatch(/MON-1 is a draft.*setup/)
    expect(monitorRunBlocker({ key: 'MON-1', recipe: '## Check' })).toBeNull()
  })

  it('is named from what it should watch when no name is given', () => {
    expect(monitorNameFrom('new production errors in Sentry since the last run.')).toBe('New production errors in Sentry since')
    expect(monitorNameFrom('codebase hygiene')).toBe('Codebase hygiene')
    expect(monitorNameFrom('')).toBe('')
  })

  it('takes only the fields a write names, and refuses text over its cap', () => {
    const { fields, problems } = cleanMonitorFields({ name: ' Errors ', recipe: '## Check', verified: true, sources: ['a.json', { path: 'b.yml' }, 7], nope: 1 })
    expect(problems).toEqual([])
    expect(fields).toEqual({ name: 'Errors', recipe: '## Check', verified: true, sources: ['a.json', 'b.yml'] })
    expect(cleanMonitorFields({ recipe: 'x'.repeat(20_001) }).problems[0]).toMatch(/recipe is over 20000/)
    expect(cleanMonitorFields({ name: 3, sources: 'a' }).problems).toHaveLength(2)
  })

  it('is coerced from a store file, and dropped when it is not one', () => {
    expect(coerceMonitor({ id: 'm1', key: 'MON-2', repo: '/code/shop', setup: { agent: 'a' } })).toMatchObject({
      key: 'MON-2', name: 'MON-2', recipe: '', verified: false, sources: [], setup: { agent: 'a', paneId: '' },
    })
    expect(coerceMonitor({ id: 'm1', key: 'PROJ-2', repo: '/code/shop' })).toBeNull()
    expect(coerceMonitor({ id: 'm1', key: 'MON-2' })).toBeNull()
    expect(coerceMonitor(null)).toBeNull()
  })
})

describe('a monitor project', () => {
  it('is its own mode, shown as Monitor', () => {
    expect(coerceProjectMode('monitor')).toBe('monitor')
    expect(projectTypeLabel('monitor')).toBe('Monitor')
    expect(projectTypeNoun('monitor')).toBe('monitor')
    expect(isMonitorProject({ mode: 'monitor' })).toBe(true)
    expect(isMonitorProject({ mode: 'standard' })).toBe(false)
  })

  it('holds records only: nothing on it is ever dispatched', () => {
    const finding = { key: 'TICK-9', labels: ['hitl', 'monitor:finding'], monitorFinding: { fingerprint: 'x' } }
    const note = { key: 'TICK-3', labels: ['afk'] }
    expect(isRecordOnly(finding, 'monitor')).toBe(true)
    expect(isRecordOnly(note, 'monitor')).toBe(true)
    expect(recordOnlyError(finding, { key: 'PROJ-7', mode: 'monitor' })).toMatch(/TICK-9 is a monitor finding on PROJ-7.*never dispatched/)
    expect(recordOnlyError(note, { key: 'PROJ-7', mode: 'monitor' })).toMatch(/TICK-3 is a note on PROJ-7, a monitor run.*never dispatched/)
    expect(recordOnlyError(note, { key: 'PROJ-7', mode: 'standard' })).toBe('')
  })

  it('is never marked done, retro’d or put in auto mode', () => {
    expect(doneBlocker({ key: 'PROJ-7', mode: 'monitor' })).toMatch(/one run of a monitor/)
    expect(retroBlocker({ key: 'PROJ-7', mode: 'monitor', repo: '/code/shop' })).toMatch(/one run of a monitor/)
    expect(autoModeBlocker({ projects: [], tickets: [] } as never, { key: 'PROJ-7', mode: 'monitor', repo: '/code/shop' } as never)).toMatch(/PROJ-7 is a monitor project/)
  })

  it('is titled by its monitor and when it ran', () => {
    expect(monitorRunTitle({ key: 'MON-3', name: 'Sentry errors' }, new Date(2026, 10, 21, 14, 5).toISOString())).toBe('MON-3 Sentry errors · 2026-11-21 14:05')
  })

  it('reads a stored run back, an unknown status as cancelled', () => {
    expect(coerceMonitorRun({ monitorId: 'm1', monitorKey: 'MON-1', status: 'alert', reportedAt: 't', gone: [{ fingerprint: 'f', title: 'T', severity: 'nope' }] })).toMatchObject({
      status: 'alert', reportedAt: 't', session: null, gone: [{ fingerprint: 'f', title: 'T', severity: 'medium' }],
    })
    expect(coerceMonitorRun({ monitorId: 'm1', status: 'weird' })?.status).toBe('cancelled')
    expect(coerceMonitorRun({})).toBeNull()
  })
})

describe("a run's report", () => {
  it('must carry a findings list — [] when the check found nothing', () => {
    expect(cleanMonitorReport({ status: 'ok' })).toEqual({ ok: false, error: expect.stringMatching(/findings must be a list/) })
    const clean = cleanMonitorReport({ status: 'OK', summary: ' all quiet ', findings: [] })
    expect(clean).toMatchObject({ ok: true, report: { status: 'ok', summary: 'all quiet', findings: [], dropped: 0 } })
  })

  it('drops a finding with no title or a repeated fingerprint, and sorts most severe first', () => {
    const clean = cleanMonitorReport({
      findings: [
        { fingerprint: 'Issue  42', severity: 'low', title: 'Slow query' },
        { severity: 'critical', title: 'Disk at 97%\non db-1' },
        { title: '' },
        { fingerprint: 'issue 42', severity: 'high', title: 'Slow query again' },
      ],
    })
    if (!clean.ok) throw new Error('expected a clean report')
    expect(clean.report.dropped).toBe(2)
    expect(clean.report.findings.map((f) => [f.severity, f.title, f.fingerprint])).toEqual([
      ['critical', 'Disk at 97% on db-1', 'title:disk-at-97-on-db-1'],
      ['low', 'Slow query', 'issue 42'],
    ])
  })

  it('reads the severities tools use, keeps only an http url and a commit-shaped headOid', () => {
    const clean = cleanMonitorReport({
      headOid: 'not a sha',
      findings: [
        { title: 'a', severity: 'WARNING', url: 'javascript:alert(1)' },
        { title: 'b', severity: 'blocker', url: 'https://sentry.io/issues/1' },
        { title: 'c', severity: 'whatever' },
      ],
    })
    if (!clean.ok) throw new Error('expected a clean report')
    expect(clean.report.headOid).toBe('')
    expect(clean.report.findings.map((f) => [f.title, f.severity, f.url])).toEqual([
      ['b', 'critical', 'https://sentry.io/issues/1'],
      ['a', 'medium', ''],
      ['c', 'medium', ''],
    ])
    expect(cleanMonitorReport({ headOid: 'abc1234', findings: [] })).toMatchObject({ report: { headOid: 'abc1234' } })
  })

  it("takes the session's word for the status, and reads the findings when it gave none", () => {
    expect(deriveRunStatus('ok', [{ severity: 'critical' }])).toBe('ok')
    expect(deriveRunStatus('error', [])).toBe('error')
    expect(deriveRunStatus(null, [{ severity: 'low' }, { severity: 'high' }])).toBe('alert')
    expect(deriveRunStatus(null, [{ severity: 'medium' }])).toBe('warn')
    expect(deriveRunStatus(null, [{ severity: 'info' }])).toBe('ok')
    expect(deriveRunStatus(null, [])).toBe('ok')
  })

  it('fingerprints fold case and spacing, and fall back to the title', () => {
    expect(normalFingerprint('  Sentry:WEB-4F2 ')).toBe('sentry:web-4f2')
    expect(titleFingerprint('Disk at 91% on db-prod-1!')).toBe('title:disk-at-91-on-db-prod-1')
  })
})

describe("a finding's priority", () => {
  const report = (findings: unknown[]) => {
    const clean = cleanMonitorReport({ findings })
    if (!clean.ok) throw new Error('expected a clean report')
    return clean.report.findings
  }

  it('is one of four levels — the run\'s triage, read off the severity when it gave none', () => {
    expect(MONITOR_PRIORITIES).toEqual(['critical', 'high', 'medium', 'low'])
    expect(report([{ title: 'a', severity: 'high' }, { title: 'b', severity: 'info' }, { title: 'c' }]).map((f) => [f.title, f.severity, f.priority])).toEqual([
      ['a', 'high', 'high'],
      ['c', 'medium', 'medium'],
      ['b', 'info', 'low'],
    ])
    expect(priorityFromSeverity('info')).toBe('low')
  })

  it('stands apart from the severity, with one line of why', () => {
    const [f] = report([{ title: 'CVE in a dev tool', severity: 'critical', priority: 'Low', priorityWhy: ' dev-only:\nnot in the production graph ' }])
    expect(f).toMatchObject({ severity: 'critical', priority: 'low', priorityWhy: 'dev-only: not in the production graph' })
  })

  it('reads the words trackers use, and falls back on the severity for one it does not know', () => {
    expect(['P0', 'urgent', 'p1', 'p2', 'P3', 'info'].map(coercePriority)).toEqual(['critical', 'critical', 'high', 'medium', 'low', 'low'])
    expect(coercePriority('soon')).toBeNull()
    expect(report([{ title: 'a', severity: 'high', priority: 'soon' }])[0]!.priority).toBe('high')
  })

  it('orders a report: most urgent first, the more severe first within a priority', () => {
    const order = report([
      { title: 'low sev, critical pri', severity: 'low', priority: 'critical' },
      { title: 'critical sev, low pri', severity: 'critical', priority: 'low' },
      { title: 'high both', severity: 'high' },
      { title: 'critical sev, high pri', severity: 'critical', priority: 'high' },
    ]).map((f) => f.title)
    expect(order).toEqual(['low sev, critical pri', 'critical sev, high pri', 'high both', 'critical sev, low pri'])
  })

  it('is a threshold: a level takes in that priority and everything more urgent', () => {
    expect(MONITOR_PRIORITIES.filter((p) => atOrAbove(p, 'critical'))).toEqual(['critical'])
    expect(MONITOR_PRIORITIES.filter((p) => atOrAbove(p, 'medium'))).toEqual(['critical', 'high', 'medium'])
    expect(MONITOR_PRIORITIES.filter((p) => atOrAbove(p, 'low'))).toHaveLength(4)
  })

  it('is filled in on a finding ticket filed before runs triaged, tag and all', () => {
    const old = { key: 'TICK-1', labels: ['hitl', 'monitor:finding', 'monitor:new', 'severity:info', 'mine'], monitorFinding: { monitor: 'MON-1', fingerprint: 'a', severity: 'info' as const, state: 'new' as const, firstSeenAt: 't', firstSeenRun: 'PROJ-1' } }
    const read = withFindingPriority(old)
    expect(read.monitorFinding.priority).toBe('low')
    expect(read.labels).toEqual(['hitl', 'monitor:finding', 'monitor:new', 'priority:low', 'severity:info', 'mine'])
    expect(findingPriority(old.monitorFinding)).toBe('low')
    // Already triaged, or not a finding at all: handed back as it is.
    expect(withFindingPriority(read)).toBe(read)
    const plain = { labels: ['afk'] }
    expect(withFindingPriority(plain)).toBe(plain)
  })
})

describe('a finding across runs', () => {
  const previous: PreviousFinding[] = [
    { fingerprint: 'a', title: 'A', severity: 'high', firstSeenAt: '2026-11-01T00:00:00Z', firstSeenRun: 'PROJ-3' },
    { fingerprint: 'b', title: 'B', severity: 'low', firstSeenAt: '2026-11-10T00:00:00Z', firstSeenRun: 'PROJ-5' },
    { fingerprint: 'c', title: 'C', severity: 'critical', firstSeenAt: '2026-11-10T00:00:00Z', firstSeenRun: 'PROJ-5' },
  ]
  const run = { key: 'PROJ-9', at: '2026-11-21T00:00:00Z' }

  it('is recurring when the run before had it (its first-seen carries), new when it did not', () => {
    const { standing } = compareToPrevious([{ fingerprint: 'a' }, { fingerprint: 'z' }], previous, run)
    expect(standing.get('a')).toEqual({ state: 'recurring', firstSeenAt: '2026-11-01T00:00:00Z', firstSeenRun: 'PROJ-3' })
    expect(standing.get('z')).toEqual({ state: 'new', firstSeenAt: run.at, firstSeenRun: 'PROJ-9' })
  })

  it('is gone when the run before had it and this one does not — most severe first', () => {
    const { gone } = compareToPrevious([{ fingerprint: 'a' }], previous, run)
    expect(gone).toEqual([
      { fingerprint: 'c', title: 'C', severity: 'critical' },
      { fingerprint: 'b', title: 'B', severity: 'low' },
    ])
  })

  it('is all new, with nothing gone, on a first run', () => {
    const { standing, gone } = compareToPrevious([{ fingerprint: 'a' }], [], run)
    expect(standing.get('a')?.state).toBe('new')
    expect(gone).toEqual([])
  })

  it('labels its ticket HITL with its priority, severity and standing, keeping labels a human added', () => {
    expect(monitorFindingLabels({ severity: 'high' }, 'new')).toEqual(['hitl', 'monitor:finding', 'monitor:new', 'priority:high', 'severity:high'])
    expect(monitorFindingLabels({ severity: 'critical', priority: 'low' }, 'recurring', ['afk', 'monitor:new', 'priority:high', 'severity:high', 'mine'])).toEqual([
      'hitl', 'monitor:finding', 'monitor:recurring', 'priority:low', 'severity:critical', 'mine',
    ])
  })

  it('describes itself as a record that links back to its run', () => {
    const text = monitorFindingDescription(
      { fingerprint: 'a', severity: 'high', priority: 'medium', priorityWhy: 'only the admin page', title: 'T', detail: 'Why it matters.', evidence: '312 events', suggestion: 'Guard the null.', url: 'https://x.test/1', where: 'production' },
      { state: 'recurring', firstSeenAt: '2026-11-01T00:00:00Z', firstSeenRun: 'PROJ-3' },
      { monitor: { key: 'MON-3', name: 'Sentry errors' }, run: 'PROJ-9', base: 'https://jticket.local' },
    )
    expect(text).toContain('**Priority:** medium — only the admin page · **Severity:** high · **Recurring** — first seen in PROJ-3 (2026-11-01) · **Where:** `production` · [Open in the tool](https://x.test/1)')
    expect(text).toContain('**Evidence:** 312 events')
    expect(text).toContain('A record, not work: the monitor MON-3 (Sentry errors) reported this in its run [PROJ-9](https://jticket.local/projects/PROJ-9).')
  })
})

describe('the monitor hand-offs', () => {
  const codebase = { path: '/code/shop' }
  const monitor = { key: 'MON-3', name: 'Sentry errors', purpose: 'new errors\nin production' }

  it('are codebase-level, one line, and never a ticket’s', () => {
    for (const kind of ['monitor:discover', 'monitor:setup', 'monitor:run'] as const) {
      expect(PROMPT_KIND_META[kind].level).toBe('codebase')
      expect(PROMPT_KIND_META[kind].group).toBe('Monitors')
      expect(PROMPT_KIND_META[kind].template).not.toContain('\n')
      expect(TICKET_PROMPT_KINDS).not.toContain(kind)
    }
  })

  it('setup names the monitor, what it should watch (on one line) and where its record lives', () => {
    const text = resolveMonitorPrompt('monitor:setup', { codebase, monitor }, {})
    expect(text).toMatch(/^\/jmonitor-setup MON-3 /)
    expect(text).toContain('What it should watch: new errors in production')
    expect(text).toContain('http://localhost:43000/api/monitors/MON-3')
    expect(text).not.toContain('\n')
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it('run names the monitor and the project its report goes to', () => {
    const text = resolveMonitorPrompt('monitor:run', { codebase, monitor, run: { key: 'PROJ-12', title: 'MON-3 Sentry errors · now' } }, {})
    expect(text).toMatch(/^\/jmonitor-run MON-3 PROJ-12 /)
    expect(text).toContain('POST http://localhost:43000/api/projects/PROJ-12/monitor-run/report')
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it('discover lists the codebase’s monitors by its encoded repo', () => {
    const text = resolveMonitorPrompt('monitor:discover', { codebase }, {})
    expect(text).toMatch(/^\/jmonitor-setup discover /)
    expect(text).toContain('http://localhost:43000/api/monitors?repo=%2Fcode%2Fshop')
    expect(text).not.toMatch(/\{\w+\}/)
  })

  it('take a codebase override, then the global default, over the built-in', () => {
    const defaults = { 'monitor:run': 'global {monitorKey}' }
    expect(resolveMonitorPrompt('monitor:run', { codebase, monitor }, defaults)).toBe('global MON-3')
    expect(resolveMonitorPrompt('monitor:run', { codebase: { ...codebase, prompts: { 'monitor:run': 'ours {monitorName} in {repo}' } }, monitor }, defaults)).toBe('ours Sentry errors in /code/shop')
  })
})

describe('reading monitors back', () => {
  it('Today shows the ones whose latest run is an alert or could not run', () => {
    const rows = [
      { key: 'MON-1', lastRun: { status: 'ok' as const } },
      { key: 'MON-2', lastRun: { status: 'alert' as const } },
      { key: 'MON-3', lastRun: null },
      { key: 'MON-4', lastRun: { status: 'error' as const } },
      { key: 'MON-5', lastRun: { status: 'warn' as const } },
    ]
    expect(monitorsNeedingAttention(rows).map((m) => m.key)).toEqual(['MON-2', 'MON-4'])
  })

  it('runs the ticked monitors that can run, or every one that can with none ticked', () => {
    const rows = [
      { key: 'MON-1', state: 'ready' as const, running: null },
      { key: 'MON-2', state: 'draft' as const, running: null },
      { key: 'MON-3', state: 'stale' as const, running: null },
      { key: 'MON-4', state: 'ready' as const, running: { live: true } as never },
      { key: 'MON-5', state: 'ready' as const, running: { live: false } as never },
    ]
    const keys = (picked: string[]) => monitorsToRun(rows, picked).monitors.map((m) => m.key)
    expect(monitorsToRun(rows, [])).toMatchObject({ selected: false })
    expect(keys([])).toEqual(['MON-1', 'MON-3', 'MON-5'])
    expect(monitorsToRun(rows, ['MON-3', 'MON-1'])).toMatchObject({ selected: true })
    expect(keys(['MON-3', 'MON-1'])).toEqual(['MON-1', 'MON-3'])
    // A tick on a draft, a running or a deleted monitor counts for nothing.
    expect(keys(['MON-2', 'MON-4', 'MON-9', 'MON-5'])).toEqual(['MON-5'])
    expect(monitorsToRun(rows, ['MON-2', 'MON-9'])).toMatchObject({ selected: false })
  })

  it('words a run’s counts and its age', () => {
    expect(runCountsText({ findings: 3, fresh: 1, recurring: 2, gone: 1 })).toBe('3 findings · 1 new · 2 recurring · 1 gone')
    expect(runCountsText({ findings: 0, fresh: 0, recurring: 0, gone: 2 })).toBe('no findings · 2 gone')
    const now = new Date('2026-11-21T12:00:00Z')
    expect(runAgo('2026-11-21T11:59:40Z', now)).toBe('just now')
    expect(runAgo('2026-11-21T11:48:00Z', now)).toBe('12m ago')
    expect(runAgo('2026-11-21T09:00:00Z', now)).toBe('3h ago')
    expect(runAgo('2026-11-17T12:00:00Z', now)).toBe('4d ago')
    expect(runAgo(null, now)).toBe('')
  })
})
