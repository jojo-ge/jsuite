import { describe, expect, it } from 'vitest'
import { isRecordOnly, releasedFindingLabels, ticketFindingOf } from '../app/utils/reviewFindings'
import type { Finding, Review } from '../app/utils/reviewTypes'
import { fileAgreementFindings, fileConsensusFindings, fileTriageFindings, stampPosted, type ConsensusFinding } from '../server/utils/reviewTickets'
import type { Project, Store } from '../server/utils/store'

// Findings filed on the store: an agreement review's verified findings become
// tickets on its PR review project (fixable locally: in-scope ones AFK), a rerun matches the open ones
// instead of duplicating them, and Post to PR stamps the ticket (TICK-944).

const BASE = 'https://jticket.local'
const T1 = '2026-11-11T10:00:00.000Z'
const T2 = '2026-11-11T12:00:00.000Z'

const project = (over: Partial<Project> = {}): Project =>
  ({ id: 'p1', key: 'PROJ-7', title: 'PR #12 · Retry client', mode: 'prreview', share: null, ...over }) as Project

const store = (p: Project = project()): Store => ({ projects: [p], tickets: [], docs: [], prs: [], counters: { project: 7, ticket: 40, doc: 0, pr: 0 } }) as unknown as Store

const review = (key: string, loop: number): Pick<Review, 'key' | 'title' | 'pr' | 'triage' | 'agreement'> => ({
  key,
  title: `PROJ-7 · PR #12 · run ${loop}`,
  pr: { number: 12, title: 'Retry client', url: 'https://github.com/o/r/pull/12', baseRefName: 'main', headRefName: 'retry', isDraft: false },
  triage: { docKey: `jreview-${key}-triage`, status: 'done' },
  agreement: { loop },
})

const finding = (id: string, title: string, over: Partial<Finding> = {}): Finding => ({
  id,
  title,
  severity: 'high',
  category: 'correctness',
  file: 'src/retry.ts',
  line: 42,
  summary: 'The loop retries immediately.',
  detail: 'Failure scenario: a 429 is retried four times in 40ms.',
  reviewers: [1, 2],
  scope: 'in',
  verdict: 'confirmed',
  verification: 'Ran the client against a stub.',
  ...over,
})

