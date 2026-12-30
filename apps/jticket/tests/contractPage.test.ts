import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contractContent } from './contractFixture'
import {
  actOnPage, agentChoices, allSettled, answersMarkdown, answerTexts, changedSince, changeTicket, clashOn, conflictsOf, contractFacts, contractFiles, contractPhase, contractStep, contractTick,
  contractTickets, coerceContractSummary, decidingNow, decisionMark, decisionsDue, newContractPage, newSummary, nextDecision, onlyAsking, openAsks, panelFor, readAnswer, readContractContent, sessionWork,
  summaryOf, talkOn, withAnswers, YOU_STOPPED, type ContractAct, type ContractPageState, type ContractSummary,
} from '../app/utils/contractPage'

const AT = '2026-12-31T10:00:00.000Z'
const fresh = () => newContractPage(contractContent(), AT)
const act = (page: ContractPageState, id: string, ...acts: ContractAct[]): ContractPageState =>
  acts.reduce((p, a) => {
    const next = actOnPage(p, id, a, AT)
    if (typeof next === 'string') throw new Error(next)
    return next
  }, page)
const settledPage = () => act(act(fresh(), 'zone', { do: 'pick', pick: 'now' }, { do: 'settle' }), 'late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })

describe('what a session may send', () => {
  const problemsOf = (change: (c: any) => void) => {
    const c = JSON.parse(JSON.stringify(contractContent()))
    change(c)
    return readContractContent(c).problems.join('\n')
  }
  it('is taken whole when it is whole', () => {
    expect(readContractContent(contractContent())).toEqual({ content: contractContent(), problems: [] })
  })
  it('is refused with no example, no ending, one answer, or no recommendation', () => {
    expect(problemsOf((c) => { c.decisions[0].story = '' })).toContain('decisions.zone: needs an example')
    expect(problemsOf((c) => { delete c.decisions[1].picks[1].ending })).toContain('decisions.late.picks.pressed: needs an ending')
    expect(problemsOf((c) => { c.decisions[0].picks.pop() })).toContain('needs at least two answers')
    expect(problemsOf((c) => { c.decisions[0].picks[1].recommended = true })).toContain('recommends exactly one answer')
    expect(problemsOf((c) => { c.why.examples = [] })).toContain('why.examples: needs a real person')
  })
  it('names every problem at once, by its place', () => {
    const said = problemsOf((c) => {
      c.decisions[0].block.rows[0].pop()
      c.decisions[1].picks[1].gaps[0].alternatives = []
      c.clashes[0].when.late = 'nope'
    })
    expect(said).toContain('decisions.zone.block: each row is its label and one cell for each of the 2 columns')
    expect(said).toContain('decisions.late.picks.pressed.gaps.limit: a big gap needs at least one alternative')
    expect(said).toContain('clashes[0]: late: nope is no answer on this page')
  })
  it('is the shape the skill shows, whose example is a whole decision', () => {
    const md = readFileSync(join(__dirname, '../.claude/skills/jcontract/reference/page.md'), 'utf8')
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(md)![1]!)
    expect(readContractContent({ ...contractContent(), decisions: [example], clashes: [] }).problems).toEqual([])
  })
  it('may leave nothing to decide', () => {
    const { content, problems } = readContractContent({ ...contractContent(), decisions: [], clashes: [] })
    expect(problems).toEqual([])
    expect(allSettled(newContractPage(content, AT))).toBe(true)
  })
})

