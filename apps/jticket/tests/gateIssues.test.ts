import { describe, expect, it } from 'vitest'
import {
  addGateSighting,
  errorSignature,
  gateFingerprint,
  gateIssueStatus,
  gateRetryRule,
  sweepFlakeRule,
  gateTicketDraft,
  knownFlakesText,
  loadReading,
  matchGateIssue,
  normalizeTestFile,
  normalizeTestName,
  sightingLoad,
  sortGateIssues,
  type GateIssue,
  type GateSighting,
} from '../app/utils/gateIssues'
import {
  dismissGateIssue,
  fileGateTicket,
  gateReportRepo,
  knownFlakesFor,
  listGateIssues,
  recordGateFixed,
  recordGatePass,
  recordGateReport,
  recordSweepFlakes,
  unsolvedGateIssues,
} from '../server/utils/gateIssues'
import type { Project, Store, Ticket } from '../server/utils/store'

// Gate health's register: a codebase's gate issues, each once, with a
// sighting per time it was hit. The rules are app/utils/gateIssues.ts; the
// store half server/utils/gateIssues.ts.

const REPO = '/repo/tnt'
const BASE = 'https://jticket.local'
const T0 = '2026-12-20T10:00:00.000Z'
const T1 = '2026-12-20T11:00:00.000Z'
const T2 = '2026-12-20T12:00:00.000Z'
const T3 = '2026-12-20T13:00:00.000Z'

const store = (): Store =>
  ({
    projects: [],
    tickets: [],
    docs: [],
    prs: [],
    repos: [{ path: REPO, slug: 'me/tnt', defaultBranch: 'main', lastUsedAt: '', prompts: {}, worktreeGuide: null, worktreeLinks: [], fleet: null, verificationRules: [] }],
    shares: [],
    promptDefaults: {},
    graphs: [],
    monitors: [],
    counters: { project: 10, ticket: 50, doc: 0, pr: 0, graph: 0, monitor: 0 },
  }) as unknown as Store

const project = (s: Store, key: string, over: Partial<Project> = {}): Project => {
  const p = { id: `id-${key}`, key, title: `Build ${key}`, description: '', mode: 'standard', repo: REPO, share: null, prompts: {}, hidden: false, doneAt: null, createdAt: 't', updatedAt: 't', ...over } as Project
  s.projects.push(p)
  return p
}
const ticket = (s: Store, key: string, p: Project, over: Partial<Ticket> = {}): Ticket => {
  const t = { id: `id-${key}`, key, title: key, description: '', projectId: p.id, status: 'todo', labels: [], comments: [], blockedBy: [], completedAt: null, updatedAt: 't', createdAt: 't', ...over } as unknown as Ticket
  s.tickets.push(t)
  return t
}

const FLAKE = { ticket: 'TICK-1', file: 'apps/web/tests/cart.test.ts', test: 'cart > adds an item', reruns: 1, error: 'AssertionError: expected 2 to be 1' }

function setup() {
  const s = store()
  const p = project(s, 'PROJ-1')
  ticket(s, 'TICK-1', p)
  return { s, p }
}

function report(s: Store, body: Record<string, unknown>, now = T0) {
  const res = recordGateReport(s, body, { now, load: { lock: 'free', agents: 1 } })
  if (!res.ok) throw new Error(res.error)
  return res.value
}

