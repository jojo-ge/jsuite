/**
 * A child process that is stopped when it prints nothing for too long.
 *
 * A hung vitest suite can wait for ever, and hold the machine's suite lock all
 * that time, so nothing else of the app's runs either. A session that waits on
 * the run cannot tell a hang from a long queue, so the runner decides: a suite
 * that is silent for the idle limit is hung (hung-suite.ts).
 *
 * The child leads a process group of its own (`detached`), because a suite is a
 * chain: pnpm, tsx, the script, then docker. One signal to the group reaches all
 * of it. The group gets SIGTERM first, so a child can close what it opened; what
 * is left after the grace period gets SIGKILL.
 *
 * A group signal stops at the host. A process that `docker compose exec` started in
 * a container outlives its docker client: the caller ends those by their tag
 * (`killTaggedInApp`, suite-tag.ts).
 */
import { spawn } from 'node:child_process'
import { constants } from 'node:os'

/** How long a hung group has to leave on SIGTERM before it gets SIGKILL. */
export const KILL_GRACE_MS = 10_000

export interface WatchOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** The child is hung when neither stdout nor stderr prints for this long. */
  idleMs: number
  /** Defaults to `KILL_GRACE_MS`. */
  killGraceMs?: number
  /** Every chunk of stdout and stderr, in arrival order. */
  onOutput?: (chunk: Buffer) => void
}

export interface WatchedExit {
  /** The child's exit code, as `exitCodeOf` reads it. It says nothing when `hung` is true. */
  code: number
  /** True when the watchdog stopped the child for its silence. */
  hung: boolean
}

export interface WatchedChild {
  /** Send a signal to the child's whole process group. False when the group has gone. */
  signalGroup: (signal: NodeJS.Signals) => boolean
  /** Resolves when the child has ended; never rejects. */
  done: Promise<WatchedExit>
}

/**
 * Pure. A child's exit code, as a shell would report it: its status when it
 * exited, 128 plus the signal's number when a signal ended it, and 1 when it
 * never started (a spawn error such as ENOENT has neither). A signal death is
 * never 0: a V8 heap OOM is SIGABRT and the kernel OOM killer is SIGKILL, and
 * `nuxi typecheck` once reported that as a pass (typecheck.ts). bin/lib has
 * this one copy: typecheck.ts imports it, since a `spawnSync` result fits its
 * argument as it is.
 */
export function exitCodeOf(outcome: { status: number | null, signal: NodeJS.Signals | null }): number {
  if (outcome.status !== null)
    return outcome.status
  if (outcome.signal !== null)
    return 128 + (constants.signals[outcome.signal] ?? 0)
  return 1
}

/**
 * Start `command` in a process group of its own and watch its output. The idle
 * timer starts here, at the spawn, and every chunk restarts it. So a caller that
 * queues for a lock first spends none of the limit on the queue.
 */
export function spawnWatched(command: string, args: readonly string[], opts: WatchOptions): WatchedChild {
  const child = spawn(command, [...args], {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })

  const signalGroup = (signal: NodeJS.Signals): boolean => {
    if (child.pid === undefined)
      return false
    try {
      // A negative pid names the group the child leads.
      process.kill(-child.pid, signal)
      return true
    }
    catch {
      return false
    }
  }

  const done = new Promise<WatchedExit>((resolve) => {
    let hung = false
    let settled = false
    let killTimer: NodeJS.Timeout | undefined

    const stopHard = (): void => {
      signalGroup('SIGKILL')
      // A process outside the group can hold the pipes open, and `close` would
      // then never come. Closing our ends lets it come once the child is gone.
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const idleTimer = setTimeout(() => {
      hung = true
      signalGroup('SIGTERM')
      killTimer = setTimeout(stopHard, opts.killGraceMs ?? KILL_GRACE_MS)
    }, opts.idleMs)

    const settle = (code: number): void => {
      if (settled)
        return
      settled = true
      clearTimeout(idleTimer)
      clearTimeout(killTimer)
      // The leader left on SIGTERM; a member that ignored it must not stay.
      if (hung)
        signalGroup('SIGKILL')
      resolve({ code, hung })
    }
    const onData = (chunk: Buffer): void => {
      // `refresh` would start a timer that has fired again; a hung child stays hung.
      if (!hung)
        idleTimer.refresh()
      opts.onOutput?.(chunk)
    }

    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('error', (err) => {
      opts.onOutput?.(Buffer.from(`${err.message}\n`))
      settle(1)
    })
    child.once('close', (status, signal) => settle(exitCodeOf({ status, signal })))
  })

  return { signalGroup, done }
}