describe('walking through a decision', () => {
  it('goes answer, check with the catch, gaps, settle — one thing at a time, and the panel follows', () => {
    let page = act(fresh(), 'late', { do: 'pick', pick: 'arrived' })
    expect(contractStep(page, 'late')).toBe('check')
    expect(panelFor('check')).toBe('endings')
    page = act(page, 'late', { do: 'pick', pick: 'pressed' })
    // Nothing to accept: its ending was read as it was picked.
    expect(contractStep(page, 'late')).toBe('gap')
    page = act(page, 'late', { do: 'gap', gap: 'limit', value: 'Any time' })
    expect(contractStep(page, 'late')).toBe('ready')
    page = act(page, 'late', { do: 'settle' })
    expect(contractStep(page, 'late')).toBe('settled')
    expect(page.answers.late!.gaps).toEqual({ limit: { value: 'Any time', ok: true }, name: { value: 'pressedAgoMs', ok: false } })
    expect(nextDecision(page, 'late')).toBe('zone')
  })
  it('shows an answer that goes against an earlier decision before it counts, and says so before the question', () => {
    expect(conflictsOf(contractContent().decisions[0]!)).toEqual([{ text: 'The rest of the app uses the time zone the member is in.', source: 'ADR-0022' }])
    expect(contractStep(act(fresh(), 'zone', { do: 'pick', pick: 'start' }), 'zone')).toBe('check')
  })
  it('lets the agent choose, and still asks', () => {
    const page = act(fresh(), 'zone', { do: 'choose' })
    expect(page.answers.zone).toMatchObject({ pick: 'now', byAgent: true, accepted: false })
    expect(contractStep(page, 'zone')).toBe('check')
  })
  it('will not settle what is not ready', () => {
    expect(actOnPage(fresh(), 'zone', { do: 'settle' }, AT)).toBe('this decision is not ready to settle yet')
    expect(actOnPage(fresh(), 'nope', { do: 'choose' }, AT)).toContain('there is no decision nope')
    expect(actOnPage(fresh(), 'zone', { do: 'dance' } as never, AT)).toBe('unknown act: dance')
  })
  it('asks again when two answers do not fit, until one changes or both are kept', () => {
    let page = act(fresh(), 'zone', { do: 'pick', pick: 'start' }, { do: 'accept' }, { do: 'settle' })
    page = act(page, 'late', { do: 'pick', pick: 'pressed' }, { do: 'gap', gap: 'limit', value: 'Any time' })
    expect(clashOn(page, 'late')?.text).toBe('Two exceptions on one evening.')
    expect([contractStep(page, 'late'), decisionMark(page, 'late'), contractStep(page, 'zone')]).toEqual(['clash', 'clash', 'settled'])
    const kept = act(page, 'late', { do: 'keepClash', clash: page.clashes[0]!.id })
    expect(contractStep(kept, 'late')).toBe('ready')
    // Answered anew, it is a clash again.
    expect(contractStep(act(kept, 'late', { do: 'pick', pick: 'pressed' }), 'late')).toBe('clash')
    expect(contractStep(act(page, 'zone', { do: 'pick', pick: 'now' }), 'late')).toBe('ready')
  })
  it('opens one settled decision again when another answer comes to clash with it', () => {
    let page = act(fresh(), 'late', { do: 'pick', pick: 'pressed' }, { do: 'gap', gap: 'limit', value: 'Any time' }, { do: 'settle' })
    page = act(page, 'zone', { do: 'pick', pick: 'start' }, { do: 'accept' }, { do: 'settle' })
    expect(allSettled(page)).toBe(false)
    expect(nextDecision(page, 'zone')).toBe('late')
  })
})

