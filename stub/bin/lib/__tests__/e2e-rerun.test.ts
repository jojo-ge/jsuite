import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { e2eJudgedArgs, e2eReportArgs, e2eRerunArgs, isFilteredE2eRun, JSON_OUTPUT_ENV, playwrightErrorReason, playwrightFileResults, runPlaywrightSuite, specFileFilter } from '../e2e-rerun.js'
import { RERUN_LIMIT, RERUN_MARKER } from '../rerun-verdicts.js'

const child = vi.hoisted(() => ({
  spawnSync: vi.fn<(cmd: string, args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv }) => { status: number | null }>(),
}))

vi.mock('node:child_process', () => ({ spawnSync: child.spawnSync }))

const ROOT = '/repo'
const RUN_ROOT = `${ROOT}/test/playwright`

/** A Playwright JSON report: one top-level suite per file, `ok` per spec. */
function pwReport(files: Record<string, boolean[]>, errors: unknown[] = []) {
  return {
    config: { rootDir: RUN_ROOT },
    suites: Object.entries(files).map(([file, oks]) => ({
      title: file,
      file,
      specs: [],
      suites: [{ title: 'describe', file, specs: oks.map((ok, i) => ({ title: `t${i}`, ok, tests: [] })) }],
    })),
    errors,
    stats: {},
  }
}

describe('isFilteredE2eRun', () => {
  it('judges only a run of every test', () => {
    expect(isFilteredE2eRun([])).toBe(false)
    expect(isFilteredE2eRun(['--headed'])).toBe(false)
    expect(isFilteredE2eRun(['--workers', '2'])).toBe(false)
    expect(isFilteredE2eRun(['--reporter=line'])).toBe(false)
  })

  it('runs a spec filter, a grep, a shard or --last-failed once', () => {
    expect(isFilteredE2eRun(['notes/edit.spec.ts'])).toBe(true)
    expect(isFilteredE2eRun(['--grep', 'welcome'])).toBe(true)
    expect(isFilteredE2eRun(['-g', 'welcome'])).toBe(true)
    expect(isFilteredE2eRun(['--shard=1/3'])).toBe(true)
    expect(isFilteredE2eRun(['--last-failed'])).toBe(true)
  })

  it('runs a --project filter once', () => {
    expect(isFilteredE2eRun(['--project=chromium-notes'])).toBe(true)
    expect(isFilteredE2eRun(['--project', 'webkit-notes'])).toBe(true)
  })

  it('runs a list, and an interactive run, once', () => {
    expect(isFilteredE2eRun(['--list'])).toBe(true)
    expect(isFilteredE2eRun(['--ui'])).toBe(true)
    expect(isFilteredE2eRun(['--debug'])).toBe(true)
    expect(isFilteredE2eRun(['--debug=inspector'])).toBe(true)
  })
})

describe('specFileFilter', () => {
  it('pins both ends and escapes every regex character', () => {
    expect(specFileFilter('test/playwright/notes/a.spec.ts')).toBe('/test/playwright/notes/a\\.spec\\.ts$')
  })

  it('matches its own file and no file that only contains or resembles it', () => {
    const re = new RegExp(specFileFilter('test/playwright/notes/a.spec.ts'), 'gi')
    const test = (p: string) => {
      re.lastIndex = 0
      return re.test(p)
    }
    expect(test('/repo/test/playwright/notes/a.spec.ts')).toBe(true)
    expect(test('/repo/test/playwright/mynotes/a.spec.ts')).toBe(false)
    expect(test('/repo/test/playwright/notes/a-spec-ts')).toBe(false)
    expect(test('/repo/test/playwright/notes/a.spec.tsx')).toBe(false)
  })

  it('never reads as a /regex/ literal or a file:line location', () => {
    const filter = specFileFilter('test/playwright/x.spec.ts')
    expect(filter).not.toMatch(/^\/.*\/[gi]*$/)
    expect(filter).not.toMatch(/:\d+$/)
  })
})

describe('e2eReportArgs, e2eJudgedArgs and e2eRerunArgs', () => {
  it('keeps the config\'s console reporter and adds JSON', () => {
    expect(e2eReportArgs(false)).toEqual(['--reporter=list,json'])
    expect(e2eReportArgs(true)).toEqual(['--reporter=github,json'])
  })

  // The config's `retries: 2` under CI never stacks on the judge.
  it('turns Playwright\'s retries off in a judged run, with CI set or not', () => {
    expect(e2eJudgedArgs(false)).toEqual(['--retries=0', '--reporter=list,json'])
    expect(e2eJudgedArgs(true)).toEqual(['--retries=0', '--reporter=github,json'])
  })

  // The rerun's own output directory: the full run's screenshots stay in `test-results/`.
  it('reruns the full run\'s arguments on one worker, into its own output directory, then one exact filter per file', () => {
    expect(e2eRerunArgs(['--headed'], ['test/playwright/a.spec.ts', 'test/playwright/b.spec.ts'], false)).toEqual([
      '--headed',
      '--workers=1',
      '--output=.cache/e2e-rerun/rerun-results',
      '--retries=0',
      '--reporter=list,json',
      '/test/playwright/a\\.spec\\.ts$',
      '/test/playwright/b\\.spec\\.ts$',
    ])
  })
})

