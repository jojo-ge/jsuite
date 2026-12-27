import { describe, expect, it } from 'vitest'
import {
  architectureFindingKind,
  filedUndecided,
  findingLabels,
  findingTicketKind,
  findingRecord,
  findingReviews,
  findingsForTickets,
  isFindingTicket,
  isRecordOnly,
  mergeUndecided,
  parseUndecided,
  planFindingTickets,
  recordOnlyError,
  releasedFindingLabels,
  reviewProjectKey,
  reviewProjectProblem,
  titleSimilarity,
  undecidedSummary,
  type FindingTicketRef,
} from '../app/utils/reviewFindings'
import { raisedByAll, type Finding, type UndecidedFinding } from '../app/utils/reviewTypes'

// Every review belongs to a project and its findings are always tickets
// (TICK-944). These are the rules; server/utils/reviewTickets.ts applies them
// to the store (tests/reviewTickets.test.ts).

const finding = (id: string, title: string, over: Partial<Finding> = {}): Finding => ({
  id,
  title,
  severity: 'high',
  category: 'correctness',
  summary: 'One sentence.',
  detail: 'Detail.',
  reviewers: [1, 2],
  ...over,
})

const ticket = (key: string, title: string, over: Partial<FindingTicketRef> & { review?: string; file?: string; category?: string } = {}): FindingTicketRef => ({
  key,
  title,
  status: over.status ?? 'todo',
  finding: over.finding ?? { review: over.review ?? 'run-1', id: 'f1', severity: 'high', category: over.category ?? 'correctness', ...(over.file ? { file: over.file } : {}) },
})

describe('a review needs a project', () => {
  const exists = (key: string) => key === 'PROJ-7'

  it('refuses a review with no project', () => {
    expect(reviewProjectProblem({}, exists)).toMatch(/belongs to a jTicket project/)
    expect(reviewProjectProblem({ project: '  ' }, exists)).toMatch(/belongs to a jTicket project/)
    expect(reviewProjectProblem({ consensus: null }, exists)).toMatch(/belongs to a jTicket project/)
  })

  it('refuses a project that does not exist', () => {
    expect(reviewProjectProblem({ project: 'PROJ-99' }, exists)).toMatch(/PROJ-99 not found/)
    expect(reviewProjectProblem({ consensus: { projectKey: 'PROJ-99' } }, exists)).toMatch(/PROJ-99 not found/)
  })

  it('accepts a project review and a consensus review of an existing project', () => {
    expect(reviewProjectProblem({ project: 'PROJ-7' }, exists)).toBe('')
    expect(reviewProjectProblem({ consensus: { projectKey: 'PROJ-7' } }, exists)).toBe('')
  })

  it('names the project a review belongs to', () => {
    expect(reviewProjectKey({ project: 'PROJ-7' })).toBe('PROJ-7')
    expect(reviewProjectKey({ consensus: { projectKey: 'PROJ-8' } })).toBe('PROJ-8')
    expect(reviewProjectKey({})).toBe('')
  })
})

