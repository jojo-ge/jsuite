import type { PlaywrightTestConfig } from '@playwright/test'
import type { BrowserRequirement, MissingBrowser, ProjectBrowser } from '../e2e-browsers.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  describeProjects,
  installedByCommand,
  installTargets,
  missingBrowsers,
  missingBrowsersMessage,
  parseDryRunLocations,
  parseProbeOutput,
  parseRunSelection,
  preflightVerdict,
  PROBE_PREFIX,
  requiredBrowsers,
  selectProjects,
} from '../e2e-browsers.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

function project(name: string, overrides: Partial<ProjectBrowser> = {}): ProjectBrowser {
  return { name, browserName: 'chromium', headless: undefined, channel: undefined, executablePath: undefined, dependencies: [], ...overrides }
}

// A sample suite in two engines: two chromium projects and one webkit. The app
// configures chromium alone (see `test:e2e:install covers playwright.config.ts`
// below); the pure decisions are pinned on more than one browser, so a project
// an app adds in another engine is already covered.
const suite = [
  project('chromium-anon'),
  project('chromium-authed'),
  project('webkit-authed', { browserName: 'webkit' }),
]

describe('describeProjects', () => {
  it('takes the browser from the device\'s defaultBrowserType', () => {
    const config: PlaywrightTestConfig = { projects: [{ name: 'w', use: { defaultBrowserType: 'webkit' } }] }
    expect(describeProjects(config)).toEqual([project('w', { browserName: 'webkit' })])
  })
  it('prefers an explicit browserName over the device default', () => {
    const config: PlaywrightTestConfig = { projects: [{ name: 'f', use: { defaultBrowserType: 'webkit', browserName: 'firefox' } }] }
    expect(describeProjects(config)[0]!.browserName).toBe('firefox')
  })
  it('falls back to chromium when nothing names a browser', () => {
    expect(describeProjects({ projects: [{ name: 'c' }] })[0]!.browserName).toBe('chromium')
  })
  it('lets a project\'s use override the top-level use', () => {
    const config: PlaywrightTestConfig = {
      use: { browserName: 'firefox', headless: false },
      projects: [{ name: 'a' }, { name: 'b', use: { browserName: 'webkit' } }],
    }
    expect(describeProjects(config)).toEqual([
      project('a', { browserName: 'firefox', headless: false }),
      project('b', { browserName: 'webkit', headless: false }),
    ])
  })
  it('reads headless, channel and a pinned executable out of launchOptions', () => {
    const config: PlaywrightTestConfig = {
      projects: [{ name: 'p', use: { launchOptions: { headless: false, channel: 'chrome', executablePath: '/opt/chromium' } } }],
    }
    expect(describeProjects(config)[0]).toEqual(project('p', { headless: false, channel: 'chrome', executablePath: '/opt/chromium' }))
  })
  it('keeps dependencies', () => {
    expect(describeProjects({ projects: [{ name: 'a', dependencies: ['setup'] }] })[0]!.dependencies).toEqual(['setup'])
  })
  it('treats a config without projects as one unnamed project', () => {
    expect(describeProjects({ use: { browserName: 'webkit' } })).toEqual([project('', { browserName: 'webkit' })])
  })
})

