import { describe, expect, it } from 'vitest'
import { cleanRetroFindings, coerceProjectRetro, type ProjectRetro, type ReportedRetroFinding } from '../app/utils/projectDone'
import {
  addSighting,
  applySighting,
  coerceRetroBacklogFinding,
  matchRetroFinding,
  mixedOwnersProblem,
  retroFindingStatus,
  retroFingerprint,
  retroTicketDraft,
  sortRetroBacklog,
  withdrawSighting,
  type RetroBacklogFinding,
} from '../app/utils/retroBacklog'
import {
  changeRetroOwner,
  dismissRetroFinding,
  fileRetroFindings,
  fileRetroTicket,
  listReportedForOthers,
  listRetroFindings,
  patchRetroFinding,
  recordSightings as recordReport,
  retroBacklogCounts,
  retroBacklogForProject,
} from '../server/utils/retroBacklog'
import { gateTicketStateOf } from '../server/utils/gateIssues'
import { finishedAtOf, type Project, type Store, type Ticket } from '../server/utils/store'

// The retro backlog: a codebase's retro findings kept once however many
// retros raise them, filed as tickets or dismissed. The rules are
// app/utils/retroBacklog.ts; the store half server/utils/retroBacklog.ts.

const REPO = '/repo/tnt'
const BASE = 'https://jticket.local'
const TS = '2026-12-04T00:00:00.000Z'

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

const project = (s: Store, key: string, over: Partial<Project> = {}): Project => {
  const p = { id: `id-${key}`, key, title: `Build ${key}`, description: '', mode: 'standard', repo: REPO, share: null, prompts: {}, hidden: false, createdAt: 't', updatedAt: 't', ...over } as Project
  s.projects.push(p)
  return p
}

let n = 0
const report = (raw: unknown[]) => cleanRetroFindings(raw, () => `f-${++n}`).findings
/** Record a report that must be taken: the findings as the project keeps them, and what it did to the backlog. */
const recorded = (...args: Parameters<typeof recordReport>) => {
  const res = recordReport(...args)
  if (!res.ok) throw new Error(res.error)
  return res.value
}
const recordSightings = (...args: Parameters<typeof recordReport>) => recorded(...args).backlog

const FIX_TICKETS = { category: 'checks', severity: 'medium', title: 'Fix tickets pile onto one file', evidence: 'TICK-9 edited apps/web/server/routes.ts', fingerprint: 'apps/web/server/routes.ts' }
const SLOT = { category: 'information-access', severity: 'low', title: 'Slot connect fails without the guide', fingerprint: 'slot-connect' }

describe('the fingerprint', () => {
  it('is the category and the subject the session named, slugged', () => {
    expect(retroFingerprint({ category: 'checks', fingerprint: 'apps/web/server/routes.ts' })).toBe('checks:apps/web/server/routes.ts')
    expect(retroFingerprint({ category: 'checks', fingerprint: '  Apps/Web/Server/Routes.ts ' })).toBe('checks:apps/web/server/routes.ts')
    // A category the session put in front is dropped: the finding's own wins.
    expect(retroFingerprint({ category: 'standards', fingerprint: 'checks:restated-default table' })).toBe('standards:restated-default-table')
  })

  it('falls back to the title, never a path it mentions — two changes to one file stay apart', () => {
    expect(retroFingerprint({ category: 'agents-md', title: 'Drop the restated default table from CLAUDE.md' })).toBe('agents-md:drop-the-restated-default-table-from-claude.md')
    expect(retroFingerprint({ category: 'agents-md', title: 'Point CLAUDE.md at the slot docs' })).toBe('agents-md:point-claude.md-at-the-slot-docs')
    expect(retroFingerprint({ category: 'no-ops', title: "Don't destroy from inside a sandbox" })).toBe('no-ops:dont-destroy-from-inside-a-sandbox')
    expect(retroFingerprint({ category: 'other', title: '' })).toBe('other:unnamed')
  })
})

describe('an entry’s status', () => {
  it('is read off the ticket that holds it: open, filed, fixed — or dismissed', () => {
    const open = { finishedAt: null }
    const finished = { finishedAt: TS }
    const e = (dismissedAt: string | null) => ({ dismissedAt, cameBack: [] })
    expect(retroFindingStatus(e(null), null)).toBe('open')
    expect(retroFindingStatus(e(null), open)).toBe('filed')
    expect(retroFindingStatus(e(null), finished)).toBe('fixed')
    expect(retroFindingStatus(e(TS), open)).toBe('filed')
    expect(retroFindingStatus(e(TS), finished)).toBe('fixed')
    expect(retroFindingStatus(e(TS), null)).toBe('dismissed')
  })

  it('is open again once a session that started after the fix hit it — until a later fix', () => {
    const back = (sessionAt: string) => ({ ticketKey: 'TICK-1', fixedAt: TS, projectId: 'p', projectKey: 'PROJ-1', sessionId: 's', sessionAt, at: sessionAt })
    const e = { dismissedAt: null, cameBack: [back('2026-12-05T00:00:00.000Z')] }
    expect(retroFindingStatus(e, { finishedAt: TS })).toBe('open')
    expect(retroFindingStatus({ ...e, dismissedAt: TS }, { finishedAt: TS })).toBe('dismissed')
    expect(retroFindingStatus(e, { finishedAt: null })).toBe('filed')
    expect(retroFindingStatus(e, { finishedAt: '2026-12-06T00:00:00.000Z' })).toBe('fixed')
    // One that started as the ticket finished did not start after it.
    expect(retroFindingStatus({ ...e, cameBack: [back(TS)] }, { finishedAt: TS })).toBe('fixed')
  })
})

describe('matching a reported finding', () => {
  const e = (id: string, fingerprint: string) => ({ id, key: `RF-${id}`, fingerprint, owner: REPO, pastOwners: [] as string[], repo: REPO })
  it('takes the entry the session named, then the one with its fingerprint', () => {
    const backlog = [
      { entry: e('1', 'checks:a'), status: 'open' as const },
      { entry: e('2', 'checks:b'), status: 'fixed' as const },
      { entry: e('3', 'checks:c'), status: 'dismissed' as const },
    ]
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:zzz', owner: REPO, named: backlog[0]!.entry })?.id).toBe('1')
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:a', owner: REPO })?.id).toBe('1')
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:b', owner: REPO })?.id).toBe('2')
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:zzz', owner: REPO, named: backlog[1]!.entry })?.id).toBe('2')
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:c', owner: REPO })?.id).toBe('3')
    // A fingerprint matches within one owner; a named entry matches whoever owns it.
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:a', owner: '/repo/other' })).toBeNull()
    expect(matchRetroFinding(backlog, { fingerprint: 'checks:zzz', owner: '/repo/other', named: backlog[0]!.entry })?.id).toBe('1')
  })

  it('takes a fixed one only when no other has the fingerprint, the newest first', () => {
    const [old, newer, open, moved] = [e('1', 'checks:a'), e('2', 'checks:a'), e('3', 'checks:a'), { ...e('4', 'checks:a'), owner: '/repo/other', pastOwners: [REPO] }]
    const fixed = [old!, newer!].map((entry) => ({ entry, status: 'fixed' as const }))
    const match = (rows: Parameters<typeof matchRetroFinding<typeof old>>[0], named?: typeof old) => matchRetroFinding(rows, { fingerprint: 'checks:a', owner: REPO, named })?.id
    expect(match(fixed)).toBe('2')
    expect(match([...fixed, { entry: open!, status: 'open' }])).toBe('3')
    expect(match([...fixed, { entry: moved!, status: 'filed' }])).toBe('4')
    // Named by its key, it is the match all the same.
    expect(match([...fixed, { entry: open!, status: 'open' }], old)).toBe('1')
  })

  it('counts a project once, keeping its latest report, and keeps the most severe severity', () => {
    const entry = { sightings: [], severity: 'low', updatedAt: '' } as unknown as RetroBacklogFinding
    expect(addSighting(entry, { projectId: 'p1', projectKey: 'PROJ-1', findingId: 'a', at: 't1', evidence: 'x' }, 'low')).toBe('added')
    expect(addSighting(entry, { projectId: 'p1', projectKey: 'PROJ-1', findingId: 'b', at: 't2', evidence: 'y' }, 'high')).toBe('updated')
    expect(addSighting(entry, { projectId: 'p2', projectKey: 'PROJ-2', findingId: 'c', at: 't3', evidence: '' }, 'medium')).toBe('added')
    expect(entry.sightings.map((s) => [s.projectKey, s.findingId])).toEqual([['PROJ-1', 'b'], ['PROJ-2', 'c']])
    expect(entry.severity).toBe('high')
    expect(entry.updatedAt).toBe('t3')
  })
})

