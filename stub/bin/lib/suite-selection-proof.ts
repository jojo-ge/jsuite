import type { SourceTree } from './import-graph.js'
import type { SelectionRules, SkippableSuite } from './suite-selection.js'
import { fileImports, importChain, importClosure, SCRIPT_FILE } from './import-graph.js'
import { forcedBy, SELECTION_RULES, SKIPPABLE_SUITES, SUITE_RULES } from './suite-selection.js'

/**
 * The proof behind `suite-selection.ts`: its rules skip a suite
 * only for files the suite cannot reach, and this module checks that claim
 * against a source tree. `proofFailures` is pure over the tree, so its spec
 * proves each failure on a synthetic map and then holds the real tree to it.
 *
 * A suite reaches a file in two ways. By imports, which the walk follows to
 * the end. And by a read from disk, which no walk can follow: each file that
 * reads has an entry in `DISK_READS` that names what it reads.
 */

/**
 * Where each suite starts. A folder counts whole, because auto-imports reach a
 * file no import names: Nitro takes `server/utils/` and `shared/`, Nuxt takes
 * `app/`, the layers and `shared/`. The files are what the suite's runner
 * loads from the repo root. The scripts a run starts under `bin/` are not
 * here: they are the `runner: 'starts'` list of the suite's rule, and
 * `suiteRoots` reads them from there. `unit` and `check` always run, so
 * they need no proof.
 */
export const SUITE_ROOTS: Record<SkippableSuite, { folders: readonly string[], files: readonly string[] }> = {
  be: {
    folders: ['server', 'shared', 'test/server'],
    // `bin/test-be` pushes the schema with drizzle-kit. The vitest config loads the Nuxt config.
    files: ['drizzle.config.ts', 'nuxt.config.ts', 'vitest.config.ts'],
  },
  fe: {
    folders: ['app', 'layers', 'shared', 'test/nuxt', 'test/setup'],
    files: ['nuxt.config.ts', 'vitest.config.ts'],
  },
  e2e: {
    folders: ['app', 'layers', 'server', 'shared', 'test/playwright'],
    files: ['drizzle.config.ts', 'nuxt.config.ts', 'playwright.config.ts'],
  },
}

// Nuxt loads every layer's config with the root one, and no import names it.
const LAYER_CONFIG = /^layers\/[^/]+\/nuxt\.config\.[cm]?[jt]s$/

/** The entries of the lists that are the suite's own runner: every one, or only the scripts the run starts. */
function runnerFiles(suite: SkippableSuite, rules: SelectionRules, only?: 'starts'): string[] {
  return SUITE_RULES[suite].carveOuts
    .filter(carveOut => only ? carveOut.runner === only : carveOut.runner !== undefined)
    .flatMap(carveOut => rules[carveOut.list])
}

/** Pure. The files a suite's walk starts from. */
export function suiteRoots(suite: SkippableSuite, tree: SourceTree, rules: SelectionRules = SELECTION_RULES): string[] {
  const { folders, files } = SUITE_ROOTS[suite]
  const roots = [...files, ...runnerFiles(suite, rules, 'starts')]
  for (const file of tree.keys()) {
    if (!SCRIPT_FILE.test(file))
      continue
    if (folders.some(folder => file.startsWith(`${folder}/`)) || LAYER_CONFIG.test(file))
      roots.push(file)
  }
  return roots
}

