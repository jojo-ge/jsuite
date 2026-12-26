import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/**
 * A walk of the repo's import graph over files read from disk, for the specs
 * that hold a rule to what the code imports. It needs no git: a
 * sandbox's container has no gitdir.
 *
 * Every function but `readSourceTree` is pure over a `SourceTree`, so a spec
 * proves each failure on a synthetic map and then runs the same check on the
 * real tree.
 */

/** Repo-relative POSIX path → source text. A file that is not parsed for imports carries `''`. */
export type SourceTree = ReadonlyMap<string, string>

/** The folders `readSourceTree` walks. Build output and installs live outside them or under a dot folder. */
export const SOURCE_FOLDERS = ['app', 'bin', 'layers', 'server', 'shared', 'test'] as const

/** A file the walk parses for imports: a script, or a `.vue` file for its script blocks. Any other file is a leaf. */
export const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue)$/
// Installs and build output. A dot folder of source stays: `server/routes/.well-known`.
const SKIPPED_FOLDERS = new Set(['node_modules', '.nuxt', '.output', '.data', '.cache', '.git', '.worktrees'])

/**
 * The source folders and the root's own files, as a `SourceTree`. Installs and
 * build output (`node_modules`, `.nuxt`, a nested `.worktrees`) are not entered.
 */
export function readSourceTree(repoRoot: string): Map<string, string> {
  const tree = new Map<string, string>()
  const add = (rel: string) => tree.set(rel, SCRIPT_FILE.test(rel) ? fs.readFileSync(path.join(repoRoot, rel), 'utf8') : '')
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true })) {
      if (SKIPPED_FOLDERS.has(entry.name))
        continue
      const child = `${rel}/${entry.name}`
      if (entry.isDirectory())
        walk(child)
      else if (entry.isFile())
        add(child)
    }
  }
  for (const entry of fs.readdirSync(repoRoot, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.'))
      add(entry.name)
  }
  for (const folder of SOURCE_FOLDERS) {
    if (fs.existsSync(path.join(repoRoot, folder)))
      walk(folder)
  }
  return tree
}

const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g

/** The text the import scan reads: the file itself, or a `.vue` file's script blocks. */
function scriptOf(file: string, source: string): string {
  if (!file.endsWith('.vue'))
    return source
  return Array.from(source.matchAll(SCRIPT_BLOCK), block => block[1]).join('\n')
}

// A module a test names by string and vitest then loads: `vi.mock('~/x')`.
const VITEST_MODULE = /\bvi\.(?:mock|doMock|importActual|importMock)\s*(?:<[^()]*>)?\(\s*(['"`])([^'"`\n]+)\1/g
const ARGUMENT_HEAD = /^\s*([^)\n]*)/

/**
 * The `import()` calls whose argument is no plain string: a name, a call, a
 * joined string, or a template with a hole. Each is a path the walk cannot
 * follow, given as the first line of its argument. It reads tokens, as
 * `ts.preProcessFile` does, so prose in a comment is no call.
 */
function computedImports(script: string): string[] {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, script)
  // A template with a hole: the scanner must be told where the hole ends, or
  // the rest of the template reads as code and its closing backtick opens a
  // string that swallows the lines after it.
  const open: ts.SyntaxKind[] = []
  const next = (): ts.SyntaxKind => {
    const token = scanner.scan()
    if (token === ts.SyntaxKind.TemplateHead || (token === ts.SyntaxKind.OpenBraceToken && open.length)) {
      open.push(token)
    }
    else if (token === ts.SyntaxKind.CloseBraceToken && open.length) {
      if (open.at(-1) === ts.SyntaxKind.OpenBraceToken)
        open.pop()
      else if (scanner.reScanTemplateToken(false) === ts.SyntaxKind.TemplateTail)
        open.pop()
    }
    return token
  }

  const found: string[] = []
  let token = next()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token !== ts.SyntaxKind.ImportKeyword) {
      token = next()
      continue
    }
    token = next()
    if (token !== ts.SyntaxKind.OpenParenToken)
      continue
    const argumentStart = scanner.getTokenEnd()
    token = next()
    if (token === ts.SyntaxKind.StringLiteral || token === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
      token = next()
      if (token === ts.SyntaxKind.CloseParenToken || token === ts.SyntaxKind.CommaToken)
        continue
    }
    found.push(ARGUMENT_HEAD.exec(script.slice(argumentStart))![1]!.trim())
  }
  return found
}

export interface FileImports {
  /** Every module specifier the file names: static, re-export, `require`, `import()` and `import('x')` types. */
  specifiers: string[]
  /** The argument text of each `import()` the scan could not read as one string. */
  opaque: string[]
}