// The whole rule of a comeback, with no store: recordSightings only matches a
// report's findings, calls these two and collects what they answer.
describe('a sighting on an entry, and taking it back', () => {
  const FIXED = '2026-12-10T12:00:00.000Z'
  const AFTER = '2026-12-11T00:00:00.000Z'
  const at = '2026-12-20T00:00:00.000Z'
  const sighting = (n: number, evidence = '') => ({ projectId: `p${n}`, projectKey: `PROJ-${n}`, findingId: 'f', at, evidence })
  const entry = (over: Partial<RetroBacklogFinding> = {}) =>
    ({ ...coerceRetroBacklogFinding({ id: 'rf', key: 'RF-1', repo: REPO, title: 'T', sightings: [sighting(1)], updatedAt: 't' })!, ...over })
  const fixed = { key: 'TICK-1', finishedAt: FIXED }
  const see = (e: RetroBacklogFinding, n: number, startedAt?: string | null, ticket: Parameters<typeof applySighting>[2] = fixed) =>
    applySighting(e, { sighting: sighting(n), severity: 'high', session: startedAt === undefined ? null : { id: 's', startedAt } }, ticket)

  it('opens a fixed entry when the session started after the fix, and says why it did not otherwise', () => {
    const e = entry()
    expect(see(e, 2, AFTER)).toEqual({ status: 'open', reopened: true, stillFixed: '' })
    expect(e).toMatchObject({ severity: 'high', updatedAt: at, sightings: [{ projectId: 'p1' }, { projectId: 'p2' }] })
    expect(e.cameBack).toEqual([{ ticketKey: 'TICK-1', fixedAt: FIXED, projectId: 'p2', projectKey: 'PROJ-2', sessionId: 's', sessionAt: AFTER, at }])

    for (const [startedAt, why] of [[undefined, 'names no session'], [null, 'ledger'], ['', 'does not know when'], [FIXED, 'before TICK-1 finished'], ['2026-12-09T00:00:00.000Z', 'before TICK-1 finished']] as const) {
      const still = entry()
      expect(see(still, 2, startedAt)).toEqual({ status: 'fixed', reopened: false, stillFixed: expect.stringContaining(why) })
      expect(still).toMatchObject({ cameBack: [], sightings: [{ projectId: 'p1' }, { projectId: 'p2' }] })
    }
  })

  it('opens it once: each project’s word is kept, one a fix, and only the first reopens', () => {
    const e = entry()
    see(e, 2, AFTER)
    expect(see(e, 2, AFTER)).toEqual({ status: 'open', reopened: false, stillFixed: '' })
    expect(see(e, 3, AFTER)).toEqual({ status: 'open', reopened: false, stillFixed: '' })
    // Open by then: a report that names no session is asked for none.
    expect(see(e, 4)).toEqual({ status: 'open', reopened: false, stillFixed: '' })
    expect(e.cameBack.map((c) => c.projectId)).toEqual(['p2', 'p3'])
    // A later fix is a new one to come back from.
    expect(see(e, 2, '2026-12-19T00:00:00.000Z', { key: 'TICK-2', finishedAt: '2026-12-18T00:00:00.000Z' })).toMatchObject({ reopened: true })
    expect(e.cameBack.map((c) => c.ticketKey)).toEqual(['TICK-1', 'TICK-1', 'TICK-2'])
  })

  it('only counts the sighting on one that is open, filed or dismissed', () => {
    expect(see(entry(), 2, AFTER, null)).toEqual({ status: 'open', reopened: false, stillFixed: '' })
    expect(see(entry(), 2, AFTER, { key: 'TICK-1', finishedAt: null })).toEqual({ status: 'filed', reopened: false, stillFixed: '' })
    expect(see(entry({ dismissedAt: TS }), 2, AFTER, null)).toEqual({ status: 'dismissed', reopened: false, stillFixed: '' })
    // Fixed and dismissed: it came back, and stays set aside.
    expect(see(entry({ dismissedAt: TS }), 2, AFTER)).toEqual({ status: 'dismissed', reopened: false, stillFixed: '' })
  })

  it('takes back a project’s sighting and its own word against the fix there is now, nothing else', () => {
    const e = entry()
    see(e, 2, AFTER)
    see(e, 3, AFTER)
    withdrawSighting(e, 'p2', fixed, 'later')
    expect(e).toMatchObject({ updatedAt: 'later', sightings: [{ projectId: 'p1' }, { projectId: 'p3' }], cameBack: [{ projectId: 'p3' }] })
    withdrawSighting(e, 'p3', fixed, 'later')
    expect(retroFindingStatus(e, fixed)).toBe('fixed')
    // One it has no sighting on is left alone, its time of change too.
    const before = structuredClone(e)
    withdrawSighting(e, 'p9', fixed, 'even later')
    expect(e).toEqual(before)
  })

  it('keeps the word that is history: after an earlier fix, on an open ticket, or once dismissed', () => {
    const back = () => {
      const e = entry()
      see(e, 2, AFTER)
      return e
    }
    for (const [e, ticket] of [
      [back(), { finishedAt: '2026-12-15T00:00:00.000Z' }],
      [back(), { finishedAt: null }],
      [{ ...back(), dismissedAt: TS }, { finishedAt: FIXED }],
    ] as const) {
      withdrawSighting(e, 'p2', ticket, 'later')
      expect(e).toMatchObject({ sightings: [{ projectId: 'p1' }], cameBack: [{ projectId: 'p2' }] })
    }
  })

  it('a fix is dated by one rule here and in Gate health: when its ticket finished', () => {
    const t = (over: Partial<Ticket>) => ({ id: 'id-TICK-1', key: 'TICK-1', projectId: 'id-PROJ-1', status: 'done', completedAt: FIXED, updatedAt: AFTER, retroFindings: ['RF-1'], ...over }) as Ticket
    for (const [ticket, when] of [[t({}), FIXED], [t({ completedAt: null, status: 'merged' }), AFTER], [t({ status: 'in_progress' }), null]] as const) {
      const s = store()
      project(s, 'PROJ-1')
      s.tickets = [ticket]
      s.retroFindings = [entry()]
      expect(finishedAtOf(ticket)).toBe(when)
      expect(listRetroFindings(s, REPO, { all: true })[0]!.ticketNow!.finishedAt).toBe(when)
      const issue = { tickets: [{ ticketId: ticket.id }] } as unknown as Parameters<typeof gateTicketStateOf>[1]
      expect(gateTicketStateOf(s, issue)).toEqual(when ? { state: 'finished', finishedAt: when } : { state: 'open' })
    }
  })
})