describe('the fingerprint', () => {
  it('is a test by its file and name, whatever checkout and spelling it came from', () => {
    expect(normalizeTestFile('/repo/tnt/apps/web/tests/a.test.ts', REPO)).toBe('apps/web/tests/a.test.ts')
    expect(normalizeTestFile('/Users/x/code/tnt/.worktrees/slot-2/apps/web/tests/a.test.ts:12:5')).toBe('apps/web/tests/a.test.ts')
    expect(normalizeTestFile('/Users/x/code/jsuite-worktrees/PROJ-9/apps/web/tests/a.test.ts')).toBe('apps/web/tests/a.test.ts')
    expect(normalizeTestFile('./apps/web/tests/a.test.ts')).toBe('apps/web/tests/a.test.ts')
    expect(normalizeTestName('  Cart  ›  adds an item (123 ms) ')).toBe('cart > adds an item')
    expect(gateFingerprint({ family: 'test', file: './apps/web/tests/cart.test.ts', test: 'Cart > adds an item' })).toBe(gateFingerprint({ family: 'test', file: '/repo/tnt/apps/web/tests/cart.test.ts', test: 'cart  >  adds an item  ✓', repo: REPO }))
  })

  it('is an infrastructure failure by gate, suite and its error with the numbers and paths taken out', () => {
    expect(errorSignature('Error: listen EADDRINUSE: address already in use :::5433')).toBe(errorSignature('Error: listen EADDRINUSE: address already in use :::5434'))
    expect(errorSignature('ENOENT: no such file /tmp/run-123/db.sock')).toBe(errorSignature('ENOENT: no such file /tmp/run-987/db.sock'))
    const a = gateFingerprint({ family: 'infra', gate: 'test', suite: 'backend', error: 'connect ECONNREFUSED 127.0.0.1:5433' })
    expect(a).toBe(gateFingerprint({ family: 'infra', gate: 'test', suite: 'backend', error: 'connect ECONNREFUSED 127.0.0.1:6543\n  at TCP.onConnect' }))
    expect(a).not.toBe(gateFingerprint({ family: 'infra', gate: 'test', suite: 'frontend', error: 'connect ECONNREFUSED 127.0.0.1:5433' }))
    expect(a).not.toBe(gateFingerprint({ family: 'infra', gate: 'test', suite: 'backend', error: 'role "app" does not exist' }))
  })

  it('matches an entry of the same codebase whatever its status', () => {
    const e = { repo: REPO, fingerprint: 'test:a::b' }
    expect(matchGateIssue([e], REPO, 'test:a::b')).toBe(e)
    expect(matchGateIssue([e], '/repo/other', 'test:a::b')).toBeNull()
  })
})