describe('the record-only dispatch rule', () => {
  const findingTicket = { key: 'TICK-9', labels: ['hitl', 'jreview', 'review:finding'] }
  const note = { key: 'TICK-3', labels: ['afk'] }

  it('makes every ticket in a plan review project record-only — a finding, or a note added by hand', () => {
    expect(isRecordOnly(findingTicket, 'planreview')).toBe(true)
    expect(isRecordOnly({ labels: ['hitl'], finding: { review: 'r', id: 'f1' } }, 'planreview')).toBe(true)
    expect(isRecordOnly(note, 'planreview')).toBe(true)
  })

  it('leaves a PR review project\'s tickets as work: they are fixed locally, on its mirror of the PR head', () => {
    expect(isRecordOnly(findingTicket, 'prreview')).toBe(false)
    expect(isRecordOnly({ labels: ['hitl'], finding: { review: 'r', id: 'f1' } }, 'prreview')).toBe(false)
    expect(isRecordOnly(note, 'prreview')).toBe(false)
  })

  it('leaves a finding ticket in any other project as work', () => {
    // A triage or consensus review's finding is a bug an agent fixes.
    expect(isRecordOnly(findingTicket, 'standard')).toBe(false)
    expect(isRecordOnly(findingTicket, undefined)).toBe(false)
  })

  it('says why a dispatch is refused, and nothing when it is not', () => {
    expect(recordOnlyError(findingTicket, { key: 'PROJ-7', mode: 'planreview' })).toMatch(/TICK-9 is a review finding on PROJ-7.*never dispatched/)
    expect(recordOnlyError(note, { key: 'PROJ-7', mode: 'planreview' })).toMatch(/TICK-3 is a note on PROJ-7, a plan review project.*never dispatched/)
    expect(recordOnlyError(findingTicket, { key: 'PROJ-7', mode: 'prreview' })).toBe('')
    expect(recordOnlyError(note, { key: 'PROJ-7', mode: 'prreview' })).toBe('')
    expect(recordOnlyError(note, { key: 'PROJ-2', mode: 'standard' })).toBe('')
    expect(recordOnlyError(findingTicket, { key: 'PROJ-2', mode: 'standard' })).toBe('')
    expect(recordOnlyError(findingTicket, null)).toBe('')
  })

  it('recognises a finding ticket by its record or its label', () => {
    expect(isFindingTicket({ labels: ['afk', 'review:finding'] })).toBe(true)
    expect(isFindingTicket({ labels: [], finding: {} })).toBe(true)
    expect(isFindingTicket({ labels: ['afk'] })).toBe(false)
  })
})

