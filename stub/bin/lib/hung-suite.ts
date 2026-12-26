/**
 * A suite that prints nothing for the idle limit is hung: it is stopped, and the
 * run ends with one line that says so and where it got to.
 *
 * A hung run would otherwise wait for ever and hold the machine's suite lock all
 * that time (host-lock.ts), so every other full run of the app queues behind it,
 * and a session waiting on it cannot tell a hang from a long queue.
 * `runWatchedInApp` runs a container step under the watchdog (idle-watchdog.ts):
 * the docker client in a process group of its own, its output passed through as
 * it comes, and, when it goes silent, the group stopped and what it left in the
 * `app` container killed by its tag (suite-tag.ts). The verdict is `hungLine`,
 * which `parseHungLine` reads back, and the exit code `HUNG_EXIT`.
 *
 * The idle limit is `SUITE_IDLE_MIN` minutes, 10 by default. The timer starts at
 * the step's spawn, so a run that queued for a lock spends none of it there.
 */
import type { StackContext } from './docker.js'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { appExecArgs, suiteTagVarFor } from './docker.js'
import { spawnWatched } from './idle-watchdog.js'
import { killTaggedInApp } from './suite-tag.js'
import { bold, cyan, fail, formatElapsed, gray, info, step, stripAnsi, warn } from './ui.js'

/** The environment variable that sets the idle limit, in minutes. */
export const SUITE_IDLE_ENV = 'SUITE_IDLE_MIN'
/** The idle limit when `SUITE_IDLE_MIN` is unset or empty, in minutes. */
export const DEFAULT_SUITE_IDLE_MIN = 10
/** A timer longer than a day is a typing error, and Node fires one above 2^31 ms at once. */
export const MAX_SUITE_IDLE_MIN = 24 * 60
/**
 * What a hung run exits with. It is `timeout(1)`'s code. A plain failure is 1, a
 * refusal to start is 2, and 137 would read as the OOM killer.
 */
export const HUNG_EXIT = 124

/**
 * Pure. How long a suite may print nothing before it is hung, in milliseconds:
 * `SUITE_IDLE_MIN` minutes, 10 when it is unset or empty. A fraction is allowed,
 * for a probe. Throws with a one-line message on any other value, so a typing
 * error stops the run before it queues.
 */
export function suiteIdleMs(env: NodeJS.ProcessEnv): number {
  const raw = env[SUITE_IDLE_ENV]?.trim()
  if (!raw)
    return DEFAULT_SUITE_IDLE_MIN * 60_000
  const minutes = Number(raw)
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > MAX_SUITE_IDLE_MIN)
    throw new Error(`${SUITE_IDLE_ENV} must be a number of minutes above 0 and at most ${MAX_SUITE_IDLE_MIN}, not "${raw}".`)
  return Math.round(minutes * 60_000)
}

/**
 * What prints the output `hungAfter` reads: a test runner prints spec files, `check`
 * only steps. `test-be` is a vitest suite; the other kinds are the sweep's suites.
 */
export type SuiteKind = 'vitest' | 'playwright' | 'check'

// The line `runInApp` and `runWatchedInApp` print before each container step (`ui.step`: `*` without a TTY, `●` with one).
const RUN_STEP = /^\s*[*●] run (\S.*)$/
// The line after it: the same command as docker runs it.
const DOCKER_ECHO = /^\s*docker /
// A spec file as vitest and Playwright print it, without the `:line:col` Playwright adds.
const SPEC_FILE = /[\w@.()[\]+/-]+\.(?:test|spec)\.[cm]?[jt]sx?/g
const STEP_MAX = 100

/**
 * Pure. What a hung suite last got to, for the line `hung after <this>`: the last
 * spec file a test suite printed, or the container step it had started when it
 * printed no file since (a `drizzle-kit push`; a vitest that never reported a
 * file; every step of `check`). The later of the two wins.
 */
export function hungAfter(kind: SuiteKind, output: string): string {
  const lines = stripAnsi(output).split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (DOCKER_ECHO.test(line))
      continue
    const run = RUN_STEP.exec(line)
    if (run) {
      const cmd = run[1]!.trim()
      return `starting "${cmd.length > STEP_MAX ? `${cmd.slice(0, STEP_MAX)}…` : cmd}"`
    }
    if (kind === 'check')
      continue
    const files = line.match(SPEC_FILE)
    if (files)
      return files[files.length - 1]!
  }
  return output.trim() ? 'it printed no file' : 'no output'
}

