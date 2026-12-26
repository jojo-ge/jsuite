/**
 * Two exclusive locks for the verification runs, both outside every checkout,
 * and both named after the app (app.json), so two apps on one machine never
 * share one: inside one app full suites queue, while two apps' sweeps run side
 * by side.
 *
 * The slot's lock (`acquireHostLock`) is for `check`: lint and typecheck keep
 * about one core busy, so each slot may run one. Whose lock it is follows the
 * caller's StackContext's `environment` (docker.ts), the one place that says
 * which environment a checkout is: the main checkout takes slot 0's lock, and
 * a run inside slot n's checkout (`.worktrees/slot-<n>`) takes slot n's.
 * `verification-sweep --light` takes it too, and it alone: `check` and
 * filtered specs, never a whole suite.
 *
 * A whole test suite (a full `test-be` or `test-fe`, `verification-sweep`)
 * takes the machine's lock first, then the slot's (`acquireSuiteLock`). The
 * full frontend suite alone fills the machine, so the machine runs one of the
 * app's suites at a time, whatever the slot. The order is fixed, machine then
 * slot, and `check` takes only the slot's, so the two cannot deadlock.
 *
 * A filtered run, `test-unit` and `test-e2e` take neither.
 *
 * With flock(1), a child `flock FILE sh -c 'echo; exec cat'` holds a lock
 * exactly as long as our end of its stdin pipe lives, so a crash or a SIGKILL
 * releases it at once. Without flock, an O_EXCL file naming the holder's pid,
 * reclaimed once that pid is gone.
 *
 * `STUBAPP_NO_HOST_LOCK=1` — the app's name in capitals — skips both locks
 * (CI, the operator).
 *
 * There is one machine lock per app and no setting for others: to share a
 * lock with another app later, change the path below.
 *
 * The module reads nothing at import: the app and the environment come with
 * the caller's context, so a bad app.json is refused by `activeStack` in one
 * line, not thrown as a stack trace when this module loads.
 */
import type { Socket } from 'node:net'
import type { StackContext } from './docker.js'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { nameProblem } from './app.js'

/** What the locks need of the stack a run is for: the app's name, and which environment it is. */
export type LockStack = Pick<StackContext, 'app' | 'environment'>

function checkedName(app: string): string {
  const problem = nameProblem(app)
  if (problem)
    throw new Error(problem)
  return app
}

/** The machine lock of the app named `app`: the one lock every slot's whole-suite runs of it share. */
export const machineLockFor = (app: string): string => `/tmp/${checkedName(app)}-verify-machine.lock`
/** The slot's lock file of `app`'s environment `environment`: 0 is the main stack, 1 to 4 the slots. */
export const slotLockFor = (app: string, environment: number): string => `/tmp/${checkedName(app)}-verify-slot-${environment}.lock`
/** The variable that, set to 1, skips `app`'s locks: its name in capitals, then `_NO_HOST_LOCK`. */
export const skipLocksVarFor = (app: string): string => `${checkedName(app).toUpperCase()}_NO_HOST_LOCK`

export type LockStrategy = 'flock' | 'excl'
export interface HostLockOptions {
  /**
   * Defaults to the lock of the stack's environment (`slotLockFor`). A spec
   * names a file of its own here.
   */
  file?: string
  /** What the queue lines call the lock. Defaults to "verify lock". */
  name?: string
  strategy?: LockStrategy
  env?: NodeJS.ProcessEnv
  /** Receives the one "queued behind pid …" line, and the "acquired" line after it. */
  log?: (line: string) => void
}

export const hasFlock = (): boolean => spawnSync('sh', ['-c', 'command -v flock'], { stdio: 'ignore' }).status === 0
/**
 * The arguments of the `flock` helper that holds or waits for `file`.
 * bin/fleet-locks.mjs finds every run by this command line in `ps`, and
 * fleet-locks.test.ts holds its pattern to these.
 */
