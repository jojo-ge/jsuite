// The four rules of TICK-1860, from the consensus session's hand-back (POST
// /api/reviews/:key/consensus, the real route) to what the loop does with the
// tickets: fixes that share a file run in separate rounds, a docs finding asks
// for no test, a question only the operator can answer is never dispatched,
// and a proven bug of an architecture pass is the loop's to fix.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fileHolds, newAutoLoop, planStep, type AutoLoop, type AutoWorld } from '../app/utils/autoLoop'
import { isPlanningTicket } from '../app/utils/planningWork'
import { promptKindFor } from '../app/utils/prompts'
import { cleanOtherFiles, parseOperatorQuestion, releasedFindingLabels } from '../app/utils/reviewFindings'
import type { Review } from '../app/utils/reviewTypes'
import { reviewerPrompt } from '../server/utils/reviewHerdr'
import { fileConsensusFindings, fileTriageFindings, type ConsensusFinding } from '../server/utils/reviewTickets'
import type { Project, Store, Ticket } from '../server/utils/store'

const AT = '2026-12-30T10:00:00.000Z'
const BASE = 'https://jticket.local'
const TEST_CRITERION = 'The failure scenario described above no longer occurs, and a test covers it'
const DOCS_CRITERION =
  "The document no longer says what the failure scenario describes, and the codebase's doc checks pass; add no test that pins its wording"

const newStore = (mode: Project['mode'] = 'standard') =>
  ({ projects: [{ id: 'p1', key: 'PROJ-7', title: 'Retry client', mode, share: null } as Project], tickets: [], docs: [], prs: [], counters: { project: 7, ticket: 40, doc: 0, pr: 0 } }) as unknown as Store

let handler: (event: unknown) => Promise<{ ticketKeys: string[]; tickets: { created: string[]; matched: string[]; advisory: string[] } }>
let storeWorld: typeof import('../server/utils/autoLoop').storeWorld
/** The review and store the route is working on. */
let live: { store: Store; review: Review }

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', (h: unknown) => h)
  vi.stubGlobal('getRouterParam', () => 'r-1')
  vi.stubGlobal('sanitizeReviewKey', (k: string) => k)
  vi.stubGlobal('readBody', async (e: { body: unknown }) => e.body)
  vi.stubGlobal('createError', (e: { statusCode: number; message: string }) => Object.assign(new Error(e.message), e))
  vi.stubGlobal('updateReview', async (_key: string, fn: (r: Review) => void) => {
    fn(live.review)
    return live.review
  })
  vi.stubGlobal('fileConsensusTickets', (r: Review, findings: ConsensusFinding[]) => fileConsensusFindings(live.store, live.store.projects[0]!, r, findings, AT, BASE))
  handler = (await import('../server/api/reviews/[key]/consensus.post')).default as unknown as typeof handler
  storeWorld = (await import('../server/utils/autoLoop')).storeWorld
})

/** Hand findings back as a consensus session does. */
async function handBack(store: Store, findings: object[], pass: Review['pass'] = 'consensus') {
  live = {
    store,
    review: { key: 'r-1', title: 'loop 1', status: 'triaging', pass, reviewers: [{ n: 1 }, { n: 2 }], triage: {}, consensus: { projectKey: 'PROJ-7', loop: 1 } } as unknown as Review,
  }
  const answer = await handler({ body: { findings } })
  return { ...answer, ticket: (title: string) => store.tickets.find((t) => t.title === title)! }
}
const finding = (title: string, over: object = {}) => ({ title, severity: 'medium', category: 'correctness', description: `${title}.`, ...over })

const fixing = (fixTickets: string[], patch: Partial<AutoLoop> = {}): AutoLoop => ({ ...newAutoLoop(AT), phase: 'fixing', loop: 1, fixTickets, ...patch })
const worldOf = (store: Store): AutoWorld => ({ ...storeWorld(store, store.projects[0]!), review: null, tip: 'sha-1', now: Date.parse(AT), agents: {} }) as unknown as AutoWorld