/** Pure. What one file imports. Type-only imports count: the walk asks what a file reaches, not what it runs. */
export function fileImports(file: string, source: string): FileImports {
  const script = scriptOf(file, source)
  const specifiers = new Set<string>()
  for (const imported of ts.preProcessFile(script, true, true).importedFiles)
    specifiers.add(imported.fileName)
  for (const match of script.matchAll(VITEST_MODULE))
    specifiers.add(match[2]!)
  return { specifiers: [...specifiers], opaque: computedImports(script) }
}

/** Where each alias points, repo-relative. `~` and `@` are the app folder, as Nuxt maps them. */
const ALIASES: readonly (readonly [prefix: string, target: string])[] = [
  ['~~', ''],
  ['@@', ''],
  ['~', 'app'],
  ['@', 'app'],
  ['#shared', 'shared'],
  ['#server', 'server'],
  ['#layers', 'layers'],
]

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.d.ts', '.js', '.mjs', '.cjs', '.vue', '.json']
// `./lib/docker.js` names `docker.ts`: the scripts in `bin/` write the emitted name.
const EMITTED: Record<string, string> = { '.js': '.ts', '.mjs': '.mts', '.cjs': '.cts' }

export type Resolution
  = | { kind: 'file', file: string }
  /** A package, a node builtin or a virtual module (`#imports`): nothing in the repo. */
    | { kind: 'external' }
  /** A relative or aliased specifier with no file behind it. */
    | { kind: 'unresolved', tried: string }

function normalise(rel: string): string | null {
  const out: string[] = []
  for (const segment of rel.split('/')) {
    if (segment === '' || segment === '.')
      continue
    if (segment === '..') {
      if (!out.length)
        return null
      out.pop()
    }
    else {
      out.push(segment)
    }
  }
  return out.join('/')
}

function repoPathOf(specifier: string, fromFile: string): string | null | undefined {
  if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.' || specifier === '..')
    return normalise(`${path.posix.dirname(fromFile)}/${specifier}`)
  for (const [prefix, target] of ALIASES) {
    if (specifier === prefix || specifier.startsWith(`${prefix}/`))
      return normalise(`${target}/${specifier.slice(prefix.length)}`)
  }
  return undefined
}

/** Pure. The repo file a specifier names from `fromFile`, by the aliases above and node's extension rules. */
export function resolveSpecifier(specifier: string, fromFile: string, tree: SourceTree): Resolution {
  const bare = specifier.replace(/[?#][^/]*$/, '')
  const target = repoPathOf(bare || specifier, fromFile)
  if (target === undefined)
    return { kind: 'external' }
  if (target === null)
    return { kind: 'unresolved', tried: specifier }
  const candidates = [target, ...EXTENSIONS.map(ext => `${target}${ext}`)]
  const emitted = EMITTED[path.posix.extname(target)]
  if (emitted)
    candidates.push(`${target.slice(0, -path.posix.extname(target).length)}${emitted}`)
  candidates.push(...EXTENSIONS.map(ext => `${target}/index${ext}`))
  const file = candidates.find(candidate => candidate !== '' && tree.has(candidate))
  return file ? { kind: 'file', file } : { kind: 'unresolved', tried: target }
}

export interface Closure {
  /** Each reached file → the file that first imported it, or `null` for a root. */
  reached: Map<string, string | null>
  /** Relative and aliased imports that name no file in the tree. */
  unresolved: { from: string, specifier: string }[]
  /** `import()` calls with a computed argument. */
  opaque: { from: string, argument: string }[]
}

/** Pure. Everything `roots` reach by imports, followed to the end. A root outside the tree is ignored. */
export function importClosure(tree: SourceTree, roots: Iterable<string>): Closure {
  const reached = new Map<string, string | null>()
  const unresolved: Closure['unresolved'] = []
  const opaque: Closure['opaque'] = []
  const queue: string[] = []
  for (const root of roots) {
    if (tree.has(root) && !reached.has(root)) {
      reached.set(root, null)
      queue.push(root)
    }
  }
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const source = tree.get(file)!
    if (!SCRIPT_FILE.test(file) || source === '')
      continue
    const imports = fileImports(file, source)
    for (const argument of imports.opaque)
      opaque.push({ from: file, argument })
    for (const specifier of imports.specifiers) {
      const resolution = resolveSpecifier(specifier, file, tree)
      if (resolution.kind === 'unresolved') {
        unresolved.push({ from: file, specifier })
      }
      else if (resolution.kind === 'file' && !reached.has(resolution.file)) {
        reached.set(resolution.file, file)
        queue.push(resolution.file)
      }
    }
  }
  return { reached, unresolved, opaque }
}

/** Pure. The import chain from a root to `file`, root first: what a failure prints. */
export function importChain(closure: Pick<Closure, 'reached'>, file: string): string[] {
  const chain: string[] = []
  for (let at: string | null | undefined = file; at; at = closure.reached.get(at))
    chain.unshift(at)
  return chain
}