describe('fileAgreementFindings', () => {
  it('files each verified finding as a ticket carrying scope, verdict, file and line — AFK, since it can be fixed locally', () => {
    const s = store()
    const filing = fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'Retry loop never backs off')], T1, BASE)

    expect(filing.created).toHaveLength(1)
    const t = s.tickets[0]!
    expect(filing.byFinding.get('f1')).toBe(t.key)
    expect(t).toMatchObject({ projectId: 'p1', status: 'todo', type: 'bug', title: 'Retry loop never backs off', acceptanceCriteria: [], branch: '' })
    expect(t.finding).toEqual({ review: 'run-1', id: 'f1', severity: 'high', category: 'correctness', file: 'src/retry.ts', line: 42, scope: 'in', verdict: 'confirmed', verification: 'Ran the client against a stub.' })
    expect(t.labels).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'scope:in', 'verdict:confirmed'])
    expect(t.description).toContain('**Where:** `src/retry.ts:42`')
    expect(t.description).toContain('**Scope:** in')
    expect(t.description).toContain('**Verdict:** confirmed')
    expect(t.description).toContain(`${BASE}/reviews/run-1`)
    // The rule every dispatch path asks: a PR finding is work, fixed on the local mirror.
    expect(isRecordOnly(t, s.projects[0]!.mode)).toBe(false)
    expect(t.description).toMatch(/A review finding: every reviewer \(1, 2\) raised this/)
    expect(t.description).not.toMatch(/not work/)
  })

  it('files a finding that was there before the PR as HITL, and a plan review\'s as a record', () => {
    const s = store()
    fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'Old bug nearby', { scope: 'out' })], T1, BASE)
    expect(s.tickets[0]!.labels[0]).toBe('hitl')

    const p = store(project({ mode: 'planreview' }))
    fileAgreementFindings(p, p.projects[0]!, review('run-1', 1), [finding('f1', 'Retry loop never backs off')], T1, BASE)
    expect(p.tickets[0]!.labels[0]).toBe('hitl')
    expect(isRecordOnly(p.tickets[0]!, 'planreview')).toBe(true)
  })

  it('a rerun updates the open ticket instead of filing a duplicate, and files only what is new', () => {
    const s = store()
    const first = fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'Retry loop never backs off')], T1, BASE)
    const key = first.created[0]!

    const second = fileAgreementFindings(
      s,
      s.projects[0]!,
      review('run-2', 2),
      [finding('f1', 'A new race in the cache', { file: 'src/cache.ts', line: 7 }), finding('f2', 'Retry loop never backs off', { line: 48, severity: 'medium', verdict: 'plausible' })],
      T2,
      BASE,
    )

    expect(second.matched).toEqual([key])
    expect(second.created).toHaveLength(1)
    expect(s.tickets).toHaveLength(2)
    expect(second.byFinding.get('f2')).toBe(key)
    const t = s.tickets.find((x) => x.key === key)!
    // The ticket now records the rerun's view of the finding.
    expect(t.finding).toMatchObject({ review: 'run-2', id: 'f2', line: 48, severity: 'medium', verdict: 'plausible' })
    expect(t.labels).toContain('severity:medium')
    expect(t.labels).not.toContain('severity:high')
    expect(t.createdAt).toBe(T1)
    expect(t.updatedAt).toBe(T2)
    expect(t.description).toContain(`${BASE}/reviews/run-2`)
  })

  it('a rerun leaves an earlier run\'s unmatched ticket open, and keeps a posted stamp on a matched one', () => {
    const s = store()
    const r1 = review('run-1', 1)
    const f = [finding('f1', 'Posted and still there'), finding('f2', 'Fixed by the author', { file: 'src/other.ts' })]
    const first = fileAgreementFindings(s, s.projects[0]!, r1, f, T1, BASE)
    f[0]!.ticketKey = first.byFinding.get('f1')
    stampPosted(s, 'run-1', [f[0]!], T1, 'https://github.com/o/r/pull/12#pullrequestreview-1')

    const second = fileAgreementFindings(s, s.projects[0]!, review('run-2', 2), [finding('f1', 'Posted and still there')], T2, BASE)

    expect(second.withdrawn).toEqual([])
    const [posted, stale] = s.tickets
    expect(posted!.finding).toMatchObject({ review: 'run-2', postedAt: T1, postedUrl: 'https://github.com/o/r/pull/12#pullrequestreview-1' })
    expect(posted!.labels).toContain('pr:posted')
    expect(stale).toMatchObject({ status: 'todo', finding: { review: 'run-1' } })
  })

  it('a re-POST of the same review reuses its tickets, closes the dropped ones, and reopens one that comes back', () => {
    const s = store()
    const r = review('run-1', 1)
    const first = fileAgreementFindings(s, s.projects[0]!, r, [finding('f1', 'Kept'), finding('f2', 'Dropped on second thought', { file: 'src/b.ts' })], T1, BASE)
    const dropped = first.byFinding.get('f2')!

    const second = fileAgreementFindings(s, s.projects[0]!, r, [finding('f1', 'Kept')], T2, BASE)
    expect(second.created).toEqual([])
    expect(second.withdrawn).toEqual([dropped])
    const gone = s.tickets.find((t) => t.key === dropped)!
    expect(gone).toMatchObject({ status: 'done', completedAt: T2 })
    expect(gone.resolution).toMatch(/^Withdrawn/)

    const third = fileAgreementFindings(s, s.projects[0]!, r, [finding('f1', 'Kept'), finding('f2', 'Dropped on second thought', { file: 'src/b.ts' })], T2, BASE)
    expect(third.created).toEqual([])
    expect(s.tickets).toHaveLength(2)
    expect(s.tickets.find((t) => t.key === dropped)).toMatchObject({ status: 'todo', completedAt: null, resolution: '' })
  })

  it('honours the ticket the consensus session matched, and never another project\'s', () => {
    const s = store()
    const first = fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'Original wording')], T1, BASE)
    const key = first.created[0]!
    // A finding ticket of some other project is not a candidate.
    s.tickets.push({ ...s.tickets[0]!, id: 'other', key: 'TICK-900', projectId: 'p2' })

    const second = fileAgreementFindings(
      s,
      s.projects[0]!,
      review('run-2', 2),
      [{ ...finding('f1', 'Entirely different words', { file: 'src/moved.ts' }), ticketKey: key }, { ...finding('f2', 'Unrelated', { file: 'src/x.ts' }), ticketKey: 'TICK-900' }],
      T2,
      BASE,
    )
    expect(second.byFinding.get('f1')).toBe(key)
    expect(second.byFinding.get('f2')).not.toBe('TICK-900')
    expect(second.created).toHaveLength(1)
  })

  it('files a check\'s finding (no reviewers) too', () => {
    const s = store()
    fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'The payments suite fails', { reviewers: [], category: 'check', file: undefined, line: undefined })], T1, BASE)
    expect(s.tickets[0]!.description).toContain('a check raised this')
    expect(s.tickets[0]!.description).toContain('not pinned to a file')
  })

  // A finding that lost the vote reaches the human only after a prover
  // settled it, and its ticket never claims that every reviewer raised it.
  describe('a finding that not every reviewer raised', () => {
    const three = (key: string) => ({ ...review(key, 1), reviewers: [1, 2, 3].map((n) => ({ n, docKey: `d${n}`, status: 'done' as const })) })

    it('a proved one says who raised it and that a prover proved it, and carries review:proved', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [3] })], T1, BASE)
      const t = s.tickets[0]!
      expect(t.description).toContain('only reviewer 3 of 3 raised this, and a prover proved it')
      expect(t.description).not.toContain('every reviewer')
      expect(t.labels).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'scope:in', 'verdict:confirmed', 'review:proved'])
    })

    it('one the prover could not settle says so, and is not marked proved', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [1, 3], verdict: 'plausible' })], T1, BASE)
      const t = s.tickets[0]!
      expect(t.description).toContain('only reviewers 1, 3 of 3 raised this, and a prover could neither prove nor refute it')
      expect(t.labels).not.toContain('review:proved')
      expect(t.labels).toContain('verdict:plausible')
      // The human decides it: no agent takes it, and the jButton does not release it.
      expect(t.labels[0]).toBe('hitl')
      expect(t.finding).toMatchObject({ unsettled: true })
      expect(releasedFindingLabels(t)).toBe(t.labels)
    })

    it('a plausible finding that every reviewer raised stays an agent\'s, as before', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [1, 2, 3], verdict: 'plausible' })], T1, BASE)
      expect(s.tickets[0]!.labels[0]).toBe('afk')
      expect(s.tickets[0]!.finding).not.toHaveProperty('unsettled')
    })

    it('a rerun whose prover proves it hands the ticket to an agent', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [3], verdict: 'plausible' })], T1, BASE)
      fileAgreementFindings(s, s.projects[0]!, three('run-2'), [finding('f1', 'Retry loop never backs off', { reviewers: [3] })], T2, BASE)
      expect(s.tickets).toHaveLength(1)
      expect(s.tickets[0]!.labels[0]).toBe('afk')
      expect(s.tickets[0]!.labels).toContain('review:proved')
      expect(s.tickets[0]!.finding).not.toHaveProperty('unsettled')
    })

    it('a rerun in which every reviewer raises it drops review:proved from its ticket', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [3] })], T1, BASE)
      fileAgreementFindings(s, s.projects[0]!, three('run-2'), [finding('f1', 'Retry loop never backs off', { reviewers: [1, 2, 3] })], T2, BASE)
      expect(s.tickets).toHaveLength(1)
      expect(s.tickets[0]!.labels).not.toContain('review:proved')
      expect(s.tickets[0]!.description).toContain('every reviewer (1, 2, 3) raised this')
    })

    it('a finding every reviewer raised reads as before', () => {
      const s = store()
      fileAgreementFindings(s, s.projects[0]!, three('run-1'), [finding('f1', 'Retry loop never backs off', { reviewers: [1, 2, 3] })], T1, BASE)
      expect(s.tickets[0]!.description).toContain('every reviewer (1, 2, 3) raised this')
      expect(s.tickets[0]!.labels).not.toContain('review:proved')
    })
  })
})