describe('playwrightFileResults', () => {
  it('names each file relative to the run\'s checkout, failed when any nested spec is not ok', () => {
    expect(playwrightFileResults(pwReport({ 'notes/a.spec.ts': [true, false], 'home/b.spec.ts': [true, true] }), ROOT)).toEqual([
      { file: 'test/playwright/notes/a.spec.ts', failed: true },
      { file: 'test/playwright/home/b.spec.ts', failed: false },
    ])
  })

  it('keeps a file outside the checkout absolute', () => {
    expect(playwrightFileResults(pwReport({ 'a.spec.ts': [true] }), '/elsewhere')).toEqual([{ file: `${RUN_ROOT}/a.spec.ts`, failed: false }])
  })

  it('reads specs at the top of a file as well as in its describes', () => {
    const report = { config: { rootDir: RUN_ROOT }, suites: [{ file: 'a.spec.ts', specs: [{ ok: false }] }] }
    expect(playwrightFileResults(report, ROOT)).toEqual([{ file: 'test/playwright/a.spec.ts', failed: true }])
  })

  it('counts a spec with no ok flag as failed: a doubt fails', () => {
    const report = { config: { rootDir: RUN_ROOT }, suites: [{ file: 'a.spec.ts', specs: [{}] }] }
    expect(playwrightFileResults(report, ROOT)?.[0]?.failed).toBe(true)
  })

  it('skips a file with no spec and a malformed suite', () => {
    const report = { config: { rootDir: RUN_ROOT }, suites: [{ file: 'empty.spec.ts', specs: [] }, null, { specs: [{ ok: true }] }, 'x'] }
    expect(playwrightFileResults(report, ROOT)).toEqual([])
  })

  it('is null when there is no report to read', () => {
    expect(playwrightFileResults(null, ROOT)).toBeNull()
    expect(playwrightFileResults('not json', ROOT)).toBeNull()
    expect(playwrightFileResults({ suites: [] }, ROOT)).toBeNull()
    expect(playwrightFileResults({ config: { rootDir: RUN_ROOT }, suites: 'nope' }, ROOT)).toBeNull()
  })
})

describe('playwrightErrorReason', () => {
  it('is null when nothing outside the tests failed, or when there is no report', () => {
    expect(playwrightErrorReason(1, pwReport({}))).toBeNull()
    expect(playwrightErrorReason(1, null)).toBeNull()
  })

  it('keeps the code for an error outside any test, naming the first', () => {
    const reason = playwrightErrorReason(1, pwReport({}, [{ message: 'Error: global setup failed\n    at x' }, { message: 'two' }]))
    expect(reason).toContain('exited 1 with 2 error(s) outside any test (Error: global setup failed)')
  })

  it('treats a report without an errors list as a doubt', () => {
    expect(playwrightErrorReason(1, { config: { rootDir: RUN_ROOT }, suites: [] })).toContain('no errors list')
  })
})