describe('reporting', () => {
  it('lands in the codebase of the ticket, project or repo it names and answers with the key and the sighting', () => {
    const { s } = setup()
    const r = report(s, FLAKE)
    expect(r.issue.key).toBe('GI-1')
    expect(r.existed).toBe(false)
    expect(r.issue.repo).toBe(REPO)
    expect(r.sighting).toMatchObject({ kind: 'flake', source: 'session', ticketKey: 'TICK-1', projectKey: 'PROJ-1', reruns: 1, error: 'AssertionError: expected 2 to be 1' })
    expect(report(s, { project: 'PROJ-1', file: 'apps/web/tests/b.test.ts' }).issue.repo).toBe(REPO)
    expect(report(s, { repo: REPO, file: 'apps/web/tests/c.test.ts' }).issue.repo).toBe(REPO)
    expect(report(s, { repo: 'me/tnt', file: 'apps/web/tests/d.test.ts' }).issue.repo).toBe(REPO)
  })

  it('is a 400 that stores nothing for no known codebase, an unknown kind or gate, or a flake with no file', () => {
    const { s } = setup()
    const bad = [
      { repo: '/repo/nowhere', file: 'a.test.ts' },
      { ticket: 'TICK-404', file: 'a.test.ts' },
      { file: 'a.test.ts' },
      { ...FLAKE, kind: 'wobbly' },
      { ...FLAKE, kind: 'failing' },
      { ...FLAKE, gate: 'vibes' },
      { ...FLAKE, file: '' },
      { ticket: 'TICK-1', kind: 'infra' },
      { ...FLAKE, reruns: 'two' },
    ]
    for (const b of bad) {
      const res = recordGateReport(s, b, { now: T0 })
      expect(res.ok, JSON.stringify(b)).toBe(false)
      if (!res.ok) expect(res.status).toBe(400)
      expect(gateReportRepo(s, b, T0).ok).toBe(false)
    }
    expect(s.gateIssues ?? []).toEqual([])
    expect(s.counters.gateIssue ?? 0).toBe(0)
  })

  it('takes a repo that is forgotten while a project still points at it, trailing slash or not', () => {
    const { s } = setup()
    s.repos = []
    expect(report(s, { repo: `${REPO}/`, file: 'apps/web/tests/c.test.ts' }).issue.repo).toBe(REPO)
    expect(gateReportRepo(s, { repo: '/repo/nowhere', file: 'a.test.ts' }, T0).ok).toBe(false)
  })

  it('gives one entry two sightings for the same test reported twice, and says it already existed', () => {
    const { s } = setup()
    report(s, FLAKE, T0)
    const second = report(s, { ...FLAKE, reruns: 2 }, T1)
    expect(second.existed).toBe(true)
    expect(second.message).toMatch(/GI-1 already existed/)
    expect(s.gateIssues).toHaveLength(1)
    expect(s.gateIssues![0]!.sightings).toHaveLength(2)
    expect(s.gateIssues![0]!.seen).toBe(2)
    expect(s.gateIssues![0]!.reruns).toBe(3)
  })

  it('shares one entry between a flake and a timeout of one test, and between infra failures differing only in a port or path', () => {
    const { s } = setup()
    report(s, FLAKE)
    report(s, { ...FLAKE, kind: 'timeout', error: 'Test timed out in 5000ms' }, T1)
    expect(s.gateIssues).toHaveLength(1)
    expect(s.gateIssues![0]!.sightings.map((x) => x.kind)).toEqual(['flake', 'timeout'])
    report(s, { ticket: 'TICK-1', kind: 'infra', suite: 'backend', error: 'connect ECONNREFUSED 127.0.0.1:5433' }, T1)
    report(s, { ticket: 'TICK-1', kind: 'infra', suite: 'backend', error: 'connect ECONNREFUSED 127.0.0.1:5499' }, T2)
    report(s, { ticket: 'TICK-1', kind: 'infra', suite: 'backend', error: 'ENOENT: no such file /tmp/a/b.sock' }, T2)
    report(s, { ticket: 'TICK-1', kind: 'infra', suite: 'backend', error: 'ENOENT: no such file /var/c/d.sock' }, T3)
    expect(s.gateIssues!.map((e) => [e.key, e.family, e.sightings.length])).toEqual([
      ['GI-1', 'test', 2],
      ['GI-2', 'infra', 2],
      ['GI-3', 'infra', 2],
    ])
  })

  it('keeps when, kind, source, ticket, project, reruns, command, scope and a bounded error on each sighting', () => {
    const { s } = setup()
    const r = report(s, { ...FLAKE, command: 'pnpm vitest run apps/web/tests/cart.test.ts', scope: 'filtered', error: 'x'.repeat(10_000) })
    expect(r.sighting).toMatchObject({ at: T0, kind: 'flake', source: 'session', ticketKey: 'TICK-1', projectKey: 'PROJ-1', reruns: 1, command: 'pnpm vitest run apps/web/tests/cart.test.ts', scope: 'filtered' })
    expect(r.sighting!.error.length).toBe(2000)
    expect(r.sighting!.load).toEqual({ scope: 'filtered', lock: 'free', agents: 1 })
  })

  it('lists the unsolved entries in order with counts; all=1 adds the rest', () => {
    const { s } = setup()
    report(s, FLAKE, T0)
    report(s, { ...FLAKE, file: 'apps/web/tests/b.test.ts' }, T1)
    report(s, { ...FLAKE, file: 'apps/web/tests/b.test.ts' }, T2)
    dismissGateIssue(s, 'GI-1', true, T3)
    const list = listGateIssues(s, REPO, { now: T3 })
    expect(list.issues.map((i) => i.key)).toEqual(['GI-2'])
    expect(list.counts).toMatchObject({ open: 1, dismissed: 1, unsolved: 1 })
    expect(listGateIssues(s, REPO, { all: true, now: T3 }).issues.map((i) => i.key)).toEqual(['GI-2', 'GI-1'])
    expect(unsolvedGateIssues(s, REPO)).toBe(1)
  })
})