export const flockArgs = (file: string): string[] => ['-x', file, 'sh', '-c', 'echo LOCKED; exec cat']
const ago = (ms: number): string => ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`

function holderLine(file: string, name: string): string {
  try {
    const o = JSON.parse(fs.readFileSync(`${file}.owner`, 'utf8')) as { pid: number, cmd: string, cwd: string, since: number }
    return `Queued: the ${name} is held by pid ${o.pid} (${o.cmd} in ${o.cwd}, running ${ago(Date.now() - o.since)}). Waiting for it.`
  }
  catch { return `Queued behind another run that holds the ${name} (${file}). Waiting for it.` }
}

function viaFlock(file: string, onWait: () => void): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const child = spawn('flock', flockArgs(file), { stdio: ['pipe', 'pipe', 'inherit'] })
    const timer = setTimeout(onWait, 300)
    child.once('error', reject)
    child.once('exit', code => reject(new Error(`flock exited with ${code} before locking ${file}`)))
    child.stdout.once('data', () => {
      clearTimeout(timer)
      // Nothing of the child keeps the event loop alive; the pipe closes with us.
      child.stdout.destroy();
      (child.stdin as Socket).unref()
      child.unref()
      resolve(() => child.stdin.destroy())
    })
  })
}

async function viaExcl(file: string, onWait: () => void): Promise<() => void> {
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); return () => fs.rmSync(file, { force: true }) }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err }
    let alive = true
    try { process.kill(Number(fs.readFileSync(file, 'utf8')), 0) }
    catch (err) { alive = (err as NodeJS.ErrnoException).code === 'EPERM' }
    if (!alive) { // the holder is gone, or the file just went; the rename lets one waiter reclaim it
      try { fs.renameSync(file, `${file}.stale.${process.pid}`) } catch {}
      fs.rmSync(`${file}.stale.${process.pid}`, { force: true })
      continue
    }
    if (tries === 0) onWait()
    await sleep(500)
  }
}

/**
 * Take one lock, the slot's of the stack's environment unless `file` names
 * another, waiting behind any holder. Released by the returned function, on
 * exit, and on a signal.
 */
export async function acquireHostLock(stack: LockStack, cmd: string, opts: HostLockOptions = {}): Promise<() => void> {
  if ((opts.env ?? process.env)[skipLocksVarFor(stack.app.name)] === '1')
    return () => {}
  const file = opts.file ?? slotLockFor(stack.app.name, stack.environment)
  const name = opts.name ?? 'verify lock'
  const log = opts.log ?? ((line: string) => console.log(`  ${line}`))
  const start = Date.now()
  let queued = false
  const onWait = () => { queued = true; log(holderLine(file, name)) }
  const strategy = opts.strategy ?? (hasFlock() ? 'flock' : 'excl')
  const release = await (strategy === 'flock' ? viaFlock(file, onWait) : viaExcl(file, onWait))
  fs.writeFileSync(`${file}.owner`, JSON.stringify({ pid: process.pid, cmd, cwd: process.cwd(), since: Date.now() }))
  if (queued)
    log(`${name[0]!.toUpperCase()}${name.slice(1)} acquired after ${ago(Date.now() - start)}.`)
  let done = false
  const finish = () => { if (!done) { done = true; fs.rmSync(`${file}.owner`, { force: true }); release() } }
  process.once('exit', finish)
  // A script with a signal handler of its own (verification-sweep) decides the exit itself.
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const)
    process.once(signal, () => { finish(); if (process.listenerCount(signal) === 0) process.exit(code) })
  return finish
}

export interface SuiteLockOptions extends Omit<HostLockOptions, 'name'> {
  /** For the lock module's own spec only, so it never queues behind a real run: defaults to the app's `machineLockFor`. */
  machineFile?: string
}

/**
 * The locks of a whole test suite: the machine's, then the slot's. A suite queued behind
 * another slot's suite holds no slot lock meanwhile, so its own slot's `check` runs go on.
 */
export async function acquireSuiteLock(stack: LockStack, cmd: string, opts: SuiteLockOptions = {}): Promise<() => void> {
  const { machineFile, ...slotOpts } = opts
  const machine = await acquireHostLock(stack, cmd, { ...slotOpts, file: machineFile ?? machineLockFor(stack.app.name), name: 'machine\'s suite lock' })
  const slot = await acquireHostLock(stack, cmd, slotOpts)
  return () => { slot(); machine() }
}