describe('their own words', () => {
  const said = () => act(fresh(), 'zone', { do: 'say', text: 'where they started' })
  const read = (page: ContractPageState, raw: unknown) => {
    const r = readAnswer(page, raw)
    if (typeof r === 'string') throw new Error(r)
    return r
  }
  it('wait to be read, and come back as an answer, a new one, or a question', () => {
    const page = said()
    expect(contractStep(page, 'zone')).toBe('reading')
    expect(openAsks(page)).toEqual([{ decision: 'zone', ask: AT, text: 'where they started', about: 'answer', keep: false, gaps: {} }])
    expect(contractStep(read(page, { decision: 'zone', ask: AT, pick: 'start' }).page, 'zone')).toBe('check')
    const unsure = read(page, { decision: 'zone', ask: AT, unsure: 'Do you mean the draft or the season?' }).page
    expect([contractStep(unsure, 'zone'), unsure.answers.zone!.text]).toEqual(['closest', 'where they started'])
    const own = read(page, {
      decision: 'zone', ask: AT,
      own: { name: 'The later one', say: 'The later midnight counts.', ending: 'The photo joins.', catch: '', code: [{ file: 'shared/day.ts', text: 'later(a, b)' }] },
      clashes: [{ when: { zone: 'own', late: 'arrived' }, open: 'late', text: 'They pull apart.' }],
    }).page
    expect(own.answers.zone).toMatchObject({ pick: 'own', accepted: false, text: 'where they started' })
    expect(own.clashes).toHaveLength(2)
  })
  it('drops a reading of words that were changed meanwhile', () => {
    const page = act(said(), 'zone', { do: 'pick', pick: 'now' })
    expect(read(page, { decision: 'zone', ask: AT, pick: 'start' })).toEqual({ page, late: true })
  })
  it('refuses an answer of their own with no ending', () => {
    expect(readAnswer(said(), { decision: 'zone', ask: AT, own: { name: 'x', say: 'y' } })).toContain('needs an ending')
    expect(readAnswer(said(), { decision: 'zone', ask: AT })).toContain('send pick (now, start), own, unsure, or a reply')
  })
})

