import type { ChangeScan } from '../changed-files.js'
import type { SweepPlan } from '../verification-sweep.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { formatVerdicts, RERUN_MARKER } from '../rerun-verdicts.js'
import { HUNG_EXIT, hungLine } from '../hung-suite.js'
import { SUITE_NAMES } from '../suite-selection.js'
import { besideEnv, describeStages, extractFailures, failedNames, FALLBACK_TAIL_LINES, needsChangeScan, ownHang, parseSweepArgs, planStages, planSweep, rerunCommand, rerunVerdicts, selectionNotice, STAGES, SUITES, SWEEP_IDLE_MARGIN_MS, sweepExitCode, USAGE } from '../verification-sweep.js'

describe('parseSweepArgs', () => {
  it('defaults to every suite, failure lines only, quiet', () => {
    expect(parseSweepArgs([])).toEqual({ only: null, skip: [], all: false, since: null, details: false, verbose: false, serial: false, help: false })
  })

  it('reads --serial, and names it in --help', () => {
    expect(parseSweepArgs(['--serial']).serial).toBe(true)
    expect(USAGE).toContain('--serial')
  })

  it('reads --all and --since, spaced or inline', () => {
    expect(parseSweepArgs(['--all'])).toMatchObject({ all: true })
    expect(parseSweepArgs(['--since', 'proj/PROJ-1-x']).since).toBe('proj/PROJ-1-x')
    expect(parseSweepArgs(['--since=HEAD~3']).since).toBe('HEAD~3')
  })

  it('rejects --since with no ref, or with a flag where the ref goes', () => {
    expect(() => parseSweepArgs(['--since'])).toThrow(/--since needs a git ref/)
    expect(() => parseSweepArgs(['--since', '--all'])).toThrow(/--since needs a git ref/)
  })

  it('reads --only and --skip as comma lists, spaced or inline', () => {
    expect(parseSweepArgs(['--only', 'unit,be']).only).toEqual(['unit', 'be'])
    expect(parseSweepArgs(['--only=unit', '--only', 'fe']).only).toEqual(['unit', 'fe'])
    expect(parseSweepArgs(['--skip=e2e,check']).skip).toEqual(['e2e', 'check'])
  })

  it('reads the boolean flags', () => {
    const opts = parseSweepArgs(['--details', '--verbose', '--help'])
    expect(opts).toMatchObject({ details: true, verbose: true, help: true })
    expect(parseSweepArgs(['-h']).help).toBe(true)
  })

  it('rejects an unknown suite name, naming the suites', () => {
    expect(() => parseSweepArgs(['--only', 'backend'])).toThrow(/Unknown suite "backend".*unit, check, be, fe, e2e/)
  })

  it('rejects a list flag with no value', () => {
    expect(() => parseSweepArgs(['--skip'])).toThrow(/--skip needs a comma-separated list/)
  })

  it('rejects --all together with --only, in either order', () => {
    expect(() => parseSweepArgs(['--all', '--only', 'fe'])).toThrow('--all and --only cannot be combined')
    expect(() => parseSweepArgs(['--only=fe', '--all'])).toThrow('--all and --only cannot be combined')
  })

  it('rejects an unknown flag and prints the usage', () => {
    expect(() => parseSweepArgs(['--fast'])).toThrow(/Unknown argument "--fast"[\s\S]*Usage: \.\/stubapp verification-sweep/)
    expect(() => parseSweepArgs(['--host-install'])).toThrow(/Unknown argument "--host-install"/)
  })
})

describe('SUITES', () => {
  it('runs the five suites, container suites before the host E2E run, and no backup suite', () => {
    expect(SUITES.map(s => s.name)).toEqual(['unit', 'check', 'be', 'fe', 'e2e'])
    expect(SUITES.map(s => s.script)).toEqual(['test-unit.ts', 'check.ts', 'test-be.ts', 'test-fe.ts', 'test-e2e.ts'])
  })

  it('runs the suites the selector decides for, in the same order', () => {
    expect(SUITES.map(s => s.name)).toEqual([...SUITE_NAMES])
  })

  it('names a script that is there for each suite', () => {
    const binDir = fileURLToPath(new URL('../..', import.meta.url))
    for (const suite of SUITES)
      expect(fs.existsSync(path.join(binDir, suite.script)), suite.script).toBe(true)
  })
})

