import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * `bin/check` runs its plain-node guards before any container step, as the
 * guards block's own comment says. With the install probe, which execs into
 * the `app` container, at the top of the file, a run with the stack down or
 * its install stale stops with no guard verdict. This spec holds the order:
 * guards, then the install probe, then the lock, then the first container step.
 *
 * `bin/check.ts` is a top-level script, so the spec reads its statements in
 * the order they stand. A statement is a line that starts at column 0 and is
 * not a comment or an import; the guards run inside a `try` block, so their
 * call is matched at any indent.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const checkSource = fs.readFileSync(path.join(repoRoot, 'bin/check.ts'), 'utf8')

/** Pure. The index of the first code line that matches, or -1. Comments and imports are skipped. */
function firstCodeLine(source: string, pattern: RegExp): number {
  return source.split('\n').findIndex((line) => {
    const code = line.trim()
    return !code.startsWith('//') && !code.startsWith('*') && !code.startsWith('import ') && pattern.test(line)
  })
}

const STEPS = [
  { name: 'the plain-node guards', pattern: /\brunCheckGuards\(/ },
  { name: 'the install probe', pattern: /^assertInstallMatchesLockfile\(\)/ },
  { name: 'the host lock', pattern: /^await acquireHostLock\(/ },
  { name: 'the first container step', pattern: /\brunInApp\(/ },
] as const

describe('firstCodeLine', () => {
  it('skips comments and imports, and finds the first call', () => {
    const source = [
      'import { a } from \'./a.js\'',
      '// a() runs later',
      ' * a() in a block comment',
      'b()',
      'a()',
      'a()',
    ].join('\n')
    expect(firstCodeLine(source, /^a\(\)/)).toBe(4)
  })

  it('answers -1 for a call that is not there', () => {
    expect(firstCodeLine('b()', /^a\(\)/)).toBe(-1)
  })
})

describe('bin/check runs its guards before any container step', () => {
  it.each(STEPS)('calls $name', ({ pattern }) => {
    expect(firstCodeLine(checkSource, pattern)).toBeGreaterThanOrEqual(0)
  })

  it('runs the guards, then the install probe, then the lock, then the container', () => {
    const order = STEPS.map(({ name, pattern }) => ({ name, line: firstCodeLine(checkSource, pattern) }))
    const sorted = [...order].sort((a, b) => a.line - b.line)
    expect(sorted.map(s => s.name)).toEqual(STEPS.map(s => s.name))
  })
})

describe('bin/check takes the slot\'s lock, never the machine\'s', () => {
  it('takes the slot\'s lock with acquireHostLock and names no other lock', () => {
    expect(firstCodeLine(checkSource, /^await acquireHostLock\('bin\/check'\)$/)).toBeGreaterThanOrEqual(0)
    expect(firstCodeLine(checkSource, /\bacquireSuiteLock\b|\bMACHINE_LOCK_FILE\b|\bmachineLockFor\b|\bfile:/)).toBe(-1)
  })
})