describe('parseRunSelection', () => {
  it('selects every project when no --project is given', () => {
    expect(parseRunSelection([])).toEqual({ projectFilters: null, headed: false, noDeps: false, launchesNothing: false, config: null, narrowed: false })
  })
  it('does not read positional file filters as a project selection', () => {
    expect(parseRunSelection(['authed/foo.spec.ts', '--grep', 'x']).projectFilters).toBeNull()
  })
  it('marks a positional spec filter as narrowing the run', () => {
    expect(parseRunSelection(['test/playwright/authed/x.spec.ts']).narrowed).toBe(true)
    expect(parseRunSelection(['--project=chromium-authed', 'authed/x.spec.ts:12']).narrowed).toBe(true)
  })
  it('marks --grep, --grep-invert, --last-failed, --only-changed, --shard and --test-list as narrowing', () => {
    for (const args of [['-g', 'x'], ['--grep', 'x'], ['--grep=x'], ['--grep-invert', 'x'], ['--last-failed'], ['--only-changed'], ['--shard', '1/2'], ['--test-list', 'l.txt']])
      expect(parseRunSelection(args).narrowed, args.join(' ')).toBe(true)
  })
  it('does not read a flag\'s value as a spec filter', () => {
    const args = ['--project', 'webkit-authed', '--workers', '2', '--reporter', 'line', '--retries=1', '-c', 'pw.ts', '--trace', 'on', '--timeout', '5000', '--repeat-each', '3']
    expect(parseRunSelection(args)).toMatchObject({ projectFilters: ['webkit-authed'], config: 'pw.ts', narrowed: false })
  })
  it('takes an optional flag value only when it is one Playwright accepts', () => {
    expect(parseRunSelection(['-x', '1']).narrowed).toBe(false)
    expect(parseRunSelection(['--debug', 'cli']).narrowed).toBe(false)
    expect(parseRunSelection(['-u', 'changed']).narrowed).toBe(false)
    // `-u` with no value is followed by a spec filter, which stays a filter.
    expect(parseRunSelection(['-u', 'authed/x.spec.ts']).narrowed).toBe(true)
  })
  it('leaves an unfiltered run and a --project-only run un-narrowed', () => {
    expect(parseRunSelection([]).narrowed).toBe(false)
    expect(parseRunSelection(['--project', 'a', 'b', '--headed']).narrowed).toBe(false)
  })
  it('reads --project=name', () => {
    expect(parseRunSelection(['--project=chromium-authed']).projectFilters).toEqual(['chromium-authed'])
  })
  it('reads the variadic --project a b, stopping at the next flag', () => {
    expect(parseRunSelection(['--project', 'a', 'b', '--headed', 'c']).projectFilters).toEqual(['a', 'b'])
  })
  it('collects repeated --project flags', () => {
    expect(parseRunSelection(['--project=a', '--project', 'b']).projectFilters).toEqual(['a', 'b'])
  })
  it('reads --headed and --debug as headed', () => {
    expect(parseRunSelection(['--headed']).headed).toBe(true)
    expect(parseRunSelection(['--debug']).headed).toBe(true)
    expect(parseRunSelection(['--debug=cli']).headed).toBe(true)
  })
  it('reads --no-deps', () => {
    expect(parseRunSelection(['--no-deps']).noDeps).toBe(true)
  })
  it('reads --list and --help as launching nothing', () => {
    expect(parseRunSelection(['--list']).launchesNothing).toBe(true)
    expect(parseRunSelection(['--help']).launchesNothing).toBe(true)
    expect(parseRunSelection(['-h']).launchesNothing).toBe(true)
  })
  it('reads a config passed as -c, --config or --config=', () => {
    expect(parseRunSelection(['-c', 'other.ts']).config).toBe('other.ts')
    expect(parseRunSelection(['--config', 'other.ts']).config).toBe('other.ts')
    expect(parseRunSelection(['--config=other.ts']).config).toBe('other.ts')
  })
})

