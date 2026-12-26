import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import UnhandledErrorsReporter from '../unhandled-errors-reporter.js'
import { unhandledErrorCount, unhandledRecordPath } from '../vitest-rerun.js'

describe('UnhandledErrorsReporter', () => {
  let root: string
  const report = '.cache/vitest-rerun/fe-full.json'

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'unhandled-reporter-'))
  })
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  function record(): unknown {
    return JSON.parse(fs.readFileSync(path.join(root, unhandledRecordPath(report)), 'utf8'))
  }

  it('records the run\'s unhandled errors beside the JSON report', () => {
    const reporter = new UnhandledErrorsReporter()
    reporter.onInit({ config: { root, outputFile: { json: report } } })
    reporter.onTestRunEnd([], [new Error('unhandled rejection'), new Error('another')])
    expect(unhandledErrorCount(record())).toBe(2)
  })

  it('records zero for a run with none', () => {
    const reporter = new UnhandledErrorsReporter()
    reporter.onInit({ config: { root, outputFile: report } })
    reporter.onTestRunEnd([], [])
    expect(unhandledErrorCount(record())).toBe(0)
  })

  it('writes nothing for a run with no JSON report', () => {
    const reporter = new UnhandledErrorsReporter()
    reporter.onInit({ config: { root } })
    reporter.onTestRunEnd([], [new Error('x')])
    expect(fs.readdirSync(root)).toEqual([])
  })
})
