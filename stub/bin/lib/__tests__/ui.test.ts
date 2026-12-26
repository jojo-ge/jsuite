import { afterEach, describe, expect, it, vi } from 'vitest'
import { elapsed, formatElapsed, stripAnsi } from '../ui.js'

describe('formatElapsed', () => {
  it('reads milliseconds, seconds, then minutes and seconds', () => {
    expect(formatElapsed(999)).toBe('999ms')
    expect(formatElapsed(12_345)).toBe('12.3s')
    expect(formatElapsed(61_000)).toBe('1m01s')
    expect(formatElapsed(754_000)).toBe('12m34s')
  })

  it('carries a rounded-up minute over, never printing 60 seconds', () => {
    expect(formatElapsed(119_600)).toBe('2m00s')
    expect(formatElapsed(59_999)).toBe('60.0s')
  })
})

// One duration format for every runner: a step's `Done (…)` reads as a
// suite's time in the sweep does, past a minute too.
describe('elapsed', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is the time since the start, as formatElapsed prints it', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    expect(elapsed(1_000_000 - 999)).toBe('999ms')
    expect(elapsed(1_000_000 - 12_345)).toBe('12.3s')
    expect(elapsed(1_000_000 - 754_000)).toBe('12m34s')
  })
})

describe('stripAnsi', () => {
  it('drops the colour codes and keeps every other character', () => {
    expect(stripAnsi('\x1B[31m\u2716\x1B[39m \x1B[1;31mbe hung\x1B[0m\n  plain [1] line')).toBe('\u2716 be hung\n  plain [1] line')
    expect(stripAnsi('')).toBe('')
  })
})