describe('selectProjects', () => {
  const names = (ps: ProjectBrowser[]) => ps.map(p => p.name)

  it('selects every project without a filter', () => {
    expect(names(selectProjects(suite, { projectFilters: null, noDeps: false }))).toEqual(['chromium-anon', 'chromium-authed', 'webkit-authed'])
  })
  it('matches names case-insensitively', () => {
    expect(names(selectProjects(suite, { projectFilters: ['Chromium-Authed'], noDeps: false }))).toEqual(['chromium-authed'])
  })
  it('matches * as a wildcard, anchored at both ends', () => {
    expect(names(selectProjects(suite, { projectFilters: ['chromium-*'], noDeps: false }))).toEqual(['chromium-anon', 'chromium-authed'])
    expect(names(selectProjects(suite, { projectFilters: ['*-authed'], noDeps: false }))).toEqual(['chromium-authed', 'webkit-authed'])
    expect(names(selectProjects(suite, { projectFilters: ['authed'], noDeps: false }))).toEqual([])
  })
  it('treats regex metacharacters in a filter literally', () => {
    expect(names(selectProjects([project('a.b'), project('axb')], { projectFilters: ['a.b'], noDeps: false }))).toEqual(['a.b'])
  })
  it('selects nothing for an unknown name, leaving the error to Playwright', () => {
    expect(selectProjects(suite, { projectFilters: ['firefox'], noDeps: false })).toEqual([])
  })
  it('pulls in dependencies transitively', () => {
    const projects = [project('setup'), project('db', { dependencies: ['setup'] }), project('webkit', { browserName: 'webkit', dependencies: ['db'] })]
    expect(names(selectProjects(projects, { projectFilters: ['webkit'], noDeps: false }))).toEqual(['setup', 'db', 'webkit'])
  })
  it('leaves dependencies out under --no-deps', () => {
    const projects = [project('setup'), project('webkit', { browserName: 'webkit', dependencies: ['setup'] })]
    expect(names(selectProjects(projects, { projectFilters: ['webkit'], noDeps: true }))).toEqual(['webkit'])
  })
  it('survives a dependency cycle and an unknown dependency', () => {
    const projects = [project('a', { dependencies: ['b', 'ghost'] }), project('b', { dependencies: ['a'] })]
    expect(names(selectProjects(projects, { projectFilters: ['a'], noDeps: false }))).toEqual(['a', 'b'])
  })
})

describe('requiredBrowsers', () => {
  it('needs chromium\'s headless shell and webkit for the default suite run', () => {
    expect(requiredBrowsers(suite, false)).toEqual([
      { kind: 'registry', target: 'chromium-headless-shell', projects: ['chromium-anon', 'chromium-authed'] },
      { kind: 'registry', target: 'webkit', projects: ['webkit-authed'] },
    ])
  })
  it('needs full chromium for a headed run', () => {
    expect(requiredBrowsers([project('c')], true)).toEqual([{ kind: 'registry', target: 'chromium', projects: ['c'] }])
  })
  it('needs full chromium for a project that turns headless off', () => {
    expect(requiredBrowsers([project('c', { headless: false })], false)[0]).toMatchObject({ target: 'chromium' })
  })
  it('needs full chromium for the chromium and chrome-for-testing channels', () => {
    expect(requiredBrowsers([project('c', { channel: 'chromium' })], false)[0]).toMatchObject({ target: 'chromium' })
    expect(requiredBrowsers([project('c', { channel: 'chrome-for-testing' })], false)[0]).toMatchObject({ target: 'chromium' })
  })
  it('skips a system channel such as chrome, which Playwright does not manage', () => {
    expect(requiredBrowsers([project('c', { channel: 'chrome' })], false)).toEqual([])
  })
  it('names firefox and webkit by their own install names', () => {
    expect(requiredBrowsers([project('f', { browserName: 'firefox' }), project('w', { browserName: 'webkit' })], true)).toEqual([
      { kind: 'registry', target: 'firefox', projects: ['f'] },
      { kind: 'registry', target: 'webkit', projects: ['w'] },
    ])
  })
  it('checks a pinned executable by its path instead of the registry', () => {
    expect(requiredBrowsers([project('a', { executablePath: '/opt/c' }), project('b', { executablePath: '/opt/c' })], false)).toEqual([
      { kind: 'path', path: '/opt/c', projects: ['a', 'b'] },
    ])
  })
  it('needs nothing when nothing is selected', () => {
    expect(requiredBrowsers([], false)).toEqual([])
  })
})

