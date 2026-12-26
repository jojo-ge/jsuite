import type { ChangedFile } from '../suite-selection.js'
import { describe, expect, it } from 'vitest'
import { decideSuites, forcedBy, SELECTION_RULES, SKIPPABLE_SUITES, SUITE_NAMES, SUITE_RULES } from '../suite-selection.js'
import { SUITES } from '../verification-sweep.js'

const BE_RULE = 'every changed file is under app/, layers/, test/nuxt/ or test/playwright/'
const FE_RULE = 'every changed file is under server/ or test/server/, outside the server files the frontend reaches'
const E2E_RULE = 'every changed file is a doc, or is under bin/ outside the files the E2E runner loads'

const outsideBe = (file: string) => `${file} is outside app/, layers/, test/nuxt/ and test/playwright/`
const outsideFe = (file: string) => `${file} is outside server/ and test/server/`
const outsideE2e = (file: string) => `${file} is no doc and is outside bin/`

/** The skippable suites' answers, as `[run, reason]`. */
type Expected = Record<'be' | 'fe' | 'e2e', [run: boolean, reason: string]>

const CASES: { name: string, changed: ChangedFile[], expected: Expected }[] = [
  {
    name: 'a page: be is skipped',
    changed: ['app/pages/index.vue'],
    expected: {
      be: [false, BE_RULE],
      fe: [true, outsideFe('app/pages/index.vue')],
      e2e: [true, outsideE2e('app/pages/index.vue')],
    },
  },
  {
    name: 'each be skip folder at once',
    changed: ['app/utils/failure.ts', 'layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue', 'test/nuxt/notes.ts', 'test/playwright/fixtures.ts'],
    expected: {
      be: [false, BE_RULE],
      fe: [true, outsideFe('app/utils/failure.ts')],
      e2e: [true, outsideE2e('app/utils/failure.ts')],
    },
  },
  {
    name: 'the layer\'s Nuxt config: the vitest config loads it, so be runs',
    changed: ['layers/ui/app/assets/main.css', 'layers/ui/nuxt.config.ts'],
    expected: {
      be: [true, 'layers/ui/nuxt.config.ts is loaded by the vitest config'],
      fe: [true, outsideFe('layers/ui/app/assets/main.css')],
      e2e: [true, outsideE2e('layers/ui/app/assets/main.css')],
    },
  },
  {
    name: 'a service and its spec: fe is skipped',
    changed: ['server/services/note.service.ts', 'test/server/services/note.service.test.ts'],
    expected: {
      be: [true, outsideBe('server/services/note.service.ts')],
      fe: [false, FE_RULE],
      e2e: [true, outsideE2e('server/services/note.service.ts')],
    },
  },
  {
    name: 'a wire type: the frontend reaches the folder, so fe runs',
    changed: ['server/services/note.service.ts', 'server/types/notes/get.ts'],
    expected: {
      be: [true, outsideBe('server/services/note.service.ts')],
      fe: [true, 'server/types/notes/get.ts is a server file the frontend reaches'],
      e2e: [true, outsideE2e('server/services/note.service.ts')],
    },
  },
  {
    name: 'a schema a wire type names: the frontend reaches the folder, so fe runs',
    changed: ['server/schemas/notes/fields.ts'],
    expected: {
      be: [true, outsideBe('server/schemas/notes/fields.ts')],
      fe: [true, 'server/schemas/notes/fields.ts is a server file the frontend reaches'],
      e2e: [true, outsideE2e('server/schemas/notes/fields.ts')],
    },
  },
  {
    name: 'a server util the frontend does not reach: fe is skipped',
    changed: ['server/utils/devErrorSink.ts'],
    expected: {
      be: [true, outsideBe('server/utils/devErrorSink.ts')],
      fe: [false, FE_RULE],
      e2e: [true, outsideE2e('server/utils/devErrorSink.ts')],
    },
  },
  {
    name: 'docs only: e2e is skipped, and be and fe still run',
    changed: ['docs/setup.md', 'docs/adr/diagram.png', 'CLAUDE.md', 'server/database/README.md'],
    expected: {
      be: [true, outsideBe('docs/setup.md')],
      fe: [true, outsideFe('docs/setup.md')],
      e2e: [false, E2E_RULE],
    },
  },
  {
    name: 'a script and a guard spec under bin/: e2e is skipped',
    changed: ['bin/check.ts', 'bin/lib/__tests__/stack.test.ts', 'bin/lib/conflict-marker-guard.ts'],
    expected: {
      be: [true, outsideBe('bin/check.ts')],
      fe: [true, outsideFe('bin/check.ts')],
      e2e: [false, E2E_RULE],
    },
  },
  // The vitest wiring of the judged run sits in the vitest adapter, which the E2E run does not load.
  {
    name: 'the vitest adapter and its reporter: e2e is skipped',
    changed: ['bin/lib/vitest-rerun.ts', 'bin/lib/unhandled-errors-reporter.ts'],
    expected: {
      be: [true, outsideBe('bin/lib/vitest-rerun.ts')],
      fe: [true, outsideFe('bin/lib/vitest-rerun.ts')],
      e2e: [false, E2E_RULE],
    },
  },
  {
    name: 'the E2E runner: e2e runs',
    changed: ['bin/check.ts', 'bin/test-e2e.ts'],
    expected: {
      be: [true, outsideBe('bin/check.ts')],
      fe: [true, outsideFe('bin/check.ts')],
      e2e: [true, 'bin/test-e2e.ts is a file the E2E runner loads'],
    },
  },
  {
    name: 'a file the E2E runner imports: e2e runs',
    changed: ['bin/lib/app.ts'],
    expected: {
      be: [true, outsideBe('bin/lib/app.ts')],
      fe: [true, outsideFe('bin/lib/app.ts')],
      e2e: [true, 'bin/lib/app.ts is a file the E2E runner loads'],
    },
  },
  // The judged E2E run imports these three.
  ...['bin/lib/e2e-rerun.ts', 'bin/lib/judged-run.ts', 'bin/lib/rerun-verdicts.ts'].map(file => ({
    name: `a file of the judged E2E run: e2e runs for ${file}`,
    changed: [file] as ChangedFile[],
    expected: {
      be: [true, outsideBe(file)],
      fe: [true, outsideFe(file)],
      e2e: [true, `${file} is a file the E2E runner loads`],
    } satisfies Expected,
  })),
  ...['shared/e2e-build-dir.ts', 'nuxt.config.ts', 'pnpm-lock.yaml', 'package.json', 'migrations/0001_first.sql', 'test/setup/same-origin-fetch.ts', 'test/fixtures/note.ts', 'test/unit/example.test.ts', 'stubapp', '.github/workflows/ci.yml'].map(file => ({
    name: `a path no rule names runs every suite: ${file}`,
    changed: [file] as ChangedFile[],
    expected: {
      be: [true, outsideBe(file)],
      fe: [true, outsideFe(file)],
      e2e: [true, outsideE2e(file)],
    } satisfies Expected,
  })),
  {
    name: 'a mixed list: one unnamed path among skippable ones runs every suite, and is the file each reason names',
    changed: ['app/pages/index.vue', 'docs/setup.md', 'shared/note.ts', 'server/services/note.service.ts'],
    expected: {
      be: [true, outsideBe('docs/setup.md')],
      fe: [true, outsideFe('app/pages/index.vue')],
      e2e: [true, outsideE2e('app/pages/index.vue')],
    },
  },
  {
    name: 'a frontend change and a backend change together: neither be nor fe is skipped',
    changed: ['layers/ui/app/utils/types.ts', 'server/services/note.service.ts'],
    expected: {
      be: [true, outsideBe('server/services/note.service.ts')],
      fe: [true, outsideFe('layers/ui/app/utils/types.ts')],
      e2e: [true, outsideE2e('layers/ui/app/utils/types.ts')],
    },
  },
  {
    name: 'a rename out of server/ into app/ counts under the old path too',
    changed: [{ from: 'server/utils/word-count.ts', to: 'app/utils/word-count.ts' }],
    expected: {
      be: [true, `${outsideBe('server/utils/word-count.ts')} (renamed to app/utils/word-count.ts)`],
      fe: [true, outsideFe('app/utils/word-count.ts')],
      e2e: [true, `${outsideE2e('server/utils/word-count.ts')} (renamed to app/utils/word-count.ts)`],
    },
  },
  {
    name: 'a rename inside a skip folder still skips',
    changed: [{ from: 'app/utils/old.ts', to: 'app/utils/new.ts' }],
    expected: {
      be: [false, BE_RULE],
      fe: [true, `${outsideFe('app/utils/old.ts')} (renamed to app/utils/new.ts)`],
      e2e: [true, `${outsideE2e('app/utils/old.ts')} (renamed to app/utils/new.ts)`],
    },
  },
  {
    name: 'a doc renamed to a source file: the new path forces e2e',
    changed: [{ from: 'docs/notes.md', to: 'app/utils/notes.ts' }],
    expected: {
      be: [true, `${outsideBe('docs/notes.md')} (renamed to app/utils/notes.ts)`],
      fe: [true, `${outsideFe('docs/notes.md')} (renamed to app/utils/notes.ts)`],
      e2e: [true, outsideE2e('app/utils/notes.ts')],
    },
  },
  {
    name: 'a leading ./ is the same path',
    changed: ['./app/pages/index.vue'],
    expected: {
      be: [false, BE_RULE],
      fe: [true, outsideFe('app/pages/index.vue')],
      e2e: [true, outsideE2e('app/pages/index.vue')],
    },
  },
  ...['app/../server/services/note.service.ts', '/Users/me/stubapp/app/pages/index.vue', '../app/pages/index.vue', 'app//pages/index.vue', 'app\\pages\\index.vue', 'bin/check.ts ', ' docs/setup.md', ''].map(file => ({
    name: `a path that is not repo-relative runs every suite: "${file}"`,
    changed: [file] as ChangedFile[],
    expected: {
      be: [true, `"${file}" is no repo-relative path`],
      fe: [true, `"${file}" is no repo-relative path`],
      e2e: [true, `"${file}" is no repo-relative path`],
    } satisfies Expected,
  })),
]

