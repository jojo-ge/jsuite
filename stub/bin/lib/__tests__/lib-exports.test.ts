// A function of `bin/lib` has one home. Two modules that export a function of
// the same name drift apart, and an auto-import picks whichever it finds
// first: `exitCodeOf` once lived in both idle-watchdog.ts and typecheck.ts.
// A guard module's `checkGuard` is a const every guard exports by design
// (guard-registry.ts), so only function declarations are counted.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const libDir = fileURLToPath(new URL('..', import.meta.url))

/** The names of the functions a module's source exports, once each (overloads share one). */
function exportedFunctions(source: string): string[] {
  const names = [...source.matchAll(/^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm)].map(m => m[1]!)
  return [...new Set(names)]
}

/** Each function name exported by more than one module, with the modules, sorted. */
function sharedExports(modules: Record<string, string>): Record<string, string[]> {
  const homes: Record<string, string[]> = {}
  for (const [file, source] of Object.entries(modules)) {
    for (const name of exportedFunctions(source))
      (homes[name] ??= []).push(file)
  }
  return Object.fromEntries(
    Object.entries(homes)
      .filter(([, files]) => files.length > 1)
      .map(([name, files]) => [name, files.sort()]),
  )
}

describe('sharedExports', () => {
  it('names a function exported by two modules', () => {
    expect(sharedExports({
      'a.ts': 'export function exitCodeOf(o: A): number { return 0 }',
      'b.ts': 'export function exitCodeOf(o: B): number { return 1 }\nexport async function other() {}',
    })).toEqual({ exitCodeOf: ['a.ts', 'b.ts'] })
  })

  it('counts a function\'s overloads in one module once', () => {
    expect(sharedExports({
      'a.ts': 'export function f(x: string): string\nexport function f(x: number): number\nexport function f(x: unknown) { return x }',
    })).toEqual({})
  })

  it('leaves a const of the same name alone, and an import of the one home', () => {
    expect(sharedExports({
      'a.ts': 'export const checkGuard = {}\nexport function exitCodeOf() {}',
      'b.ts': 'export const checkGuard = {}\nimport { exitCodeOf } from \'./a.js\'',
    })).toEqual({})
  })
})

describe('bin/lib', () => {
  it('exports each function from one module only', () => {
    const modules = Object.fromEntries(
      fs.readdirSync(libDir)
        .filter(f => f.endsWith('.ts'))
        .map(f => [f, fs.readFileSync(path.join(libDir, f), 'utf8')]),
    )
    expect(Object.keys(modules)).toContain('idle-watchdog.ts')
    expect(sharedExports(modules)).toEqual({})
  })
})