describe('the status rule', () => {
  const base = { derived: null, dismissedAt: null, fix: null, lastSeenAt: T1, tickets: [] } as Pick<GateIssue, 'derived' | 'dismissedAt' | 'fix' | 'lastSeenAt' | 'tickets'>
  const filed = { ...base, tickets: [{ ticketId: 't', ticketKey: 'TICK-9', projectId: 'p', projectKey: 'PROJ-1', at: T1 }] }

  it('open → filed → fixed by the ticket finishing', () => {
    expect(gateIssueStatus(base, { state: null })).toBe('open')
    expect(gateIssueStatus(filed, { state: 'open' })).toBe('filed')
    expect(gateIssueStatus(filed, { state: 'finished', finishedAt: T2 })).toBe('fixed')
  })
  it('fixed inline by a session', () => {
    expect(gateIssueStatus({ ...base, fix: { at: T2, ticketKey: 'TICK-1', projectKey: '', pr: '', note: '' } }, { state: null })).toBe('fixed')
  })
  it('a later sighting reopens a fixed issue; an earlier one does not', () => {
    expect(gateIssueStatus({ ...filed, lastSeenAt: T3 }, { state: 'finished', finishedAt: T2 })).toBe('open')
    expect(gateIssueStatus({ ...base, lastSeenAt: T3, fix: { at: T2, ticketKey: '', projectKey: '', pr: '', note: '' } }, { state: null })).toBe('open')
    expect(gateIssueStatus({ ...base, lastSeenAt: T1, fix: { at: T2, ticketKey: '', projectKey: '', pr: '', note: '' } }, { state: null })).toBe('fixed')
  })
  it('dismissed stays dismissed with new sightings; a gone ticket reads open', () => {
    expect(gateIssueStatus({ ...base, dismissedAt: T0, lastSeenAt: T3 }, { state: null })).toBe('dismissed')
    expect(gateIssueStatus(filed, { state: null })).toBe('open')
  })
  it('a derived issue follows its figure', () => {
    const d = { kind: 'never-green' as const, cause: '', figure: 6, threshold: 5, detail: '', over: true, crossedAt: T0, recoveredAt: '', evaluatedAt: T0 }
    expect(gateIssueStatus({ ...base, derived: d }, { state: null })).toBe('open')
    expect(gateIssueStatus({ ...base, derived: { ...d, over: false } }, { state: null })).toBe('fixed')
    expect(gateIssueStatus({ ...base, derived: d, dismissedAt: T1 }, { state: null })).toBe('dismissed')
    expect(gateIssueStatus({ ...filed, derived: d }, { state: 'open' })).toBe('filed')
    expect(gateIssueStatus({ ...filed, derived: d }, { state: 'finished', finishedAt: T2 })).toBe('open')
  })
})

describe('closing an issue', () => {
  it('files a bug labelled gate:issue with the test, file, gate and latest errors; the row reads filed, then fixed when the ticket finishes', () => {
    const { s } = setup()
    report(s, FLAKE)
    const res = fileGateTicket(s, 'GI-1', { project: 'PROJ-1' }, T1, BASE)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const t = s.tickets.find((x) => x.key === res.value.ticket.key)!
    expect(t.type).toBe('bug')
    expect(t.labels).toEqual(['afk', 'gate:issue'])
    expect(t.description).toContain('apps/web/tests/cart.test.ts')
    expect(t.description).toContain('cart > adds an item')
    expect(t.description).toContain('**Gate:** test')
    expect(t.description).toContain('AssertionError: expected 2 to be 1')
    expect(res.value.issue.status).toBe('filed')
    expect(res.value.issue.ticketNow?.key).toBe(t.key)
    expect(unsolvedGateIssues(s, REPO)).toBe(1)
    t.status = 'done'
    t.completedAt = T2
    expect(listGateIssues(s, REPO, { all: true }).issues[0]!.status).toBe('fixed')
    expect(unsolvedGateIssues(s, REPO)).toBe(0)
  })

  it('refuses (409) a record-only, research or done project, and an issue already filed', () => {
    const { s } = setup()
    project(s, 'PROJ-2', { mode: 'monitor' })
    project(s, 'PROJ-3', { mode: 'research' })
    project(s, 'PROJ-4', { doneAt: T0 })
    report(s, FLAKE)
    for (const key of ['PROJ-2', 'PROJ-3', 'PROJ-4']) {
      const res = fileGateTicket(s, 'GI-1', { project: key }, T1, BASE)
      expect(res.ok ? 0 : res.status).toBe(409)
    }
    expect(fileGateTicket(s, 'GI-1', { project: 'PROJ-1' }, T1, BASE).ok).toBe(true)
    const again = fileGateTicket(s, 'GI-1', { project: 'PROJ-1' }, T1, BASE)
    expect(again.ok ? 0 : again.status).toBe(409)
  })

  it("takes a session's fixed report by key or by file and test, recording the ticket and PR; one matching nothing stores nothing", () => {
    const { s } = setup()
    report(s, FLAKE)
    const byTest = recordGateFixed(s, { ticket: 'TICK-1', file: '/repo/tnt/apps/web/tests/cart.test.ts', test: 'Cart > adds an item', pr: 'PR-7' }, T1)
    expect(byTest.ok && byTest.value.fixed).toBe(true)
    expect(s.gateIssues![0]!.fix).toMatchObject({ ticketKey: 'TICK-1', pr: 'PR-7' })
    expect(listGateIssues(s, REPO, { all: true }).issues[0]!.status).toBe('fixed')
    report(s, { ...FLAKE, file: 'apps/web/tests/other.test.ts' }, T1)
    const byKey = recordGateFixed(s, { issue: 'GI-2' }, T2)
    expect(byKey.ok && byKey.value.fixed).toBe(true)
    const before = JSON.stringify(s)
    const none = recordGateFixed(s, { ticket: 'TICK-1', file: 'apps/web/tests/nope.test.ts' }, T2)
    expect(none.ok && none.value.fixed).toBe(false)
    expect(none.ok && none.value.message).toMatch(/lists no/)
    expect(JSON.stringify(s)).toBe(before)
  })

  it('dismisses and restores from the row; a dismissed issue gains sightings and stays out of the count', () => {
    const { s } = setup()
    report(s, FLAKE)
    expect(dismissGateIssue(s, 'GI-1', true, T1).ok).toBe(true)
    report(s, FLAKE, T2)
    expect(s.gateIssues![0]!.sightings).toHaveLength(2)
    expect(listGateIssues(s, REPO, { all: true }).issues[0]!.status).toBe('dismissed')
    expect(unsolvedGateIssues(s, REPO)).toBe(0)
    expect(dismissGateIssue(s, 'GI-1', false, T3).ok).toBe(true)
    expect(unsolvedGateIssues(s, REPO)).toBe(1)
  })

  it('reopens a fixed issue on a later sighting, keeping its sightings and old ticket, and shows it came back; it can be filed again', () => {
    const { s } = setup()
    report(s, FLAKE, T0)
    const filed = fileGateTicket(s, 'GI-1', { project: 'PROJ-1' }, T0, BASE)
    if (!filed.ok) throw new Error(filed.error)
    const t = s.tickets.find((x) => x.key === filed.value.ticket.key)!
    t.status = 'done'
    t.completedAt = T1
    const again = report(s, FLAKE, T2)
    expect(again.issue.status).toBe('open')
    expect(again.issue.cameBack).toBe(true)
    expect(again.issue.sightings).toHaveLength(2)
    expect(again.issue.tickets.map((x) => x.ticketKey)).toEqual([t.key])
    expect(again.issue.history.map((h) => h.event)).toContain('sighted-after-fix')
    const refiled = fileGateTicket(s, 'GI-1', { project: 'PROJ-1' }, T3, BASE)
    expect(refiled.ok).toBe(true)
    expect(s.gateIssues![0]!.tickets).toHaveLength(2)
  })
})

