// What the app's source files import, read off the files themselves: for the
// specs that hold which module may lead to which.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import ts from 'typescript'

const APP = join(__dirname, '..', '..')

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
export function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(APP, file), 'utf8'), ts.ScriptTarget.Latest)
  return source.statements.filter(loads).flatMap((s) => {
    const from = (s.moduleSpecifier as ts.StringLiteral).text
    if (!/^(\.|~|#|@\/)/.test(from)) return []
    const path = from.startsWith('~/') ? join(APP, 'app', from.slice(2)) : join(APP, dirname(file), from)
    const hit = [path, `${path}.ts`, join(path, 'index.ts')].find((p) => p.endsWith('.ts') && existsSync(p))
    // One this can't follow — another alias, a file that is gone — would pass for one that leads nowhere.
    if (!hit) throw new Error(`${file} imports ${from}, which this test can't follow`)
    return [relative(APP, hit)]
  })
}

/** The shortest way from one file to another through what each imports, both ends in it; null = none. */
export function importPath(from: string, to: string): string[] | null {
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