describe('fixes that share a file run in separate rounds (RF-7)', () => {
  it('holds the second of two findings whose files differ and whose otherFiles share a path, and sends it out once the first has merged', async () => {
    const store = newStore()
    const { ticketKeys } = await handBack(store, [
      finding('The writer drops the unit', { file: 'server/price.ts', otherFiles: ['shared/price-contract.ts'] }),
      finding('The cart reads no unit', { file: 'app/cart.ts', otherFiles: ['./shared/price-contract.ts', 'app/cart.ts'] }),
      finding('The footer year is fixed', { file: 'app/footer.ts' }),
    ])
    const [writer, reader, footer] = ticketKeys as [string, string, string]
    // The finding's own file and a repeated path are left out of the record.
    expect(store.tickets[1]!.finding!.otherFiles).toEqual(['shared/price-contract.ts'])

    const round1 = fixing(ticketKeys)
    expect(fileHolds(round1, worldOf(store))).toEqual(new Map([[reader, { holder: writer, file: 'shared/price-contract.ts' }]]))
    expect(planStep(round1, worldOf(store))).toEqual({ kind: 'dispatchTickets', keys: [writer, footer] })

    // The round's sweep lands the first two: the held one gets a round of its own.
    for (const t of store.tickets) if (t.key !== reader) t.status = 'merged'
    const swept = fixing(ticketKeys, { phase: 'merging-fixes', dispatched: { [writer]: AT, [footer]: AT }, mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } })
    expect(planStep(swept, worldOf(store))).toEqual({ kind: 'enterFix', tickets: [reader] })
    expect(planStep(fixing([reader]), worldOf(store))).toEqual({ kind: 'dispatchTickets', keys: [reader] })
  })

  it("one finding's own file can be another's other file, and a held fix keeps nobody else waiting", async () => {
    const store = newStore()
    const { ticketKeys } = await handBack(store, [
      finding('First', { file: 'a.ts' }),
      finding('Second', { file: 'b.ts', otherFiles: ['a.ts', 'c.ts'] }),
      finding('Third', { file: 'c.ts' }),
    ])
    // The second waits for the first, so c.ts is free for the third this round.
    expect([...fileHolds(fixing(ticketKeys), worldOf(store))]).toEqual([[ticketKeys[1], { holder: ticketKeys[0], file: 'a.ts' }]])
  })

  it('keeps the other files when a later review raises the finding again without them', async () => {
    const store = newStore()
    await handBack(store, [finding('The cart reads no unit', { file: 'app/cart.ts', otherFiles: ['shared/price.ts'] })])
    await handBack(store, [finding('The cart reads no unit', { file: 'app/cart.ts' })])
    expect(store.tickets.map((t) => t.finding!.otherFiles)).toEqual([['shared/price.ts']])
    await handBack(store, [finding('The cart reads no unit', { file: 'app/cart.ts', otherFiles: ['shared/unit.ts'] })])
    expect(store.tickets[0]!.finding!.otherFiles).toEqual(['shared/unit.ts'])
  })

  it('cleans the list a session sends', () => {
    expect(cleanOtherFiles([' ./a.ts ', 'a.ts', 'b.ts', '', 7, null, './own.ts'], 'own.ts')).toEqual(['a.ts', 'b.ts'])
    expect(cleanOtherFiles('a.ts')).toEqual([])
  })
})

describe("a finding ticket's default criterion (RF-12)", () => {
  it('asks a docs finding for no test, and any other category for one', async () => {
    const store = newStore()
    const categories = ['docs', 'correctness', 'spec', 'test-coverage', 'general']
    const { ticket } = await handBack(store, categories.map((category) => finding(`About ${category}`, { category })))
    expect(categories.map((c) => ticket(`About ${c}`).acceptanceCriteria)).toEqual([[DOCS_CRITERION], ...categories.slice(1).map(() => [TEST_CRITERION])])
  })

  it('keeps the criteria the session sent', async () => {
    const { ticket } = await handBack(newStore(), [finding('Stale page', { category: 'docs', acceptanceCriteria: ['The page names the new flag'] })])
    expect(ticket('Stale page').acceptanceCriteria).toEqual(['The page names the new flag'])
  })

  it('holds for a finding the human files from a triage review too', () => {
    const store = newStore()
    const review = { key: 't-1', title: 'triage', pr: null, triage: { docKey: 'd', status: 'done' as const } }
    const base = { severity: 'low' as const, summary: 'S.', detail: 'D.', reviewers: [1] }
    fileTriageFindings(store, store.projects[0]!, review, [{ ...base, id: 'f1', title: 'Doc', category: 'docs' }, { ...base, id: 'f2', title: 'Bug', category: 'correctness' }], AT, BASE)
    expect(store.tickets.map((t) => t.acceptanceCriteria)).toEqual([[DOCS_CRITERION], [TEST_CRITERION]])
  })
})