// Trimmed from `playwright install --dry-run chromium-headless-shell webkit` (1.59).
const DRY_RUN = `Chrome Headless Shell 147.0.7727.15 (playwright chromium-headless-shell v1217)
  Install location:    /cache/ms-playwright/chromium_headless_shell-1217
  Download url:        https://cdn.playwright.dev/builds/cft/147.0.7727.15/mac-arm64/chrome-headless-shell-mac-arm64.zip

FFmpeg (playwright ffmpeg v1011)
  Install location:    /cache/ms-playwright/ffmpeg-1011
  Download url:        https://cdn.playwright.dev/dbazure/download/playwright/builds/ffmpeg/1011/ffmpeg-mac-arm64.zip

WebKit 26.4 (playwright webkit v2272)
  Install location:    /cache/ms-playwright/webkit-2272
  Download url:        https://cdn.playwright.dev/dbazure/download/playwright/builds/webkit/2272/webkit-mac-15-arm64.zip
  Download fallback 1: https://playwright.download.prss.microsoft.com/dbazure/download/playwright/builds/webkit/2272/webkit-mac-15-arm64.zip
`

describe('parseDryRunLocations', () => {
  it('maps each install name to its install location', () => {
    expect(parseDryRunLocations(DRY_RUN)).toEqual(new Map([
      ['chromium-headless-shell', '/cache/ms-playwright/chromium_headless_shell-1217'],
      ['ffmpeg', '/cache/ms-playwright/ffmpeg-1011'],
      ['webkit', '/cache/ms-playwright/webkit-2272'],
    ]))
  })
  it('keeps a location that contains spaces', () => {
    const out = 'WebKit 26.4 (playwright webkit v2272)\n  Install location:    /Users/a b/Library/Caches/ms-playwright/webkit-2272\n'
    expect(parseDryRunLocations(out).get('webkit')).toBe('/Users/a b/Library/Caches/ms-playwright/webkit-2272')
  })
  it('ignores a location line with no heading before it', () => {
    expect(parseDryRunLocations('  Install location:    /x\n')).toEqual(new Map())
  })
  it('returns nothing for empty output', () => {
    expect(parseDryRunLocations('')).toEqual(new Map())
  })
})

describe('missingBrowsers', () => {
  const locations = parseDryRunLocations(DRY_RUN)
  const requirements = requiredBrowsers(suite, false)

  it('reports nothing when every location exists', () => {
    expect(missingBrowsers(requirements, locations, () => true)).toEqual([])
  })
  it('reports webkit, with its location, on a host that installed chromium only', () => {
    const onDisk = new Set(['/cache/ms-playwright/chromium_headless_shell-1217'])
    expect(missingBrowsers(requirements, locations, f => onDisk.has(f))).toEqual([
      { requirement: requirements[1], location: '/cache/ms-playwright/webkit-2272' },
    ])
  })
  it('is satisfied by a chromium-only host once the run is scoped to chromium projects', () => {
    const scoped = requiredBrowsers(selectProjects(suite, parseRunSelection(['--project=chromium-*'])), false)
    const onDisk = new Set(['/cache/ms-playwright/chromium_headless_shell-1217'])
    expect(missingBrowsers(scoped, locations, f => onDisk.has(f))).toEqual([])
  })
  it('skips a registry target the dry run did not list', () => {
    const firefox: BrowserRequirement = { kind: 'registry', target: 'firefox', projects: ['f'] }
    expect(missingBrowsers([firefox], locations, () => false)).toEqual([])
  })
  it('checks a pinned executable at its own path', () => {
    const pinned: BrowserRequirement = { kind: 'path', path: '/opt/c', projects: ['c'] }
    expect(missingBrowsers([pinned], new Map(), () => false)).toEqual([{ requirement: pinned, location: '/opt/c' }])
    expect(missingBrowsers([pinned], new Map(), f => f === '/opt/c')).toEqual([])
  })
})