describe('besideEnv', () => {
  const suite = (name: string) => SUITES.find(s => s.name === name)!

  it('gives fe three workers while it runs beside another suite', () => {
    expect(besideEnv(suite('fe'), true, {})).toEqual({ VITEST_MAX_WORKERS: '3' })
  })

  it('leaves fe its config\'s workers when it runs alone', () => {
    expect(besideEnv(suite('fe'), false, {})).toEqual({})
  })

  it('keeps a count that the caller set in the shell', () => {
    expect(besideEnv(suite('fe'), true, { VITEST_MAX_WORKERS: '5' })).toEqual({ VITEST_MAX_WORKERS: '5' })
  })

  it('adds nothing for another suite', () => {
    for (const name of ['unit', 'check', 'be', 'e2e'])
      expect(besideEnv(suite(name), true, {})).toEqual({})
  })
})

describe('planStages', () => {
  const names = (stages: readonly (readonly (readonly { name: string }[])[])[]): string[][][] => stages.map(stage => stage.map(lane => lane.map(s => s.name)))
  const pick = (...wanted: string[]) => SUITES.filter(s => wanted.includes(s.name))

  it('puts every suite in exactly one lane', () => {
    expect(STAGES.flat(2).toSorted()).toEqual(SUITES.map(s => s.name).toSorted())
  })

  it('runs unit then check alone, then fe, be and e2e side by side', () => {
    expect(names(planStages(SUITES, false))).toEqual([[['unit', 'check']], [['fe'], ['be'], ['e2e']]])
  })

  it('starts no suite beside check, which writes the .nuxt/ tsconfig files the vitest suites read', () => {
    const stage = STAGES.find(s => s.flat().includes('check'))!
    expect(stage).toHaveLength(1)
    // unit reads them too, so it ends before check starts.
    expect(stage[0]!.indexOf('unit')).toBeLessThan(stage[0]!.indexOf('check'))
  })

  it('leaves out a lane and a stage with no selected suite', () => {
    expect(names(planStages(pick('unit', 'check', 'e2e'), false))).toEqual([[['unit', 'check']], [['e2e']]])
    expect(names(planStages(pick('be', 'fe'), false))).toEqual([[['fe'], ['be']]])
    expect(planStages([], false)).toEqual([])
  })

  it('gives one lane in sweep order under --serial', () => {
    expect(names(planStages(SUITES, true))).toEqual([[['unit', 'check', 'be', 'fe', 'e2e']]])
    expect(planStages([], true)).toEqual([])
  })

  it('says the stages in words', () => {
    expect(describeStages(planStages(SUITES, false))).toBe('unit then check, then fe | be | e2e')
    expect(USAGE).toContain('unit then check, then fe | be | e2e')
  })
})

describe('extractFailures: vitest', () => {
  const output = [
    ' ✓ bin/lib/__tests__/stack.test.ts (12 tests) 20ms',
    ' ❯ test/server/services/note.service.test.ts (3 tests | 2 failed) 120ms',
    '   × NoteService > create > rejects an empty title 5ms',
    '     → expected 400 to be 201',
    '   × NoteService > list > pages 4ms',
    '',
    '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯',
    '',
    ' FAIL  test/server/services/note.service.test.ts > NoteService > create > rejects an empty title',
    'AssertionError: expected 400 to be 201 // Object.is equality',
    '',
    '- Expected',
    '+ Received',
    '',
    ' ❯ test/server/services/note.service.test.ts:42:5',
    '',
    '⎯⎯⎯⎯⎯⎯⎯[1/2]⎯',
    '',
    ' FAIL  test/server/services/note.service.test.ts > NoteService > list > pages',
    'Error: Hook timed out in 10000ms.',
    '',
    '⎯⎯⎯⎯⎯⎯⎯[2/2]⎯',
    '',
    ' Test Files  1 failed | 15 passed (16)',
    '      Tests  2 failed | 200 passed (202)',
    '   Start at  10:00:00',
    '   Duration  12.34s',
    '',
    '  × Exited with code 1 (13.0s)',
  ].join('\n')

  it('names each failing test once, with its one-line reason, then the counts', () => {
    expect(extractFailures('vitest', output)).toEqual([
      'FAIL  test/server/services/note.service.test.ts > NoteService > create > rejects an empty title',
      '    AssertionError: expected 400 to be 201 // Object.is equality',
      'FAIL  test/server/services/note.service.test.ts > NoteService > list > pages',
      '    Error: Hook timed out in 10000ms.',
      'Test Files  1 failed | 15 passed (16)',
      'Tests  2 failed | 200 passed (202)',
    ])
  })

  it('names a file that failed to collect', () => {
    const collect = [
      '⎯⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯',
      ' FAIL  test/unit/foo.test.ts [ test/unit/foo.test.ts ]',
      'Error: Cannot find module \'./missing.js\'',
      ' Test Files  1 failed (1)',
      '      Tests  no tests',
    ].join('\n')
    expect(extractFailures('vitest', collect)).toEqual([
      'FAIL  test/unit/foo.test.ts [ test/unit/foo.test.ts ]',
      '    Error: Cannot find module \'./missing.js\'',
      'Test Files  1 failed (1)',
    ])
  })

  it('reads through colour codes', () => {
    const coloured = '\x1B[41m FAIL \x1B[49m test/a.test.ts > x\n\x1B[31mAssertionError: nope\x1B[39m\n'
    expect(extractFailures('vitest', coloured)).toEqual(['FAIL  test/a.test.ts > x', '    AssertionError: nope'])
  })
})

