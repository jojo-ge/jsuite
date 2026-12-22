import type { StdioOptions } from 'node:child_process'
import { spawnSync } from 'node:child_process'
import { constants } from 'node:os'

/**
 * Old-space heap, in MiB, for every type-checker process `bin/check` starts.
 * Node's default cap tracks the machine's memory — about 2 GiB in a sandbox's
 * `app` container — and `vue-tsc -b` over the Nuxt references can outgrow it.
 * 6 GiB is a value that runs clean there. It is a ceiling, not a
 * reservation: a checker that needs less never touches it.
 */
export const TYPECHECK_HEAP_MB = 6144

/** Environment for a type-checker step; every node process under it inherits the heap. */
export function typecheckEnv(): Record<string, string> {
  return { NODE_OPTIONS: `--max-old-space-size=${TYPECHECK_HEAP_MB}` }
}

export interface ChildOutcome {
  status: number | null
  signal: NodeJS.Signals | null
}

/**
 * The exit code a gate must report for a finished child. A child killed by a
 * signal has no status — a V8 heap OOM is SIGABRT, the kernel OOM killer is
 * SIGKILL — and reads as `128 + signal`, the shell's convention, never as 0.
 * `nuxi typecheck` got this wrong: tinyexec reports a signal death as
 * `exitCode: undefined` and skips `throwOnError`, so the OOM exited 0.
 * A child that never started (a spawn error such as ENOENT) has neither a
 * status nor a signal, and fails with 1.
 */
export function exitCodeOf(outcome: ChildOutcome): number {
  if (outcome.status !== null)
    return outcome.status
  if (outcome.signal !== null)
    return 128 + (constants.signals[outcome.signal] ?? 0)
  return 1
}

/** Run a type checker to completion and return the exit code `exitCodeOf` gives it. */
export function runChecker(cmd: string, args: string[], stdio: StdioOptions = 'inherit'): number {
  return exitCodeOf(spawnSync(cmd, args, { stdio }))
}

export interface CheckerRun {
  exitCode: number
  stdout: string
  stderr: string
}

// A checker's output can be long; past this the child is killed, which
// `exitCodeOf` turns into a failure, never a pass.
const CAPTURE_MAX_BYTES = 256 * 1024 * 1024

/**
 * `runChecker`, with stdout and stderr captured instead of streamed, so the
 * caller can filter the diagnostics before it prints them.
 */
export function runCheckerCaptured(cmd: string, args: string[]): CheckerRun {
  const res = spawnSync(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: CAPTURE_MAX_BYTES })
  return { exitCode: exitCodeOf(res), stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

/**
 * Run the type-generation steps against a loaded Nuxt, then close it — in a
 * `finally`, so a step that throws still releases the instance before the
 * error propagates.
 */
export async function generateTypes<N extends { close: () => Promise<void> }>(
  nuxt: N,
  steps: Array<(nuxt: N) => Promise<unknown>>,
): Promise<void> {
  try {
    for (const step of steps)
      await step(nuxt)
  }
  finally {
    await nuxt.close()
  }
}
