import { describe, expect, it } from 'vitest'
import { CONTAINER_ROOT, reportArgs, rerunArgs, UNHANDLED_ERRORS_REPORTER, unhandledErrorCount, unhandledErrorReason, unhandledRecordPath, vitestFileResults } from '../vitest-rerun.js'

function report(results: { name: string, status: string }[]) {
  return { success: false, testResults: results.map(r => ({ ...r, assertionResults: [], message: '' })) }
}

describe('vitestFileResults', () => {
  it('reads each file repo-relative to the container root, failed or passed', () => {
    expect(CONTAINER_ROOT).toBe('/app')
    expect(vitestFileResults(report([
      { name: '/app/test/nuxt/b.test.ts', status: 'failed' },
      { name: '/app/test/nuxt/ok.test.ts', status: 'passed' },
    ]))).toEqual([
      { file: 'test/nuxt/b.test.ts', failed: true },
      { file: 'test/nuxt/ok.test.ts', failed: false },
    ])
  })

  it('reads the names under another root', () => {
    expect(vitestFileResults(report([{ name: '/repo/test/a.test.ts', status: 'failed' }]), '/repo')).toEqual([{ file: 'test/a.test.ts', failed: true }])
  })

  it('leaves out an entry it cannot call passed or failed, so the rerun never passes it', () => {
    expect(vitestFileResults(report([
      { name: '/app/test/skipped.test.ts', status: 'skipped' },
      { name: '/app/test/pending.test.ts', status: 'pending' },
    ]))).toEqual([])
  })

  it('skips malformed entries', () => {
    expect(vitestFileResults({ testResults: [null, 3, { name: 7, status: 'failed' }, { name: '/app/x.test.ts', status: 'failed' }] }))
      .toEqual([{ file: 'x.test.ts', failed: true }])
  })

  it('is null when there is no report to read', () => {
    expect(vitestFileResults(null)).toBeNull()
    expect(vitestFileResults('not json')).toBeNull()
    expect(vitestFileResults({ testResults: 'nope' })).toBeNull()
  })
})

describe('rerunArgs', () => {
  it('keeps the full run\'s arguments, runs one file at a time with the JSON report, then names the files', () => {
    expect(rerunArgs(['--project', 'nuxt', '--maxWorkers', '2'], ['test/a.test.ts', 'test/b.test.ts'], '.cache/vitest-rerun/fe-rerun.json')).toEqual([
      '--project',
      'nuxt',
      '--maxWorkers',
      '2',
      '--no-file-parallelism',
      ...reportArgs('.cache/vitest-rerun/fe-rerun.json'),
      'test/a.test.ts',
      'test/b.test.ts',
    ])
  })

  it('keeps the console reporter beside the JSON one and the unhandled-error record', () => {
    expect(reportArgs('r.json')).toEqual(['--reporter=default', '--reporter=json', `--reporter=${UNHANDLED_ERRORS_REPORTER}`, '--outputFile.json=r.json'])
  })
})

// vitest's JSON report leaves unhandled errors out, so a full run
// with one flaky file and one unhandled error named only the flaky file, and
// its rerun passing alone forgave the unhandled error too.
describe('the unhandled-error record', () => {
  it('sits beside the JSON report', () => {
    expect(unhandledRecordPath('.cache/vitest-rerun/fe-full.json')).toBe('.cache/vitest-rerun/fe-full.unhandled.json')
    expect(unhandledRecordPath('report')).toBe('report.unhandled.json')
  })

  it('reads the count, and null for anything that is not a record', () => {
    expect(unhandledErrorCount({ unhandledErrors: 0 })).toBe(0)
    expect(unhandledErrorCount({ unhandledErrors: 2 })).toBe(2)
    expect(unhandledErrorCount(null)).toBeNull()
    expect(unhandledErrorCount('nope')).toBeNull()
    expect(unhandledErrorCount({})).toBeNull()
    expect(unhandledErrorCount({ unhandledErrors: '1' })).toBeNull()
    expect(unhandledErrorCount({ unhandledErrors: -1 })).toBeNull()
    expect(unhandledErrorCount({ unhandledErrors: 1.5 })).toBeNull()
  })
})

describe('unhandledErrorReason', () => {
  it('lets the rerun judge only when the full run had no unhandled error', () => {
    expect(unhandledErrorReason(1, 0)).toBeNull()
  })

  it('keeps the full run\'s code for an unhandled error beside a failed file', () => {
    expect(unhandledErrorReason(1, 1)).toBe('The full run exited 1 with 1 unhandled error(s), which belong to no failed file, so no rerun can forgive them.')
  })

  it('keeps the full run\'s code when the record is missing, since a doubt fails the run', () => {
    expect(unhandledErrorReason(1, null)).toMatch(/wrote no unhandled-error record/)
  })
})

