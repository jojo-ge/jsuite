import type { PlaywrightTestConfig } from '@playwright/test'

/**
 * Which Playwright browsers an E2E run launches, and whether they are on disk.
 *
 * `bin/test-e2e` asks this before it touches a database: a project whose
 * browser was never installed otherwise fails minutes in, one spec at a time,
 * with Playwright's own "Executable doesn't exist" — on any host set up before
 * that project joined the config. The decisions live here, pure, so the unit
 * project can pin them; the I/O (loading the config, asking Playwright where
 * its browsers go) stays in the script.
 */

/** The facts about one configured project that decide which executable it launches. */
export interface ProjectBrowser {
  name: string
  /** `chromium`, `firefox` or `webkit` — Playwright's `browserName`, after defaults. */
  browserName: string
  /** `use.headless`, or the same key in `launchOptions`; `undefined` is Playwright's default, headless. */
  headless: boolean | undefined
  channel: string | undefined
  /** A pinned `launchOptions.executablePath` — checked as a path, not against the registry. */
  executablePath: string | undefined
  dependencies: string[]
}

type Use = NonNullable<PlaywrightTestConfig['use']>

/**
 * The browser facts of every project in a Playwright config.
 *
 * Mirrors how Playwright resolves them: a project's `use` shallowly overrides
 * the top-level one, `browserName` falls back to the device's
 * `defaultBrowserType` and then to chromium, and `headless`/`channel` may sit
 * on `use` or inside `launchOptions`.
 */
export function describeProjects(config: PlaywrightTestConfig): ProjectBrowser[] {
  const projects = config.projects?.length ? config.projects : [{}]
  return projects.map((project) => {
    const use: Use = { ...config.use, ...project.use }
    return {
      name: project.name ?? '',
      browserName: use.browserName ?? use.defaultBrowserType ?? 'chromium',
      headless: use.headless ?? use.launchOptions?.headless,
      channel: use.channel ?? use.launchOptions?.channel,
      executablePath: use.launchOptions?.executablePath,
      dependencies: project.dependencies ?? [],
    }
  })
}

/** What the arguments bound for `playwright test` say about browsers. */
export interface RunSelection {
  /** The `--project` filters, or `null` when none were given (every project runs). */
  projectFilters: string[] | null
  /** `--headed` or `--debug`: chromium launches its full build, not the headless shell. */
  headed: boolean
  noDeps: boolean
  /** `--list` or `--help`: nothing launches. */
  launchesNothing: boolean
  /** `-c`/`--config`: the config Playwright loads instead of `playwright.config.ts`. */
  config: string | null
  /**
   * Something beyond `--project` narrows which tests run: a positional spec
   * filter, `--grep`, `--last-failed`, a shard. Whether a narrowed run still
   * reaches a given project is Playwright's call, so the preflight cannot be
   * sure that project's browser launches at all.
   */
  narrowed: boolean
}

/** Flags whose value is the next argument. Their values are not spec filters. */
const VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-g',
  '--grep',
  '--grep-invert',
  '-j',
  '--workers',
  '--reporter',
  '--timeout',
  '--global-timeout',
  '--retries',
  '--repeat-each',
  '--output',
  '--shard',
  '--trace',
  '--tsconfig',
  '--test-list',
  '--test-list-invert',
  '--ui-host',
  '--ui-port',
  '--update-source-method',
])

/** Flags whose value is optional, with the values Playwright accepts. */
const OPTIONAL_VALUE_FLAGS: Record<string, (value: string) => boolean> = {
  '-x': v => /^\d+$/.test(v),
  '--max-failures': v => /^\d+$/.test(v),
  '-u': v => ['all', 'changed', 'missing', 'none'].includes(v),
  '--update-snapshots': v => ['all', 'changed', 'missing', 'none'].includes(v),
  '--debug': v => ['inspector', 'cli'].includes(v),
  '--only-changed': () => true,
}

/** Flags that narrow the tests a run executes, beyond `--project`. */
const NARROWING_FLAGS = new Set([
  '-g',
  '--grep',
  '--grep-invert',
  '--last-failed',
  '--only-changed',
  '--shard',
  '--test-list',
  '--test-list-invert',
])

/**
 * Read the browser-relevant flags out of the Playwright arguments.
 *
 * `--project` is variadic in Playwright's CLI (`--project a b`), so the bare
 * form takes every following argument up to the next flag; `--project=a` takes
 * one. Any other bare argument that is not a flag's value is a positional spec
 * filter, and marks the run `narrowed`. An unknown flag's value reads as a
 * filter too, which only ever makes the preflight more lenient.
 */