describe('fileTriageFindings', () => {
  it('files the picked findings as AFK bug tickets on the review\'s project — work, not records', () => {
    const p = project({ mode: 'standard' })
    const s = store(p)
    const byFinding = fileTriageFindings(s, p, { ...review('branch-review', 0), agreement: undefined }, [finding('f1', 'A', { scope: undefined, verdict: undefined })], T1, BASE)
    const t = s.tickets[0]!
    expect(byFinding.get('f1')).toBe(t.key)
    expect(t.labels).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness'])
    expect(t.acceptanceCriteria).toHaveLength(1)
    expect(t.finding).toMatchObject({ review: 'branch-review', id: 'f1', file: 'src/retry.ts', line: 42 })
    expect(isRecordOnly(t, p.mode)).toBe(false)
  })

  it('credits the review by its jTicket name, never the retired jReview app', () => {
    const p = project({ mode: 'standard' })
    const s = store(p)
    fileTriageFindings(s, p, { ...review('branch-review', 0), agreement: undefined }, [finding('f1', 'A', { scope: undefined, verdict: undefined })], T1, BASE)
    const d = s.tickets[0]!.description
    expect(d).toMatch(/Raised by .* in review \[/)
    expect(d).not.toMatch(/jReview/)
  })
})

describe('stampPosted', () => {
  it('stamps posted on the ticket, and gives an older ticket its finding record', () => {
    const s = store()
    const filing = fileAgreementFindings(s, s.projects[0]!, review('run-1', 1), [finding('f1', 'A'), finding('f2', 'B', { file: 'src/b.ts' })], T1, BASE)
    // A ticket filed before tickets kept a finding record.
    const old = s.tickets[1]!
    delete old.finding

    const stamped = stampPosted(
      s,
      'run-1',
      [finding('f1', 'A', { ticketKey: filing.byFinding.get('f1') }), finding('f2', 'B', { file: 'src/b.ts', ticketKey: old.key }), finding('f3', 'No ticket')],
      T2,
      'https://github.com/o/r/pull/12#pullrequestreview-2',
    )

    expect(stamped).toEqual([s.tickets[0]!.key, old.key])
    for (const t of s.tickets) {
      expect(t.finding).toMatchObject({ postedAt: T2, postedUrl: 'https://github.com/o/r/pull/12#pullrequestreview-2' })
      expect(t.labels).toContain('pr:posted')
      expect(t.updatedAt).toBe(T2)
    }
    expect(old.finding).toMatchObject({ review: 'run-1', id: 'f2', file: 'src/b.ts' })
  })
})

// A build's consensus review — the auto loop's and a run plan's review steps —
// files its agreed findings through the server too, so a later review (the
// whole-branch review at the end of a build) that raises a finding a slice
// review left open updates that ticket instead of filing a second (TICK-1224).
describe('fileConsensusFindings', () => {
  const build = () => store(project({ title: 'Build', mode: 'standard' }))
  const consensus = (key: string, loop: number) => ({ key, title: `PROJ-7 · loop ${loop} review`, consensus: { loop } })
  const agreed = (id: string, title: string, over: Partial<ConsensusFinding> = {}): ConsensusFinding => ({
    id,
    title,
    severity: 'high',
    category: 'correctness',
    file: 'src/retry.ts',
    line: 42,
    description: `**Severity:** high · **Category:** correctness · **Where:** \`src/retry.ts:42\`\n\n${title}.`,
    ...over,
  })

  it('files each agreed finding as an AFK bug ticket on the loop\'s project, with its finding record', () => {
    const s = build()
    const filing = fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [agreed('f1', 'Retry loop never backs off')], T1, BASE)
    expect(filing.created).toHaveLength(1)
    expect(filing.matched).toEqual([])
    const t = s.tickets[0]!
    expect(filing.byFinding.get('f1')).toBe(t.key)
    expect(t).toMatchObject({ projectId: 'p1', status: 'todo', type: 'bug', title: 'Retry loop never backs off' })
    expect(t.labels).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'auto-loop:1'])
    expect(t.acceptanceCriteria).toEqual(['The failure scenario described above no longer occurs, and a test covers it'])
    expect(t.finding).toEqual({ review: 'slice-1', id: 'f1', severity: 'high', category: 'correctness', file: 'src/retry.ts', line: 42 })
    expect(t.description).toContain('Retry loop never backs off.')
  })

  it('a finding matching an open finding ticket updates it — noting the review — and files nothing new', () => {
    const s = build()
    const first = fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [agreed('f1', 'Retry loop never backs off')], T1, BASE)
    const key = first.created[0]!
    // The human made it a decision: the update keeps that.
    s.tickets[0]!.labels = ['hitl', ...s.tickets[0]!.labels.filter((l) => l !== 'afk')]

    const again = fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f2', 'The retry loop never backs off', { severity: 'critical', line: 47 })], T2, BASE)
    expect(again.created).toEqual([])
    expect(again.matched).toEqual([key])
    expect(again.byFinding.get('f2')).toBe(key)
    expect(s.tickets).toHaveLength(1)
    const t = s.tickets[0]!
    expect(t.title).toBe('Retry loop never backs off')
    expect(t.finding).toMatchObject({ review: 'whole-1', reviews: ['slice-1', 'whole-1'], severity: 'critical', line: 47 })
    expect(t.labels[0]).toBe('hitl')
    expect(t.labels).toContain('severity:critical')
    expect(t.labels).not.toContain('severity:high')
    expect(t.comments).toHaveLength(1)
    expect(t.comments[0]!.body).toContain(`${BASE}/reviews/whole-1`)
    expect(t.comments[0]!.body).toContain('(loop 3)')
    expect(t.updatedAt).toBe(T2)

    // A re-POST of the same review neither files nor comments again.
    const repost = fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f1', 'The retry loop never backs off')], T2, BASE)
    expect(repost.matched).toEqual([key])
    expect(s.tickets).toHaveLength(1)
    expect(s.tickets[0]!.comments).toHaveLength(1)
    expect(s.tickets[0]!.finding!.reviews).toEqual(['slice-1', 'whole-1'])
  })

  it('a finding whose earlier ticket is finished is filed as a new ticket', () => {
    const s = build()
    fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [agreed('f1', 'Retry loop never backs off')], T1, BASE)
    s.tickets[0]!.status = 'done'

    const again = fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f1', 'Retry loop never backs off')], T2, BASE)
    expect(again.matched).toEqual([])
    expect(again.created).toHaveLength(1)
    expect(s.tickets).toHaveLength(2)
    expect(s.tickets[0]!.status).toBe('done')
    expect(s.tickets[0]!.comments).toEqual([])
    expect(s.tickets[1]!.finding).toMatchObject({ review: 'whole-1' })
  })

  it('two different findings in one file are two tickets, each matched to its own', () => {
    const s = build()
    const first = fileConsensusFindings(
      s,
      s.projects[0]!,
      consensus('slice-1', 1),
      [agreed('f1', 'Retry loop never backs off'), agreed('f2', 'Timeout header is parsed as seconds', { line: 90, category: 'spec' })],
      T1,
      BASE,
    )
    expect(first.created).toHaveLength(2)

    // The later review raises both again, in the other order, plus a third defect in the same file.
    const again = fileConsensusFindings(
      s,
      s.projects[0]!,
      consensus('whole-1', 3),
      [
        agreed('f1', 'Timeout header is parsed as seconds', { line: 91, category: 'spec' }),
        agreed('f2', 'Retry loop never backs off'),
        agreed('f3', 'Jitter is never applied to the delay', { line: 60 }),
      ],
      T2,
      BASE,
    )
    expect(again.byFinding.get('f1')).toBe(first.byFinding.get('f2'))
    expect(again.byFinding.get('f2')).toBe(first.byFinding.get('f1'))
    expect(again.created).toHaveLength(1)
    expect(s.tickets).toHaveLength(3)
    expect(s.tickets.find((t) => t.key === again.byFinding.get('f3'))!.title).toBe('Jitter is never applied to the delay')
  })

  it('honours the ticket the session matched, and matches a ticket filed before tickets kept a finding record', () => {
    const s = build()
    fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [agreed('f1', 'Retry loop never backs off')], T1, BASE)
    const old = s.tickets[0]!
    // As the session's /api/import filed it: labels and a description, no record.
    delete old.finding
    old.description += `\n\n---\nAgreed by every reviewer in review [loop 1](${BASE}/reviews/slice-1).`
    expect(ticketFindingOf(old)).toMatchObject({ review: 'slice-1', severity: 'high', category: 'correctness', file: 'src/retry.ts', line: 42 })

    const again = fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f1', 'Backoff missing after a 429', { ticketKey: old.key })], T2, BASE)
    expect(again.matched).toEqual([old.key])
    expect(old.finding).toMatchObject({ review: 'whole-1', reviews: ['slice-1', 'whole-1'] })
  })

  it('never matches another project\'s ticket, or an advisory one', () => {
    const s = build()
    s.projects.push(project({ id: 'p2', key: 'PROJ-8', mode: 'standard' }))
    fileConsensusFindings(s, s.projects[1]!, consensus('other-1', 1), [agreed('f1', 'Retry loop never backs off')], T1, BASE)
    s.tickets.push({ ...s.tickets[0]!, key: 'TICK-99', projectId: 'p1', labels: ['hitl', 'jreview', 'review:advisory', 'category:technical'], finding: undefined })

    const filing = fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f1', 'Retry loop never backs off', { ticketKey: 'TICK-99' })], T2, BASE)
    expect(filing.matched).toEqual([])
    expect(filing.created).toHaveLength(1)
  })

  // A high or critical finding that lost the vote and that a prover proved is
  // the loop's work like an agreed one: same project, same frontier.
  it('files a proved finding as an AFK fix ticket with review:proved, and keeps the proof on its record', () => {
    const s = build()
    const proved = agreed('f1', 'Retry loop never backs off', { reviewers: [2], proof: 'Four requests in 40 ms against a stub.', verdict: 'confirmed', verification: 'Four requests in 40 ms against a stub.' })
    const filing = fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [proved], T1, BASE)
    const t = s.tickets[0]!
    expect(filing.forLoop).toEqual([t.key])
    expect(t).toMatchObject({ status: 'todo', type: 'bug' })
    expect(t.labels).toEqual(['afk', 'jreview', 'review:finding', 'severity:high', 'category:correctness', 'review:proved', 'auto-loop:1'])
    expect(t.finding).toMatchObject({ verdict: 'confirmed', verification: 'Four requests in 40 ms against a stub.' })
  })

  it('a later review in which every reviewer agrees takes review:proved off the open ticket; one that proves it again keeps it', () => {
    const s = build()
    const proof = { reviewers: [2], proof: 'Four requests in 40 ms.', verdict: 'confirmed' as const, verification: 'Four requests in 40 ms.' }
    fileConsensusFindings(s, s.projects[0]!, consensus('slice-1', 1), [agreed('f1', 'Retry loop never backs off', proof)], T1, BASE)
    fileConsensusFindings(s, s.projects[0]!, consensus('slice-2', 2), [agreed('f1', 'Retry loop never backs off', proof)], T2, BASE)
    expect(s.tickets).toHaveLength(1)
    expect(s.tickets[0]!.labels).toContain('review:proved')
    fileConsensusFindings(s, s.projects[0]!, consensus('whole-1', 3), [agreed('f1', 'Retry loop never backs off')], T2, BASE)
    expect(s.tickets[0]!.labels).not.toContain('review:proved')
  })
})