describe('installTargets', () => {
  it('installs chromium for a missing headless shell, and dedupes', () => {
    const missing: MissingBrowser[] = [
      { requirement: { kind: 'registry', target: 'chromium-headless-shell', projects: ['a'] }, location: '/x' },
      { requirement: { kind: 'registry', target: 'chromium', projects: ['b'] }, location: '/y' },
      { requirement: { kind: 'registry', target: 'webkit', projects: ['c'] }, location: '/z' },
      { requirement: { kind: 'path', path: '/opt/c', projects: ['d'] }, location: '/opt/c' },
    ]
    expect(installTargets(missing)).toEqual(['chromium', 'webkit'])
  })
})

describe('missingBrowsersMessage', () => {
  it('names the project, where the browser belongs, and the install command', () => {
    const missing: MissingBrowser[] = [{ requirement: { kind: 'registry', target: 'webkit', projects: ['webkit-authed'] }, location: '/cache/webkit-2272' }]
    expect(missingBrowsersMessage(missing, '/repo')).toEqual([
      'webkit-authed: Playwright\'s webkit is not installed (expected at /cache/webkit-2272).',
      'Install the suite\'s browsers once per host: cd /repo && pnpm test:e2e:install',
      '(or just these: pnpm exec playwright install webkit), or scope the run with --project=<name>.',
    ])
  })
  it('names a pinned executable and offers no registry install for it', () => {
    const missing: MissingBrowser[] = [{ requirement: { kind: 'path', path: '/opt/c', projects: ['a', 'b'] }, location: '/opt/c' }]
    expect(missingBrowsersMessage(missing, '/repo')).toEqual([
      'a, b: pinned executable /opt/c does not exist.',
      'Install the suite\'s browsers once per host: cd /repo && pnpm test:e2e:install',
    ])
  })
})

describe('installedByCommand', () => {
  it('reads the named targets, chromium bringing its headless shell', () => {
    expect(installedByCommand('playwright install chromium webkit')).toEqual(new Set(['chromium', 'chromium-headless-shell', 'webkit']))
  })
  it('installs the default set when no target is named', () => {
    expect(installedByCommand('playwright install --with-deps')).toEqual(new Set(['chromium', 'chromium-headless-shell', 'firefox', 'webkit']))
  })
  it('honours --no-shell and --only-shell', () => {
    expect(installedByCommand('playwright install --no-shell chromium')).toEqual(new Set(['chromium']))
    expect(installedByCommand('playwright install --only-shell chromium')).toEqual(new Set(['chromium-headless-shell']))
  })
  it('finds the install through pnpm exec, and nothing in another command', () => {
    expect(installedByCommand('pnpm exec playwright install webkit')).toEqual(new Set(['webkit']))
    expect(installedByCommand('playwright test')).toEqual(new Set())
  })
})

