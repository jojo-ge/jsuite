import { describe, expect, it } from 'vitest'
import { envLineKey, setEnvValues, withEnvValue } from '../env-text.js'

describe('envLineKey', () => {
  it('is the trimmed text before the first =', () => {
    expect(envLineKey('A=1')).toBe('A')
    expect(envLineKey('  B = x=y ')).toBe('B')
    expect(envLineKey('C=')).toBe('C')
  })
  it('is null for a blank line, a comment, or a line with no =', () => {
    expect(envLineKey('')).toBeNull()
    expect(envLineKey('   ')).toBeNull()
    expect(envLineKey('# A=1')).toBeNull()
    expect(envLineKey('  # A=1')).toBeNull()
    expect(envLineKey('not a pair')).toBeNull()
  })
})

describe('setEnvValues', () => {
  it('rewrites the lines that set a named key, in place, and keeps every other line', () => {
    const { text, unset } = setEnvValues('# A=old\nA=1\n\nB=2\nnot a pair\n', { A: 'new' })
    expect(text).toBe('# A=old\nA=new\n\nB=2\nnot a pair\n')
    expect(unset).toEqual([])
  })
  it('lists the keys no line sets, in the order given', () => {
    expect(setEnvValues('B=2\n', { Z: '1', B: '3', A: '4' })).toEqual({ text: 'B=3\n', unset: ['Z', 'A'] })
  })
  it('rewrites every line that sets a key named twice', () => {
    expect(setEnvValues('K=1\nA=x\n K = 2\n', { K: 'v' }).text).toBe('K=v\nA=x\nK=v\n')
  })
  it('never matches a key inherited from Object.prototype', () => {
    expect(setEnvValues('constructor=1\n', {})).toEqual({ text: 'constructor=1\n', unset: [] })
  })
})

describe('withEnvValue', () => {
  it('replaces the line that sets the key, in place', () => {
    expect(withEnvValue('A=1\nK=\nB=2\n', 'K', 'abc')).toBe('A=1\nK=abc\nB=2\n')
  })
  it('appends the key when no line sets it', () => {
    expect(withEnvValue('A=1\n', 'K', 'v')).toBe('A=1\nK=v\n')
    expect(withEnvValue('A=1', 'K', 'v')).toBe('A=1\nK=v\n')
  })
  it('leaves comments and look-alike keys alone', () => {
    const out = withEnvValue('# K=old\nKEY=x\nK=old\n', 'K', 'new')
    expect(out).toBe('# K=old\nKEY=x\nK=new\n')
  })
  it('replaces every line that sets the key, so no stale duplicate survives', () => {
    expect(withEnvValue('K=1\nK=2\n', 'K', 'v')).toBe('K=v\nK=v\n')
  })
})