describe("the machine's load", () => {
  const sighting = (load: GateSighting['load']) => ({ load })
  it('reads a sighting busy, quiet or unknown', () => {
    expect(sightingLoad({ scope: 'whole', lock: '', agents: null })).toBe('busy')
    expect(sightingLoad({ scope: 'filtered', lock: 'held', agents: 0 })).toBe('busy')
    expect(sightingLoad({ scope: 'filtered', lock: 'free', agents: 4 })).toBe('busy')
    expect(sightingLoad({ scope: 'filtered', lock: 'free', agents: 1 })).toBe('quiet')
    expect(sightingLoad({ scope: '', lock: '', agents: null })).toBe('unknown')
  })
  it('reads an issue under load, fails alone, or unclear', () => {
    const busy = sighting({ scope: 'whole', lock: 'held', agents: 5 })
    const quiet = sighting({ scope: 'filtered', lock: 'free', agents: 0 })
    const unknown = sighting({ scope: '', lock: '', agents: null })
    expect(loadReading([busy, busy, busy, busy])).toBe('under-load')
    expect(loadReading([busy, quiet, quiet])).toBe('fails-alone')
    expect(loadReading([busy, busy, unknown, unknown])).toBe('unclear')
    expect(loadReading([busy, busy, busy, quiet, quiet, busy, busy, quiet])).toBe('fails-alone')
    expect(loadReading([busy, busy, quiet, busy])).toBe('under-load')
  })
  it('stamps the load on a sighting, and an unknown part is left empty', () => {
    const { s } = setup()
    const r = recordGateReport(s, { ...FLAKE, scope: 'whole' }, { now: T0 })
    expect(r.ok && r.value.sighting!.load).toEqual({ scope: 'whole', lock: '', agents: null })
  })
  it('orders the list by sightings in the last 14 days, then total reruns', () => {
    const rows = [
      { key: 'a', status: 'open' as const, recent: 1, reruns: 9, lastSeenAt: T0, updatedAt: T0 },
      { key: 'b', status: 'open' as const, recent: 3, reruns: 0, lastSeenAt: T0, updatedAt: T0 },
      { key: 'c', status: 'open' as const, recent: 1, reruns: 2, lastSeenAt: T0, updatedAt: T0 },
      { key: 'd', status: 'fixed' as const, recent: 9, reruns: 9, lastSeenAt: T0, updatedAt: T0 },
    ]
    expect(sortGateIssues(rows).map((r) => r.key)).toEqual(['b', 'a', 'c', 'd'])
  })
})