describe('a question only the operator can answer (RF-23)', () => {
  const question = {
    ask: 'With the settings off, should the task still check in?',
    answers: [
      { answer: 'Yes, keep it', changes: 'The ADR records it as your decision.' },
      { answer: 'No, stay silent', changes: 'The sweep adapter gets a disabled reason.' },
    ],
  }
  const asked = (over: object = {}) => finding('Does the off task check in?', { kind: 'question', category: 'spec', file: 'server/tasks/reset.ts', question, ...over })

  it('becomes a HITL decision with the question, both answers and what each changes', async () => {
    const { ticket, ticketKeys } = await handBack(newStore(), [asked()])
    const t = ticket('Does the off task check in?')
    expect(t).toMatchObject({ type: 'decision', status: 'todo' })
    expect(t.labels).toEqual(['hitl', 'jreview', 'review:question', 'severity:medium', 'category:spec', 'auto-loop:1'])
    expect(t.description).toMatch(/^\*\*Question for the operator:\*\* With the settings off, should the task still check in\?/)
    expect(t.description).toContain('- **Yes, keep it** — The ADR records it as your decision.')
    expect(t.description).toContain('- **No, stay silent** — The sweep adapter gets a disabled reason.')
    expect(t.description).toContain('Does the off task check in?.')
    expect(t.acceptanceCriteria[0]).toMatch(/^The operator has answered the question/)
    // Its hand-off is a grilling, not /jimplement — and the review reads as having it open.
    expect(promptKindFor('standard', t as Ticket, 'local')).toBe('standard:decision')
    expect(ticketKeys).toEqual([t.key])
  })

  it('is never dispatched by the loop: the fix beside it goes out, merges, and the run moves on', async () => {
    const store = newStore()
    const { ticketKeys, ticket } = await handBack(store, [asked(), finding('Retry never backs off', { file: 'server/tasks/reset.ts' })])
    const fix = ticket('Retry never backs off')
    // On the question's own file, and not held by it.
    expect(planStep(fixing(ticketKeys), worldOf(store))).toEqual({ kind: 'dispatchTickets', keys: [fix.key] })

    fix.status = 'done'
    store.prs.push({ key: 'PR-1', ticketId: fix.id, projectId: 'p1', status: 'open' } as Store['prs'][number])
    const out = fixing(ticketKeys, { dispatched: { [fix.key]: AT } })
    expect(planStep(out, worldOf(store))).toEqual({ kind: 'enterMerge', prs: ['PR-1'] })
    fix.status = 'merged'
    store.prs[0]!.status = 'merged'
    const swept = { ...out, phase: 'merging-fixes' as const, mergeDispatchedAt: AT, mergeReportedAt: AT, mergeReport: { unmerged: [] } }
    expect(planStep(swept, worldOf(store))).toEqual({ kind: 'finishLoop' })
    // Nor does a new loop start on it.
    expect(planStep({ ...newAutoLoop(AT), phase: 'idle' }, worldOf(store))).toMatchObject({ kind: 'pause', reason: 'waiting-human' })
  })

  it("stays the operator's when a PR review project's jButton makes its other findings AFK", async () => {
    const { ticket } = await handBack(newStore('prreview'), [asked()])
    const t = ticket('Does the off task check in?')
    expect(releasedFindingLabels(t)).toBe(t.labels)
  })

  it("matches the question an implementer filed by hand, and is no planning work of the build's", async () => {
    const store = newStore()
    await handBack(store, [asked()])
    // As jimplement files one: the labels and the text, no finding record.
    const t = Object.assign(store.tickets[0]!, { labels: ['hitl', 'review:question'], finding: undefined })
    expect((await handBack(store, [asked({ title: 'Should it check in when off?', ticketKey: t.key })])).tickets).toMatchObject({ created: [], matched: [t.key] })
    expect(isPlanningTicket(t)).toBe(false)
    expect(isPlanningTicket({ ...t, labels: ['hitl'] })).toBe(true)
  })

  it('raised again while open, updates its ticket — and never takes a fix ticket', async () => {
    const store = newStore()
    await handBack(store, [asked()])
    store.tickets.push({ ...store.tickets[0]!, id: 'x', key: 'TICK-99', labels: ['afk', 'jreview', 'review:finding'], comments: [] })
    live.review.key = 'r-0'
    store.tickets[0]!.finding!.review = 'r-0'
    const again = await handBack(store, [asked({ ticketKey: 'TICK-99' })])
    expect(again.tickets).toMatchObject({ created: [], matched: [store.tickets[0]!.key] })
    expect(store.tickets[0]!.comments[0]!.body).toContain('**Question for the operator:**')
  })

  it('is refused without two answers that each say what they change, and on an architecture pass', async () => {
    const one = { ask: question.ask, answers: question.answers.slice(0, 1) }
    const silent = { ask: question.ask, answers: [question.answers[0], { answer: 'No' }] }
    for (const bad of [undefined, one, silent, { answers: question.answers }]) {
      expect(parseOperatorQuestion(bad)).toBeNull()
      const store = newStore()
      await expect(handBack(store, [asked({ question: bad })])).rejects.toMatchObject({ statusCode: 400 })
      expect(store.tickets).toEqual([])
    }
    await expect(handBack(newStore(), [asked()], 'architecture')).rejects.toMatchObject({ statusCode: 400 })
    await expect(handBack(newStore(), [finding('X', { kind: 'mandatory' })])).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('a proven bug of an architecture pass (RF-34)', () => {
  it('sent as mandatory is an AFK ticket the loop fixes, whatever its category; an advisory one is not', async () => {
    const store = newStore()
    const { ticketKeys, tickets, ticket } = await handBack(
      store,
      [finding('A retry writes the row twice', { kind: 'mandatory', category: 'technical', file: 'a.ts' }), finding('A helper is named oddly', { category: 'technical', file: 'b.ts' })],
      'architecture',
    )
    const bug = ticket('A retry writes the row twice')
    expect(bug.labels.slice(0, 3)).toEqual(['afk', 'jreview', 'review:architecture'])
    expect(ticketKeys).toEqual([bug.key])
    expect(tickets.advisory).toEqual([ticket('A helper is named oddly').key])
    expect(planStep(fixing(ticketKeys, { phase: 'arch-fixing' }), worldOf(store))).toEqual({ kind: 'dispatchTickets', keys: [bug.key] })
  })

  it('left advisory, the regular reviewers are told it is open and to raise it again', () => {
    const review = { key: 'r-2', title: 't', branch: 'b', base: 'main', pr: null, reviewers: [{ n: 1, docKey: 'd1' }], consensus: { projectKey: 'PROJ-7', loop: 1 } } as unknown as Review
    const prompt = reviewerPrompt(review, 1, ['arch-doc'])
    expect(prompt).toMatch(/architectural findings have already been fixed .* do not raise them again/)
    expect(prompt).toMatch(/technical findings are advisory: most are still open.*a bug this code still has and you can prove it, raise it again/)
    expect(reviewerPrompt(review, 1)).not.toContain('advisory')
  })
})

describe('jreview-consensus tells the session what jTicket takes', () => {
  const skill = (...path: string[]) => readFileSync(join(__dirname, '..', '.claude', 'skills', ...path), 'utf8').replace(/\s+/g, ' ')

  it('names the field of each rule, quotes the default criteria, and gives a question the server accepts', () => {
    const top = skill('jreview-consensus', 'SKILL.md')
    for (const rule of ['`otherFiles`', 'category `docs`', '`"kind": "question"`', '`"kind": "mandatory"`']) expect(top).toContain(rule)
    const full = skill('jreview-consensus', 'reference', 'consensus.md')
    expect(full).toContain(DOCS_CRITERION)
    expect(full).toContain(TEST_CRITERION)
    // The example it gives is one the server takes.
    const example = readFileSync(join(__dirname, '..', '.claude', 'skills', 'jreview-consensus', 'reference', 'consensus.md'), 'utf8').match(/```json\n(\{\n {2}"kind": "question"[\s\S]*?)```/)![1]!
    expect(parseOperatorQuestion(JSON.parse(example).question)).not.toBeNull()
  })
})
