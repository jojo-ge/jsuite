/**
 * Which verification suites a set of changed files needs.
 *
 * The risk is a suite skipped when the change could break it. So a suite is
 * skipped only when **every** changed file is on a list of paths that cannot
 * reach it, and a path no rule names runs every suite. The lists here are held
 * to the real import graph by `suite-selection-proof.ts` and its spec: a new
 * import or file read that crosses a boundary fails `bin/test-unit`.
 *
 * One thing the proof cannot follow: `vitest.config.ts` builds the Nuxt app's
 * templates when it loads, and a module's template may scan `app/` and
 * `layers/` (the icon bundle does, and throws over its size limit). `be` and
 * `fe` both load that config, and the proof's spec holds that no path is
 * inside the skip lists of both. So every change runs at least one of them,
 * and it fails on the load. `unit` is no cover for it: it is never skipped,
 * but `vitest.unit.config.ts` loads no Nuxt.
 *
 * Pure: no git, no disk. The caller finds the changed files.
 */

export const SUITE_NAMES = ['unit', 'check', 'be', 'fe', 'e2e'] as const
export type SuiteName = typeof SUITE_NAMES[number]

/** The suites a rule can skip. `unit` and `check` always run. Each one here needs its rule in `SUITE_RULES`. */
export const SKIPPABLE_SUITES = ['be', 'fe', 'e2e'] as const satisfies readonly SuiteName[]
export type SkippableSuite = typeof SKIPPABLE_SUITES[number]

/** A repo-relative path, or a rename. A renamed file counts under both paths. */
export type ChangedFile = string | { from: string, to: string }

export interface SuiteDecision {
  suite: SuiteName
  run: boolean
  /** A skip names the rule that allowed it. A run names the first file that forced it. */
  reason: string
}

/**
 * The lists the rules read, each through one carve-out of `SUITE_RULES`. The
 * proof spec fails when one is short of the import graph, holds a stale entry,
 * or is read by no rule.
 */
export interface SelectionRules {
  /**
   * Files under a `be` skip folder that the vitest config loads. It builds the
   * `nuxt` project with `defineVitestProject`, which loads the Nuxt config and
   * every layer's, whichever project runs.
   */
  vitestConfigFiles: readonly string[]
  /** Server folders the frontend reaches as a whole. */
  frontendServerFolders: readonly string[]
  /**
   * Every other server file the frontend reaches: the whole import closure,
   * type imports included. It starts empty: the note example's frontend
   * reaches the server only through its wire types, `server/types/`. An app
   * whose frontend imports a schema or a util adds the file here, and the
   * proof names it.
   */
  frontendServerFiles: readonly string[]
  /**
   * The scripts under `bin/` an E2E run starts: the runner, and the probe
   * script it spawns to read the Playwright projects. No import names them.
   */
  e2eRunnerScripts: readonly string[]
  /** Every other file under `bin/` the E2E run loads: what those scripts import. */
  e2eBinFiles: readonly string[]
}

export const BE_SKIP_FOLDERS = ['app', 'layers', 'test/nuxt', 'test/playwright'] as const
export const FE_SKIP_FOLDERS = ['server', 'test/server'] as const
export const E2E_DOC_FOLDERS = ['docs'] as const
export const E2E_SKIP_FOLDERS = ['bin'] as const

/** As the import graph stands in the stub: `suite-selection-proof.test.ts` holds every list to it. */
export const SELECTION_RULES: SelectionRules = {
  vitestConfigFiles: [
    'layers/ui/nuxt.config.ts',
  ],
  // The wire types name the schemas of the bodies they describe
  // (`server/types/notes/create.ts` → `server/schemas/notes/create.ts`), so the
  // frontend reaches the schemas through its types, folder by folder as the app grows.
  frontendServerFolders: ['server/schemas', 'server/types'],
  frontendServerFiles: [],
  e2eRunnerScripts: [
    'bin/lib/e2e-browsers-probe.ts',
    'bin/test-e2e.ts',
  ],
  e2eBinFiles: [
    // `nuxt.config.ts` imports it for the dev server's allowed hosts, and the E2E run starts a dev server.
    'bin/lib/app.ts',
    'bin/lib/docker.ts',
    'bin/lib/e2e-browsers.ts',
    'bin/lib/e2e-rerun.ts',
    // `bin/test-e2e.ts` imports it for a run inside a sandbox: the home's install and the relay.
    'bin/lib/e2e-sandbox.ts',
    // `playwright.config.ts` imports it for the run's own database.
    'bin/lib/e2e.ts',
    'bin/lib/env-text.ts',
    // `e2e-sandbox.ts` imports both for a sandbox's host mirror: its install's arguments, and the sync.
    'bin/lib/host-install.ts',
    'bin/lib/host-mirror.ts',
    // `e2e-sandbox.ts` imports it: whether the home's install is its lockfile's.
    'bin/lib/install-freshness.ts',
    'bin/lib/judged-run.ts',
    'bin/lib/rerun-verdicts.ts',
    // `docker.ts` and `stack.ts` import it: a checkout's environment is its path.
    'bin/lib/slot.ts',
    'bin/lib/stack.ts',
    'bin/lib/ui.ts',
    // `docker.ts` imports it: a sandbox's project and compose file.
    'bin/lib/wt.ts',
  ],
}

function under(file: string, folders: readonly string[]): boolean {
  return folders.some(folder => file.startsWith(`${folder}/`))
}

function folderList(folders: readonly string[], last: 'or' | 'and'): string {
  const named = folders.map(folder => `${folder}/`)
  return named.length < 2 ? named.join('') : `${named.slice(0, -1).join(', ')} ${last} ${named.at(-1)}`
}

