import type { FileResults, Verdict } from './rerun-verdicts.js'
import { afterFullRun, afterRerun, formatVerdicts, judgeRerun, RERUN_MARKER, rerunExitReason } from './rerun-verdicts.js'
import { bold, fail, info, step, warn } from './ui.js'

export interface JudgedRun {
  /** The exit code the runner should end with. */
  code: number
  /** One per file the full run failed; empty when it passed or could not be judged. */
  verdicts: Verdict[]
}

/**
 * What one runner does for a judged run: the full run, and the rerun of the
 * files it failed. Each returns its exit code and its files, as the runner's
 * adapter read them from its own report (`FileResults`, repo-relative, `null`
 * when there is no report). `outside` reads, after a failed full run, why a
 * failure outside its failed files keeps the run's code, or `null` when there
 * is none.
 */
export interface JudgedSteps {
  full: () => Awaitable<{ code: number, results: FileResults, outside: () => string | null }>
  rerun: (files: string[]) => Awaitable<{ code: number, results: FileResults }>
}

/** A step may run its runner with `spawnSync` (Playwright) or under the idle watchdog, which is async (vitest). */
type Awaitable<T> = T | Promise<T>

/**
 * A full run, then, if it failed, one serial rerun of the files it failed
 * (`bin/test-e2e`'s through `e2e-rerun.ts`, `bin/test-be`'s and `bin/test-fe`'s
 * through the vitest adapter beside this module). The run fails only for a file
 * that failed alone; a file that passed alone is a load flake, listed and
 * forgiven. A failure with no failed file to name (an unhandled error, a crash
 * before the reporter) or with more than `RERUN_LIMIT` failed files keeps the
 * full run's exit code. So does a failure outside the failed files, and a
 * rerun that exits non-zero although every file passed alone.
 * Every decision is pure, in `rerun-verdicts.ts`, and tested there; this
 * function calls the steps and prints.
 */
export async function judgeRun(steps: JudgedSteps): Promise<JudgedRun> {
  const full = await steps.full()
  const decided = afterFullRun(full.code, full.results)
  if (decided.next === 'pass')
    return { code: full.code, verdicts: [] }

  const outside = full.outside()
  if (outside) {
    fail(outside)
    return { code: full.code, verdicts: [] }
  }
  if (decided.next === 'keep') {
    fail(decided.reason)
    return { code: decided.code, verdicts: [] }
  }

  const failed = decided.files
  console.log()
  step(`${bold(RERUN_MARKER)}: ${failed.length} file(s), once, one at a time.`)
  const rerun = await steps.rerun(failed)

  const verdicts = judgeRerun(failed, rerun.results)
  console.log()
  step(bold('Verdicts, each failed file rerun alone:'))
  for (const line of formatVerdicts(verdicts))
    console.log(line)
  console.log()

  const unnamed = rerunExitReason(rerun.code, verdicts)
  if (unnamed) {
    fail(unnamed)
    return { code: rerun.code, verdicts }
  }

  const outcome = afterRerun(verdicts)
  if (outcome.level === 'fail') {
    fail(outcome.message)
  }
  else {
    warn(outcome.message)
    info('The run passes. The flakes are listed above.')
  }
  return { code: outcome.code, verdicts }
}
