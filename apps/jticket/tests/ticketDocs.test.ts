// A tagged doc recorded on a ticket: the findings document and the decision
// doc are two kinds of one record, checked by one rule.
import { describe, expect, it } from 'vitest'
import { coerceTicketDoc, docReaderUrl, ticketDocOf, ticketDocProblem, type TicketDocKind } from '../app/utils/ticketDocs'
import { coerceFindingsDoc, FINDINGS_DOC, findingsDocOf, findingsDocProblem, findingsUrl } from '../app/utils/researchTickets'
import { coerceDecisionDoc, DECISION_DOC, decisionDocOf, decisionDocProblem } from '../app/utils/decisionDocs'

const kind: TicketDocKind = {
  field: 'noteDoc',
  mode: 'notes',
  tag: 'note',
  projectNoun: 'a notes project',
  recorder: 'a notes ticket',
  docNoun: 'a note',
  makeIt: 'write the note',
  wrongProjectHint: (k) => `write it on ${k}`,
}
const project = { id: 'p1', key: 'PROJ-1', mode: 'notes' }
const doc = { id: 'd1', key: 'DOC-1', documentKey: 'k1', projectId: 'p1' }

describe('ticketDocProblem', () => {
  it('reads the kind for every refusal', () => {
    expect(ticketDocProblem(kind, { key: 'TICK-1' }, project, doc, ['note'])).toBeNull()
    expect(ticketDocProblem(kind, { key: 'TICK-1' }, { ...project, mode: 'plan' }, doc, ['note'])).toBe(
      'TICK-1 is not in a notes project — only a notes ticket records a note',
    )
    expect(ticketDocProblem(kind, { key: 'TICK-1' }, project, { ...doc, projectId: 'p2' }, ['note'])).toBe('DOC-1 is not a doc on PROJ-1 — write it on PROJ-1')
    expect(ticketDocProblem(kind, { key: 'TICK-1' }, project, doc, null)).toBe("DOC-1's document k1 is missing from the pool")
    expect(ticketDocProblem(kind, { key: 'TICK-1' }, project, doc, ['spec'])).toMatch(/not tagged "note" — a note carries that tag/)
  })
})

describe('the record', () => {
  it('is built and coerced the same for every kind', () => {
    expect(ticketDocOf(doc, 't', 'http://localhost:43100/')).toEqual({ docId: 'd1', docKey: 'DOC-1', documentKey: 'k1', url: 'http://localhost:43100/e/k1', at: 't' })
    expect(coerceTicketDoc({ docId: 'd1', documentKey: 'k1' })).toEqual({ docId: 'd1', docKey: '', documentKey: 'k1', url: docReaderUrl('k1'), at: '' })
    expect(coerceTicketDoc({ docKey: 'DOC-1' })).toBeNull()
  })

  it('is one implementation behind both gates', () => {
    expect(findingsDocOf).toBe(ticketDocOf)
    expect(decisionDocOf).toBe(ticketDocOf)
    expect(coerceFindingsDoc).toBe(coerceTicketDoc)
    expect(coerceDecisionDoc).toBe(coerceTicketDoc)
    expect(findingsUrl).toBe(docReaderUrl)
    const research = { ...project, mode: 'research' }
    const plan = { ...project, mode: 'plan' }
    const t = { id: 't1', key: 'TICK-1', projectId: 'p1' }
    expect(findingsDocProblem(t, research, doc, ['x'])).toBe(ticketDocProblem(FINDINGS_DOC, t, research, doc, ['x']))
    expect(decisionDocProblem(t, plan, doc, ['x'])).toBe(ticketDocProblem(DECISION_DOC, t, plan, doc, ['x']))
  })
})
