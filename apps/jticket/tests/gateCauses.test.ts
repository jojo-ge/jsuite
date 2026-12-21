import { describe, expect, it } from 'vitest'
import { CAUSES_PER_RUN, gateCausesOf } from '../app/utils/gateCauses'

// What made a gate run fail, read off its output (TICK-1700): lint rules,
// type error codes with their files, failing test files — and nothing from a
// shape the reader doesn't know.

const ids = (out: string) => gateCausesOf(out).map((c) => [c.kind, c.id, c.file])

describe('lint rules', () => {
  it('reads ESLint stylish output, each problem under its file', () => {
    const out = [
      '',
      '/repo/apps/web/src/cart.ts',
      '  12:5   error  \'x\' is assigned a value but never used  @typescript-eslint/no-unused-vars',
      '  30:1   warning  Unexpected console statement            no-console',
      '',
      'apps/web/src/a.vue',
      '  4:10  error  Missing return type on function  vue/require-explicit-emits',
      '',
      '✖ 3 problems (2 errors, 1 warning)',
    ].join('\n')
    expect(ids(out)).toEqual([
      ['lint-rule', '@typescript-eslint/no-unused-vars', '/repo/apps/web/src/cart.ts'],
      ['lint-rule', 'vue/require-explicit-emits', 'apps/web/src/a.vue'],
    ])
  })

  it('reads ESLint compact, Biome and Ruff', () => {
    expect(ids('src/a.ts:12:5: Unexpected any [Error/@typescript-eslint/no-explicit-any]')).toEqual([['lint-rule', '@typescript-eslint/no-explicit-any', 'src/a.ts']])
    expect(ids('src/b.ts:3:7 lint/suspicious/noExplicitAny ━━━━━━━━━━')).toEqual([['lint-rule', 'lint/suspicious/noExplicitAny', 'src/b.ts']])
    expect(ids('pkg/mod.py:1:8: F401 [*] `os` imported but unused')).toEqual([['lint-rule', 'F401', 'pkg/mod.py']])
  })
})

describe('type errors', () => {
  it('reads tsc and vue-tsc in both of their forms, and mypy', () => {
    expect(ids('app/utils/a.ts(12,5): error TS2322: Type \'string\' is not assignable to type \'number\'.')).toEqual([['type-error', 'TS2322', 'app/utils/a.ts']])
    expect(ids('src/b.ts:3:7 - error TS2345: Argument of type…')).toEqual([['type-error', 'TS2345', 'src/b.ts']])
    expect(ids('pkg/a.py:12: error: Argument 1 has incompatible type  [arg-type]')).toEqual([['type-error', 'mypy:arg-type', 'pkg/a.py']])
  })

  it('keeps one code once per file, and the same code in two files twice', () => {
    const out = ['a.ts(1,1): error TS2322: x', 'a.ts(9,1): error TS2322: y', 'b.ts(2,2): error TS2322: z'].join('\n')
    expect(ids(out)).toEqual([
      ['type-error', 'TS2322', 'a.ts'],
      ['type-error', 'TS2322', 'b.ts'],
    ])
  })
})

describe('failing test files', () => {
  it('reads vitest, jest, pytest and playwright, ANSI colours and all', () => {
    const vitest = '\u001b[31m FAIL \u001b[39m tests/cart.test.ts > cart > adds an item\n ❯ tests/other.test.ts (4 tests | 1 failed) 20ms'
    expect(ids(vitest)).toEqual([
      ['test-file', 'tests/cart.test.ts', 'tests/cart.test.ts'],
      ['test-file', 'tests/other.test.ts', 'tests/other.test.ts'],
    ])
    expect(ids('FAIL src/a.spec.js\n  ● a › b')).toEqual([['test-file', 'src/a.spec.js', 'src/a.spec.js']])
    expect(ids('FAILED tests/test_cart.py::test_add - AssertionError: 2 != 1')).toEqual([['test-file', 'tests/test_cart.py', 'tests/test_cart.py']])
    expect(ids('  1) [chromium] › tests/e2e/login.spec.ts:12:5 › logs in ─────')).toEqual([['test-file', 'tests/e2e/login.spec.ts', 'tests/e2e/login.spec.ts']])
  })
})

describe('what it does not know', () => {
  it('yields nothing for an unknown shape or no output', () => {
    expect(gateCausesOf('')).toEqual([])
    expect(gateCausesOf('Something went wrong.\nExit code 1')).toEqual([])
    expect(gateCausesOf('error: could not connect to database at 127.0.0.1:5433')).toEqual([])
    // A passing vitest summary names no file.
    expect(gateCausesOf(' ✓ tests/cart.test.ts (4 tests) 20ms\n Test Files  1 passed (1)')).toEqual([])
  })

  it('keeps at most CAUSES_PER_RUN from one run, with a short excerpt', () => {
    const out = Array.from({ length: 50 }, (_, i) => `f${i}.ts(1,1): error TS2322: ${'x'.repeat(400)}`).join('\n')
    const causes = gateCausesOf(out)
    expect(causes).toHaveLength(CAUSES_PER_RUN)
    expect(causes[0]!.excerpt.length).toBeLessThanOrEqual(240)
  })
})