describe('runPlaywrightSuite', () => {
  let dir: string
  /** One per spawn, in order: the exit status and the report it writes, if any. */
  let runs: { status: number, report?: unknown }[]

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-rerun-'))
    runs = []
    child.spawnSync.mockReset()
    child.spawnSync.mockImplementation((_cmd, _args, opts) => {
      const next = runs.shift()
      if (!next)
        throw new Error('an unexpected Playwright run')
      const file = opts.env[JSON_OUTPUT_ENV]
      if (file && next.report !== undefined) {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, JSON.stringify(next.report))
      }
      return { status: next.status }
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const opts = (args: string[] = []) => ({ runDir: ROOT, reportRoot: dir, args, env: { PW_PORT: '4000' } })
  const playwrightArgs = (i: number) => child.spawnSync.mock.calls[i]![1]
  const printed = () => vi.mocked(console.log).mock.calls.map(c => String(c[0])).join('\n')

  it('runs a filtered run once, as given, with no report, and returns its code', async () => {
    runs = [{ status: 1 }]
    const result = await runPlaywrightSuite(opts(['notes/a.spec.ts']))

    expect(result).toEqual({ code: 1, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
    expect(playwrightArgs(0)).toEqual(['exec', 'playwright', 'test', 'notes/a.spec.ts'])
    expect(child.spawnSync.mock.calls[0]![2].env[JSON_OUTPUT_ENV]).toBeUndefined()
  })

  it('passes a full run that passed, after one run with a JSON report', async () => {
    runs = [{ status: 0, report: pwReport({ 'a.spec.ts': [true] }) }]
    expect(await runPlaywrightSuite(opts())).toEqual({ code: 0, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
    expect(playwrightArgs(0)).toEqual(['exec', 'playwright', 'test', '--retries=0', '--reporter=list,json'])
    expect(child.spawnSync.mock.calls[0]![2].env[JSON_OUTPUT_ENV]).toBe(path.join(dir, '.cache/e2e-rerun/e2e-full.json'))
    expect(child.spawnSync.mock.calls[0]![2].cwd).toBe(ROOT)
  })

  it('forgives a file that failed in the full run and passed alone', async () => {
    runs = [
      { status: 1, report: pwReport({ 'notes/a.spec.ts': [false], 'home/b.spec.ts': [true] }) },
      { status: 0, report: pwReport({ 'notes/a.spec.ts': [true] }) },
    ]
    const result = await runPlaywrightSuite(opts())

    expect(result).toEqual({ code: 0, verdicts: [{ file: 'test/playwright/notes/a.spec.ts', verdict: 'passed alone' }] })
    expect(playwrightArgs(1)).toEqual(['exec', 'playwright', 'test', '--workers=1', '--output=.cache/e2e-rerun/rerun-results', '--retries=0', '--reporter=list,json', '/test/playwright/notes/a\\.spec\\.ts$'])
    expect(child.spawnSync.mock.calls[1]![2].env[JSON_OUTPUT_ENV]).toBe(path.join(dir, '.cache/e2e-rerun/e2e-rerun.json'))
    expect(printed()).toContain(RERUN_MARKER)
    expect(printed()).toContain('  passed alone  test/playwright/notes/a.spec.ts  (load flake)')
  })

  it('fails the run for a file that failed alone', async () => {
    runs = [
      { status: 1, report: pwReport({ 'notes/a.spec.ts': [false], 'notes/c.spec.ts': [false] }) },
      { status: 1, report: pwReport({ 'notes/a.spec.ts': [false], 'notes/c.spec.ts': [true] }) },
    ]
    const result = await runPlaywrightSuite(opts())

    expect(result.code).toBe(1)
    expect(result.verdicts).toEqual([
      { file: 'test/playwright/notes/a.spec.ts', verdict: 'failed alone' },
      { file: 'test/playwright/notes/c.spec.ts', verdict: 'passed alone' },
    ])
    expect(printed()).toContain('  failed alone  test/playwright/notes/a.spec.ts')
  })

  it('reads a file the rerun report does not name as failed alone', async () => {
    runs = [
      { status: 1, report: pwReport({ 'a.spec.ts': [false] }) },
      { status: 1 },
    ]
    expect((await runPlaywrightSuite(opts())).verdicts).toEqual([{ file: 'test/playwright/a.spec.ts', verdict: 'failed alone' }])
  })

  it('fails a rerun that exits non-zero although every file passed alone', async () => {
    runs = [
      { status: 1, report: pwReport({ 'a.spec.ts': [false] }) },
      { status: 1, report: pwReport({ 'a.spec.ts': [true] }) },
    ]
    expect((await runPlaywrightSuite(opts())).code).toBe(1)
  })

  it('keeps the full run\'s code with no rerun when it wrote no report', async () => {
    runs = [{ status: 2 }]
    expect(await runPlaywrightSuite(opts())).toEqual({ code: 2, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
  })

  it('keeps the full run\'s code with no rerun for an error outside any test', async () => {
    runs = [{ status: 1, report: pwReport({ 'a.spec.ts': [false] }, [{ message: 'worker crashed' }]) }]
    expect(await runPlaywrightSuite(opts())).toEqual({ code: 1, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
  })

  it('keeps the full run\'s code with no rerun above RERUN_LIMIT failed files', async () => {
    const files = Object.fromEntries(Array.from({ length: RERUN_LIMIT + 1 }, (_, i) => [`f${i}.spec.ts`, [false]]))
    runs = [{ status: 1, report: pwReport(files) }]
    expect(await runPlaywrightSuite(opts())).toEqual({ code: 1, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
  })

  it('clears an old report first, so a run that writes none is not judged by it', async () => {
    const stale = path.join(dir, '.cache/e2e-rerun/e2e-full.json')
    fs.mkdirSync(path.dirname(stale), { recursive: true })
    fs.writeFileSync(stale, JSON.stringify(pwReport({ 'a.spec.ts': [false] })))
    runs = [{ status: 1 }]
    expect(await runPlaywrightSuite(opts())).toEqual({ code: 1, verdicts: [] })
    expect(child.spawnSync).toHaveBeenCalledTimes(1)
  })
})