describe('a monitor', () => {
  function withMonitor() {
    const { s, p } = setup()
    project(s, 'PROJ-5', { mode: 'monitor', monitorRun: { monitorId: 'm', monitorKey: 'MON-1', monitorName: 'Flakes' } as Project['monitorRun'] })
    return { s, p }
  }
  it('reports through the same door, marked as its own, and only it may report failing', () => {
    const { s } = withMonitor()
    const r = recordGateReport(s, { project: 'PROJ-5', kind: 'failing', file: 'apps/web/tests/x.test.ts', source: 'monitor' }, { now: T0 })
    expect(r.ok && r.value.sighting).toMatchObject({ source: 'monitor', monitorKey: 'PROJ-5', kind: 'failing' })
    expect(unsolvedGateIssues(s, REPO)).toBe(1)
    const notMonitor = recordGateReport(s, { ticket: 'TICK-1', kind: 'failing', file: 'apps/web/tests/x.test.ts' }, { now: T0 })
    expect(notMonitor.ok).toBe(false)
  })
  it('dates a transcript sighting when it happened, names its ticket, and adds nothing for the same session and test again', () => {
    const { s } = withMonitor()
    const body = { monitorRun: 'PROJ-5', ticket: 'TICK-1', source: 'monitor', file: FLAKE.file, test: FLAKE.test, at: T0, session: 'sess-1' }
    const first = recordGateReport(s, body, { now: T3 })
    expect(first.ok && first.value.sighting).toMatchObject({ at: T0, reportedAt: T3, ticketKey: 'TICK-1' })
    const second = recordGateReport(s, body, { now: T3 })
    expect(second.ok && second.value.duplicate).toBe(true)
    expect(s.gateIssues![0]!.sightings).toHaveLength(1)
  })
  it('records a pass of 3 to 5 runs and closes nothing: what it did not see reads not seen', () => {
    const { s } = withMonitor()
    report(s, FLAKE, T0)
    report(s, { ...FLAKE, file: 'apps/web/tests/y.test.ts' }, T0)
    fileGateTicket(s, 'GI-2', { project: 'PROJ-1' }, T0, BASE)
    expect(recordGatePass(s, { project: 'PROJ-5', runs: [{ outcome: 'passed' }, { outcome: 'passed' }] }, T1).ok).toBe(false)
    expect(recordGatePass(s, { project: 'PROJ-5', runs: Array(6).fill({ outcome: 'passed' }) }, T1).ok).toBe(false)
    expect(recordGatePass(s, { project: 'PROJ-1', runs: Array(3).fill({ outcome: 'passed' }) }, T1).ok).toBe(false)
    const pass = recordGatePass(s, { project: 'PROJ-5', runs: [{ outcome: 'failed', failed: 1 }, { outcome: 'passed' }, { outcome: 'passed' }] }, T1)
    expect(pass.ok && pass.value.notSeen).toEqual(['GI-1', 'GI-2'])
    const list = listGateIssues(s, REPO, { all: true }).issues
    expect(list.map((i) => [i.key, i.status, i.notSeen?.runs])).toEqual([
      ['GI-1', 'open', 3],
      ['GI-2', 'filed', 3],
    ])
    expect(s.gatePasses).toHaveLength(1)
  })
})