describe('recording a retro report into the backlog', () => {
  it('keeps a new finding as an RF entry, and a finding seen before as a sighting — no duplicate', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    const b = project(s, 'PROJ-2')
    const { findings: first, backlog: r1 } = recorded(s, a, report([FIX_TICKETS, SLOT]), TS)
    expect(r1.created.map((c) => c.key)).toEqual(['RF-1', 'RF-2'])
    expect(first.map((f) => f.backlog)).toEqual([
      { id: s.retroFindings![0]!.id, key: 'RF-1', seenBefore: false },
      { id: s.retroFindings![1]!.id, key: 'RF-2', seenBefore: false },
    ])

    // PROJ-2's retro: the same file under other words, and the slot finding named by key.
    const { findings: second, backlog: r2 } = recorded(s, b, report([
      { ...FIX_TICKETS, title: 'Stop filing every fix on routes.ts', severity: 'high' },
      { category: 'information-access', title: 'Connecting a slot needs the guide', fingerprint: 'other words', matches: 'RF-2' },
    ]), TS)
    expect(r2.created).toEqual([])
    expect(r2.seenAgain).toEqual([
      { title: 'Stop filing every fix on routes.ts', key: 'RF-1', projects: 2 },
      { title: 'Connecting a slot needs the guide', key: 'RF-2', projects: 2 },
    ])
    expect(s.retroFindings).toHaveLength(2)
    expect(second.every((f) => f.backlog?.seenBefore)).toBe(true)
    expect(second.some((f) => 'matches' in f)).toBe(false)
    expect(s.retroFindings![0]!.severity).toBe('high')
    expect(s.retroFindings![0]!.title).toBe('Fix tickets pile onto one file')
  })

  it('does not count a rerun of the same project’s retro as seen again', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    recordSightings(s, a, report([FIX_TICKETS]), TS)
    const { findings: again, backlog: r } = recorded(s, a, report([FIX_TICKETS]), TS)
    expect(r).toEqual({ created: [], seenAgain: [], reopened: [], stillFixed: [] })
    expect(again[0]!.backlog?.seenBefore).toBe(false)
    expect(s.retroFindings![0]!.sightings).toHaveLength(1)
  })

  it('lands two findings of one report with one fingerprint on one entry, one sighting with both evidences', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS, { ...FIX_TICKETS, title: 'Same thing', evidence: 'TICK-30 as well' }]), TS)
    expect(s.retroFindings).toHaveLength(1)
    expect(s.retroFindings![0]!.sightings).toHaveLength(1)
    expect(s.retroFindings![0]!.sightings[0]!.evidence).toBe('TICK-9 edited apps/web/server/routes.ts\nTICK-30 as well')
  })

  it('takes a project’s sighting off what its rerun no longer reports, and drops an entry nobody holds', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    const b = project(s, 'PROJ-2')
    recordSightings(s, a, report([FIX_TICKETS, SLOT]), TS)
    recordSightings(s, b, report([FIX_TICKETS]), TS)
    // PROJ-1's rerun reports neither: RF-1 keeps PROJ-2's sighting, RF-2 had only PROJ-1's and goes.
    recordSightings(s, a, report([]), TS)
    expect(s.retroFindings!.map((e) => [e.key, e.sightings.map((x) => x.projectKey)])).toEqual([['RF-1', ['PROJ-2']]])
  })

  it('keeps a filed or dismissed entry when its last sighting goes', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    recordSightings(s, a, report([FIX_TICKETS, SLOT]), TS)
    fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)
    dismissRetroFinding(s, 'RF-2', true, TS)
    recordSightings(s, a, report([]), TS)
    expect(s.retroFindings!.map((e) => e.key)).toEqual(['RF-1', 'RF-2'])
  })

  it('resolves `matches` by key or id, and ignores a backlog link the report sent', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS]), TS)
    const id = s.retroFindings![0]!.id
    const { findings: forged } = recorded(s, project(s, 'PROJ-2'), report([{ category: 'checks', title: 'Other words', matches: id, backlog: { id: 'nope', key: 'RF-99', seenBefore: true } }]), TS)
    expect(forged[0]!.backlog).toEqual({ id, key: 'RF-1', seenBefore: true })
    const { findings: noRepo } = recorded(s, project(s, 'PROJ-3', { repo: '' }), report([{ title: 'x', backlog: { id: 'nope', key: 'RF-99', seenBefore: true } }]), TS)
    expect(noRepo[0]!.backlog).toBeNull()
  })

  it('keeps each codebase’s backlog apart', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS]), TS)
    recordSightings(s, project(s, 'PROJ-2', { repo: '/repo/other' }), report([FIX_TICKETS]), TS)
    expect(s.retroFindings!.map((e) => [e.key, e.repo])).toEqual([['RF-1', REPO], ['RF-2', '/repo/other']])
  })

  it('stores the fingerprint and backlog link on the project’s report', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    const { findings } = recorded(s, a, report([FIX_TICKETS]), TS)
    const kept = coerceProjectRetro({ running: null, reportedAt: TS, sessionId: '', summary: '', findings })
    expect(kept!.findings[0]).toMatchObject({ fingerprint: 'checks:apps/web/server/routes.ts', backlog: { key: 'RF-1', seenBefore: false } })
  })
})

describe('what only the report carries', () => {
  const full = { ...FIX_TICKETS, owner: REPO, matches: 'RF-1', session: 'sess-1' }

  it('is read off the report, and is on nothing the project keeps', () => {
    const s = store()
    const reported = report([full])
    expect(reported[0]).toMatchObject({ owner: REPO, matches: 'RF-1', session: 'sess-1' })
    const sent = structuredClone(reported)
    const { findings } = recorded(s, project(s, 'PROJ-1'), reported, TS)
    expect(Object.keys(findings[0]!).sort()).toEqual(['backlog', 'category', 'detail', 'evidence', 'fingerprint', 'id', 'severity', 'suggestion', 'title'])
    // The report itself is left as it was sent.
    expect(reported).toEqual(sent)
    // Nor is it taken from a store that holds it.
    expect(coerceProjectRetro({ reportedAt: TS, findings: [full] })!.findings[0]).not.toMatchObject({ owner: expect.anything() })
  })

  it('does not type-check on a stored finding: a page that reads one there would show nothing', () => {
    type Stored = ProjectRetro['findings'][number]
    // `pnpm typecheck` is what runs this: each line below must stay an error.
    const read = (f: Stored) => [
      // @ts-expect-error the backlog entry holds the owner
      f.owner,
      // @ts-expect-error `backlog` says which entry it was kept as
      f.matches,
      // @ts-expect-error the entry's comeback holds the session
      f.session,
    ]
    const asReported = (f: ReportedRetroFinding) => [f.owner, f.matches, f.session]
    expect(asReported(report([full])[0]!)).toEqual([REPO, 'RF-1', 'sess-1'])
    const s = store()
    expect(read(recorded(s, project(s, 'PROJ-1'), report([full]), TS).findings[0]!)).toEqual([undefined, undefined, undefined])
  })
})

