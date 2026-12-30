import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Connecting a slot reads whose slot it is (cutConnect.ts imports
// graphLease.ts), so nothing the slot's writer imports may lead back to the
// connect path: a constant read across that cycle is undefined or not by which
// file loads first, and setting a slot pulls in the code that dispatches
// connect sessions (TICK-2113).

const APP = join(__dirname, '..')
const CONNECT = 'server/utils/cutConnect.ts'

/** Does this import or re-export load its module — or only name its types? */
function loads(s: ts.Statement): s is ts.ImportDeclaration | ts.ExportDeclaration {
  if (ts.isExportDeclaration(s)) return !!s.moduleSpecifier && !s.isTypeOnly
  if (!ts.isImportDeclaration(s)) return false
  const clause = s.importClause
  if (!clause) return true
  if (clause.isTypeOnly) return false
  const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null
  return !!clause.name || !named || named.some((e) => !e.isTypeOnly)
}

/** The app's own files a file imports statically, types aside. */
function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(APP, file), 'utf8'), ts.ScriptTarget.Latest)
  return source.statements.filter(loads).flatMap((s) => {
    const from = (s.moduleSpecifier as ts.StringLiteral).text
    if (!/^(\.|~|#|@\/)/.test(from)) return []
    const path = join(APP, dirname(file), from)
    const hit = [path, `${path}.ts`, join(path, 'index.ts')].find((p) => p.endsWith('.ts') && existsSync(p))
    // One this can't follow — an alias (~/), a file that is gone — would pass for one that leads nowhere.
    if (!hit) throw new Error(`${file} imports ${from}, which this test can't follow`)
    return [relative(APP, hit)]
  })
}

/** The shortest way from one file to another through what each imports, both ends in it; null = none. */
function importPath(from: string, to: string): string[] | null {
  const seen = new Set([from])
  const queue = [[from]]
  for (let path = queue.shift(); path; path = queue.shift()) {
    for (const next of importsOf(path.at(-1)!)) {
      if (next === to) return [...path, next]
      if (seen.has(next)) continue
      seen.add(next)
      queue.push([...path, next])
    }
  }
  return null
}

describe('the slot modules import one way', () => {
  it('reads the imports as they are: the connect path imports the slot\'s writer', () => {
    expect(importPath(CONNECT, 'server/utils/graphLease.ts')).toEqual([CONNECT, 'server/utils/graphLease.ts'])
    expect(importPath('server/utils/fleetSlots.ts', CONNECT)).toEqual(['server/utils/fleetSlots.ts', CONNECT])
  })

  it.each(['server/utils/graphLease.ts', 'server/utils/slotReads.ts'])('nothing %s imports leads back to the connect path', (file) => {
    expect(importPath(file, CONNECT)).toBeNull()
  })
})