describe('a merge sweep', () => {
  it('turns its listed flakes into sightings, drops a malformed one by name, and adds them once however often the report is applied', () => {
    const { s, p } = setup()
    const flakes = [{ file: FLAKE.file, test: FLAKE.test, reruns: 1, error: 'boom' }, { test: 'no file' }, 'nonsense']
    const first = recordSweepFlakes(s, p, flakes, 'sweep-1', { now: T0 })
    expect(first.recorded).toHaveLength(1)
    expect(first.dropped.map((d) => d.index)).toEqual([1, 2])
    expect(s.gateIssues![0]!.sightings[0]).toMatchObject({ source: 'sweep', projectKey: 'PROJ-1', sourceRef: 'sweep:PROJ-1:sweep-1' })
    recordSweepFlakes(s, p, flakes, 'sweep-1', { now: T1 })
    expect(s.gateIssues![0]!.sightings).toHaveLength(1)
    recordSweepFlakes(s, p, flakes, 'sweep-2', { now: T2 })
    expect(s.gateIssues![0]!.sightings).toHaveLength(2)
  })
})

// A gate that reruns failed files itself has the last word (RF-28).
const VERDICT_STANDS = 'prints a verdict (`failed alone`, `passed alone`), that verdict stands and nothing is rerun by hand: failed alone is a real failure, passed alone is a flake.'

describe('the hand-off', () => {
  it('states the retry rule, how to report a flake and how to report one fixed', () => {
    const rule = gateRetryRule('http://localhost:43000/api/gate-health')
    expect(rule).toMatch(/up to three times/)
    expect(rule).toMatch(/jt flake <TICKET>/)
    expect(rule).toMatch(/jt flake fixed/)
    expect(rule).toMatch(/fix it before finishing/)
    expect(rule).toContain(VERDICT_STANDS)
    expect(sweepFlakeRule()).toContain(VERDICT_STANDS)
    expect(rule).not.toMatch(/\n/)
  })
  it('names up to ten unsolved test issues, most seen first, and where the rest are', () => {
    const { s } = setup()
    for (let i = 0; i < 12; i++) for (let j = 0; j <= i; j++) report(s, { ...FLAKE, file: `apps/web/tests/f${i}.test.ts` }, T0)
    report(s, { ticket: 'TICK-1', kind: 'infra', suite: 'db', error: 'down' }, T0)
    const flakes = knownFlakesFor(s, REPO)
    expect(flakes).toHaveLength(12)
    expect(flakes[0]!.file).toBe('apps/web/tests/f11.test.ts')
    const text = knownFlakesText(flakes, 'URL')
    expect(text.match(/GI-\d+/g)).toHaveLength(10)
    expect(text).toMatch(/and 2 more \(all of them: GET URL\)/)
    expect(knownFlakesText([], 'URL')).toBe('')
  })
  it('drafts a ticket for a derived issue from its figure', () => {
    const d = gateTicketDraft(
      { key: 'GI-4', family: 'derived', gate: 'lint', file: '', test: '', suite: '', error: '', sightings: [], seen: 0, reruns: 0, derived: { kind: 'recurring-cause', cause: 'no-unused-vars', figure: 5, threshold: 4, detail: 'no-unused-vars failed 6 runs in 5 sessions in 14 days', over: true, crossedAt: T0, recoveredAt: '', evaluatedAt: T0 } },
      { agency: 'afk', base: BASE, kinds: ['recurring-cause'], reading: 'unclear' },
    )
    expect(d.title).toMatch(/recurring cause — no-unused-vars in lint/)
    expect(d.description).toContain('the line: 4')
  })
})

describe('addGateSighting', () => {
  it('keeps sightings in time order and caps them, counting every one', () => {
    const e = { sightings: [], seen: 0, reruns: 0, firstSeenAt: '', lastSeenAt: '', fix: null, derived: null, tickets: [], dismissedAt: null, notSeen: null, history: [], updatedAt: '' } as unknown as GateIssue
    const s = (at: string, i: number): GateSighting => ({ id: `s${i}`, at, reportedAt: at, kind: 'flake', source: 'session', sourceRef: '', ticketKey: '', projectKey: '', monitorKey: '', reruns: 1, command: '', scope: '', error: '', load: { scope: '', lock: '', agents: null } })
    addGateSighting(e, s(T2, 1))
    addGateSighting(e, s(T0, 2))
    expect(e.sightings.map((x) => x.id)).toEqual(['s2', 's1'])
    expect(e.firstSeenAt).toBe(T0)
    expect(e.lastSeenAt).toBe(T2)
    for (let i = 0; i < 250; i++) addGateSighting(e, s(T3, 10 + i))
    expect(e.sightings).toHaveLength(200)
    expect(e.seen).toBe(252)
  })
})