describe('the owner — the codebase that must make the fix', () => {
  const JSUITE = '/repo/jsuite'
  const PASTE = { category: 'tool-economy', severity: 'high', title: 'A long hand-off never runs its command', evidence: 'sess-1', fingerprint: 'app/utils/handoff.ts:typed-length' }
  /** tnt and jSuite, both known, with a project each. */
  const two = () => {
    const s = store()
    s.repos = [
      { path: REPO, slug: 'acme/tnt', prompts: {} },
      { path: JSUITE, slug: 'acme/jsuite', prompts: {} },
    ] as unknown as Store['repos']
    return { s, tnt: project(s, 'PROJ-1'), jsuite: project(s, 'PROJ-2', { repo: JSUITE }) }
  }
  const rows = (s: Store) => s.retroFindings!.map((e) => [e.key, e.owner, e.sightings.map((x) => x.projectKey)])

  it('is the codebase the report names, by path or slug: the finding lists there, not where it was reported', () => {
    const { s, tnt } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }, { ...SLOT, owner: 'acme/jsuite' }, FIX_TICKETS]), TS)
    expect(listRetroFindings(s, JSUITE).map((f) => [f.key, f.owner, f.repo])).toEqual([['RF-1', JSUITE, REPO], ['RF-3', JSUITE, REPO]])
    expect(listRetroFindings(s, REPO).map((f) => f.key)).toEqual(['RF-2'])
    expect(retroBacklogCounts(s, JSUITE)).toEqual({ open: 2, filed: 0, fixed: 0, dismissed: 0 })
    expect(retroBacklogCounts(s, REPO)).toEqual({ open: 1, filed: 0, fixed: 0, dismissed: 0 })
  })

  it('is the reporting codebase when none is named', () => {
    const { s, tnt } = two()
    recordSightings(s, tnt, report([PASTE, { ...SLOT, owner: null }, { ...FIX_TICKETS, owner: '  ' }]), TS)
    expect(s.retroFindings!.map((e) => e.owner)).toEqual([REPO, REPO, REPO])
  })

  it('must be a codebase jTicket knows', () => {
    const { s, tnt } = two()
    expect(recordReport(s, tnt, report([{ ...PASTE, owner: `${JSUITE}/` }, { ...SLOT, owner: 'acme/tnt' }, FIX_TICKETS]), TS).ok).toBe(true)
    const before = structuredClone(s)
    // One unknown refuses the report whole, the good ones and the rerun's withdrawals with it. A key doesn't excuse it.
    for (const [raw, named] of [[{ ...SLOT, owner: '/repo/nowhere' }, '/repo/nowhere'], [{ ...PASTE, owner: 42 }, '42'], [{ ...PASTE, matches: 'RF-1', owner: 'acme/nope' }, 'acme/nope']] as const) {
      expect(recordReport(s, tnt, report([{ category: 'other', title: 'A good one' }, raw]), TS)).toEqual({ ok: false, status: 400, error: expect.stringContaining(`owner "${named}" is not a codebase jTicket knows`) })
      expect(s).toEqual(before)
    }
    // The project's own codebase is always one, remembered or not.
    s.repos = []
    expect(recordReport(s, tnt, report([{ ...PASTE, owner: REPO }]), TS).ok).toBe(true)
  })

  it('one problem seen from two codebases is one finding: same owner, same fingerprint', () => {
    const { s, tnt, jsuite } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }]), TS)
    const { findings: again, backlog: r } = recorded(s, jsuite, report([PASTE]), TS)
    expect(r.created).toEqual([])
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1', 'PROJ-2']]])
    expect(again[0]!.backlog).toMatchObject({ key: 'RF-1', seenBefore: true })
    // And the other way round: a later tnt report finds jSuite's entry by the owner it names, no key needed.
    recordSightings(s, project(s, 'PROJ-3'), report([{ ...PASTE, owner: 'acme/jsuite' }]), TS)
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1', 'PROJ-2', 'PROJ-3']]])
  })

  it('a fix in two codebases is two findings, even with one fingerprint', () => {
    const { s, tnt } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }, { ...PASTE, title: 'The guide half' }]), TS)
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1']], ['RF-2', REPO, ['PROJ-1']]])
  })

  it('a finding named by its key is found whoever owns it, and keeps its owner', () => {
    const { s, tnt } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }]), TS)
    const other = project(s, 'PROJ-3')
    recordSightings(s, other, report([{ category: 'checks', title: 'Other words', matches: 'RF-1', owner: REPO }]), TS)
    const none = project(s, 'PROJ-4')
    recordSightings(s, none, report([{ category: 'checks', title: 'No owner given', matches: 'RF-1' }]), TS)
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1', 'PROJ-3', 'PROJ-4']]])
  })

  it('a rerun takes the sighting off another codebase’s finding it leaves out, and keeps it on one it names', () => {
    const { s, tnt, jsuite } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }, { ...SLOT, owner: JSUITE }, { ...FIX_TICKETS, owner: JSUITE }]), TS)
    recordSightings(s, jsuite, report([SLOT]), TS)
    // The rerun names the first by its key alone and leaves the other two out.
    recordSightings(s, tnt, report([{ category: 'other', title: 'Same again', matches: 'RF-1' }]), TS)
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1']], ['RF-3', JSUITE, ['PROJ-2']]])
  })

  it('files on a project of the owner, not of the codebase that reported it', () => {
    const { s, tnt } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }]), TS)
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining(JSUITE) })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, TS, BASE)).toMatchObject({ ok: true })
  })

  it('a retro reads every codebase’s open findings with their owners, and the codebases it can name', () => {
    const { s, tnt, jsuite } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }, FIX_TICKETS]), TS)
    recordSightings(s, jsuite, report([SLOT]), TS)
    dismissRetroFinding(s, 'RF-3', true, TS)
    const res = retroBacklogForProject(s)
    expect(res.findings.map((f) => [f.key, f.owner])).toEqual([['RF-1', JSUITE], ['RF-2', REPO]])
    expect(res.codebases).toEqual([{ path: REPO, slug: 'acme/tnt' }, { path: JSUITE, slug: 'acme/jsuite' }])
    expect(res.counts).toEqual({ open: 2, filed: 0, fixed: 0, dismissed: 1 })
    expect(retroBacklogForProject(s, { all: true }).findings).toHaveLength(3)
    // A forgotten codebase is listed while a project still points at it.
    s.repos = s.repos.filter((r) => r.path !== REPO)
    expect(retroBacklogForProject(s).codebases).toEqual([{ path: JSUITE, slug: 'acme/jsuite' }, { path: REPO, slug: '' }])
  })

  it('a finding stored before owners is owned by the codebase that reported it', () => {
    const old = { id: 'x', key: 'RF-1', repo: REPO, title: 'T', sightings: [{ projectId: 'p', projectKey: 'PROJ-1' }] }
    expect(coerceRetroBacklogFinding(old)!.owner).toBe(REPO)
    expect(coerceRetroBacklogFinding({ ...old, owner: JSUITE })).toMatchObject({ owner: JSUITE, repo: REPO })
  })

  it('lists what a codebase’s own retros reported for others apart from what it must fix itself', () => {
    const { s, tnt, jsuite } = two()
    recordSightings(s, tnt, report([{ ...PASTE, owner: JSUITE }, { ...FIX_TICKETS, owner: JSUITE }, SLOT]), TS)
    recordSightings(s, jsuite, report([{ category: 'other', title: 'jSuite’s own' }]), TS)
    dismissRetroFinding(s, 'RF-2', true, TS)
    const keys = (rows: Array<{ key: string }>) => rows.map((f) => f.key)
    // Every status, the open ones first; what tnt owns is in its first list only.
    expect(listReportedForOthers(s, REPO).map((f) => [f.key, f.owner, f.status])).toEqual([['RF-1', JSUITE, 'open'], ['RF-2', JSUITE, 'dismissed']])
    expect(keys(listRetroFindings(s, REPO, { all: true }))).toEqual(['RF-3'])
    // The owner lists them as its own, never as reported for others.
    expect(listReportedForOthers(s, JSUITE)).toEqual([])
    expect(keys(listRetroFindings(s, JSUITE))).toEqual(['RF-1', 'RF-4'])
    // Another codebase's retro sees it too: it reported it as well. And a deleted project's report still counts.
    recordSightings(s, project(s, 'PROJ-3', { repo: '/repo/third' }), report([{ ...PASTE, owner: JSUITE }]), TS)
    expect(keys(listReportedForOthers(s, '/repo/third'))).toEqual(['RF-1'])
    s.projects = []
    expect(keys(listReportedForOthers(s, REPO))).toEqual(['RF-1', 'RF-2'])
  })
})