describe('fileConsensusFindings — an architecture pass', () => {
  const build = () => store(project({ title: 'Build', mode: 'standard' }))
  const arch = (key: string, loop: number) => ({ key, title: `PROJ-7 · loop ${loop} architecture review`, consensus: { loop } })
  const mandatory = (id: string, title: string, over: Partial<ConsensusFinding> = {}): ConsensusFinding => ({
    id,
    title,
    kind: 'mandatory',
    severity: 'high',
    category: 'architecture',
    file: 'server/utils/queue.ts',
    line: 12,
    description: `**Severity:** high · **Category:** architecture · **Where:** \`server/utils/queue.ts:12\`\n\n${title}.`,
    ...over,
  })
  const advisory = (id: string, title: string, over: Partial<ConsensusFinding> = {}): ConsensusFinding => ({
    ...mandatory(id, title),
    kind: 'advisory',
    severity: 'medium',
    category: 'technical',
    file: 'app/utils/runPlan.ts',
    line: 80,
    description: `**Severity:** medium · **Category:** technical · **Where:** \`app/utils/runPlan.ts:80\`\n\n${title}.`,
    ...over,
  })

  it('files a mandatory finding as an AFK review:architecture task and an advisory one as a HITL review:advisory task', () => {
    const s = build()
    const filing = fileConsensusFindings(s, s.projects[0]!, arch('arch-1', 1), [mandatory('f1', 'Queue policy is split across two modules'), advisory('f2', 'Run plan validation could be one pass')], T1, BASE)
    expect(filing.created).toHaveLength(2)
    expect(filing.advisory).toEqual([filing.byFinding.get('f2')])
    expect(filing.forLoop).toEqual([filing.byFinding.get('f1')])
    const [m, a] = s.tickets
    expect(m).toMatchObject({ type: 'task', status: 'todo', title: 'Queue policy is split across two modules' })
    expect(m!.labels).toEqual(['afk', 'jreview', 'review:architecture', 'severity:high', 'category:architecture', 'auto-loop:1'])
    expect(a).toMatchObject({ type: 'task', status: 'todo' })
    expect(a!.labels).toEqual(['hitl', 'jreview', 'review:advisory', 'severity:medium', 'category:technical', 'auto-loop:1'])
    expect(a!.finding).toMatchObject({ review: 'arch-1', file: 'app/utils/runPlan.ts', line: 80 })
  })

  it('a matched advisory and a matched mandatory finding update their open tickets and file nothing new', () => {
    const s = build()
    const slice = fileConsensusFindings(s, s.projects[0]!, arch('arch-slice', 1), [mandatory('f1', 'Queue policy is split across two modules'), advisory('f2', 'Run plan validation could be one pass')], T1, BASE)
    const [mKey, aKey] = [slice.byFinding.get('f1')!, slice.byFinding.get('f2')!]

    // The whole-build review raises both again, reworded, in the other order.
    const whole = fileConsensusFindings(
      s,
      s.projects[0]!,
      arch('arch-whole', 4),
      [advisory('f1', 'Run plan validation could be a single pass', { line: 84 }), mandatory('f2', 'The queue policy is split across two modules', { severity: 'critical' })],
      T2,
      BASE,
    )
    expect(whole.created).toEqual([])
    expect(whole.matched).toEqual([aKey, mKey])
    expect(whole.advisory).toEqual([aKey])
    expect(whole.forLoop).toEqual([mKey])
    expect(s.tickets).toHaveLength(2)

    const m = s.tickets.find((t) => t.key === mKey)!
    expect(m.finding).toMatchObject({ review: 'arch-whole', reviews: ['arch-slice', 'arch-whole'], severity: 'critical' })
    expect(m.labels).toEqual(['afk', 'jreview', 'auto-loop:1', 'review:architecture', 'severity:critical', 'category:architecture'])
    expect(m.comments).toHaveLength(1)
    expect(m.comments[0]!.body).toContain(`${BASE}/reviews/arch-whole`)

    const a = s.tickets.find((t) => t.key === aKey)!
    expect(a.finding).toMatchObject({ review: 'arch-whole', reviews: ['arch-slice', 'arch-whole'], line: 84 })
    expect(a.labels[0]).toBe('hitl')
    expect(a.labels).toContain('review:advisory')
    expect(a.comments).toHaveLength(1)
  })

  it('matches an advisory ticket the old session filed through /api/import, and never a ticket of another kind', () => {
    const s = build()
    // As the old skill's import filed them: labels and a description, no finding record.
    fileConsensusFindings(s, s.projects[0]!, arch('arch-slice', 1), [advisory('f1', 'Run plan validation could be one pass')], T1, BASE)
    const old = s.tickets[0]!
    delete old.finding
    old.description += `\n\n---\nRaised in review [loop 1](${BASE}/reviews/arch-slice).`
    // A regular finding ticket at the same place, with the same title.
    s.tickets.push({ ...old, key: 'TICK-99', labels: ['afk', 'jreview', 'review:finding', 'severity:medium', 'category:technical'], comments: [] })

    const whole = fileConsensusFindings(s, s.projects[0]!, arch('arch-whole', 4), [advisory('f1', 'Run plan validation could be one pass'), mandatory('f2', 'Run plan validation could be one pass', { ticketKey: 'TICK-99', file: 'app/utils/runPlan.ts' })], T2, BASE)
    expect(whole.byFinding.get('f1')).toBe(old.key)
    expect(old.finding).toMatchObject({ reviews: ['arch-slice', 'arch-whole'] })
    // The mandatory finding takes neither the advisory ticket nor the regular one it named.
    expect(whole.created).toHaveLength(1)
    expect(whole.byFinding.get('f2')).not.toBe('TICK-99')
    expect(s.tickets.find((t) => t.key === 'TICK-99')!.comments).toEqual([])
  })

  it('a regular pass never matches an architecture pass\'s tickets', () => {
    const s = build()
    fileConsensusFindings(s, s.projects[0]!, arch('arch-1', 1), [mandatory('f1', 'Queue policy is split across two modules')], T1, BASE)
    const { kind: _kind, ...regular } = mandatory('f1', 'Queue policy is split across two modules')
    const filing = fileConsensusFindings(s, s.projects[0]!, { key: 'whole-1', title: 'loop 3 review', consensus: { loop: 3 } }, [regular], T2, BASE)
    expect(filing.matched).toEqual([])
    expect(filing.created).toHaveLength(1)
    expect(s.tickets[1]!.labels).toContain('review:finding')
  })
})