export function parseRunSelection(args: string[]): RunSelection {
  let projectFilters: string[] | null = null
  let headed = false
  let noDeps = false
  let launchesNothing = false
  let config: string | null = null
  let narrowed = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    const next = args[i + 1]
    const eq = arg.indexOf('=')
    const flag = arg.startsWith('-') && eq !== -1 ? arg.slice(0, eq) : arg
    const inlineValue = arg.startsWith('-') && eq !== -1 ? arg.slice(eq + 1) : null

    if (!arg.startsWith('-')) {
      narrowed = true
      continue
    }
    if (NARROWING_FLAGS.has(flag))
      narrowed = true

    if (flag === '--project') {
      projectFilters ??= []
      if (inlineValue !== null) {
        projectFilters.push(inlineValue)
      }
      else {
        while (i + 1 < args.length && !args[i + 1]!.startsWith('-'))
          projectFilters.push(args[++i]!)
      }
      continue
    }
    if (flag === '--headed' || flag === '--debug')
      headed = true
    else if (flag === '--no-deps')
      noDeps = true
    else if (flag === '--list' || flag === '--help' || flag === '-h')
      launchesNothing = true

    if (inlineValue !== null) {
      if (flag === '--config')
        config = inlineValue
      continue
    }
    if (VALUE_FLAGS.has(flag) && next !== undefined) {
      if (flag === '--config' || flag === '-c')
        config = next
      i++
    }
    else {
      const accepts = OPTIONAL_VALUE_FLAGS[flag]
      if (accepts && next !== undefined && !next.startsWith('-') && accepts(next))
        i++
    }
  }
  return { projectFilters, headed, noDeps, launchesNothing, config, narrowed }
}

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${escaped.join('.*')}$`, 'i')
}

/**
 * The projects a run executes: those its `--project` filters name — matched
 * the way Playwright matches them, case-insensitively with `*` as a wildcard —
 * plus everything they depend on unless `--no-deps`. No filter selects all.
 * A filter that matches nothing selects nothing; Playwright reports that itself.
 */
export function selectProjects(projects: ProjectBrowser[], selection: Pick<RunSelection, 'projectFilters' | 'noDeps'>): ProjectBrowser[] {
  if (selection.projectFilters === null)
    return [...projects]

  const patterns = selection.projectFilters.map(wildcardToRegExp)
  const chosen = new Set(projects.filter(p => patterns.some(re => re.test(p.name))))

  if (!selection.noDeps) {
    const byName = new Map(projects.map(p => [p.name, p]))
    const queue = [...chosen]
    while (queue.length) {
      for (const dep of queue.shift()!.dependencies) {
        const project = byName.get(dep)
        if (project && !chosen.has(project)) {
          chosen.add(project)
          queue.push(project)
        }
      }
    }
  }
  return projects.filter(p => chosen.has(p))
}

/** A browser a run needs on disk, and the projects that need it. */
export type BrowserRequirement =
  /** A Playwright-managed build, by its `playwright install` name. */
  | { kind: 'registry', target: string, projects: string[] }
  /** An executable a project pins by path. */
  | { kind: 'path', path: string, projects: string[] }

/**
 * Chromium's two Playwright builds: a headless run launches the headless shell,
 * a headed one (or the `chromium` channel) the full browser — what
 * playwright-core's `getExecutableName` picks. Any other channel (`chrome`,
 * `msedge`) is a system install Playwright does not manage, so it is not ours
 * to check.
 */
function registryTarget(project: ProjectBrowser, headed: boolean): string | null {
  if (project.browserName === 'chromium') {
    if (project.channel === 'chromium' || project.channel === 'chrome-for-testing')
      return 'chromium'
    if (project.channel !== undefined)
      return null
    return headed || project.headless === false ? 'chromium' : 'chromium-headless-shell'
  }
  return project.browserName
}

/** The browsers the selected projects launch, one entry per executable. */
export function requiredBrowsers(projects: ProjectBrowser[], headed: boolean): BrowserRequirement[] {
  const byKey = new Map<string, BrowserRequirement>()
  for (const project of projects) {
    const target = project.executablePath ? null : registryTarget(project, headed)
    const key = project.executablePath ? `path:${project.executablePath}` : target && `registry:${target}`
    if (!key)
      continue
    const existing = byKey.get(key)
    if (existing)
      existing.projects.push(project.name)
    else if (project.executablePath)
      byKey.set(key, { kind: 'path', path: project.executablePath, projects: [project.name] })
    else
      byKey.set(key, { kind: 'registry', target: target!, projects: [project.name] })
  }
  return [...byKey.values()]
}

/**
 * Install locations from `playwright install --dry-run <targets>`, by install
 * name. Each browser prints a heading ending `(playwright <name> v<revision>)`
 * and then an `Install location:` line; the dry run lists dependencies such as
 * ffmpeg too, which simply land as extra keys.
 */
export function parseDryRunLocations(stdout: string): Map<string, string> {
  const locations = new Map<string, string>()
  let current: string | null = null
  for (const line of stdout.split('\n')) {
    const heading = /\(playwright (\S+) v[^)]*\)\s*$/.exec(line)
    if (heading) {
      current = heading[1]!
      continue
    }
    const location = /^\s*Install location:\s*(.+?)\s*$/.exec(line)
    if (location && current) {
      locations.set(current, location[1]!)
      current = null
    }
  }
  return locations
}

/** A required browser that is not on disk, with where Playwright expects it. */
export interface MissingBrowser {
  requirement: BrowserRequirement
  location: string
}

/**
 * The requirements that are not on disk. A registry target the dry run did
 * not list is skipped rather than failed — the preflight cannot say where it
 * belongs, and Playwright will name it if it really is missing.
 */
export function missingBrowsers(
  requirements: BrowserRequirement[],
  locations: Map<string, string>,
  exists: (file: string) => boolean,
): MissingBrowser[] {
  const missing: MissingBrowser[] = []
  for (const requirement of requirements) {
    const location = requirement.kind === 'path' ? requirement.path : locations.get(requirement.target)
    if (location !== undefined && !exists(location))
      missing.push({ requirement, location })
  }
  return missing
}

/** The `playwright install` names a missing set resolves to — chromium's headless shell ships with `chromium`. */
export function installTargets(missing: MissingBrowser[]): string[] {
  const targets = new Set<string>()
  for (const { requirement } of missing) {
    if (requirement.kind === 'registry')
      targets.add(requirement.target === 'chromium-headless-shell' ? 'chromium' : requirement.target)
  }
  return [...targets]
}

/**
 * The browsers a `playwright install …` command line installs, by install
 * name. No target installs Playwright's default set; `chromium` brings its
 * headless shell with it unless `--no-shell` (and `--only-shell` brings only
 * the shell).
 */
export function installedByCommand(command: string): Set<string> {
  const words = command.trim().split(/\s+/)
  const at = words.findIndex((w, i) => w === 'install' && words[i - 1]?.endsWith('playwright'))
  if (at === -1)
    return new Set()
  const rest = words.slice(at + 1)
  const flags = new Set(rest.filter(w => w.startsWith('-')))
  const named = rest.filter(w => !w.startsWith('-'))
  const targets = named.length ? named : ['chromium', 'firefox', 'webkit']

  const installed = new Set<string>()
  for (const target of targets) {
    if (target === 'chromium') {
      if (!flags.has('--only-shell'))
        installed.add('chromium')
      if (!flags.has('--no-shell'))
        installed.add('chromium-headless-shell')
    }
    else {
      installed.add(target)
    }
  }
  return installed
}

/** The failure `bin/test-e2e` prints, one line per element. */
export function missingBrowsersMessage(missing: MissingBrowser[], installDir: string): string[] {
  const lines = missing.map(({ requirement, location }) => {
    const projects = requirement.projects.join(', ')
    return requirement.kind === 'path'
      ? `${projects}: pinned executable ${location} does not exist.`
      : `${projects}: Playwright's ${requirement.target} is not installed (expected at ${location}).`
  })
  const targets = installTargets(missing)
  lines.push(`Install the suite's browsers once per host: cd ${installDir} && pnpm test:e2e:install`)
  if (targets.length)
    lines.push(`(or just these: pnpm exec playwright install ${targets.join(' ')}), or scope the run with --project=<name>.`)
  return lines
}

