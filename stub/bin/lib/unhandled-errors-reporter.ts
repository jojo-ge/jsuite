import type { Reporter, TestModule } from 'vitest/node'
import fs from 'node:fs'
import path from 'node:path'
import { unhandledRecordPath } from './vitest-rerun.js'

/** The part of vitest's context this reporter reads: where the JSON report goes. */
interface RunContext {
  config: {
    root: string
    outputFile?: string | Partial<Record<string, string>>
  }
}

/**
 * Counts a run's unhandled errors, which vitest's JSON report leaves out.
 * An unhandled rejection or an error outside any test marks no
 * file failed, so the judged rerun (`vitest-rerun.ts`) cannot see it
 * in the report and would forgive it with a flaky file's rerun. This reporter
 * writes `{ "unhandledErrors": n }` beside the JSON report, at
 * `unhandledRecordPath`, and writes nothing when the run has no JSON report.
 * `reportArgs` adds it to every judged run.
 */
export default class UnhandledErrorsReporter implements Reporter {
  private file: string | null = null

  onInit(vitest: RunContext): void {
    const out = vitest.config.outputFile
    const json = typeof out === 'string' ? out : out?.json
    this.file = json ? path.resolve(vitest.config.root, unhandledRecordPath(json)) : null
  }

  onTestRunEnd(_testModules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<unknown>): void {
    if (!this.file)
      return
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, `${JSON.stringify({ unhandledErrors: unhandledErrors.length })}\n`)
  }
}