describe('the operator changes the owner', () => {
  const JSUITE = '/repo/jsuite'
  const THIRD = '/repo/third'
  /** tnt's PROJ-1 reported FIX_TICKETS (RF-1, owner tnt), and the operator gave it to jSuite. */
  const moved = () => {
    const s = store()
    s.repos = [
      { path: REPO, slug: 'acme/tnt', prompts: {} },
      { path: JSUITE, slug: 'acme/jsuite', prompts: {} },
      { path: THIRD, slug: 'acme/third', prompts: {} },
    ] as unknown as Store['repos']
    const tnt = project(s, 'PROJ-1')
    const jsuite = project(s, 'PROJ-2', { repo: JSUITE })
    recordSightings(s, tnt, report([FIX_TICKETS]), TS)
    const res = changeRetroOwner(s, 'RF-1', 'acme/jsuite', 'later')
    if (!res.ok) throw new Error(res.error)
    return { s, tnt, jsuite, res: res.value }
  }
  const rows = (s: Store) => s.retroFindings!.map((e) => [e.key, e.owner, e.sightings.map((x) => x.projectKey)])

  it('lists it on the new owner’s page with its sightings, and among what the old one reported for others', () => {
    const { s, res } = moved()
    expect(res).toMatchObject({ key: 'RF-1', owner: JSUITE, pastOwners: [REPO], projects: 1, updatedAt: 'later' })
    expect(listRetroFindings(s, JSUITE).map((f) => [f.key, f.sightings.map((x) => x.projectKey)])).toEqual([['RF-1', ['PROJ-1']]])
    expect(listRetroFindings(s, REPO)).toEqual([])
    expect(listReportedForOthers(s, REPO).map((f) => f.key)).toEqual(['RF-1'])
  })

  it.each([
    ['its key and the old owner', { matches: 'RF-1', owner: REPO, fingerprint: 'other words' }],
    ['the old owner and no key', { owner: REPO }],
    ['no owner and no key', {}],
  ])('holds when a tnt retro reports it again with %s', (_name, over) => {
    const { s } = moved()
    const other = project(s, 'PROJ-3')
    const { findings: again, backlog } = recorded(s, other, report([{ ...FIX_TICKETS, ...over }]), TS)
    expect(backlog.created).toEqual([])
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1', 'PROJ-3']]])
    expect(again[0]!.backlog).toMatchObject({ key: 'RF-1', seenBefore: true })
  })

  it.each([
    ['its key and the old owner', { matches: 'RF-1', owner: REPO, fingerprint: 'other words' }],
    ['the old owner and no key', { owner: REPO }],
    ['no owner and no key', {}],
  ])('holds when the same retro runs again with %s', (_name, over) => {
    const { s, tnt } = moved()
    const again = report([{ ...FIX_TICKETS, ...over, evidence: 'the rerun' }])
    expect(recordSightings(s, tnt, again, TS)).toEqual({ created: [], seenAgain: [], reopened: [], stillFixed: [] })
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1']]])
    expect(s.retroFindings![0]!.sightings[0]!.evidence).toBe('the rerun')
  })

  it('remembers every owner it had, and forgets one that owns it again', () => {
    const { s } = moved()
    changeRetroOwner(s, 'RF-1', `${THIRD}/`, TS)
    expect(s.retroFindings![0]).toMatchObject({ owner: THIRD, pastOwners: [REPO, JSUITE] })
    recordSightings(s, project(s, 'PROJ-3'), report([{ ...FIX_TICKETS, owner: JSUITE }]), TS)
    expect(rows(s)).toEqual([['RF-1', THIRD, ['PROJ-1', 'PROJ-3']]])
    changeRetroOwner(s, 'RF-1', REPO, TS)
    expect(s.retroFindings![0]).toMatchObject({ owner: REPO, pastOwners: [JSUITE, THIRD] })
  })

  it('a report naming no owner finds what its codebase reported, even when that never owned it', () => {
    const { s } = moved()
    recordSightings(s, project(s, 'PROJ-3'), report([{ ...SLOT, owner: JSUITE }]), TS)
    changeRetroOwner(s, 'RF-2', THIRD, TS)
    recordSightings(s, project(s, 'PROJ-4'), report([SLOT]), TS)
    expect(rows(s)[1]).toEqual(['RF-2', THIRD, ['PROJ-3', 'PROJ-4']])
    // Also when it was only the second to report it, its own rerun included.
    const second = project(s, 'PROJ-6')
    recordSightings(s, project(s, 'PROJ-7', { repo: JSUITE }), report([{ ...FIX_TICKETS, fingerprint: 'late', owner: JSUITE }]), TS)
    recordSightings(s, second, report([{ ...FIX_TICKETS, fingerprint: 'late', owner: JSUITE }]), TS)
    changeRetroOwner(s, 'RF-3', THIRD, TS)
    recordSightings(s, second, report([{ ...FIX_TICKETS, fingerprint: 'late' }]), TS)
    expect(rows(s)[2]).toEqual(['RF-3', THIRD, ['PROJ-7', 'PROJ-6']])
    // Named, tnt is an owner it never had: a finding of its own.
    recordSightings(s, project(s, 'PROJ-5'), report([{ ...SLOT, owner: REPO }]), TS)
    expect(rows(s)[3]).toEqual(['RF-4', REPO, ['PROJ-5']])
  })

  it('a finding the reported codebase owns now is matched before one it used to own', () => {
    const { s } = moved()
    // jSuite's own finding with the fingerprint goes to tnt, which gave RF-1 away.
    recordSightings(s, project(s, 'PROJ-3', { repo: THIRD }), report([FIX_TICKETS]), TS)
    expect(changeRetroOwner(s, 'RF-2', REPO, TS)).toMatchObject({ ok: true })
    recordSightings(s, project(s, 'PROJ-4'), report([FIX_TICKETS]), TS)
    expect(rows(s)).toEqual([['RF-1', JSUITE, ['PROJ-1']], ['RF-2', REPO, ['PROJ-3', 'PROJ-4']]])
  })

  it('is refused while its ticket is open, and not once that is finished', () => {
    const { s } = moved()
    const filed = fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, TS, BASE)
    if (!filed.ok) throw new Error(filed.error)
    expect(changeRetroOwner(s, 'RF-1', REPO, TS)).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/filed as TICK-51, still open/) })
    expect(s.retroFindings![0]!.owner).toBe(JSUITE)
    s.tickets[0]!.status = 'done'
    expect(changeRetroOwner(s, 'RF-1', REPO, TS)).toMatchObject({ ok: true })
  })

  it('is refused when the new owner has the same finding open, filed or dismissed — a fixed one does not stop it', () => {
    const { s, jsuite } = moved()
    recordSightings(s, project(s, 'PROJ-3', { repo: THIRD }), report([FIX_TICKETS]), TS)
    const refused = (status: string) =>
      expect(changeRetroOwner(s, 'RF-2', JSUITE, TS)).toMatchObject({ ok: false, status: 409, error: expect.stringContaining(`RF-1 (${status})`) })
    refused('open')
    dismissRetroFinding(s, 'RF-1', true, TS)
    refused('dismissed')
    const filed = fileRetroTicket(s, 'RF-1', { project: jsuite.key }, TS, BASE)
    if (!filed.ok) throw new Error(filed.error)
    refused('filed')
    expect(rows(s)[1]).toEqual(['RF-2', THIRD, ['PROJ-3']])
    s.tickets[0]!.status = 'done'
    expect(changeRetroOwner(s, 'RF-2', JSUITE, TS)).toMatchObject({ ok: true })
  })

  it('takes only a codebase jTicket knows, and changes nothing for the owner it has', () => {
    const { s } = moved()
    for (const owner of ['/repo/nowhere', 'acme/nope', '', 42, null]) expect(changeRetroOwner(s, 'RF-1', owner, TS)).toMatchObject({ ok: false, status: 400 })
    expect(changeRetroOwner(s, 'RF-9', REPO, TS)).toMatchObject({ ok: false, status: 404 })
    expect(changeRetroOwner(s, 'RF-1', JSUITE, TS)).toMatchObject({ ok: true, value: { owner: JSUITE, pastOwners: [REPO], updatedAt: 'later' } })
  })

  it('can be a forgotten codebase a project still points at: the finding moves back to it, and any retro can name it', () => {
    const { s, tnt, jsuite } = moved()
    s.repos = s.repos.filter((r) => r.path !== REPO)
    expect(retroBacklogForProject(s).codebases.map((c) => c.path)).toEqual([JSUITE, THIRD, REPO])
    for (const p of [tnt, jsuite]) {
      expect(recordReport(s, p, report([{ ...SLOT, owner: '/repo/nowhere' }]), TS)).toMatchObject({ ok: false, error: expect.stringContaining('/repo/nowhere') })
    }
    // Any retro: a tnt one naming its own, and a jSuite one naming tnt.
    expect(recordReport(structuredClone(s), tnt, report([{ ...SLOT, owner: REPO }]), TS).ok).toBe(true)
    recordSightings(s, jsuite, report([{ ...SLOT, owner: REPO }]), TS)
    expect(rows(s)[1]).toEqual(['RF-2', REPO, ['PROJ-2']])
    expect(changeRetroOwner(s, 'RF-1', '/repo/nowhere', TS)).toMatchObject({ ok: false, status: 400 })
    expect(changeRetroOwner(s, 'RF-1', `${REPO}/`, TS)).toMatchObject({ ok: true, value: { owner: REPO, pastOwners: [JSUITE] } })
  })

  it('is one of the two changes PATCH takes, one at a time', () => {
    const { s } = moved()
    expect(patchRetroFinding(s, 'RF-1', { owner: REPO, dismissed: true }, TS)).toMatchObject({ ok: false, status: 400 })
    expect(patchRetroFinding(s, 'RF-1', {}, TS)).toMatchObject({ ok: false, status: 400 })
    expect(patchRetroFinding(s, 'RF-1', { owner: REPO }, TS)).toMatchObject({ ok: true, value: { owner: REPO, status: 'open' } })
    expect(patchRetroFinding(s, 'RF-1', { dismissed: true }, TS)).toMatchObject({ ok: true, value: { status: 'dismissed' } })
  })

  it('is stored: the owners it had come back on load, and one saved before them had none', () => {
    const { s } = moved()
    expect(coerceRetroBacklogFinding(JSON.parse(JSON.stringify(s.retroFindings![0])))).toEqual(s.retroFindings![0])
    expect(coerceRetroBacklogFinding({ id: 'x', key: 'RF-1', repo: REPO })!.pastOwners).toEqual([])
  })
})