describe('extractFailures: vitest after a rerun', () => {
  const firstPass = [
    ' FAIL  test/nuxt/a.test.ts > A > boots',
    'Error: Hook timed out in 10000ms.',
    ' FAIL  test/nuxt/b.test.ts > B > renders',
    'Error: Test timed out in 5000ms.',
    ' Test Files  2 failed | 250 passed (252)',
  ]
  const rerun = [
    `  * ${RERUN_MARKER}: 2 file(s), once, one at a time.`,
    ' FAIL  test/nuxt/b.test.ts > B > renders',
    'AssertionError: expected 1 to be 2',
    ' Test Files  1 failed | 1 passed (2)',
    '  * Verdicts, each failed file rerun alone:',
    ...formatVerdicts([
      { file: 'test/nuxt/a.test.ts', verdict: 'passed alone' },
      { file: 'test/nuxt/b.test.ts', verdict: 'failed alone' },
    ]),
    '  × 1 file(s) failed alone. 1 more passed alone (load flakes).',
  ]

  it('reads only the rerun: its failures, its counts, then one verdict per file', () => {
    expect(extractFailures('vitest', [...firstPass, ...rerun].join('\n'))).toEqual([
      'FAIL  test/nuxt/b.test.ts > B > renders',
      '    AssertionError: expected 1 to be 2',
      'Test Files  1 failed | 1 passed (2)',
      'failed alone  test/nuxt/b.test.ts',
      'passed alone  test/nuxt/a.test.ts  (load flake)',
    ])
  })

  it('reads the whole log when there was no rerun', () => {
    expect(extractFailures('vitest', firstPass.join('\n'))).toContain('FAIL  test/nuxt/a.test.ts > A > boots')
  })

  it('hands the verdicts back for the sweep to reprint, and none for a run without a rerun', () => {
    expect(rerunVerdicts('vitest', [...firstPass, ...rerun].join('\n'))).toEqual([
      { file: 'test/nuxt/b.test.ts', verdict: 'failed alone' },
      { file: 'test/nuxt/a.test.ts', verdict: 'passed alone' },
    ])
    expect(rerunVerdicts('vitest', firstPass.join('\n'))).toEqual([])
  })

  it('reads verdicts through colour codes, and only for vitest and playwright suites', () => {
    const coloured = `\x1B[36m*\x1B[39m \x1B[1m${RERUN_MARKER}\x1B[22m\n\x1B[33m  passed alone  test/server/x.test.ts  (load flake)\x1B[39m`
    expect(rerunVerdicts('vitest', coloured)).toEqual([{ file: 'test/server/x.test.ts', verdict: 'passed alone' }])
    expect(rerunVerdicts('check', coloured)).toEqual([])
    expect(rerunVerdicts('playwright', coloured)).toEqual([{ file: 'test/server/x.test.ts', verdict: 'passed alone' }])
  })
})