describe('finding → ticket matching', () => {
  it('files a new ticket for every finding when the project has none', () => {
    const plan = planFindingTickets({ reviewKey: 'run-1', findings: [finding('f1', 'A'), finding('f2', 'B')], tickets: [] })
    expect(plan.create).toEqual(['f1', 'f2'])
    expect(plan.link.size).toBe(0)
    expect(plan.withdraw).toEqual([])
  })

  it('a rerun matches an open finding ticket by title rather than filing a duplicate', () => {
    const plan = planFindingTickets({
      reviewKey: 'run-2',
      findings: [finding('f1', 'retry loop never backs off after a 429.'), finding('f2', 'A brand new problem')],
      tickets: [ticket('TICK-41', 'Retry loop never backs off after a 429')],
    })
    expect([...plan.link]).toEqual([['f1', 'TICK-41']])
    expect(plan.create).toEqual(['f2'])
  })

  it('matches a reworded title on the same file', () => {
    const plan = planFindingTickets({
      reviewKey: 'run-2',
      findings: [finding('f1', 'Retry loop does not back off after a 429 response', { file: 'src/retry.ts', line: 61 })],
      tickets: [ticket('TICK-41', 'Retry loop never backs off after a 429', { file: 'src/retry.ts' })],
    })
    expect(plan.link.get('f1')).toBe('TICK-41')
    expect(plan.create).toEqual([])
  })

  it('does not match a reworded title on another file, in another category, or an unrelated one on the same file', () => {
    const tickets = [ticket('TICK-41', 'Retry loop never backs off after a 429', { file: 'src/retry.ts' })]
    const reworded = 'Retry loop does not back off after a 429 response'
    expect(planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', reworded, { file: 'src/other.ts' })], tickets }).create).toEqual(['f1'])
    expect(planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', reworded, { file: 'src/retry.ts', category: 'performance' })], tickets }).create).toEqual(['f1'])
    expect(planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', 'Timeout is read from the wrong env var', { file: 'src/retry.ts' })], tickets }).create).toEqual(['f1'])
  })

  it('treats the same title on two files as two findings, but matches one pinned to no file', () => {
    const tickets = [ticket('TICK-41', 'Missing null check', { file: 'a.ts' })]
    expect(planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', 'Missing null check', { file: 'b.ts' })], tickets }).create).toEqual(['f1'])
    expect(planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', 'Missing null check')], tickets }).link.get('f1')).toBe('TICK-41')
  })

  it('gives a reworded ticket to the closest finding, whatever order they arrive in', () => {
    const tickets = [ticket('TICK-41', 'Missing null check on the user record', { file: 'a.ts' })]
    const plan = planFindingTickets({
      reviewKey: 'run-2',
      findings: [finding('f1', 'Missing null check on the order', { file: 'a.ts' }), finding('f2', 'Missing null check on the user record object', { file: 'a.ts' })],
      tickets,
    })
    expect(plan.link.get('f2')).toBe('TICK-41')
    expect(plan.create).toEqual(['f1'])
  })

  it('takes the ticket the consensus session named, when it is an open finding ticket', () => {
    const tickets = [ticket('TICK-41', 'Old wording entirely'), ticket('TICK-42', 'Something else')]
    const plan = planFindingTickets({ reviewKey: 'run-2', findings: [{ ...finding('f1', 'Completely new words'), ticketKey: 'TICK-41' }], tickets })
    expect(plan.link.get('f1')).toBe('TICK-41')
  })

  it('ignores a named ticket that is not an open finding ticket of the project', () => {
    const tickets = [ticket('TICK-41', 'Closed one', { status: 'done' })]
    const plan = planFindingTickets({ reviewKey: 'run-2', findings: [{ ...finding('f1', 'New'), ticketKey: 'TICK-41' }, { ...finding('f2', 'Other'), ticketKey: 'TICK-999' }], tickets })
    expect(plan.create).toEqual(['f1', 'f2'])
  })

  it('never matches a finished ticket of an earlier run — a closed finding raised again is a new ticket', () => {
    const plan = planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', 'Same title')], tickets: [ticket('TICK-41', 'Same title', { status: 'done' })] })
    expect(plan.create).toEqual(['f1'])
  })

  it('gives each ticket to one finding, and an exact title beats a looser match made earlier in the list', () => {
    const tickets = [ticket('TICK-41', 'Cache key ignores the tenant id', { file: 'src/cache.ts' })]
    const plan = planFindingTickets({
      reviewKey: 'run-2',
      findings: [
        finding('f1', 'Cache key ignores the tenant id and locale', { file: 'src/cache.ts' }),
        finding('f2', 'Cache key ignores the tenant id', { file: 'src/cache.ts' }),
      ],
      tickets,
    })
    expect(plan.link.get('f2')).toBe('TICK-41')
    expect(plan.create).toEqual(['f1'])
  })

  it('takes the same-file ticket among identical titles', () => {
    const tickets = [ticket('TICK-41', 'Missing null check', { file: 'a.ts' }), ticket('TICK-42', 'Missing null check', { file: 'b.ts' })]
    const plan = planFindingTickets({ reviewKey: 'run-2', findings: [finding('f1', 'Missing null check', { file: 'b.ts' })], tickets })
    expect(plan.link.get('f1')).toBe('TICK-42')
  })

  it('a re-POST of the same review reuses its tickets and withdraws the ones it dropped', () => {
    const tickets = [ticket('TICK-41', 'Kept', { review: 'run-1' }), ticket('TICK-42', 'Dropped', { review: 'run-1' }), ticket('TICK-40', 'From an earlier run', { review: 'run-0' })]
    const plan = planFindingTickets({ reviewKey: 'run-1', findings: [finding('f1', 'Kept')], tickets })
    expect(plan.link.get('f1')).toBe('TICK-41')
    expect(plan.create).toEqual([])
    // Only what THIS review filed is withdrawn — an earlier run's open ticket is left alone.
    expect(plan.withdraw).toEqual(['TICK-42'])
  })

  it('a re-POST reuses its own ticket even after it was closed', () => {
    const plan = planFindingTickets({ reviewKey: 'run-1', findings: [finding('f1', 'Back again')], tickets: [ticket('TICK-41', 'Back again', { review: 'run-1', status: 'done' })] })
    expect(plan.link.get('f1')).toBe('TICK-41')
    expect(plan.withdraw).toEqual([])
  })

  it('scores title overlap between 0 and 1', () => {
    expect(titleSimilarity('Retry loop never backs off', 'retry LOOP never backs off!')).toBe(1)
    expect(titleSimilarity('alpha beta', 'gamma delta')).toBe(0)
    expect(titleSimilarity('', 'x')).toBe(0)
  })
})

describe('an architecture pass\'s finding kinds', () => {
  it('takes the kind sent, else reads it off the category — advisory unless architecture', () => {
    expect(architectureFindingKind('advisory', 'architecture')).toBe('advisory')
    expect(architectureFindingKind(undefined, 'architecture')).toBe('mandatory')
    expect(architectureFindingKind('', 'technical')).toBe('advisory')
    // One the session didn't place is the human's, never refused.
    expect(architectureFindingKind(undefined, 'correctness')).toBe('advisory')
    expect(architectureFindingKind('optional', 'architecture')).toBeNull()
  })

  it('tells a ticket\'s kind by its label', () => {
    expect(findingTicketKind({ labels: ['afk', 'review:architecture'], finding: { review: 'r', id: 'f1' } })).toBe('mandatory')
    expect(findingTicketKind({ labels: ['hitl', 'review:advisory'] })).toBe('advisory')
    expect(findingTicketKind({ labels: ['afk', 'review:finding'] })).toBe('finding')
    expect(findingTicketKind({ labels: ['afk'] })).toBeNull()
  })
})

describe('what a finding ticket carries', () => {
  const f = finding('f2', 'Retry loop never backs off', { file: 'src/retry.ts', line: 42, scope: 'in', verdict: 'confirmed', verification: 'Ran it: four requests in 40ms.' })

  it('records the scope, verdict, file and line', () => {
    expect(findingRecord('run-1', f)).toEqual({
      review: 'run-1',
      id: 'f2',
      severity: 'high',
      category: 'correctness',
      file: 'src/retry.ts',
      line: 42,
      scope: 'in',
      verdict: 'confirmed',
      verification: 'Ran it: four requests in 40ms.',
    })
  })

  it('keeps the posted stamp across a rerun, and drops a withdrawal', () => {
    const was = { ...findingRecord('run-1', f), postedAt: '2026-11-10T10:00:00.000Z', postedUrl: 'https://github.com/o/r/pull/1#pullrequestreview-9', withdrawnAt: '2026-11-10T11:00:00.000Z' }
    const next = findingRecord('run-2', { ...f, id: 'f1', line: 48 }, was)
    expect(next).toMatchObject({ review: 'run-2', id: 'f1', line: 48, postedAt: was.postedAt, postedUrl: was.postedUrl })
    expect(next.withdrawnAt).toBeUndefined()
  })

  it('records every review that raised it, once each, oldest first', () => {
    const first = findingRecord('run-1', f)
    expect(first.reviews).toBeUndefined()
    expect(findingReviews(first)).toEqual(['run-1'])
    const second = findingRecord('run-2', f, first)
    expect(second.reviews).toEqual(['run-1', 'run-2'])
    expect(findingRecord('run-2', f, second).reviews).toEqual(['run-1', 'run-2'])
    expect(findingReviews(findingRecord('run-3', f, second))).toEqual(['run-1', 'run-2', 'run-3'])
  })

  it('labels a record-only ticket HITL with its scope and verdict, a triage ticket AFK without', () => {
    expect(findingLabels(f, { recordOnly: true })).toEqual(['hitl', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'scope:in', 'verdict:confirmed'])
    expect(findingLabels(f, { recordOnly: false })).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness'])
  })

  it('labels a fixable finding AFK when the PR introduced it, HITL when it was there before', () => {
    // A PR review project's: the jButton fixes what the PR broke and leaves the rest to the human.
    expect(findingLabels(f, { recordOnly: true, fixable: true })).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'scope:in', 'verdict:confirmed'])
    expect(findingLabels({ ...f, scope: 'out' }, { recordOnly: true, fixable: true })[0]).toBe('hitl')
    expect(findingLabels({ ...f, scope: undefined }, { recordOnly: true, fixable: true })[0]).toBe('afk')
  })

  it('releases an open in-scope finding filed HITL to the loop, and nothing else', () => {
    const hitl = ['hitl', 'jreview', 'review:finding', 'scope:in']
    expect(releasedFindingLabels({ labels: hitl, status: 'todo', finding: { scope: 'in' } })).toEqual(['afk', 'jreview', 'review:finding', 'scope:in'])
    // Unchanged — the same array — for everything the loop must leave alone.
    const kept = [
      { labels: hitl, status: 'todo', finding: { scope: 'out' as const } },
      { labels: hitl, status: 'done', finding: { scope: 'in' as const } },
      { labels: ['hitl'], status: 'todo' },
      { labels: ['afk', 'review:finding'], status: 'todo', finding: { scope: 'in' as const } },
    ]
    for (const t of kept) expect(releasedFindingLabels(t)).toBe(t.labels)
    // A pause is the human's hold: it survives the release.
    expect(releasedFindingLabels({ labels: [...hitl, 'paused'], status: 'todo', finding: {} })).toContain('paused')
  })

  it('replaces the labels a finding owns and keeps the rest', () => {
    const labels = findingLabels({ ...f, severity: 'low', verdict: 'plausible' }, { recordOnly: true, keep: ['afk', 'jreview', 'review:finding', 'severity:high', 'verdict:confirmed', 'pr:posted', 'mine'] })
    expect(labels).toEqual(['hitl', 'jreview', 'review:finding', 'severity:low', 'category:correctness', 'scope:in', 'verdict:plausible', 'pr:posted', 'mine'])
  })
})

describe('Post to PR picks finding tickets', () => {
  const review = { findings: [finding('f1', 'A', { ticketKey: 'TICK-41' }), finding('f2', 'B', { ticketKey: 'TICK-42' }), finding('f3', 'Not a ticket yet')] }

  it('resolves the picked tickets to their findings, in the review order', () => {
    const { findings, missing } = findingsForTickets(review, ['TICK-42', 'TICK-41'])
    expect(findings.map((f) => f.id)).toEqual(['f1', 'f2'])
    expect(missing).toEqual([])
  })

  it('reports picks that are not finding tickets of this review', () => {
    expect(findingsForTickets(review, ['TICK-41', 'TICK-7']).missing).toEqual(['TICK-7'])
  })

  it('posts nothing for no picks — the summary alone', () => {
    expect(findingsForTickets(review, [])).toEqual({ findings: [], missing: [] })
  })
})

// A finding that not every reviewer raised is not dropped with no trace: the
// consensus session hands back what became of each one, and the review keeps it.
describe('findings that lost the vote', () => {
  const sent = (over: Record<string, unknown> = {}) => ({
    title: 'A rehearsal writes into the live Space',
    severity: 'high',
    category: 'Correctness',
    file: 'docs/restore.md',
    line: 128,
    reviewers: [1],
    fate: 'deferred',
    note: 'The order lists path 3 for every restore; nobody ran it.',
    ticketKey: 'TICK-77',
    ...over,
  })

  it('keeps each entry with its fate, its reviewers and its ticket', () => {
    expect(parseUndecided([sent()], 2)).toEqual([
      {
        title: 'A rehearsal writes into the live Space',
        severity: 'high',
        category: 'correctness',
        file: 'docs/restore.md',
        line: 128,
        reviewers: [1],
        fate: 'deferred',
        note: 'The order lists path 3 for every restore; nobody ran it.',
        ticketKey: 'TICK-77',
      },
    ])
  })

  it('leaves out an entry with no title, and reads anything but a list as none', () => {
    expect(parseUndecided([sent({ title: ' ' }), null, 'x'], 2)).toEqual([])
    expect(parseUndecided(undefined, 2)).toEqual([])
    expect(parseUndecided({ title: 'x' }, 2)).toEqual([])
  })

  it('keeps a record whose words are wrong: an unknown fate is a record, an unknown severity is medium', () => {
    const [u] = parseUndecided([sent({ fate: 'maybe', severity: 'urgent', line: 0, file: '', ticketKey: 'not a key', reviewers: [3, 1, 1, 0, 'x'] })], 2)
    expect(u).toEqual({ title: 'A rehearsal writes into the live Space', severity: 'medium', category: 'correctness', reviewers: [1], fate: 'recorded', note: 'The order lists path 3 for every restore; nobody ran it.' })
  })

  it('the entry the server made for a filed finding wins over the one the session sent, and keeps its place', () => {
    const a: UndecidedFinding = { title: 'Retry loop never backs off', severity: 'high', category: 'correctness', reviewers: [2], fate: 'proved', note: 'what the session said' }
    const b: UndecidedFinding = { title: 'A stale comment', severity: 'medium', category: 'docs', reviewers: [1], fate: 'recorded', note: 'One reviewer, not a defect a user meets.' }
    const filed: UndecidedFinding = { title: 'retry loop never backs off.', severity: 'high', category: 'correctness', reviewers: [2], fate: 'proved', note: 'Four requests in 40 ms against a stub.', ticketKey: 'TICK-41' }
    const other: UndecidedFinding = { title: 'The guard has no Suspended case', severity: 'critical', category: 'correctness', reviewers: [3], fate: 'proved', note: 'The provider sends Suspended.', ticketKey: 'TICK-42' }

    const merged = mergeUndecided([a, b], [filed, other])
    expect(merged.map((u) => [u.title, u.ticketKey])).toEqual([
      ['retry loop never backs off.', 'TICK-41'],
      ['A stale comment', undefined],
      ['The guard has no Suspended case', 'TICK-42'],
    ])
    expect(merged[0]!.note).toBe('Four requests in 40 ms against a stub.')
    expect(mergeUndecided([], [])).toEqual([])
  })

  it('a filed finding that lost the vote is on record with its proof and its ticket', () => {
    const f = { title: 'Retry loop never backs off', severity: 'high' as const, category: 'correctness', file: 'src/retry.ts', line: 42, reviewers: [2] }
    expect(filedUndecided(f, 'proved', 'Four requests in 40 ms.', 'TICK-41')).toEqual({ ...f, fate: 'proved', note: 'Four requests in 40 ms.', ticketKey: 'TICK-41' })
    // A plan finding names no file, and a project that is gone filed no ticket.
    expect(filedUndecided({ title: 'TICK-9 contradicts DOC-3', severity: 'critical', category: 'decision' }, 'deferred', '')).toEqual({ title: 'TICK-9 contradicts DOC-3', severity: 'critical', category: 'decision', reviewers: [], fate: 'deferred', note: '' })
  })

  it('sums the fates up in one line', () => {
    const fates = (...list: UndecidedFinding['fate'][]) => list.map((fate) => ({ fate }))
    expect(undecidedSummary(fates('recorded', 'proved', 'recorded', 'refuted', 'deferred'))).toBe('1 proved · 1 kept for later · 1 refuted · 2 on record')
    expect(undecidedSummary([])).toBe('')
    expect(undecidedSummary(undefined)).toBe('')
  })

  it('a finding is agreed when every reviewer raised it; a check\'s finding needs no vote', () => {
    const review = { reviewers: [{}, {}, {}] }
    expect(raisedByAll(review, { reviewers: [1, 2, 3] })).toBe(true)
    expect(raisedByAll(review, { reviewers: [3] })).toBe(false)
    expect(raisedByAll(review, { reviewers: [] })).toBe(true)
    // A caller that holds no reviewer slots cannot tell: it keeps the old reading.
    expect(raisedByAll({}, { reviewers: [3] })).toBe(true)
    expect(raisedByAll(null, { reviewers: [3] })).toBe(true)
  })
})