describe('a question, or an objection', () => {
  const read = (page: ContractPageState, raw: Record<string, unknown>, tickets?: Set<string>) => {
    const { decision, ask } = openAsks(page)[0]!
    const r = readAnswer(page, { decision, ask, ...raw }, tickets)
    if (typeof r === 'string') throw new Error(r)
    return r.page
  }
  const other = (id: string, over: Record<string, unknown> = {}) => ({ ...contractContent().decisions[1]!, id, title: `About ${id}`, question: `What about ${id}?`, ...over })

  it('in the answer box gets a reply, and the box is theirs again, empty', () => {
    const page = read(act(fresh(), 'zone', { do: 'say', text: 'what happens to photos already there?' }), { reply: 'They stay.', source: 'DOC-346' })
    expect([contractStep(page, 'zone'), page.answers.zone!.text]).toEqual(['answer', ''])
    expect(talkOn(page, 'zone')).toEqual([{ id: AT, decision: 'zone', you: 'what happens to photos already there?', reply: 'They stay.', source: 'DOC-346', changed: [] }])
  })
  it('beside an answer leaves it where it was, whatever the reply', () => {
    const page = act(act(fresh(), 'zone', { do: 'pick', pick: 'start' }), 'zone', { do: 'ask', text: 'why?' })
    expect(contractStep(page, 'zone')).toBe('reading')
    for (const next of [read(page, { reply: 'Because.' }), read(page, { unsure: 'Why what?' }), act(page, 'zone', { do: 'unsay' })]) {
      expect([contractStep(next, 'zone'), next.answers.zone!.pick]).toEqual(['check', 'start'])
    }
    // An answer after all, with a reply beside it.
    const both = read(page, { pick: 'now', reply: 'Then it is where they are.' })
    expect([both.answers.zone!.pick, both.answers.zone!.text, both.talk.length]).toEqual(['now', 'why?', 1])
  })
  it('about a settled contract keeps it settled until a reply changes it', () => {
    const settled = { ...settledPage(), settledAt: AT }
    const page = act(settled, 'zone', { do: 'ask', text: 'and in summer?' })
    expect([allSettled(page), onlyAsking(page), onlyAsking(settled)]).toEqual([false, true, false])
    expect(allSettled(read(page, { reply: 'The same.' }))).toBe(true)
    expect(allSettled(read(page, { reply: 'You are right.', change: { decisions: [other('summer')] } }))).toBe(false)
  })
  it('adds a question after this one, and rewrites one, with the answers it leaves standing kept', () => {
    const late = act(fresh(), 'late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })
    const page = act(late, 'zone', { do: 'say', text: 'you forgot summer time' })
    const next = read(page, { reply: 'True: added.', change: { decisions: [{ ...contractContent().decisions[0]!, question: 'Which midnight, then?' }, other('summer')], clashes: [{ when: { summer: 'pressed', late: 'arrived' }, open: 'summer', text: 'They pull apart.' }] } })
    expect(next.decisions.map((d) => d.id)).toEqual(['zone', 'summer', 'late'])
    expect(['zone', 'summer', 'late'].map((x) => contractStep(next, x))).toEqual(['answer', 'answer', 'settled'])
    expect(next.clashes).toHaveLength(2)
    // Said on one, shown on every one it changed.
    expect([talkOn(next, 'summer').length, talkOn(next, 'late').length]).toEqual([1, 0])
  })
  it('never touches what is settled elsewhere, and says each thing that is wrong', () => {
    const late = act(fresh(), 'late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })
    const page = act(late, 'zone', { do: 'say', text: 'both are wrong' })
    const refused = (raw: Record<string, unknown>) => String(readAnswer(page, { decision: 'zone', ask: AT, ...raw }, new Set(['TICK-2', 'TICK-3'])))
    expect(refused({ reply: 'x', change: { decisions: [other('late')] } })).toContain('change.decisions.late: is settled')
    expect(refused({ reply: 'x', change: { drop: ['late'] } })).toContain('late is settled')
    expect(refused({ reply: 'x', change: { decisions: [other('summer')], clashes: [{ when: { summer: 'pressed', late: 'arrived' }, open: 'late', text: 'x' }] } })).toContain('open one that is not')
    expect(refused({ reply: 'x', change: { decisions: [other('summer', { story: '', tickets: ['TICK-9'] })] } })).toMatch(/summer: needs an example.*TICK-9 is no ticket/)
    expect(refused({ change: { drop: ['zone'] } })).toContain('reply: says to them what you changed')
    expect(refused({ reply: 'x', change: {} })).toContain('change: needs decisions, or drop')
    const built = { ...page, handedOver: { zone: 'x' } }
    expect(readAnswer(built, { decision: 'zone', ask: AT, reply: 'x', change: { drop: ['zone'] } })).toContain('agents build from the answer to zone already')
  })
  it('leaves a question out only when they say yes, and it can come back', () => {
    const page = read(act(fresh(), 'zone', { do: 'say', text: 'we never do this' }), { reply: 'Then nothing closes a draft by the clock.', change: { drop: ['zone'] } })
    expect([contractStep(page, 'zone'), page.decisions.length]).toEqual(['leave', 2])
    expect(contractStep(act(page, 'zone', { do: 'stay' }), 'zone')).toBe('answer')
    expect(actOnPage(fresh(), 'zone', { do: 'leave' }, AT)).toContain('nobody proposed')
    // Kept once, it is proposed again only for what they say about it.
    const drop = { ask: AT, reply: 'Not this either.', change: { drop: ['zone'] } }
    const stays = act(act(page, 'zone', { do: 'stay' }), 'late', { do: 'say', text: 'we never do this either' })
    expect(readAnswer(stays, { decision: 'late', ...drop })).toContain('they want zone asked')
    expect(openAsks(act(stays, 'zone', { do: 'say', text: 'drop it after all' }))[0]).toMatchObject({ decision: 'zone', keep: true })
    expect(typeof readAnswer(act(stays, 'zone', { do: 'say', text: 'drop it after all' }), { decision: 'zone', ...drop })).toBe('object')
    const out = act(page, 'zone', { do: 'leave' })
    expect([out.decisions.map((d) => d.id), out.clashes, Object.keys(out.answers)]).toEqual([['late'], [], ['late']])
    // The agents that write the contract are told: TICK-2 waited for it, TICK-3 did not.
    const done = act(out, 'late', { do: 'pick', pick: 'arrived' }, { do: 'accept' }, { do: 'settle' })
    expect(allSettled(done)).toBe(true)
    expect(withAnswers('', done, 'TICK-2', 'TICK-1')).toContain('### Left out: Whose midnight')
    expect(withAnswers('', done, 'TICK-3', 'TICK-1')).not.toContain('Left out')
    expect(answersMarkdown(done)).toContain('Then nothing closes a draft by the clock.')
    const back = act(out, 'zone', { do: 'bringBack' })
    expect([back.decisions.map((d) => d.id), back.leftOut, contractStep(back, 'zone')]).toEqual([['zone', 'late'], [], 'answer'])
  })
  it('is read before a gap takes words of their own, and asked back when they mean something else', () => {
    const at = act(fresh(), 'late', { do: 'pick', pick: 'pressed' })
    const page = act(at, 'late', { do: 'gap', gap: 'limit', value: 'the whole night' })
    expect(openAsks(page)[0]).toMatchObject({ about: 'gap', gaps: { limit: 'the whole night' } })
    expect(contractStep(read(page, { gaps: { limit: { value: 'the whole night' } } }), 'late')).toBe('ready')
    const asked = read(page, { gaps: { limit: { value: 'Until 6:00', catch: 'A day is over at breakfast.' } } })
    expect([contractStep(asked, 'late'), asked.answers.late!.gaps.limit]).toEqual(['gap', { value: 'Until 6:00', ok: false, said: 'the whole night', catch: 'A day is over at breakfast.' }])
    const yes = act(asked, 'late', { do: 'acceptGap', gap: 'limit' }, { do: 'settle' })
    expect(answersMarkdown(yes)).toContain('**Until 6:00** They accept: A day is over at breakfast.')
    expect(act(asked, 'late', { do: 'reopenGap', gap: 'limit' }).answers.late!.gaps.limit).toEqual({ value: 'Up to 10 minutes', ok: false })
    expect(readAnswer(page, { decision: 'late', ask: AT, gaps: {} })).toContain('gaps.limit: needs a value')
  })
  it('is read for the small gaps too, and settles by itself when nothing is wrong', () => {
    const ready = act(fresh(), 'late', { do: 'pick', pick: 'pressed' }, { do: 'gap', gap: 'limit', value: 'Any time' })
    const page = act(ready, 'late', { do: 'settle', small: { name: 'sentAgo' } })
    expect(contractStep(page, 'late')).toBe('reading')
    expect(contractStep(read(page, { gaps: { name: { value: 'sentAgo' } } }), 'late')).toBe('settled')
    const asked = read(page, { gaps: { name: { value: 'sentAgoMs', catch: '' } } })
    expect(contractStep(asked, 'late')).toBe('gap')
    expect(contractStep(act(asked, 'late', { do: 'acceptGap', gap: 'name' }), 'late')).toBe('ready')
  })
  it('is changed the way the skill shows it', () => {
    const md = readFileSync(join(__dirname, '../.claude/skills/jcontract/reference/reading.md'), 'utf8')
    const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]!))
    expect(blocks.length).toBeGreaterThan(3)
    for (const b of blocks) {
      const start = b.gaps ? act(act(fresh(), 'late', { do: 'pick', pick: 'pressed' }), 'late', { do: 'gap', gap: 'limit', value: 'the whole night' }) : act(fresh(), 'zone', { do: 'say', text: 'x' })
      expect(typeof readAnswer(start, { ...b, ask: AT }), JSON.stringify(b).slice(0, 80)).toBe('object')
    }
  })
})