describe('extractFailures: check', () => {
  it('keeps type errors, lint problems under their file, and the guard\'s own line', () => {
    const output = [
      '  ● Checking the ADR register...',
      '  × [conflict-marker-guard] app/pages/index.vue:3 holds a merge-conflict marker',
      '/app/server/services/note.service.ts',
      '  12:3  error  Unexpected console statement  no-console',
      '  40:1  warning  Unused eslint-disable  eslint-comments/no-unused-disable',
      '',
      '✖ 2 problems (1 error, 1 warning)',
      'server/services/note.reads.ts(10,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
      'Found 1 error in server/services/note.reads.ts:10',
      '  × Exited with code 2 (1m)',
    ].join('\n')
    expect(extractFailures('check', output)).toEqual([
      '× [conflict-marker-guard] app/pages/index.vue:3 holds a merge-conflict marker',
      '/app/server/services/note.service.ts',
      '    12:3  error  Unexpected console statement  no-console',
      '    40:1  warning  Unused eslint-disable  eslint-comments/no-unused-disable',
      '✖ 2 problems (1 error, 1 warning)',
      'server/services/note.reads.ts(10,7): error TS2322: Type \'string\' is not assignable to type \'number\'.',
      'Found 1 error in server/services/note.reads.ts:10',
      '× Exited with code 2 (1m)',
    ])
  })

  it('does not print a file path that has no problems under it', () => {
    const output = 'app/pages/index.vue\nsrc/ok.ts\n  1:1  error  bad  rule\n'
    expect(extractFailures('check', output)).toEqual(['src/ok.ts', '    1:1  error  bad  rule'])
  })
})

describe('extractFailures: playwright', () => {
  it('keeps the failed and flaky lists from the summary, not the per-test ✘ lines', () => {
    const output = [
      '  ✘  12 [chromium] › notes.spec.ts:10:5 › creates a note (3.2s)',
      '  ✓  13 [chromium] › notes.spec.ts:30:5 › lists notes (1.2s)',
      '',
      '  1) [chromium] › notes.spec.ts:10:5 › creates a note ──────────',
      '',
      '    Error: expect(locator).toBeVisible() failed',
      '',
      '  1 failed',
      '    [chromium] › notes.spec.ts:10:5 › creates a note ───',
      '  1 flaky',
      '    [chromium] › note-page.spec.ts:5:3 › edits a note ───',
      '  45 passed (3.2m)',
      '    [chromium] › not part of any list',
    ].join('\n')
    expect(extractFailures('playwright', output)).toEqual([
      'Error: expect(locator).toBeVisible() failed',
      '1 failed',
      '    [chromium] › notes.spec.ts:10:5 › creates a note ───',
      '1 flaky',
      '    [chromium] › note-page.spec.ts:5:3 › edits a note ───',
    ])
  })

  it('keeps the dev server\'s own warnings when it never answered', () => {
    const output = [
      '[WebServer] > nuxt dev --port 59923',
      '[WebServer] WARN "marked" is imported by "server/utils/markdown.ts", but could not be resolved – treating it as an external dependency.',
      '[WebServer] ✔ Nuxt Nitro server built in 2446ms',
      'Error: Timed out waiting 180000ms from config.webServer.',
      '  × Playwright exited with code 1',
    ].join('\n')
    expect(extractFailures('playwright', output)).toEqual([
      '[WebServer] WARN "marked" is imported by "server/utils/markdown.ts", but could not be resolved – treating it as an external dependency.',
      'Error: Timed out waiting 180000ms from config.webServer.',
      '× Playwright exited with code 1',
    ])
  })

  it('drops the dev server\'s chatter once the run reached its summary', () => {
    const output = [
      '[WebServer]  ERROR  [nitro:error] Note not found',
      '[WebServer] [dev-errors]  WARN  could not write the log',
      '  1 failed',
      '    [chromium] › a.spec.ts:67:3 › one Enter press saves once',
      '  120 passed (5.8m)',
    ].join('\n')
    expect(extractFailures('playwright', output)).toEqual([
      '1 failed',
      '    [chromium] › a.spec.ts:67:3 › one Enter press saves once',
    ])
  })

  // A full bin/test-e2e that failed reruns its failed files alone.
  const pwFirstPass = [
    '  1 failed',
    '    [chromium] › a.spec.ts:10:5 › loads under load ───',
    '    [chromium] › b.spec.ts:4:3 › really broken ───',
    '  40 passed (4.0m)',
  ]
  const pwRerun = [
    `  * ${RERUN_MARKER}: 2 file(s), once, one at a time.`,
    '  1 failed',
    '    [chromium] › b.spec.ts:4:3 › really broken ───',
    '  1 passed (20.0s)',
    '',
    '  * Verdicts, each failed file rerun alone:',
    '  failed alone  test/playwright/b.spec.ts',
    '  passed alone  test/playwright/a.spec.ts  (load flake)',
    '',
    '  × 1 file(s) failed alone. 1 more passed alone (load flakes).',
    '  × Playwright exited with code 1',
  ]

  it('reads only the rerun: its failures, then one verdict per file', () => {
    expect(extractFailures('playwright', [...pwFirstPass, ...pwRerun].join('\n'))).toEqual([
      '1 failed',
      '    [chromium] › b.spec.ts:4:3 › really broken ───',
      'failed alone  test/playwright/b.spec.ts',
      'passed alone  test/playwright/a.spec.ts  (load flake)',
      '× 1 file(s) failed alone. 1 more passed alone (load flakes).',
      '× Playwright exited with code 1',
    ])
  })

  it('hands the E2E verdicts back for the sweep to reprint, and none without a rerun', () => {
    expect(rerunVerdicts('playwright', [...pwFirstPass, ...pwRerun].join('\n'))).toEqual([
      { file: 'test/playwright/b.spec.ts', verdict: 'failed alone' },
      { file: 'test/playwright/a.spec.ts', verdict: 'passed alone' },
    ])
    expect(rerunVerdicts('playwright', pwFirstPass.join('\n'))).toEqual([])
  })

  it('keeps the preflight\'s own failure line when no browser run happened', () => {
    const output = '  ● Checking the Playwright browsers this run launches...\n  × chromium is not installed. Run pnpm test:e2e:install.\n'
    expect(extractFailures('playwright', output)).toEqual(['× chromium is not installed. Run pnpm test:e2e:install.'])
  })
})