describe('a fixed finding seen again', () => {
  const FIXED = '2026-12-10T12:00:00.000Z'
  const REPORTED = '2026-12-20T00:00:00.000Z'
  const SESSIONS: Record<string, string> = { before: '2026-12-10T11:00:00.000Z', after: '2026-12-11T00:00:00.000Z', later: '2026-12-16T00:00:00.000Z', unknown: '' }
  const started = (id: string) => SESSIONS[id] ?? null
  const record = (s: Store, p: Project, raw: object, at = REPORTED) => recordSightings(s, p, report([raw]), at, started)
  const finish = (s: Store, key: string, at: string) => Object.assign(s.tickets.find((t) => t.key === key)!, { status: 'done', completedAt: at })
  const rf1 = (s: Store) => listRetroFindings(s, REPO, { all: true }).find((f) => f.key === 'RF-1')!

  /** PROJ-1 reported RF-1, filed as TICK-51 and finished at FIXED; PROJ-2 has a retro to report. */
  const fixed = () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    record(s, a, FIX_TICKETS, TS)
    const filed = fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)
    if (!filed.ok) throw new Error(filed.error)
    finish(s, 'TICK-51', FIXED)
    expect(rf1(s).status).toBe('fixed')
    return { s, a, b: project(s, 'PROJ-2') }
  }

  it.each([['its key', { matches: 'RF-1', fingerprint: 'other words' }], ['its fingerprint', {}]])(
    'opens again when a report matches it by %s and names a session that started after the fix',
    (_name, over) => {
      const { s, b } = fixed()
      const res = record(s, b, { ...FIX_TICKETS, ...over, session: 'after' })
      expect(res).toMatchObject({ created: [], reopened: [{ key: 'RF-1', ticket: 'TICK-51', fixedAt: FIXED }], stillFixed: [] })
      expect(s.retroFindings).toHaveLength(1)
      // It says it came back, with its old ticket and when that was finished, and keeps its history.
      expect(rf1(s)).toMatchObject({
        status: 'open',
        projects: 2,
        ticketNow: { key: 'TICK-51', status: 'done', finishedAt: FIXED },
        cameBack: [{ ticketKey: 'TICK-51', fixedAt: FIXED, projectKey: 'PROJ-2', sessionId: 'after', sessionAt: SESSIONS.after, at: REPORTED }],
      })
      expect(listRetroFindings(s, REPO).map((f) => f.key)).toEqual(['RF-1'])
    },
  )

  it.each([
    ['a session that started before the fix', { session: 'before' }, /session before started .* before TICK-51 finished/],
    ['no session', {}, /names no session/],
    ['a session jTicket has no record of', { session: 'nope' }, /not in jTicket's ledger/],
    ['a session whose start is unknown', { session: 'unknown' }, /does not know when/],
  ])('stays fixed with the sighting counted when the report names %s, and the answer says why', (_name, over, why) => {
    const { s, b } = fixed()
    const res = record(s, b, { ...FIX_TICKETS, ...over })
    expect(res).toMatchObject({ created: [], reopened: [], stillFixed: [{ key: 'RF-1', ticket: 'TICK-51', why: expect.stringMatching(why) }] })
    expect(s.retroFindings).toHaveLength(1)
    expect(rf1(s)).toMatchObject({ status: 'fixed', projects: 2, cameBack: [] })
  })

  it('PROJ-190: finished tickets, an open pull request, and a later session still on the old code', () => {
    const { s, b } = fixed()
    // The fix is merged into the build's branch only; the retro judged the session ran without it.
    s.prs = [{ key: 'PR-472', status: 'open' }] as unknown as Store['prs']
    const evidence = 'Session "after" ran on the old code: pull request 472 was not on the default branch yet.'
    const res = record(s, b, { ...FIX_TICKETS, matches: 'RF-1', evidence })
    expect(res.created).toEqual([])
    expect(rf1(s)).toMatchObject({ status: 'fixed', projects: 2 })
    expect(rf1(s).sightings.map((x) => [x.projectKey, x.evidence])).toEqual([['PROJ-1', FIX_TICKETS.evidence], ['PROJ-2', evidence]])
  })

  it('a report with no key goes on the open one when a fixed one has the same fingerprint', () => {
    const { s, b } = fixed()
    // As an older jTicket left it: the problem came back as a finding of its own.
    s.retroFindings!.push({ ...structuredClone(s.retroFindings![0]!), id: 'twin', key: 'RF-2' })
    s.retroFindings!.reverse()
    expect(record(s, b, { ...FIX_TICKETS, session: 'after' })).toMatchObject({ reopened: [], stillFixed: [] })
    expect(s.retroFindings!.map((e) => [e.key, e.sightings.length])).toEqual([['RF-2', 2], ['RF-1', 1]])
    expect(rf1(s).status).toBe('fixed')
  })

  it('can be filed again: the new ticket holds it, the old one stays in its history', () => {
    const { s, b } = fixed()
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, REPORTED, BASE)).toMatchObject({ ok: false, status: 409 })
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    const res = fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, REPORTED, BASE)
    expect(res).toMatchObject({ ok: true, value: { ticket: { key: 'TICK-52' }, finding: { status: 'filed', ticketNow: { key: 'TICK-52', finishedAt: null }, cameBack: [{ ticketKey: 'TICK-51' }] } } })
    expect(s.tickets.map((t) => [t.key, t.retroFindings])).toEqual([['TICK-51', []], ['TICK-52', ['RF-1']]])
    expect(s.tickets[1]!.description).toContain('TICK-51 fixed it on 2026-12-10, and session after of PROJ-2 hit it again')
    // The second fix counts from when it finished, and can fail the same way.
    finish(s, 'TICK-52', '2026-12-15T00:00:00.000Z')
    expect(rf1(s).status).toBe('fixed')
    const c = project(s, 'PROJ-3')
    expect(record(s, c, { ...FIX_TICKETS, session: 'after' }).stillFixed).toMatchObject([{ ticket: 'TICK-52' }])
    expect(record(s, c, { ...FIX_TICKETS, session: 'later' }).reopened).toMatchObject([{ ticket: 'TICK-52' }])
    expect(rf1(s).cameBack.map((x) => x.ticketKey)).toEqual(['TICK-51', 'TICK-52'])
  })

  it('a dismissed one stays dismissed, whether or not it was ever fixed, and counts the sighting', () => {
    const { s, a, b } = fixed()
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    dismissRetroFinding(s, 'RF-1', true, REPORTED)
    expect(rf1(s)).toMatchObject({ status: 'dismissed', projects: 2 })
    // A rerun that no longer reports it doesn't change what the operator decided.
    recordSightings(s, b, [], REPORTED, started)
    expect(rf1(s).status).toBe('dismissed')
    expect(record(s, project(s, 'PROJ-3'), { ...FIX_TICKETS, session: 'later' })).toMatchObject({ created: [], reopened: [], stillFixed: [] })
    expect(rf1(s)).toMatchObject({ status: 'dismissed', projects: 2 })

    recordSightings(s, a, report([SLOT]), REPORTED)
    dismissRetroFinding(s, 'RF-2', true, REPORTED)
    recordSightings(s, b, report([{ ...SLOT, session: 'later' }]), REPORTED, started)
    expect(listRetroFindings(s, REPO, { status: 'dismissed' }).find((f) => f.key === 'RF-2')).toMatchObject({ projects: 2 })
  })

  it('a rerun that still reports it leaves it open, session named or not; one that leaves it out takes back its own word only', () => {
    const { s, b } = fixed()
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    // The same again changes nothing, and is no second comeback.
    expect(record(s, b, { ...FIX_TICKETS, session: 'after' }).reopened).toEqual([])
    expect(rf1(s)).toMatchObject({ status: 'open', cameBack: [{ projectKey: 'PROJ-2' }] })
    expect(rf1(s).cameBack).toHaveLength(1)
    // It is an open finding by now, so the hand-off asks for no session.
    expect(record(s, b, FIX_TICKETS)).toMatchObject({ reopened: [], stillFixed: [] })
    expect(rf1(s)).toMatchObject({ status: 'open', cameBack: [{ projectKey: 'PROJ-2' }] })
    const c = project(s, 'PROJ-3')
    record(s, c, { ...FIX_TICKETS, session: 'later' })
    recordSightings(s, b, [], REPORTED, started)
    expect(rf1(s)).toMatchObject({ status: 'open', cameBack: [{ projectKey: 'PROJ-3' }] })
    recordSightings(s, c, [], REPORTED, started)
    expect(rf1(s)).toMatchObject({ status: 'fixed', cameBack: [], projects: 1 })
  })

  it('a rerun with no key stays on the one it opened, not a newer fixed twin', () => {
    const { s, b } = fixed()
    s.retroFindings!.push({ ...structuredClone(s.retroFindings![0]!), id: 'twin', key: 'RF-2' })
    s.tickets[0]!.retroFindings!.push('RF-2')
    record(s, b, { ...FIX_TICKETS, matches: 'RF-1', session: 'after' })
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    expect(listRetroFindings(s, REPO, { all: true }).map((f) => [f.key, f.status, f.projects])).toEqual([['RF-1', 'open', 2], ['RF-2', 'fixed', 1]])
  })

  it('a rerun after it was filed again leaves the history alone', () => {
    const { s, b } = fixed()
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, REPORTED, BASE)
    const refiled = structuredClone(s)
    recordSightings(s, b, [], REPORTED, started)
    expect(rf1(s)).toMatchObject({ status: 'filed', cameBack: [{ ticketKey: 'TICK-51' }] })
    // Also once the second fix is finished.
    finish(refiled, 'TICK-52', '2026-12-15T00:00:00.000Z')
    recordSightings(refiled, b, [], REPORTED, started)
    expect(rf1(refiled)).toMatchObject({ status: 'fixed', projects: 1, cameBack: [{ ticketKey: 'TICK-51' }] })
  })

  it('two findings of one report on it: one session that ran with the fix is enough', () => {
    const { s, b } = fixed()
    const res = recordSightings(s, b, report([{ ...FIX_TICKETS, session: 'before' }, { ...FIX_TICKETS, session: 'after' }, FIX_TICKETS]), REPORTED, started)
    expect(res).toMatchObject({ created: [], reopened: [{ key: 'RF-1' }], stillFixed: [] })
    expect(rf1(s).cameBack).toHaveLength(1)
  })

  it('names no session on an entry that isn’t fixed, or on the project’s own report', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    expect(record(s, a, { ...FIX_TICKETS, session: 'after' }, TS)).toMatchObject({ reopened: [], stillFixed: [] })
    expect(rf1(s)).toMatchObject({ status: 'open', cameBack: [] })
  })

  it('is stored: what came back is there on load, and one saved before has none', () => {
    const { s, b } = fixed()
    record(s, b, { ...FIX_TICKETS, session: 'after' })
    expect(coerceRetroBacklogFinding(JSON.parse(JSON.stringify(s.retroFindings![0])))).toEqual(s.retroFindings![0])
    expect(coerceRetroBacklogFinding({ id: 'x', key: 'RF-1', repo: REPO, cameBack: [{}, null] })!.cameBack).toEqual([])
    expect(coerceRetroBacklogFinding({ id: 'x', key: 'RF-1', repo: REPO })!.cameBack).toEqual([])
  })
})