describe('decideSuites', () => {
  it.each(CASES)('$name', ({ changed, expected }) => {
    const decisions = decideSuites(changed)
    expect(decisions.map(d => d.suite)).toEqual(['unit', 'check', 'be', 'fe', 'e2e'])
    const [unit, check, be, fe, e2e] = decisions
    expect(unit).toEqual({ suite: 'unit', run: true, reason: 'never skipped' })
    expect(check).toEqual({ suite: 'check', run: true, reason: 'never skipped' })
    expect([be!.run, be!.reason]).toEqual(expected.be)
    expect([fe!.run, fe!.reason]).toEqual(expected.fe)
    expect([e2e!.run, e2e!.reason]).toEqual(expected.e2e)
  })

  it('runs every suite for an empty list', () => {
    expect(decideSuites([])).toEqual([
      { suite: 'unit', run: true, reason: 'never skipped' },
      { suite: 'check', run: true, reason: 'never skipped' },
      { suite: 'be', run: true, reason: 'no changed files, so nothing proves a skip' },
      { suite: 'fe', run: true, reason: 'no changed files, so nothing proves a skip' },
      { suite: 'e2e', run: true, reason: 'no changed files, so nothing proves a skip' },
    ])
  })

  it('never skips unit or check, whatever changed', () => {
    for (const { changed } of CASES) {
      const bySuite = Object.fromEntries(decideSuites(changed).map(d => [d.suite, d]))
      expect(bySuite.unit!.run).toBe(true)
      expect(bySuite.check!.run).toBe(true)
    }
  })

  it('gives every answer a reason', () => {
    for (const { changed } of CASES) {
      for (const decision of decideSuites(changed))
        expect(decision.reason).not.toBe('')
    }
  })

  it('reads the lists it is given, not the shipped ones', () => {
    const rules = { vitestConfigFiles: [], frontendServerFolders: [], frontendServerFiles: ['server/utils/only.ts'], e2eRunnerScripts: [], e2eBinFiles: [] }
    const skipped = (changed: ChangedFile[]) => decideSuites(changed, rules).filter(d => !d.run).map(d => d.suite)
    expect(skipped(['layers/ui/nuxt.config.ts'])).toEqual(['be'])
    expect(skipped(['server/types/notes/get.ts'])).toEqual(['fe'])
    expect(skipped(['server/utils/only.ts'])).toEqual([])
    expect(skipped(['bin/test-e2e.ts'])).toEqual(['e2e'])
  })

  it('answers for the sweep\'s suites, in the sweep\'s order', () => {
    expect([...SUITE_NAMES]).toEqual(SUITES.map(s => s.name))
  })
})