describe('extractFailures: fallback', () => {
  it('falls back to the last non-empty lines when no marker matches', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`)
    const out = extractFailures('vitest', `${lines.join('\n\n')}\n`)
    expect(out[0]).toBe(`(no failure markers found; the last ${FALLBACK_TAIL_LINES} line(s) of the log)`)
    expect(out).toHaveLength(FALLBACK_TAIL_LINES + 1)
    expect(out.at(-1)).toBe('line 50')
    expect(out[1]).toBe(`line ${50 - FALLBACK_TAIL_LINES + 1}`)
  })

  it('says so when the output was empty', () => {
    expect(extractFailures('check', '')).toEqual(['(no failure markers found; the last 0 line(s) of the log)'])
  })
})

describe('needsChangeScan', () => {
  it('reads git only when the selector may decide', () => {
    expect(needsChangeScan({ only: null, all: false })).toBe(true)
    expect(needsChangeScan({ only: null, all: true })).toBe(false)
    expect(needsChangeScan({ only: ['be'], all: false })).toBe(false)
  })
})

describe('planSweep', () => {
  const none = { only: null, skip: [], all: false }
  const scan = (over: Partial<Extract<ChangeScan, { ok: true }>> = {}): ChangeScan => ({
    ok: true,
    branch: 'tick/TICK-1-x',
    tipOf: [],
    defaultBranch: 'master',
    baseRef: 'master',
    base: '0123456789abcdef',
    files: ['server/services/a.service.ts'],
    ...over,
  })
  const runs = (plan: SweepPlan) => plan.fates.filter(f => f.run).map(f => f.suite.name)
  const skips = (plan: SweepPlan) => plan.fates.flatMap(f => f.run ? [] : [`${f.suite.name}:${f.by}`])

  it('skips what the selector allows for a backend-only change, each skip with its reason', () => {
    const plan = planSweep(none, scan())
    expect(plan.fullRun).toBeNull()
    expect(plan.mode).toBe('selected from 1 changed file(s) since the merge base with master (012345678)')
    expect(runs(plan)).toEqual(['unit', 'check', 'be', 'e2e'])
    expect(skips(plan)).toEqual(['fe:selector'])
    expect(plan.fates.find(f => f.suite.name === 'fe')?.reason).toMatch(/every changed file is under server\/ or test\/server\//)
    expect(plan.fates.find(f => f.suite.name === 'be')?.reason).toMatch(/server\/services\/a.service.ts is outside/)
  })

  it('skips the backend suite for a frontend-only change', () => {
    const plan = planSweep(none, scan({ files: ['layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue'] }))
    expect(runs(plan)).toEqual(['unit', 'check', 'fe', 'e2e'])
    expect(skips(plan)).toEqual(['be:selector'])
  })

  it('skips E2E for a docs-only change', () => {
    expect(skips(planSweep(none, scan({ files: ['docs/adr/README.md', 'CLAUDE.md'] })))).toEqual(['e2e:selector'])
  })

  it.each([
    ['--all is set', { ...none, all: true }, scan(), 'all', '--all is set'],
    ['the change list is empty', none, scan({ files: [] }), 'empty', 'nothing changed since the merge base with master (012345678)'],
    ['the branch is the default branch', none, scan({ branch: 'master' }), 'default-branch', 'the branch is the default branch, master'],
    ['the branch is an integration branch', none, scan({ branch: 'proj/PROJ-18-x' }), 'integration', 'proj/PROJ-18-x is an integration branch, whose tip gets the full run'],
    ['git failed', none, { ok: false, error: 'git merge-base master HEAD: fatal: bad' } as ChangeScan, 'git', 'git failed (git merge-base master HEAD: fatal: bad)'],
    ['git was not read', none, null, 'unread', 'the changed files were not read'],
  ] as const)('runs every suite and says why when %s', (_, opts, changes, kind, reason) => {
    const plan = planSweep(opts, changes)
    expect(plan.fullRun).toEqual({ kind, reason })
    expect(plan.mode).toBe(`every suite runs: ${reason}`)
    expect(runs(plan)).toEqual(SUITES.map(s => s.name))
  })

  it.each([
    ['the default branch', ['tick/TICK-9-y', 'master'], 'default-branch', 'the detached HEAD is the tip of the default branch, master'],
    ['an integration branch', ['tick/TICK-9-y', 'proj/PROJ-18-x'], 'integration', 'the detached HEAD is the tip of proj/PROJ-18-x, an integration branch, whose tip gets the full run'],
  ])('runs every suite on a detached HEAD at the tip of %s, even for a docs-only diff', (_, tipOf, kind, reason) => {
    const plan = planSweep(none, scan({ branch: null, tipOf, files: ['docs/adr/README.md'] }))
    expect(plan.fullRun).toEqual({ kind, reason })
    expect(runs(plan)).toEqual(SUITES.map(s => s.name))
  })

  it('selects on a detached HEAD at no default or integration tip', () => {
    expect(planSweep(none, scan({ branch: null })).fullRun).toBeNull()
    expect(planSweep(none, scan({ branch: null, tipOf: ['tick/TICK-9-y'] })).fullRun).toBeNull()
  })

  it('runs exactly the --only suites, in sweep order, with no selection', () => {
    const plan = planSweep({ ...none, only: ['e2e', 'fe'] }, null)
    expect(plan.fullRun).toBeNull()
    expect(runs(plan)).toEqual(['fe', 'e2e'])
    expect(skips(plan)).toEqual(['unit:only', 'check:only', 'be:only'])
  })

  it('applies --skip on top of the selection, of a full run and of --only', () => {
    expect(skips(planSweep({ ...none, skip: ['check'] }, scan()))).toEqual(['check:skip', 'fe:selector'])
    expect(skips(planSweep({ ...none, all: true, skip: ['e2e'] }, null))).toEqual(['e2e:skip'])
    expect(skips(planSweep({ ...none, only: ['unit', 'be'], skip: ['be'] }, null))).toEqual(['check:only', 'be:skip', 'fe:only', 'e2e:only'])
  })

  it('counts both paths of a rename', () => {
    expect(runs(planSweep(none, scan({ files: [{ from: 'server/a.ts', to: 'app/a.ts' }] })))).toEqual(['unit', 'check', 'be', 'fe', 'e2e'])
  })
})

describe('selectionNotice', () => {
  const plan = (fullRun: SweepPlan['fullRun']): SweepPlan => ({ mode: 'how the suites were chosen', fullRun, fates: [] })

  it('reports a selected run as info', () => {
    expect(selectionNotice(plan(null))).toEqual({ level: 'info', text: 'Selection: how the suites were chosen.' })
  })

  it('reports a full run the operator asked for as info, whatever its reason says', () => {
    expect(selectionNotice(plan({ kind: 'all', reason: 'reworded entirely' }))).toEqual({ level: 'info', text: 'Selection: how the suites were chosen.' })
  })

  it.each(['unread', 'git', 'default-branch', 'integration', 'empty'] as const)('warns when a %s full run forced selection off', (kind) => {
    expect(selectionNotice(plan({ kind, reason: '--all is set' }))).toEqual({ level: 'warn', text: 'Selection off, how the suites were chosen.' })
  })
})

describe('the hung report', () => {
  const [unit, check, be] = SUITES as [typeof SUITES[number], typeof SUITES[number], typeof SUITES[number]]
  const hung = { after: 'test/server/services/note.service.test.ts', idleMs: 600_000 }

  it('exits 0 when every suite passed and 1 when one failed', () => {
    expect(sweepExitCode([])).toBe(0)
    expect(sweepExitCode([{ code: 0 }, { code: 0 }])).toBe(0)
    expect(sweepExitCode([{ code: 0 }, { code: 2 }])).toBe(1)
  })

  it('exits with timeout(1)\'s code when a suite hung, beside a plain failure or not', () => {
    expect(sweepExitCode([{ code: 0 }, { code: HUNG_EXIT, hung }])).toBe(HUNG_EXIT)
    expect(sweepExitCode([{ code: 1 }, { code: HUNG_EXIT, hung }, { code: 0 }])).toBe(HUNG_EXIT)
    // The code alone does not make a hang: a suite may exit 124 by itself.
    expect(sweepExitCode([{ code: HUNG_EXIT }])).toBe(1)
  })

  it('marks the hung suite among the failed names', () => {
    expect(failedNames([{ suite: check }, { suite: be, hung }])).toBe('check, be (hung)')
    expect(failedNames([{ suite: unit }])).toBe('unit')
  })

  it('tells the operator the limit, the variable, the exit code and the rerun line in --help', () => {
    expect(USAGE).toContain('prints nothing for 10 minutes is hung')
    expect(USAGE).toContain('SUITE_IDLE_MIN=<minutes>')
    expect(USAGE).toContain('exits 124 when a suite hung')
    expect(USAGE).toContain('the last line is the command that reruns them')
    expect(USAGE).toContain('the machine\'s suite lock, then the slot\'s')
  })

  it('waits on a silent suite past the suites\' own watchdog, so theirs names the step first', () => {
    expect(SWEEP_IDLE_MARGIN_MS).toBeGreaterThan(10_000)
  })
})

describe('ownHang', () => {
  const line = `  \u00D7 be ${hungLine({ after: 'test/server/services/note.service.test.ts', idleMs: 6000 })}`

  it('reads where a suite\'s own watchdog stopped it', () => {
    expect(ownHang(HUNG_EXIT, `noise\n${line}\n  Its process group got SIGTERM, then SIGKILL.\n`)).toBe('test/server/services/note.service.test.ts')
    expect(ownHang(HUNG_EXIT, `\x1B[31m\u2716\x1B[39m \x1B[31mbe hung after starting "pnpm exec drizzle-kit push --force": it printed nothing for 10m00s and was killed\x1B[39m`))
      .toBe('starting "pnpm exec drizzle-kit push --force"')
  })

  it('is null for any other code, and for a 124 that names no hang', () => {
    expect(ownHang(1, line)).toBeNull()
    expect(ownHang(0, line)).toBeNull()
    expect(ownHang(HUNG_EXIT, 'exited 124 by itself\n')).toBeNull()
  })
})

describe('rerunCommand', () => {
  const suite = (name: string) => ({ suite: SUITES.find(s => s.name === name)! })

  it('is the command that reruns the failed suites, in sweep order, named by the app', () => {
    expect(rerunCommand('brain', [suite('be'), suite('fe'), suite('check')])).toBe('./brain verification-sweep --only check,be,fe')
    expect(rerunCommand('stubapp', [suite('e2e')])).toBe('./stubapp verification-sweep --only e2e')
  })

  it('names a suite once, and reads back as the --only it hands over', () => {
    const line = rerunCommand('brain', [suite('unit'), suite('unit'), suite('e2e')])
    expect(line).toBe('./brain verification-sweep --only unit,e2e')
    expect(parseSweepArgs(line.split(' ').slice(2)).only).toEqual(['unit', 'e2e'])
  })
})