describe('what the answers become', () => {
  it('the code so far, with what is still open standing open', () => {
    const page = act(fresh(), 'zone', { do: 'pick', pick: 'start' })
    expect(contractFiles(page)).toEqual([
      { file: 'shared/day.ts', parts: [{ decision: '', title: '', text: '// days' }, { decision: 'zone', title: 'Whose midnight', text: 'closesAt(draft: Draft): Date' }] },
      { file: 'shared/late.ts', parts: [{ decision: 'late', title: 'A photo that arrives late', text: '' }] },
    ])
    expect(contractTickets(page)).toEqual([{ key: 'TICK-2', needs: ['zone', 'late'], waits: ['zone', 'late'] }, { key: 'TICK-3', needs: ['late'], waits: ['late'] }])
  })
  it('a section in each ticket, with the answers that name it, replaced when it is there already', () => {
    const page = settledPage()
    const once = withAnswers('Write the seams.', page, 'TICK-3', 'TICK-1')
    expect(once).toContain('Write the seams.\n\n## Settled by the operator')
    expect(once).toContain('**A photo counts when it arrives before the deadline.**')
    expect(once).not.toContain('Whose midnight')
    expect(once).toContain('the resolution of TICK-1')
    expect(withAnswers(once, page, 'TICK-3', 'TICK-1')).toBe(once)
    expect(withAnswers('', page, 'TICK-9', 'TICK-1')).toContain('Whose midnight')
    expect(withAnswers(`${once}\n\nAdded later.`, page, 'TICK-3', 'TICK-1')).toBe(`${once}\n\nAdded later.`)
  })
  it('says which earlier decision an answer replaces, so that no agent follows the old one', () => {
    const page = act(fresh(), 'zone', { do: 'pick', pick: 'start' }, { do: 'accept' })
    expect(answersMarkdown(page)).toContain('- **This replaces an earlier decision** (ADR-0022): The rest of the app uses the time zone the member is in. Follow the answer above, not that.')
    expect(answersMarkdown(act(fresh(), 'zone', { do: 'pick', pick: 'now' }))).not.toContain('replaces an earlier')
  })
  it('names what the agent chose and nobody looked at', () => {
    const page = act(fresh(), 'late', { do: 'pick', pick: 'pressed' }, { do: 'gap', gap: 'limit', value: 'Any time' }, { do: 'settle' })
    expect(agentChoices(page).map((c) => c.value)).toEqual(['pressedAgoMs'])
    expect(answersMarkdown(page)).toContain("**pressedAgoMs** (the agent's choice)")
  })
  it('a ticket for what changed after the hand-over, and for nothing else', () => {
    const page = settledPage()
    const handed = { ...page, handedOver: answerTexts(page) }
    expect(changedSince(page)).toEqual([])
    expect(changedSince(act(handed, 'zone', { do: 'edit' }, { do: 'pick', pick: 'now' }, { do: 'settle' }))).toEqual([])
    const next = act(handed, 'zone', { do: 'pick', pick: 'start' }, { do: 'accept' }, { do: 'settle' })
    const changed = changedSince(next)
    expect(changed.map((d) => d.id)).toEqual(['zone'])
    const ticket = changeTicket(next, changed)
    expect(ticket.title).toBe('Change the contract: Whose midnight')
    expect(ticket.description).toContain('> The day ends where the member is.')
    expect(ticket.description).toContain('**The day ends where the draft was started.**')
  })
  it('keeps the answers to questions that stayed when a page is prepared again', () => {
    const changed = contractContent()
    changed.decisions[1]!.question = 'Another question?'
    const again = newContractPage(changed, AT, settledPage())
    expect([contractStep(again, 'zone'), contractStep(again, 'late')]).toEqual(['settled', 'answer'])
  })
})

