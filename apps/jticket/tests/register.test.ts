// A codebase's decision register (app/utils/register.ts): what the operator
// decided about cuts and risk, kept once, read by the sessions that plan.
import { describe, expect, it } from 'vitest'
import {
  addRegisterEntry,
  coerceRegister,
  findRegisterEntry,
  groupRegister,
  nextRegisterKey,
  patchRegisterEntry,
  registerInputProblem,
  registerMarkdown,
  type RegisterEntry,
} from '../app/utils/register'

let n = 0
const mint = () => `id-${++n}`
const add = (entries: RegisterEntry[], input: Parameters<typeof addRegisterEntry>[1], at = 't1') => addRegisterEntry(entries, input, mint, at)

describe('writing a decision', () => {
  it('numbers entries per codebase and keeps the operator\'s words', () => {
    const entries: RegisterEntry[] = []
    const a = add(entries, { kind: 'risk', statement: '  Any architectural change to groups or seasons is high risk.  ', why: 'solo seasons touched the core', source: 'G-2' })
    const b = add(entries, { kind: 'scoping', statement: 'Feature flags never decide a cut' })
    expect(a).toMatchObject({ existing: false, entry: { key: 'REG-1', kind: 'risk', statement: 'Any architectural change to groups or seasons is high risk.', why: 'solo seasons touched the core', source: 'G-2' } })
    expect(b.entry).toMatchObject({ key: 'REG-2', kind: 'scoping', why: '', source: '' })
    expect(nextRegisterKey(entries)).toBe('REG-3')
  })
  it('answers a decision already there instead of writing it twice, filling only what it lacked', () => {
    const entries: RegisterEntry[] = []
    add(entries, { kind: 'risk', statement: 'Adding a column needs no production check' })
    const again = add(entries, { kind: 'gate', statement: 'adding a column  needs no production check.', why: 'low impact', source: 'PROJ-126' }, 't2')
    expect(again.existing).toBe(true)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ kind: 'risk', why: 'low impact', source: 'PROJ-126', updatedAt: 't1' })
  })
  it('refuses an empty statement, an unknown kind and an essay', () => {
    expect(registerInputProblem({ statement: ' ' })).toContain("can't be empty")
    expect(registerInputProblem({ statement: 'x', kind: 'size' })).toContain('kind is one of risk, scoping, gate, other')
    expect(registerInputProblem({ statement: 'x'.repeat(601) })).toContain('one decision per entry')
    expect(registerInputProblem({ statement: 'A migration of existing data waits for production', kind: 'gate' })).toBe('')
    // A PATCH may leave the statement out, but not blank it.
    expect(registerInputProblem({ why: 'because' }, true)).toBe('')
    expect(registerInputProblem({ statement: '' }, true)).toContain("can't be empty")
  })
  it('changes only the fields sent', () => {
    const entries: RegisterEntry[] = []
    const { entry } = add(entries, { kind: 'risk', statement: 'Seasons are high risk', why: 'core' })
    patchRegisterEntry(entry, { statement: 'Seasons and groups are high risk' }, 't5')
    expect(entry).toMatchObject({ statement: 'Seasons and groups are high risk', why: 'core', kind: 'risk', updatedAt: 't5', createdAt: 't1' })
  })
})

describe('reading the register', () => {
  const entries = coerceRegister([
    { id: 'a', key: 'REG-1', kind: 'scoping', statement: 'Feature flags never decide a cut', createdAt: 't' },
    { id: 'b', key: 'REG-2', kind: 'risk', statement: 'Seasons are high risk', why: 'core', source: 'G-2', createdAt: 't' },
    { id: 'c', key: 'REG-3', kind: 'nonsense', statement: 'Ship on Fridays', createdAt: 't' },
    { id: '', key: 'REG-4', statement: 'no id' },
    { id: 'e', key: 'REG-5', statement: '   ' },
    null,
  ])
  it('drops what it can\'t read and files an unknown kind under other', () => {
    expect(entries.map((e) => [e.key, e.kind])).toEqual([['REG-1', 'scoping'], ['REG-2', 'risk'], ['REG-3', 'other']])
    expect(coerceRegister(undefined)).toEqual([])
  })
  it('finds an entry by key in any case, or by id', () => {
    expect(findRegisterEntry(entries, 'reg-2')?.id).toBe('b')
    expect(findRegisterEntry(entries, 'c')?.key).toBe('REG-3')
    expect(findRegisterEntry(entries, 'REG-9')).toBeUndefined()
  })
  it('groups by kind, risk first, and reads as markdown a hand-off can carry', () => {
    expect(groupRegister(entries).map((g) => g.kind)).toEqual(['risk', 'scoping', 'other'])
    expect(registerMarkdown(entries)).toBe(
      ['**Risk**', '- REG-2 — Seasons are high risk (why: core) [G-2]', '**Scoping**', '- REG-1 — Feature flags never decide a cut', '**Other**', '- REG-3 — Ship on Fridays'].join('\n'),
    )
    expect(registerMarkdown([])).toBe('')
  })
})