describe('forcedBy', () => {
  it('is null exactly where a rule allows the skip', () => {
    const skippable = (file: string) => SUITE_NAMES.filter(suite => forcedBy(suite, file) === null)
    expect(skippable('app/pages/index.vue')).toEqual(['be'])
    expect(skippable('server/services/note.service.ts')).toEqual(['fe'])
    expect(skippable('docs/setup.md')).toEqual(['e2e'])
    expect(skippable('bin/check.ts')).toEqual(['e2e'])
    expect(skippable('shared/note.ts')).toEqual([])
    // A doc inside another suite's skip folder is skippable for both.
    expect(skippable('server/database/README.md')).toEqual(['fe', 'e2e'])
    expect(skippable('layers/ui/README.md')).toEqual(['be', 'e2e'])
  })

  it('names every listed path as one that forces its suite', () => {
    for (const suite of SKIPPABLE_SUITES) {
      for (const { list, names, forces } of SUITE_RULES[suite].carveOuts) {
        for (const entry of SELECTION_RULES[list]) {
          const file = names === 'folder' ? `${entry}/any-file.ts` : entry
          expect(forcedBy(suite, file), file).toBe(`${file} ${forces}`)
        }
      }
    }
  })

  it('forces a listed path whatever it is: a list entry wins over the doc rule', () => {
    const rules = { ...SELECTION_RULES, e2eBinFiles: ['bin/notes.md'] }
    expect(forcedBy('e2e', 'bin/notes.md', rules)).toBe('bin/notes.md is a file the E2E runner loads')
    expect(forcedBy('e2e', 'bin/other.md', rules)).toBeNull()
  })
})