/**
 * What the preflight does about the browsers it found missing.
 *
 * The check must never block a run that would have worked. It fails only
 * when it is sure a missing browser launches: an unfiltered run, or one
 * scoped by `--project` alone (the missing set already covers just the
 * selected projects). A narrowed run may never reach the project that needs
 * the browser — a spec filter may match none of that project's specs — so it
 * warns and goes on, and Playwright names the browser if a test does reach it.
 */
export function preflightVerdict(selection: Pick<RunSelection, 'narrowed'>, missing: MissingBrowser[]): 'pass' | 'warn' | 'fail' {
  if (!missing.length)
    return 'pass'
  return selection.narrowed ? 'warn' : 'fail'
}

export const PROBE_PREFIX = 'E2E_PROJECTS='

function isProjectBrowser(value: unknown): value is ProjectBrowser {
  if (typeof value !== 'object' || value === null)
    return false
  const p = value as Record<string, unknown>
  const optionalString = (v: unknown) => v === undefined || typeof v === 'string'
  return typeof p.name === 'string'
    && typeof p.browserName === 'string'
    && (p.headless === undefined || typeof p.headless === 'boolean')
    && optionalString(p.channel)
    && optionalString(p.executablePath)
    && Array.isArray(p.dependencies) && p.dependencies.every(d => typeof d === 'string')
}

/**
 * The project list from the probe's stdout, or `null` when there is no
 * well-formed `E2E_PROJECTS=` line — the caller then skips the check rather
 * than fail a run over its own preflight.
 */
export function parseProbeOutput(stdout: string): ProjectBrowser[] | null {
  const line = stdout.split('\n').find(l => l.startsWith(PROBE_PREFIX))
  if (!line)
    return null
  let parsed: unknown
  try {
    parsed = JSON.parse(line.slice(PROBE_PREFIX.length))
  }
  catch {
    return null
  }
  return Array.isArray(parsed) && parsed.every(isProjectBrowser) ? parsed : null
}