describe('listing the backlog', () => {
  it('lists the open findings, most-seen first, with their project counts', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    const b = project(s, 'PROJ-2')
    recordSightings(s, a, report([SLOT, FIX_TICKETS, { category: 'other', title: 'Lonely' }]), TS)
    recordSightings(s, b, report([FIX_TICKETS]), TS)
    dismissRetroFinding(s, 'RF-3', true, TS)
    const open = listRetroFindings(s, REPO)
    expect(open.map((f) => [f.key, f.projects, f.status])).toEqual([['RF-1', 2, 'open'], ['RF-2', 1, 'open']])
    expect(listRetroFindings(s, REPO, { all: true }).map((f) => f.key)).toEqual(['RF-1', 'RF-2', 'RF-3'])
    expect(listRetroFindings(s, REPO, { status: 'dismissed' }).map((f) => f.key)).toEqual(['RF-3'])
    expect(retroBacklogCounts(s, REPO)).toEqual({ open: 2, filed: 0, fixed: 0, dismissed: 1 })
    expect(listRetroFindings(s, '/repo/other')).toEqual([])
  })

  it('sorts open before the rest, then by projects, severity and recency', () => {
    const row = (status: 'open' | 'fixed', projects: number, severity: 'high' | 'low', updatedAt: string) => ({ status, projects, severity, updatedAt })
    const rows = [row('fixed', 9, 'high', 'z'), row('open', 1, 'low', 'b'), row('open', 1, 'high', 'a'), row('open', 3, 'low', 'a'), row('open', 1, 'low', 'c')]
    expect(sortRetroBacklog(rows)).toEqual([rows[3], rows[2], rows[4], rows[1], rows[0]])
  })
})

describe('File as ticket', () => {
  it('files a task on the chosen project, links it, and reads fixed once the ticket is done', () => {
    const s = store()
    const a = project(s, 'PROJ-1')
    const b = project(s, 'PROJ-2')
    recordSightings(s, a, report([FIX_TICKETS]), TS)
    recordSightings(s, b, report([{ ...FIX_TICKETS, evidence: 'TICK-20 too' }]), TS)
    const res = fileRetroTicket(s, 'RF-1', { project: 'PROJ-2', agency: 'hitl' }, TS, BASE)
    if (!res.ok) throw new Error(res.error)
    expect(res.value.ticket).toMatchObject({ key: 'TICK-51', projectKey: 'PROJ-2' })
    const ticket = s.tickets[0]!
    expect(ticket).toMatchObject({ projectId: b.id, type: 'task', title: 'Fix tickets pile onto one file', status: 'todo' })
    expect(ticket.labels).toEqual(['hitl', 'retro:finding'])
    expect(ticket.description).toContain('RF-1')
    expect(ticket.description).toContain('- PROJ-1: TICK-9 edited apps/web/server/routes.ts')
    expect(ticket.description).toContain('- PROJ-2: TICK-20 too')
    expect(res.value.finding).toMatchObject({ status: 'filed', ticketNow: { key: 'TICK-51', status: 'todo', projectKey: 'PROJ-2' } })

    // Filed and still open: not again.
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)).toMatchObject({ ok: false, status: 409 })
    // And a retro that reports it meanwhile adds a sighting to the filed entry.
    recordSightings(s, project(s, 'PROJ-3'), report([FIX_TICKETS]), TS)
    expect(s.retroFindings).toHaveLength(1)

    ticket.status = 'done'
    expect(listRetroFindings(s, REPO, { status: 'fixed' }).map((f) => f.key)).toEqual(['RF-1'])
    expect(listRetroFindings(s, REPO)).toEqual([])
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)).toMatchObject({ ok: false, status: 409 })
  })

  it('refuses a missing or foreign or record-only project', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS]), TS)
    project(s, 'PROJ-2', { repo: '/repo/other' })
    project(s, 'PROJ-3', { mode: 'monitor' } as Partial<Project>)
    project(s, 'PROJ-4', { mode: 'research' } as Partial<Project>)
    project(s, 'PROJ-5', { doneAt: TS } as Partial<Project>)
    expect(fileRetroTicket(s, 'RF-1', {}, TS, BASE)).toMatchObject({ ok: false, status: 400 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-9' }, TS, BASE)).toMatchObject({ ok: false, status: 404 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-2' }, TS, BASE)).toMatchObject({ ok: false, status: 400 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-3' }, TS, BASE)).toMatchObject({ ok: false, status: 409 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-4' }, TS, BASE)).toMatchObject({ ok: false, status: 409 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-5' }, TS, BASE)).toMatchObject({ ok: false, status: 409 })
    expect(fileRetroTicket(s, 'RF-1', { project: 'PROJ-1', agency: 'maybe' }, TS, BASE)).toMatchObject({ ok: false, status: 400 })
    expect(fileRetroTicket(s, 'RF-9', { project: 'PROJ-1' }, TS, BASE)).toMatchObject({ ok: false, status: 404 })
    expect(s.tickets).toEqual([])
  })

  it('takes a dismissed finding off the dismissed pile', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS]), TS)
    dismissRetroFinding(s, 'RF-1', true, TS)
    const res = fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)
    expect(res.ok && res.value.finding.status).toBe('filed')
  })

  it('drafts a ticket that stands on its own', () => {
    const d = retroTicketDraft(
      [{ key: 'RF-4', title: 'T', detail: 'D', suggestion: 'Add a lint rule\nmore', category: 'checks', severity: 'high', sightings: [], cameBack: [] }],
      { agency: 'afk', base: `${BASE}/` },
    )
    expect(d.labels).toEqual(['afk', 'retro:finding'])
    expect(d.acceptanceCriteria).toEqual(['The change RF-4 proposes is made: Add a lint rule'])
    expect(d.description).toContain(`${BASE}/retros`)
  })
})