/**
 * One list of `SelectionRules`, as a suite's rule reads it: paths inside the
 * rule's skip paths that force the run all the same. A rule reads a list only
 * through its carve-out, and the proof holds every carve-out to the import
 * graph, so no list is read and left unproven.
 */
export interface CarveOut {
  list: keyof SelectionRules
  /** What an entry names. A folder counts whole. */
  names: 'file' | 'folder'
  /** Why a path on the list forces the run: the words after the path. */
  forces: string
  /**
   * Set on the lists that are the suite's own runner. `'starts'`: scripts the
   * run starts and no import names, so the proof's walk starts at them too.
   * `'imports'`: what those scripts import.
   */
  runner?: 'starts' | 'imports'
}

export interface SkipRule {
  /** What a skip prints: the rule that allowed it. */
  skipReason: string
  /** Why a path outside the rule's skip paths forces the run, or `null` for a path inside them. */
  outside: (file: string) => string | null
  /** The lists that force the run for a path inside the skip paths. */
  carveOuts: readonly CarveOut[]
}

/**
 * One rule per suite, and the one table the selector and the proof both read.
 * `null`: the suite is never skipped. A suite in `SKIPPABLE_SUITES` does not
 * compile without its rule, and a rule does not compile without its carve-outs.
 */
export const SUITE_RULES: { readonly [Suite in SuiteName]: Suite extends SkippableSuite ? SkipRule : null } = {
  unit: null,
  check: null,
  be: {
    skipReason: `every changed file is under ${folderList(BE_SKIP_FOLDERS, 'or')}`,
    outside: file => under(file, BE_SKIP_FOLDERS) ? null : `${file} is outside ${folderList(BE_SKIP_FOLDERS, 'and')}`,
    carveOuts: [
      { list: 'vitestConfigFiles', names: 'file', forces: 'is loaded by the vitest config' },
    ],
  },
  fe: {
    skipReason: `every changed file is under ${folderList(FE_SKIP_FOLDERS, 'or')}, outside the server files the frontend reaches`,
    outside: file => under(file, FE_SKIP_FOLDERS) ? null : `${file} is outside ${folderList(FE_SKIP_FOLDERS, 'and')}`,
    carveOuts: [
      { list: 'frontendServerFiles', names: 'file', forces: 'is a server file the frontend reaches' },
      { list: 'frontendServerFolders', names: 'folder', forces: 'is a server file the frontend reaches' },
    ],
  },
  e2e: {
    skipReason: 'every changed file is a doc, or is under bin/ outside the files the E2E runner loads',
    outside(file) {
      if (under(file, E2E_DOC_FOLDERS) || file.endsWith('.md') || under(file, E2E_SKIP_FOLDERS))
        return null
      return `${file} is no doc and is outside ${folderList(E2E_SKIP_FOLDERS, 'and')}`
    },
    carveOuts: [
      { list: 'e2eRunnerScripts', names: 'file', forces: 'is a file the E2E runner loads', runner: 'starts' },
      { list: 'e2eBinFiles', names: 'file', forces: 'is a file the E2E runner loads', runner: 'imports' },
    ],
  },
}

/** Pure. Whether the carve-out's list holds the path. */
function carves(carveOut: CarveOut, file: string, rules: SelectionRules): boolean {
  const entries = rules[carveOut.list]
  return carveOut.names === 'folder' ? under(file, entries) : entries.includes(file)
}

/**
 * The path as the rules read it, or `null` for one that names no file in the
 * repo: absolute, with a `..`, or with a space at either end, which no list
 * entry would match.
 */
function repoPath(raw: string): string | null {
  const file = raw.replace(/^(?:\.\/)+/, '')
  if (file === '' || file !== file.trim() || file.startsWith('/') || file.includes('\\'))
    return null
  return file.split('/').some(segment => segment === '' || segment === '.' || segment === '..') ? null : file
}

/**
 * Pure. Why a change to `file` forces `suite` to run, or `null` when the
 * suite's rule allows a skip for it. A path no rule names forces every suite.
 */
export function forcedBy(suite: SuiteName, file: string, rules: SelectionRules = SELECTION_RULES): string | null {
  const known = repoPath(file)
  if (known === null)
    return `"${file}" is no repo-relative path`
  const rule: SkipRule | null = SUITE_RULES[suite]
  if (rule === null)
    return 'never skipped'
  const outside = rule.outside(known)
  if (outside !== null)
    return outside
  const carveOut = rule.carveOuts.find(candidate => carves(candidate, known, rules))
  return carveOut ? `${known} ${carveOut.forces}` : null
}

function pathsOf(changed: readonly ChangedFile[]): { file: string, renamedTo?: string }[] {
  return changed.flatMap(change => typeof change === 'string'
    ? [{ file: change }]
    : [{ file: change.from, renamedTo: change.to }, { file: change.to }])
}

/**
 * Pure. Run or skip for each suite, in sweep order, with the reason. An empty
 * list runs every suite: no file is no proof.
 */
export function decideSuites(changed: readonly ChangedFile[], rules: SelectionRules = SELECTION_RULES): SuiteDecision[] {
  const paths = pathsOf(changed)
  return SUITE_NAMES.map((suite): SuiteDecision => {
    const rule: SkipRule | null = SUITE_RULES[suite]
    if (rule === null)
      return { suite, run: true, reason: 'never skipped' }
    if (!paths.length)
      return { suite, run: true, reason: 'no changed files, so nothing proves a skip' }
    for (const { file, renamedTo } of paths) {
      const why = forcedBy(suite, file, rules)
      if (why !== null)
        return { suite, run: true, reason: renamedTo === undefined ? why : `${why} (renamed to ${renamedTo})` }
    }
    return { suite, run: false, reason: rule.skipReason }
  })
}