/** A suite stopped for its silence. */
export interface HungSuite {
  /** `hungAfter` of what it had printed. */
  after: string
  /** The idle limit it ran under. */
  idleMs: number
}

/** Pure. The words that follow a hung suite's name in its verdict. `parseHungLine` reads them back: reword the two together. */
export function hungLine(hung: HungSuite): string {
  return `hung after ${hung.after}: it printed nothing for ${formatElapsed(hung.idleMs)} and was killed`
}

// The verdict as `runWatchedInApp` prints it: `ui.fail`'s cross, the suite, then `hungLine`.
const HUNG_LINE = /^\s*[×✖✘] (\S+) hung after (.+): it printed nothing for \S+ and was killed\s*$/

/**
 * Pure. The last hung verdict in a run's output, colour codes or none: the
 * suite it names and where it had got to (`HungSuite.after`). Null when the
 * output holds no such line.
 */
export function parseHungLine(output: string): { suite: string, after: string } | null {
  const lines = stripAnsi(output).split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = HUNG_LINE.exec(lines[i]!)
    if (match)
      return { suite: match[1]!, after: match[2]! }
  }
  return null
}

/** How `runWatchedInApp` runs a step and names it when it hangs. */
export interface WatchedStep {
  /** The suite's name in the verdict: `be`. */
  suite: string
  /** What prints the step's output, for `hungAfter`. */
  kind: SuiteKind
  /** How long the step may print nothing, from `suiteIdleMs`. */
  idleMs: number
  /** Variables for the command in the container, beside the suite tag. */
  env?: Record<string, string>
}

/**
 * Run `cmd` in the stack's `app` container under the watchdog, its output passed
 * through as it comes. Resolves to its exit code, or, when it printed nothing for
 * `idleMs`, prints the verdict — `<suite> hung after <where>: it printed nothing
 * for <limit> and was killed` — kills what it left in the container, and resolves
 * to `HUNG_EXIT`. Ctrl-C reaches the whole step and is no hang.
 */
export async function runWatchedInApp(ctx: StackContext, cmd: string, args: readonly string[], opts: WatchedStep): Promise<number> {
  const tag = randomUUID()
  // No TTY: the step's output comes through a pipe, so compose must not ask for one.
  const dockerArgs = appExecArgs(ctx, cmd, args, { env: opts.env, noTty: true }, { [suiteTagVarFor(ctx.app.name)]: tag })

  const command = [cmd, ...args].join(' ')
  step(`${bold('run')} ${cyan(command)}`)
  info(gray(`docker ${dockerArgs.join(' ')}`))
  console.log()

  const chunks: Buffer[] = []
  const child = spawnWatched('docker', dockerArgs, {
    cwd: ctx.projectDir,
    env: ctx.env,
    idleMs: opts.idleMs,
    onOutput: (chunk) => {
      chunks.push(chunk)
      process.stdout.write(chunk)
    },
  })
  // The step leads a process group of its own, so the terminal's Ctrl-C reaches
  // only this process, which hands it on.
  const signals = [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const
  const handlers = signals.map(([signal, code]) => {
    const handler = (): void => {
      if (!child.signalGroup(signal))
        process.exit(code)
    }
    process.on(signal, handler)
    return [signal, handler] as const
  })
  const exit = await child.done
  for (const [signal, handler] of handlers)
    process.off(signal, handler)
  console.log()
  if (!exit.hung)
    return exit.code

  const hung = { after: hungAfter(opts.kind, `  * run ${command}\n${Buffer.concat(chunks).toString('utf8')}`), idleMs: opts.idleMs }
  fail(`${opts.suite} ${hungLine(hung)}`)
  info('Its process group got SIGTERM, then SIGKILL.')
  const killed = killTaggedInApp(ctx, tag)
  if (killed === null)
    warn('The app container could not be scanned for the processes it left; look with `docker top`.')
  else
    info(`Killed ${killed} process(es) it left in the app container.`)
  return HUNG_EXIT
}