describe('File several as one ticket', () => {
  const FULL = [
    { ...FIX_TICKETS, detail: 'Six fix tickets edited one file', suggestion: 'Hold tickets that name the same file\nand say why' },
    { ...SLOT, detail: 'The connect session stopped', evidence: 'session abc', suggestion: 'Name the missing guide' },
    { category: 'no-ops', severity: 'low', title: 'Sessions re-read the board', evidence: 'TICK-3' },
  ]
  /** PROJ-1 reported RF-1 to RF-3, all for its own codebase to fix; PROJ-2 is an open build there. */
  const three = () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report(FULL), TS)
    project(s, 'PROJ-2')
    return s
  }
  const keys = ['RF-1', 'RF-2', 'RF-3']
  const statuses = (s: Store) => Object.fromEntries(listRetroFindings(s, REPO, { all: true }).map((f) => [f.key, f.status]))

  it('makes one ticket that lists them all: a section and an acceptance criterion each, filed then fixed together', () => {
    const s = three()
    const res = fileRetroFindings(s, { findings: keys, project: 'PROJ-2' }, TS, BASE)
    if (!res.ok) throw new Error(res.error)
    expect(res.value.ticket).toEqual({ id: s.tickets[0]!.id, key: 'TICK-51', projectKey: 'PROJ-2' })
    expect(s.tickets).toHaveLength(1)
    const t = s.tickets[0]!
    expect(t).toMatchObject({ type: 'task', labels: ['afk', 'retro:finding'], retroFindings: keys, title: 'Fix tickets pile onto one file (and 2 more retro findings)' })
    const sections = t.description.split(/^## /m).slice(1)
    expect(sections.map((x) => x.split('\n')[0])).toEqual(['RF-1 · Fix tickets pile onto one file', 'RF-2 · Slot connect fails without the guide', 'RF-3 · Sessions re-read the board'])
    expect(sections[0]).toContain('**What happened:** Six fix tickets edited one file')
    expect(sections[0]).toContain('**Change:** Hold tickets that name the same file\nand say why')
    expect(sections[0]).toContain('- PROJ-1: TICK-9 edited apps/web/server/routes.ts')
    expect(sections[1]).toContain('**What happened:** The connect session stopped')
    expect(sections[1]).toContain('**Change:** Name the missing guide')
    expect(sections[1]).toContain('- PROJ-1: session abc')
    expect(t.description).toContain('finishing this ticket marks RF-1, RF-2 and RF-3 fixed')
    expect(t.acceptanceCriteria).toEqual([
      'The change RF-1 proposes is made: Hold tickets that name the same file',
      'The change RF-2 proposes is made: Name the missing guide',
      'What RF-3 reports no longer happens: Sessions re-read the board',
    ])
    expect(res.value.findings.map((f) => [f.key, f.status, f.ticketNow?.key])).toEqual(keys.map((k) => [k, 'filed', 'TICK-51']))

    t.status = 'done'
    expect(statuses(s)).toEqual({ 'RF-1': 'fixed', 'RF-2': 'fixed', 'RF-3': 'fixed' })
  })

  it('takes a finding named twice once, by key or id', () => {
    const s = three()
    expect(fileRetroFindings(s, { findings: ['RF-1', s.retroFindings![0]!.id, 'RF-2'], project: 'PROJ-2', agency: 'hitl' }, TS, BASE)).toMatchObject({ ok: true })
    expect(s.tickets[0]).toMatchObject({ retroFindings: ['RF-1', 'RF-2'], labels: ['hitl', 'retro:finding'] })
    expect(s.tickets[0]!.acceptanceCriteria).toHaveLength(2)
  })

  it('refuses a project of another codebase, and one whose tickets are not worked, with the reason', () => {
    const s = three()
    project(s, 'PROJ-3', { repo: '/repo/other' })
    for (const [key, over] of Object.entries({ 'PROJ-4': { mode: 'monitor' }, 'PROJ-5': { mode: 'research' }, 'PROJ-6': { mode: 'backlog' }, 'PROJ-7': { doneAt: TS } })) project(s, key, over as Partial<Project>)
    const refused = (key: string) => {
      const res = fileRetroFindings(s, { findings: ['RF-1', 'RF-2'], project: key }, TS, BASE)
      return res.ok ? null : [res.status, res.error]
    }
    expect(refused('PROJ-3')).toEqual([400, `PROJ-3 is in another codebase — RF-1 and RF-2 are for ${REPO} to fix`])
    expect(refused('PROJ-4')).toEqual([409, expect.stringContaining('record-only')])
    expect(refused('PROJ-5')).toEqual([409, expect.stringContaining('research project')])
    expect(refused('PROJ-6')).toEqual([409, expect.stringContaining('backlog item')])
    expect(refused('PROJ-7')).toEqual([409, expect.stringContaining('marked done')])
    expect(refused('PROJ-9')).toEqual([404, 'project PROJ-9 not found'])
    expect(s.tickets).toEqual([])
    expect(statuses(s)).toEqual({ 'RF-1': 'open', 'RF-2': 'open', 'RF-3': 'open' })
  })

  it('refuses findings with different owners, saying whose each is', () => {
    const s = three()
    s.retroFindings![2]!.owner = '/repo/jsuite'
    const why = `RF-1 and RF-2 are for ${REPO} to fix, RF-3 is for /repo/jsuite to fix — one ticket takes the findings of one codebase`
    expect(fileRetroFindings(s, { findings: keys, project: 'PROJ-2' }, TS, BASE)).toEqual({ ok: false, status: 400, error: why })
    expect(s.tickets).toEqual([])
    // The page says the same, by the codebases' names.
    expect(mixedOwnersProblem(s.retroFindings!, (p) => p.split('/').at(-1)!)).toBe('RF-1 and RF-2 are for tnt to fix, RF-3 is for jsuite to fix — one ticket takes the findings of one codebase')
    expect(mixedOwnersProblem(s.retroFindings!.slice(0, 2))).toBeNull()
  })

  it('refuses the lot when one is filed or fixed, naming each, and makes no ticket', () => {
    const s = three()
    fileRetroTicket(s, 'RF-1', { project: 'PROJ-1' }, TS, BASE)
    fileRetroTicket(s, 'RF-2', { project: 'PROJ-1' }, TS, BASE)
    s.tickets[1]!.status = 'done'
    expect(fileRetroFindings(s, { findings: keys, project: 'PROJ-2' }, TS, BASE)).toEqual({
      ok: false,
      status: 409,
      error: 'RF-1 is already filed as TICK-51, still open; RF-2 is fixed — TICK-52 is finished',
    })
    expect(s.tickets.map((t) => t.retroFindings)).toEqual([['RF-1'], ['RF-2']])
    expect(statuses(s)['RF-3']).toBe('open')
  })

  it('needs a list of findings that all exist', () => {
    const s = three()
    for (const findings of [undefined, [], 'RF-1']) expect(fileRetroFindings(s, { findings, project: 'PROJ-2' }, TS, BASE)).toMatchObject({ ok: false, status: 400 })
    expect(fileRetroFindings(s, { findings: ['RF-1', 'RF-98', 'RF-99'], project: 'PROJ-2' }, TS, BASE)).toEqual({ ok: false, status: 400, error: 'unknown retro findings: RF-98, RF-99' })
    expect(s.tickets).toEqual([])
  })
})

describe('Dismiss', () => {
  it('dismisses and restores; refuses a filed one and a non-boolean', () => {
    const s = store()
    recordSightings(s, project(s, 'PROJ-1'), report([FIX_TICKETS, SLOT]), TS)
    const d = dismissRetroFinding(s, 'RF-1', true, TS)
    expect(d.ok && d.value.status).toBe('dismissed')
    const r = dismissRetroFinding(s, 'RF-1', false, TS)
    expect(r.ok && r.value.status).toBe('open')
    expect(dismissRetroFinding(s, 'RF-1', 'yes', TS)).toMatchObject({ ok: false, status: 400 })
    fileRetroTicket(s, 'RF-2', { project: 'PROJ-1' }, TS, BASE)
    expect(dismissRetroFinding(s, 'RF-2', true, TS)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('the stored shape', () => {
  it('fills defaults and drops records it cannot place', () => {
    expect(coerceRetroBacklogFinding({ id: 'x' })).toBeNull()
    const e = coerceRetroBacklogFinding({ id: 'x', key: 'RF-1', repo: REPO, title: 'T', category: 'bogus', severity: 'critical', sightings: [{ projectId: 'p', projectKey: 'PROJ-1' }, {}] })
    expect(e).toMatchObject({ category: 'other', severity: 'medium', fingerprint: 'other:t', dismissedAt: null })
    expect(e!.sightings).toHaveLength(1)
  })
})
