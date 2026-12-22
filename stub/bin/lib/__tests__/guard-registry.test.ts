import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { CheckGuard, GuardModule } from '../guard-registry.js'
import { guardModuleFiles, importGuardModules, isCheckGuard, loadCheckGuards, NOT_RUN_BY_CHECK, resolveCheckGuards, runCheckGuards } from '../guard-registry.js'

/**
 * `bin/check` finds its guards by file name and runs each one's
 * `checkGuard` export. These specs hold the discovery and the run to their
 * contract on synthetic modules, and the last block holds the real `bin/lib/`
 * to it.
 */

const guard = (name: string, run: CheckGuard['run'] = () => {}): CheckGuard => ({ name, run })
const context = { repoRoot: '/repo', tracked: ['a.ts'] }

describe('guardModuleFiles', () => {
  it('keeps the -guard.ts and -register.ts names, sorted, and drops the rest', () => {
    expect(guardModuleFiles([
      'wire-date-guard.ts',
      'note-register.ts',
      'line-scan-guard.ts',
      'guard-registry.ts',
      'tracked-files.ts',
      'note-table.ts',
      'adr-register-guard.ts',
      '__tests__',
      'wire-date-guard.test.ts',
      'old-guard.js',
    ])).toEqual([
      'adr-register-guard.ts',
      'line-scan-guard.ts',
      'note-register.ts',
      'wire-date-guard.ts',
    ])
  })
})

describe('isCheckGuard', () => {
  it('accepts a name and a run function', () => {
    expect(isCheckGuard(guard('Wire dates'))).toBe(true)
  })

  it.each([
    ['null', null],
    ['a string', 'Wire dates'],
    ['a blank name', { name: '  ', run: () => {} }],
    ['no run', { name: 'Wire dates' }],
    ['a run that is not a function', { name: 'Wire dates', run: 'assertWireDates' }],
  ])('rejects %s', (_label, value) => {
    expect(isCheckGuard(value)).toBe(false)
  })
})

describe('resolveCheckGuards', () => {
  const notRun = { 'line-scan-guard.ts': 'The skeleton.' }

  it('returns every guard in the order given, with no problems', () => {
    const a = guard('A')
    const b = guard('B')
    const modules: GuardModule[] = [
      { file: 'a-guard.ts', exported: a },
      { file: 'line-scan-guard.ts', exported: undefined },
      { file: 'b-register.ts', exported: b },
    ]
    expect(resolveCheckGuards(modules, notRun)).toEqual({
      guards: [{ file: 'a-guard.ts', guard: a }, { file: 'b-register.ts', guard: b }],
      problems: [],
    })
  })

  it('fails a module with no export and no entry', () => {
    const { guards, problems } = resolveCheckGuards([{ file: 'new-guard.ts', exported: undefined }], {})
    expect(guards).toEqual([])
    expect(problems).toEqual(['new-guard.ts exports no checkGuard. Export one, or name where it runs in NOT_RUN_BY_CHECK.'])
  })

  it('fails an entry whose module now exports a guard, and still runs the guard', () => {
    const a = guard('A')
    const { guards, problems } = resolveCheckGuards([{ file: 'line-scan-guard.ts', exported: a }], notRun)
    expect(guards).toEqual([{ file: 'line-scan-guard.ts', guard: a }])
    expect(problems).toEqual(['line-scan-guard.ts exports a checkGuard but has a NOT_RUN_BY_CHECK entry. Drop the entry.'])
  })

  it('fails a malformed export and leaves it out', () => {
    const { guards, problems } = resolveCheckGuards([{ file: 'a-guard.ts', exported: { name: 'A' } }], {})
    expect(guards).toEqual([])
    expect(problems).toEqual(['a-guard.ts: checkGuard needs a non-blank name and a run function.'])
  })

  it('fails an entry whose module is gone', () => {
    expect(resolveCheckGuards([], notRun).problems)
      .toEqual(['NOT_RUN_BY_CHECK names line-scan-guard.ts, which is not a guard module in bin/lib.'])
  })

  it('fails two guards with one name', () => {
    const { problems } = resolveCheckGuards([
      { file: 'a-guard.ts', exported: guard('Same') },
      { file: 'b-guard.ts', exported: guard('Same') },
    ], {})
    expect(problems).toEqual(['Two guards are named "Same": a-guard.ts, b-guard.ts.'])
  })
})

describe('runCheckGuards', () => {
  it('hands each guard the context and gathers the notes it returns', () => {
    const seen: unknown[] = []
    const result = runCheckGuards([
      guard('A', (ctx) => { seen.push(ctx) }),
      guard('B', () => ['B register can be tightened: x']),
    ], context)
    expect(seen).toEqual([context])
    expect(result).toEqual({ notes: ['B register can be tightened: x'], failures: [] })
  })

  it('runs every guard after one fails, and names each failure in order', () => {
    const ran: string[] = []
    const result = runCheckGuards([
      guard('A', () => { ran.push('A'); throw new Error('A broke') }),
      guard('B', () => { ran.push('B'); return ['note'] }),
      guard('C', () => { ran.push('C'); throw 'C broke' }),
    ], context)
    expect(ran).toEqual(['A', 'B', 'C'])
    expect(result).toEqual({
      notes: ['note'],
      failures: [{ name: 'A', message: 'A broke' }, { name: 'C', message: 'C broke' }],
    })
  })
})

describe('the guards in bin/lib', () => {
  const libDir = fileURLToPath(new URL('..', import.meta.url))

  it('are found by their file names, with no problem in the set', async () => {
    const { problems } = resolveCheckGuards(await importGuardModules(libDir))
    expect(problems).toEqual([])
  })

  it('include the conflict-marker and migration-snapshot guards, and not the line-scan skeleton', async () => {
    const names = (await loadCheckGuards(libDir)).map(guard => guard.name)
    expect(names).toEqual(expect.arrayContaining(['Conflict markers', 'One migration snapshot']))
    expect(Object.keys(NOT_RUN_BY_CHECK)).toEqual(['line-scan-guard.ts'])
  })
})