const FS_MODULE = /^(?:node:)?fs(?:\/promises)?$|^fs-extra$/
// A module whose import alone is a read: a child process or a glob reads what it likes.
const READER_MODULE = /^(?:node:)?child_process$|^(?:tinyglobby|fast-glob|glob|globby)$/
// Names that mean a read wherever they stand.
const READ_CALL = /\b(?:readFile|readFileSync|readdir|readdirSync|opendir|opendirSync|createReadStream|existsSync|statSync|lstatSync|accessSync|openSync|cpSync|copyFileSync|readlinkSync|realpathSync|globSync)\b/
// Names too plain to count alone: a read only in a file that imports `fs`.
const FS_ONLY_CALL = /\b(?:stat|lstat|access|open|cp|copyFile|exists|glob|watch|readlink|realpath)\s*\(/
const GLOB_IMPORT = /\bimport\.meta\.glob\b/
const BUILTIN_MODULE = /\bgetBuiltinModule\b/
// `loadNuxt` and `loadNuxtConfig` read the Nuxt config and every layer's.
const NUXT_LOAD = /\bloadNuxt(?:Config)?\b/
// A path built from where the file or the process is. What takes the path may
// read it with no call this scan knows: `addInitScript({ path })`, a helper.
const BUILT_PATH = /\bimport\.meta\.(?:url|dirname|filename|resolve)\b|\b__dirname\b|\b__filename\b|\bprocess\.cwd\(\)|\bcreateRequire\b|\brequire\.resolve\b/

/**
 * Pure. The signs that a file reaches other files by a path, not an import:
 * a read call, a glob, a child process, a Nuxt load, a path built from the
 * file's own place, or an `import()` of a computed path. Empty when it has none. It reads names, so a comment that
 * names a read call counts: the cost is one register entry.
 */
export function diskReadSigns(file: string, source: string): string[] {
  const imports = fileImports(file, source)
  const signs: string[] = []
  const importsFs = imports.specifiers.some(specifier => FS_MODULE.test(specifier))
  for (const specifier of imports.specifiers) {
    if (READER_MODULE.test(specifier))
      signs.push(`imports ${specifier}`)
  }
  for (const pattern of importsFs ? [READ_CALL, FS_ONLY_CALL] : [READ_CALL]) {
    const call = pattern.exec(source)
    if (call)
      signs.push(`calls ${call[0].replace(/\s*\($/, '')}`)
  }
  for (const [pattern, sign] of [[GLOB_IMPORT, 'import.meta.glob'], [BUILTIN_MODULE, 'getBuiltinModule'], [NUXT_LOAD, 'a Nuxt load']] as const) {
    if (pattern.test(source))
      signs.push(`uses ${sign}`)
  }
  const built = BUILT_PATH.exec(source)
  if (built)
    signs.push(`builds a path from ${built[0]}`)
  for (const argument of imports.opaque)
    signs.push(`imports a computed path, import(${argument})`)
  return signs
}

const MIGRATIONS = 'server/database/migrations'

export interface DiskRead {
  /** The file that reads. */
  file: string
  /** Every repo path it reads, a file or a folder. Empty when it reads only outside the repo. */
  roots: readonly string[]
  /** What it reads and why, or why it reads nothing in the repo. */
  why: string
}

/**
 * Every file a skippable suite reaches that reads from disk, with what it
 * reads. A root inside a path its suite's rule skips fails the proof, and so
 * does an entry whose file no longer reads.
 *
 * The E2E runner's own files under `bin/` need no entry. They prepare the run
 * (a mirror of the working tree, a lockfile compare), and no test result turns
 * on what they copy. A runner file that reads what decides the run's result
 * takes an entry all the same, and the proof holds it to the same checks.
 */
export const DISK_READS: readonly DiskRead[] = [
  { file: 'bin/lib/app.ts', roots: ['app.json'], why: 'The app\'s name and port base, and `.env`, which git ignores, so no diff names it.' },
  { file: 'playwright.config.ts', roots: [], why: 'Hands its own folder to `stackContext` (`bin/lib/docker.ts`), which reads app.json and `.env` there through `bin/lib/app.ts`.' },
  { file: 'server/database/migrate.ts', roots: [MIGRATIONS], why: 'The migration journal and the SQL file of each entry.' },
  { file: 'server/utils/devErrorSink.ts', roots: [], why: 'Appends to a log under `tmp/`, which git ignores. It reads nothing.' },
  { file: 'test/playwright/global-setup.ts', roots: ['drizzle.config.ts', 'server/database/schema.ts'], why: 'Runs `drizzle-kit push`, which reads its config and the schema.' },
  { file: 'vitest.config.ts', roots: [], why: 'Builds the repo root for the Nuxt project. It reads nothing itself.' },
  { file: 'vitest.unit.config.ts', roots: [], why: 'Builds the repo root for the path aliases of the `unit` project, which `vitest.config.ts` lists. It reads nothing itself.' },
]

export interface ProofOptions {
  rules?: SelectionRules
  diskReads?: readonly DiskRead[]
}

/** The path a root names, or `null` for one that names the whole repo. */
function rootPath(root: string): string | null {
  const trimmed = root.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  return trimmed === '' || trimmed === '.' ? null : trimmed
}

/**
 * Pure. The first path under `root` that the suite's rule would skip, or
 * `null`. A root the tree holds as a file is judged alone. A root the tree
 * holds files under is a folder: each of those files counts, and so does a
 * file it could hold. A root outside the tree is judged both ways.
 */
export function skippedUnder(suite: SkippableSuite, root: string, tree: SourceTree, rules: SelectionRules): string | null {
  const at = rootPath(root)
  if (at === null)
    return 'the whole repo'
  if (tree.has(at))
    return forcedBy(suite, at, rules) === null ? at : null
  const held = [...tree.keys()].filter(file => file.startsWith(`${at}/`))
  const skipped = held.find(file => forcedBy(suite, file, rules) === null)
  if (skipped !== undefined)
    return skipped
  if (!held.length && forcedBy(suite, at, rules) === null)
    return at
  return forcedBy(suite, `${at}/any-file`, rules) === null ? `any file under ${at}/` : null
}

const SCRIPT_NAME = /['"`]([\w.-]+\.[cm]?[jt]s)['"`]/g

/**
 * Pure. The scripts under `bin/` that a runner file names in a string, by
 * file name: `path.join(runDir, 'bin', 'lib', 'e2e-browsers-probe.ts')`.
 */
function namedBinScripts(tree: SourceTree, runners: readonly string[]): { runner: string, script: string }[] {
  const scripts = [...tree.keys()].filter(file => file.startsWith('bin/') && !file.includes('/__tests__/'))
  return runners.flatMap((runner) => {
    const names = new Set(Array.from((tree.get(runner) ?? '').matchAll(SCRIPT_NAME), match => match[1]!))
    return scripts
      .filter(script => names.has(script.slice(script.lastIndexOf('/') + 1)))
      .map(script => ({ runner, script }))
  })
}

/**
 * Pure. Every way the tree breaks the selection rules, one line each. Empty
 * means each skip the rules allow is proven for this tree.
 *
 * 1. A suite reaches, by imports, a file its rule would skip.
 * 2. A carve-out list names a file or a folder its suite no longer reaches,
 *    or a script the run starts that is gone.
 * 3. An import the walk cannot follow: it names no file.
 * 4. A reached file reads from disk with no `DISK_READS` entry, or its entry
 *    names a root the suite's rule would skip, or the entry is stale.
 * 5. A root file of `SUITE_ROOTS` is gone: a renamed config would drop out of
 *    the walk in silence.
 * 6. A runner file names a script under `bin/` that its suite does not
 *    reach. The runner spawns scripts, and a spawn is no import.
 * 7. A list of the rules that no carve-out of `SUITE_RULES` names: its entries
 *    force no suite, and none of the above reads them.
 *
 * Each suite's lists come from its rule's carve-outs, so a new list or a new
 * skippable suite gets every check with no edit here.
 */
export function proofFailures(tree: SourceTree, options: ProofOptions = {}): string[] {
  const rules = options.rules ?? SELECTION_RULES
  const diskReads = options.diskReads ?? DISK_READS
  const failures = new Set<string>()
  const register = new Map<string, DiskRead>()
  for (const entry of diskReads) {
    if (register.has(entry.file))
      failures.add(`DISK_READS names ${entry.file} twice.`)
    if (!entry.why.trim())
      failures.add(`DISK_READS names ${entry.file} with no reason.`)
    register.set(entry.file, entry)
  }

  const read = new Set<string>(SKIPPABLE_SUITES.flatMap(suite => SUITE_RULES[suite].carveOuts.map(carveOut => carveOut.list)))
  for (const list of Object.keys(rules)) {
    if (!read.has(list))
      failures.add(`No rule in SUITE_RULES reads ${list}, so its entries force no suite and nothing proves them. Name the list in a carve-out of its suite's rule.`)
  }

  const readers = new Set<string>()
  for (const suite of SKIPPABLE_SUITES) {
    const { carveOuts } = SUITE_RULES[suite]
    const closure = importClosure(tree, suiteRoots(suite, tree, rules))
    // The runner's own files: the scripts the run starts, and what they import.
    const runner = runnerFiles(suite, rules)

    for (const file of SUITE_ROOTS[suite].files) {
      if (!tree.has(file))
        failures.add(`SUITE_ROOTS names ${file} for ${suite}, which is gone. Name the file that took its place.`)
    }
    for (const { list } of carveOuts.filter(carveOut => carveOut.runner === 'starts')) {
      for (const { runner: from, script } of namedBinScripts(tree, runner)) {
        if (!closure.reached.has(script))
          failures.add(`${from} names ${script}, a script ${suite} does not reach. If the runner runs it, add it to ${list}.`)
      }
    }

    for (const { from, specifier } of closure.unresolved)
      failures.add(`${from} imports "${specifier}", which names no file. The walk cannot follow it, so nothing proves what ${from} reaches.`)

    for (const file of closure.reached.keys()) {
      if (forcedBy(suite, file, rules) === null)
        failures.add(`${suite} reaches ${file}, and its rule skips ${suite} when only that file changes. Reached by: ${importChain(closure, file).join(' → ')}`)
    }

    for (const { list, names, runner: role } of carveOuts) {
      for (const entry of rules[list]) {
        if (names === 'folder') {
          if (![...closure.reached.keys()].some(file => file.startsWith(`${entry}/`)))
            failures.add(`${list} names ${entry}/, which ${suite} no longer reaches. Remove the entry.`)
        }
        // A script the run starts is a root of the walk, so it is reached unless it is gone.
        else if (role === 'starts' && !tree.has(entry)) {
          failures.add(`${list} names ${entry}, which is gone. Name the script that took its place.`)
        }
        else if (!closure.reached.has(entry)) {
          failures.add(`${list} names ${entry}, which ${suite} no longer reaches. Remove the entry.`)
        }
      }
    }

    for (const file of closure.reached.keys()) {
      // The runner's own files need no entry, but one they have is checked: see `DISK_READS`.
      if (runner.includes(file) && !register.has(file))
        continue
      const signs = diskReadSigns(file, tree.get(file)!)
      if (!signs.length)
        continue
      readers.add(file)
      const entry = register.get(file)
      if (!entry) {
        failures.add(`${file} reads from disk (${signs.join('; ')}) and has no entry in DISK_READS. Name the repo paths it reads.`)
        continue
      }
      for (const root of entry.roots) {
        const skipped = skippedUnder(suite, root, tree, rules)
        if (skipped !== null)
          failures.add(`${file} reads ${root}, and the ${suite} rule skips ${suite} when only ${skipped} changes.`)
      }
    }
  }

  for (const { file } of diskReads) {
    if (!tree.has(file))
      failures.add(`DISK_READS names ${file}, which is gone. Remove the entry.`)
    else if (!diskReadSigns(file, tree.get(file)!).length)
      failures.add(`DISK_READS names ${file}, which no longer reads from disk. Remove the entry.`)
    else if (!readers.has(file))
      failures.add(`DISK_READS names ${file}, which no skippable suite reaches. Remove the entry.`)
  }
  return [...failures]
}