describe('the session on a contract', () => {
  const now = Date.parse(AT) + 10 * 60_000
  const session = { agent: 'a', paneId: 'p', sessionId: 's', startedAt: AT }
  const s = (over: Partial<ContractSummary> = {}): ContractSummary => ({ ...newSummary(), ...over })
  const tick = (x: ContractSummary, seen: 'gone' | 'stopped' | 'busy' | null = null, wanted = true) => contractTick(x, { wanted, seen, now })
  it('is sent when a run gets there, and when words wait; never without either', () => {
    expect([tick(s()), tick(s(), null, false)]).toEqual(['send', 'none'])
    expect(tick(s({ preparedAt: AT, asking: 1 }), null, false)).toBe('send')
    expect(tick(s({ preparedAt: AT }))).toBe('none')
    expect(tick(s({ problem: 'x' }))).toBe('none')
  })
  it('is left alone while it works, reminded when it stops, replaced when it is gone, given up on after two', () => {
    const out = s({ session, tries: 1, toldAt: AT })
    expect([tick(out, 'busy'), tick(out, null), tick(out, 'stopped'), tick(out, 'gone')]).toEqual(['none', 'none', 'remind', 'send'])
    expect(tick({ ...out, reminders: 3 }, 'stopped')).toBe('give-up')
    expect(tick({ ...out, tries: 2 }, 'gone')).toBe('give-up')
    expect(contractTick(out, { wanted: true, seen: 'gone', now: Date.parse(AT) + 5000 })).toBe('none')
  })
  it('is read back as it was stored, and says whose turn it is', () => {
    const sum = summaryOf(s({ session }), act(fresh(), 'zone', { do: 'pick', pick: 'now' }, { do: 'settle' }))
    expect(sum).toMatchObject({ rev: 1, settled: 1, total: 2, asking: 0 })
    expect(coerceContractSummary(JSON.parse(JSON.stringify(sum)))).toEqual(sum)
    expect(coerceContractSummary(null)).toBeNull()
    expect(sessionWork(sum)).toBe('')
    expect(decidingNow(sum)).toEqual({ text: 'its contract waits for you: 1 of 2 decisions left', needsYou: true })
    expect(decidingNow(null).needsYou).toBe(false)
    expect(decidingNow(s({ problem: YOU_STOPPED })).needsYou).toBe(true)
  })
})