describe('SUITE_RULES', () => {
  it('has a rule for each skippable suite, and none for a suite that always runs', () => {
    const ruled: readonly string[] = SKIPPABLE_SUITES
    expect(SUITE_NAMES.filter(suite => SUITE_RULES[suite] !== null)).toEqual(SUITE_NAMES.filter(suite => ruled.includes(suite)))
  })

  it('reads every list of the rules through one carve-out', () => {
    // A list no carve-out names is one the proof never checks.
    const read = SKIPPABLE_SUITES.flatMap(suite => SUITE_RULES[suite].carveOuts.map(carveOut => carveOut.list))
    expect([...read].sort()).toEqual(Object.keys(SELECTION_RULES).sort())
  })

  it('starts a runner only at lists of files', () => {
    for (const suite of SKIPPABLE_SUITES) {
      for (const carveOut of SUITE_RULES[suite].carveOuts.filter(c => c.runner !== undefined))
        expect(carveOut.names, carveOut.list).toBe('file')
    }
  })
})

describe('the lists the stub starts with', () => {
  it('names no server file the frontend reads: the wire types and the schemas they name are folders', () => {
    expect(SELECTION_RULES.frontendServerFiles).toEqual([])
    expect(SELECTION_RULES.frontendServerFolders).toEqual(['server/schemas', 'server/types'])
  })
})
