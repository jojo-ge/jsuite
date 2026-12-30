// A session that a run starts decides and records (TICK-2057, ADR 0007): what
// each hand-off of a run says about a choice nobody settled. The slot
// connection's two forms are in tests/slotConnect.test.ts, a HITL ticket the
// operator launches in tests/hitlHoldRun.test.ts, and the typed length in
// tests/handoff.test.ts.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DECIDED_MARK } from '../app/utils/runDecisions'
import * as store from '../server/utils/store'
import * as ownership from '../server/utils/ownership'

let loop: typeof import('../server/utils/autoLoop')
beforeAll(async () => {
  for (const [name, fn] of Object.entries({ ...store, ...ownership })) if (typeof fn === 'function') vi.stubGlobal(name, fn)
  loop = await import('../server/utils/autoLoop')
})

/** Every phrase, in this order. */
function inOrder(text: string, phrases: string[]) {
  let from = 0
  for (const phrase of phrases) {
    const at = text.indexOf(phrase, from)
    expect(at, `"${phrase}" after character ${from} of: ${text}`).toBeGreaterThanOrEqual(0)
    from = at + phrase.length
  }
}

/** The whole rule, for a session with no skill that states it. */
function statesTheRule(text: string) {
  expect(text).not.toContain('\n')
  expect(text).toContain('Decide, record, do not ask')
  expect(text).toContain(`starts "${DECIDED_MARK}"`)
  inOrder(text, ['never yours', 'hard to undo', 'money, accounts, secrets', 'facts only the operator knows', 'file a HITL ticket in PROJ-2 with the question and your recommendation', 'then do the rest of your work'])
  expect(text).toContain('when the ticket and the decision docs do not say')
}

const closeOut = ['file what is left as a new AFK ticket in PROJ-2, with the HITL ticket in its blockedBy', 'add that new ticket to the blockedBy of each open ticket that TICK-7 blocks', 'open the pull request of the work that is done']

describe('a ticket of a run', () => {
  it('is told the rule in full, with the close-out in order, when no skill of jSuite says it', () => {
    const text = loop.autoTicketInstruction('TICK-7', 'PROJ-2', 'full', 'Build TICK-7 my way.')
    statesTheRule(text)
    expect(text).toContain("the same lines in its pull request's description")
    inOrder(text, [...closeOut, 'mark TICK-7 done'])
  })

  it('under an orchestrator closes out the same way, but leaves done to its orchestrator', () => {
    const text = loop.orchestratedTicketInstruction('TICK-7', 'PROJ-2')
    statesTheRule(text)
    inOrder(text, [...closeOut, 'your orchestrator marks TICK-7 done'])
    expect(text).not.toMatch(/and mark TICK-7 done/)
  })

  it('has one sentence for it after /jimplement and /jorchestrate, whose skills state it', () => {
    expect(loop.autoTicketInstruction('TICK-7', 'PROJ-2', 'full', '/jimplement TICK-7.')).toContain('decide, record, do not ask')
    expect(loop.orchestratorPrompt('PROJ-2', 'implementing', ['TICK-7'], 2)).toContain('Decide, record, do not ask')
  })

  it('in a research run is told the same, in one sentence after /jresearch', () => {
    expect(loop.researchTicketInstruction('TICK-7', 'PROJ-2', '/jresearch TICK-7')).toContain('decide, record, do not ask')
    statesTheRule(loop.researchTicketInstruction('TICK-7', 'PROJ-2', 'Research TICK-7 my way.'))
  })

  it('that is a Figure-out still asks in its pane', () => {
    for (const handoff of ['/jplan TICK-7', 'Grill me on TICK-7.']) {
      const text = loop.figureOutTicketInstruction('TICK-7', 'PROJ-2', handoff)
      expect(text).toContain('AskUserQuestion')
      expect(text).not.toMatch(/do not ask/i)
    }
  })
})

describe('the check-in with a stopped session', () => {
  it('says how a ticket that waits for the operator is closed out', () => {
    const text = loop.autoNudgePrompt('TICK-7', 'PROJ-2')
    inOrder(text, ["the operator's answer", 'as a HITL ticket', ...closeOut, 'mark TICK-7 done'])
  })

  it('tells an orchestrator that the remainder is blocked by the HITL ticket', () => {
    expect(loop.orchestratorNudgePrompt('PROJ-2', ['TICK-7'])).toContain('the new AFK ticket for what is left of it is blocked by the HITL ticket that asks')
  })
})

describe('a merge sweep', () => {
  it('is told the rule at every level, and reports what it cannot land', () => {
    for (const check of [{}, { level: 'light' as const }, { level: 'failed' as const, failed: ['backend'] }, { level: 'full' as const, gateSweep: true }]) {
      const text = loop.mergeReportInstruction('PROJ-2', check)
      statesTheRule(text)
      expect(text).toContain('A PR that cannot land without the answer stays unmerged')
    }
  })
})