describe("a contract build's tickets", () => {
  const t = (key: string, labels: string[], over: Record<string, unknown> = {}) => ({ id: `id-${key}`, key, status: 'todo', labels, blockedBy: [] as string[], ...over })
  const build = (over: Record<string, Record<string, unknown>> = {}) => [
    t('TICK-1', ['hitl', 'contract:decisions'], over['1']), t('TICK-2', ['afk'], { blockedBy: ['id-TICK-1'], ...over['2'] }), t('TICK-4', ['hitl', 'contract:approval'], over['4']),
  ]
  it('hold a run while the decisions are open and nothing of the build blocks them', () => {
    expect(decisionsDue(build())?.key).toBe('TICK-1')
    expect(decisionsDue(build({ 1: { status: 'done' } }))).toBeNull()
    expect(decisionsDue([...build({ 1: { blockedBy: ['id-TICK-0'] } }), t('TICK-0', ['afk'])])).toBeNull()
    expect(decisionsDue([t('TICK-2', ['afk'])])).toBeNull()
  })
  it('say how far the contract is', () => {
    const phase = (over: Parameters<typeof build>[0], s: Partial<ContractSummary> | null) => contractPhase(s && { ...newSummary(), ...s }, contractFacts(build(over)))
    const session = { agent: 'a', paneId: '', sessionId: '', startedAt: '' }
    const done = { status: 'done' }
    expect(phase({}, null)).toBe('none')
    expect(phase({}, { session })).toBe('preparing')
    expect(phase({}, { preparedAt: AT, total: 2 })).toBe('deciding')
    expect(phase({ 1: done }, { preparedAt: AT, settledAt: AT })).toBe('writing')
    expect(phase({ 1: done, 2: done }, { preparedAt: AT, settledAt: AT })).toBe('approve')
    expect(phase({ 1: done, 2: done, 4: done }, { preparedAt: AT, settledAt: AT })).toBe('approved')
    // One from before this page: written and waiting, and nothing to decide.
    expect(phase({ 1: done, 2: done }, null)).toBe('approve')
  })
})