// The documented install step against the real config: every executable a
// configured project launches, headless or headed, is one `test:e2e:install`
// installs. A project added in a new engine without the script following
// fails here, not on the first host that runs the whole suite. The app runs
// Chromium alone, so the script installs Chromium alone, and no project is
// WebKit's: an app adds WebKit when it has a reason to.
describe('test:e2e:install covers playwright.config.ts', () => {
  async function loadConfig(): Promise<PlaywrightTestConfig> {
    const env = { ...process.env }
    let config: PlaywrightTestConfig
    try {
      // The config refuses to load without the dev server's port.
      process.env.PW_PORT = '4000'
      config = (await import('../../../playwright.config')).default
    }
    finally {
      // Loading the config writes PW_* defaults into the environment.
      for (const key of Object.keys(process.env)) {
        if (!(key in env))
          delete process.env[key]
      }
      Object.assign(process.env, env)
    }
    return config
  }
  const installScript = () => (JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts['test:e2e:install']!

  it('configures Chromium alone: one project, no WebKit', async () => {
    expect(describeProjects(await loadConfig()).map(p => [p.name, p.browserName])).toEqual([['chromium', 'chromium']])
  })

  it('installs Chromium alone', () => {
    expect(installedByCommand(installScript())).toEqual(new Set(['chromium', 'chromium-headless-shell']))
  })

  it('installs every browser the configured projects launch', async () => {
    const installed = installedByCommand(installScript())
    const projects = describeProjects(await loadConfig())
    for (const headed of [false, true]) {
      for (const requirement of requiredBrowsers(projects, headed)) {
        if (requirement.kind === 'registry')
          expect(installed, `${requirement.projects.join(', ')} launch ${requirement.target}`).toContain(requirement.target)
      }
    }
  })
})

// The verdict end to end, from the arguments to pass/warn/fail, on a host
// that installed chromium only, with the sample suite's webkit project.
describe('preflightVerdict', () => {
  const locations = parseDryRunLocations(DRY_RUN)
  const chromiumOnly = (f: string) => f === '/cache/ms-playwright/chromium_headless_shell-1217'
  function verdict(args: string[]) {
    const selection = parseRunSelection(args)
    const requirements = requiredBrowsers(selectProjects(suite, selection), selection.headed)
    return preflightVerdict(selection, missingBrowsers(requirements, locations, chromiumOnly))
  }

  it('fails an unfiltered run whose webkit project has no browser', () => {
    expect(verdict([])).toBe('fail')
  })
  it('fails a --project run that names the project missing its browser', () => {
    expect(verdict(['--project=webkit-authed'])).toBe('fail')
    expect(verdict(['--project', '*-authed'])).toBe('fail')
  })
  it('passes a --project run that names a present-browser project while another browser is missing', () => {
    expect(verdict(['--project=chromium-authed'])).toBe('pass')
  })
  it('warns and continues when a positional spec filter narrows the run', () => {
    expect(verdict(['test/playwright/authed/x.spec.ts'])).toBe('warn')
  })
  it('warns and continues when --grep narrows a run', () => {
    expect(verdict(['--project=webkit-authed', '--grep', 'clip'])).toBe('warn')
  })
  it('passes whenever nothing is missing, narrowed or not', () => {
    expect(preflightVerdict({ narrowed: false }, [])).toBe('pass')
    expect(preflightVerdict({ narrowed: true }, [])).toBe('pass')
  })
})

describe('parseProbeOutput', () => {
  it('reads the project list off the prefixed line, ignoring other output', () => {
    const projects = [project('w', { browserName: 'webkit' })]
    expect(parseProbeOutput(`some warning\n${PROBE_PREFIX}${JSON.stringify(projects)}\n`)).toEqual(projects)
  })
  it('accepts the fields JSON.stringify drops when undefined', () => {
    expect(parseProbeOutput(`${PROBE_PREFIX}[{"name":"c","browserName":"chromium","dependencies":[]}]`)).toEqual([{ name: 'c', browserName: 'chromium', dependencies: [] }])
  })
  it('returns null without the prefixed line', () => {
    expect(parseProbeOutput('')).toBeNull()
    expect(parseProbeOutput('[{"name":"c"}]\n')).toBeNull()
  })
  it('returns null for malformed JSON instead of throwing', () => {
    expect(parseProbeOutput(`${PROBE_PREFIX}[{"name":`)).toBeNull()
  })
  it('returns null for JSON of the wrong shape', () => {
    expect(parseProbeOutput(`${PROBE_PREFIX}{"name":"c"}`)).toBeNull()
    expect(parseProbeOutput(`${PROBE_PREFIX}[{"name":"c"}]`)).toBeNull()
    expect(parseProbeOutput(`${PROBE_PREFIX}[{"name":"c","browserName":"chromium","dependencies":[1]}]`)).toBeNull()
    expect(parseProbeOutput(`${PROBE_PREFIX}[{"name":"c","browserName":"chromium","dependencies":[],"headless":"no"}]`)).toBeNull()
    expect(parseProbeOutput(`${PROBE_PREFIX}[null]`)).toBeNull()
  })
})
