import type { VitestSuite } from '../vitest-rerun.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HUNG_EXIT } from '../hung-suite.js'
import { RERUN_MARKER } from '../rerun-verdicts.js'
import { HUNG_NOT_JUDGED, runVitestSuite, unhandledRecordPath } from '../vitest-rerun.js'

/**
 * The judged vitest run of `bin/test-be` and `bin/test-fe`, over a stand-in for
 * the container: each run is one entry of `runs`, which names its exit code and
 * the reports it writes where the container would, under the checkout.
 */

interface FakeRun {
  code: number
  /** The files of the JSON report, as vitest names them in the container. */
  files?: { name: string, status: string }[]
  /** The count `unhandled-errors-reporter.ts` records; left out, it writes no record. */
  unhandled?: number
}

let projectDir: string
let runs: FakeRun[]
let calls: string[][]
let printed: string[]

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-vitest-suite-'))
  runs = []
  calls = []
  printed = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line))
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(projectDir, { recursive: true, force: true })
})

function reportOf(args: readonly string[]): string | null {
  const flag = args.find(a => a.startsWith('--outputFile.json='))
  return flag ? flag.slice('--outputFile.json='.length) : null
}

async function fakeRun(args: readonly string[]): Promise<number> {
  calls.push([...args])
  const next = runs.shift()
  if (!next)
    throw new Error('an unexpected vitest run')
  const report = reportOf(args)
  if (report && next.files) {
    const file = path.join(projectDir, report)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ testResults: next.files }))
  }
  if (report && next.unhandled !== undefined)
    fs.writeFileSync(path.join(projectDir, unhandledRecordPath(report)), JSON.stringify({ unhandledErrors: next.unhandled }))
  return next.code
}

const ARGS = ['--project', 'server']
const suite = (over: Partial<VitestSuite> = {}): VitestSuite => ({ label: 'be', vitestArgs: ARGS, filtered: false, projectDir, run: fakeRun, ...over })
const failed = (file: string) => ({ name: `/app/${file}`, status: 'failed' })
const passed = (file: string) => ({ name: `/app/${file}`, status: 'passed' })

describe('runVitestSuite', () => {
  it('runs a filtered run once, as given, with no report, and returns its code', async () => {
    runs = [{ code: 1 }]
    expect(await runVitestSuite(suite({ vitestArgs: [...ARGS, 'test/server/a.test.ts'], filtered: true }))).toBe(1)
    expect(calls).toEqual([[...ARGS, 'test/server/a.test.ts']])
  })

  it('runs a full run with its JSON report, and passes when it passes', async () => {
    runs = [{ code: 0, files: [passed('test/server/a.test.ts')], unhandled: 0 }]
    expect(await runVitestSuite(suite())).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slice(0, 2)).toEqual(ARGS)
    expect(reportOf(calls[0]!)).toBe('.cache/vitest-rerun/be-full.json')
  })

  it('reruns a failed full run\'s failed files alone, and forgives one that passed alone', async () => {
    runs = [
      { code: 1, files: [failed('test/server/a.test.ts'), passed('test/server/b.test.ts')], unhandled: 0 },
      { code: 0, files: [passed('test/server/a.test.ts')], unhandled: 0 },
    ]
    expect(await runVitestSuite(suite())).toBe(0)
    expect(calls[1]).toEqual(expect.arrayContaining(['--no-file-parallelism', 'test/server/a.test.ts']))
    expect(reportOf(calls[1]!)).toBe('.cache/vitest-rerun/be-rerun.json')
    expect(printed.join('\n')).toContain(RERUN_MARKER)
    expect(printed.join('\n')).toContain('passed alone  test/server/a.test.ts  (load flake)')
  })

  it('fails the run for a file that failed alone', async () => {
    runs = [
      { code: 1, files: [failed('test/server/a.test.ts')], unhandled: 0 },
      { code: 1, files: [failed('test/server/a.test.ts')], unhandled: 0 },
    ]
    expect(await runVitestSuite(suite())).toBe(1)
    expect(printed.join('\n')).toContain('failed alone  test/server/a.test.ts')
  })

  it('keeps the full run\'s code with no rerun when it had an unhandled error, or wrote no record of them', async () => {
    runs = [{ code: 1, files: [failed('test/server/a.test.ts')], unhandled: 1 }]
    expect(await runVitestSuite(suite())).toBe(1)
    runs = [{ code: 3, files: [failed('test/server/a.test.ts')] }]
    expect(await runVitestSuite(suite())).toBe(3)
    expect(calls).toHaveLength(2)
  })

  it('judges no run that hung: no rerun, and the hung code', async () => {
    runs = [{ code: HUNG_EXIT }]
    expect(await runVitestSuite(suite())).toBe(HUNG_EXIT)
    expect(calls).toHaveLength(1)
    expect(printed.join('\n')).toContain(HUNG_NOT_JUDGED)
  })

  it('ends with the hung code when the rerun hung', async () => {
    runs = [
      { code: 1, files: [failed('test/server/a.test.ts')], unhandled: 0 },
      { code: HUNG_EXIT },
    ]
    expect(await runVitestSuite(suite())).toBe(HUNG_EXIT)
  })

  it('clears the reports of the run before, so a run that writes none is not judged by them', async () => {
    runs = [
      { code: 1, files: [failed('test/server/a.test.ts')], unhandled: 0 },
      { code: 0, files: [passed('test/server/a.test.ts')], unhandled: 0 },
    ]
    await runVitestSuite(suite())
    runs = [{ code: 1 }]
    expect(await runVitestSuite(suite())).toBe(1)
    expect(calls).toHaveLength(3)
  })
})
