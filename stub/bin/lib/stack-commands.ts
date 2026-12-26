import type { StackContext } from './docker.js'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { readAppFile } from './app.js'
import { appExecArgs, checkoutStackContext } from './docker.js'
import { closePrompt, confirm } from './prompt.js'
import { isWorktreeTop } from './slot-status.js'
import { labelListArgs, orbstackProblem, runDocker } from './stack.js'
import { banner, step, warn } from './ui.js'
import { parseWorktreeList } from './wt.js'

/**
 * What the commands that make, run and remove the app's stacks share: `slot`
 * (through slot-ops.ts), the `wt-*` commands (through sandbox.ts), and `up`
 * and `nuke` (through main-stack.ts). A slot and a sandbox are both a git worktree with a
 * stack: the steps they share (make the worktree, switch it, take its stack
 * down, remove it in any state) are written here once. A refusal or a failed
 * step throws a `Refusal`, one line and an exit code. All of them end through
 * `runCommand`, which prints it as `<command>: <why>` and exits with its
 * code: `slot`, every `wt-*` command, `up` and `nuke` (main-stack.ts prints
 * nothing of its own). What compose could not reach of a project is removed here too
 * (`removeLeftovers`, `removeImages`), for a slot, a sandbox and the main
 * stack alike.
 */

export class Refusal extends Error {
  constructor(message: string, readonly code = 1) {
    super(message)
  }
}

/**
 * A command's entry point: runs `main` and exits with the code it returns (0
 * when it returns nothing). A failure is printed as one line on stderr,
 * `<name>: <its message's first line>`, and exits with a `Refusal`'s code, or
 * 1 for anything else. The one copy of that policy for `slot`, the `wt-*`
 * commands, `up` and `nuke`: a new stack command ends through it too.
 */
export async function runCommand(name: string, main: () => number | void | Promise<number | void>): Promise<never> {
  let code: number
  try {
    code = (await main()) ?? 0
  }
  catch (error) {
    console.error(`${name}: ${(error as Error).message.split('\n')[0]}`)
    code = error instanceof Refusal ? error.code : 1
  }
  return process.exit(code)
}

export interface CommandOptions {
  cwd: string
  env?: NodeJS.ProcessEnv
  /** A non-zero exit is returned, not refused. */
  allowFail?: boolean
  /**
   * No terminal is handed on: the command's stdin is closed, and compose is
   * asked for no TTY when this process has none, so a run under an agent or a
   * pipe never stops to ask. The `wt-*` commands run so; `slot` hands its
   * terminal on, for a host install that asks, when it has one.
   */
  unattended?: boolean
}

/** Runs a command with its output on this terminal; a non-zero exit refuses unless `allowFail`. */
export function run(cmd: string, args: string[], opts: CommandOptions): number {
  const stdin = opts.unattended ? 'ignore' : 'inherit'
  const status = spawnSync(cmd, args, { stdio: [stdin, 'inherit', 'inherit'], cwd: opts.cwd, env: opts.env ?? process.env }).status ?? 1
  if (status !== 0 && !opts.allowFail)
    throw new Refusal(`\`${cmd} ${args.join(' ')}\` exited ${status}.`, status)
  return status
}

export type StackCallOptions = Pick<CommandOptions, 'allowFail' | 'unattended'>

/** `docker compose` on the stack, from its project directory, in its environment. */
export function compose(s: StackContext, args: string[], opts: StackCallOptions = {}): number {
  return run('docker', [...s.compose, ...args], { cwd: s.projectDir, env: s.env, ...opts })
}

/** A command in the stack's `app` container, through docker.ts's `appExecArgs`. */
export function inApp(s: StackContext, [cmd, ...args]: [string, ...string[]], opts: StackCallOptions = {}): number {
  const noTty = !!opts.unattended && !process.stdin.isTTY
  return run('docker', appExecArgs(s, cmd, args, { noTty }), { cwd: s.projectDir, env: s.env, ...opts })
}

/** The checkout's `pnpm-lock.yaml`, hashed, to tell whether a branch switch moved it; '' with none. */
export function lockHash(dir: string): string {
  const file = path.join(dir, 'pnpm-lock.yaml')
  return fs.existsSync(file) ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') : ''
}

/** Refuses, in stack.ts's `orbstackProblem` words, when Docker at `cwd` is not OrbStack. */
export function refuseUnlessOrbStack(cwd: string): void {
  const problem = orbstackProblem(runDocker, cwd)
  if (problem)
    throw new Refusal(problem)
}

/** The question a removal asks before it starts. */
export interface RemovalQuestion {
  /** What goes, as the refusal with no terminal names it: `removing slot 2`. */
  what: string
  /** The banner over the warnings. */
  title: string
  /** What the removal takes, one warning a line. */
  warnings: string[]
  question: string
}

/**
 * The gate before a removal. `yes` (the command's `--yes`) passes it. Else it
 * asks in the terminal and goes on only on "yes"; with no terminal to ask in
 * it refuses (exit 2), and on any other answer (exit 1). Nothing has been
 * removed either way.
 */
export async function confirmRemoval(yes: boolean, q: RemovalQuestion): Promise<void> {
  if (yes)
    return
  if (!process.stdin.isTTY)
    throw new Refusal(`${q.what} needs a "yes": pass --yes when there is no terminal to ask in.`, 2)
  banner(q.title)
  for (const line of q.warnings)
    warn(line)
  const ok = await confirm(q.question)
  closePrompt()
  if (!ok)
    throw new Refusal('aborted. Nothing was removed.')
}

/** One git call's output, trimmed, or null when it fails. `--no-optional-locks`: a read never takes `index.lock`. */
export function gitOut(cwd: string, args: string[]): string | null {
  const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' })
  return result.status === 0 ? (result.stdout ?? '').trim() : null
}

/** Whether the repo at `cwd` has the local branch `branch`. */
export function branchExists(cwd: string, branch: string): boolean {
  return gitOut(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) !== null
}

/** What a checkout is put on: a branch that exists, a new branch made from a ref, or no branch, detached at a ref. */
export type CheckoutTarget = { branch: string } | { newBranch: string, from: string } | { detach: string }

/** Makes `dir` a git worktree of the repo at `home`, on `target`. A failure refuses. */
export function addWorktree(home: string, dir: string, target: CheckoutTarget, opts: Pick<CommandOptions, 'unattended'> = {}): void {
  const args = 'detach' in target
    ? ['--detach', dir, target.detach]
    : 'newBranch' in target ? ['-b', target.newBranch, dir, target.from] : [dir, target.branch]
  run('git', ['worktree', 'add', ...args], { cwd: home, ...opts })
}

/**
 * Switches the checkout at `dir` to `target`, and says whether its
 * `pnpm-lock.yaml` moved with it, so the caller brings its installs up to
 * the new lockfile. A failure refuses.
 */
export function switchCheckout(dir: string, target: CheckoutTarget, opts: Pick<CommandOptions, 'unattended'> = {}): boolean {
  const before = lockHash(dir)
  const args = 'detach' in target
    ? ['--detach', target.detach]
    : 'newBranch' in target ? ['-c', target.newBranch, target.from] : [target.branch]
  run('git', ['switch', ...args], { cwd: dir, ...opts })
  return lockHash(dir) !== before
}

/** Whether `dir` is the top of a git worktree of its own (not a plain directory inside its home's). */
export function isWorktree(dir: string): boolean {
  return isWorktreeTop(dir)
}

/** Whether git, from `home`, lists a worktree at `dir`, there or not. */
export function gitKnowsWorktree(home: string, dir: string): boolean {
  const want = [path.resolve(dir), fs.existsSync(dir) ? fs.realpathSync(dir) : null]
  return parseWorktreeList(gitOut(home, ['worktree', 'list', '--porcelain']) ?? '').some(e => want.includes(e.dir))
}

/** Uncommitted paths in a worktree; none for a directory git does not know as a worktree of its own. */
export function uncommitted(dir: string): number {
  if (!isWorktree(dir))
    return 0
  const out = gitOut(dir, ['status', '--porcelain'])
  return out ? out.split('\n').length : 0
}

/**
 * Removes the worktree at `dir` of the repo at `home`, in any state: a plain
 * one; with `force`, one with uncommitted work or locked (`--force` twice);
 * one whose directory is gone but git still lists (git drops its record, so
 * the next `git worktree add` there works); and a directory git never knew,
 * or no longer knows. Ignored files (`.env`, `node_modules`) go with it.
 * Returns false, with the directory left, when git refused it and `force`
 * was not given; the caller says why in its own words.
 */
export function removeWorktree(home: string, dir: string, opts: { force?: boolean } & Pick<CommandOptions, 'unattended'> = {}): boolean {
  if (isWorktree(dir) || gitKnowsWorktree(home, dir)) {
    step(`Removing the worktree ${path.relative(home, dir)}...`)
    const removed = run('git', ['worktree', 'remove', ...(opts.force ? ['--force', '--force'] : []), dir], { cwd: home, allowFail: true, unattended: opts.unattended })
    if (removed !== 0 && !opts.force)
      return false
  }
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

/**
 * The stack of the checkout at `dir` (the main checkout's own, a slot's or a
 * sandbox's), through docker.ts's one constructor, from the main checkout's
 * app.json and the checkout's `.env` when it has one: so a half-made checkout,
 * or one whose directory is gone, can still be taken down.
 */
export function checkoutStack(dir: string, mainRoot: string): StackContext {
  const envFile = path.join(dir, '.env')
  return checkoutStackContext(dir, readAppFile(mainRoot), fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '')
}

/** The text a new checkout's `.env` is worked out from: `home`'s `.env`, else its `.env.example`, else ''. */
export function homeEnvText(home: string): string {
  const file = ['.env', '.env.example'].map(f => path.join(home, f)).find(f => fs.existsSync(f))
  return file ? fs.readFileSync(file, 'utf8') : ''
}

/**
 * Removes the containers, networks and volumes of one compose project that
 * compose could not reach, found by the project's label matched whole, so
 * another project is never touched. Returns the last failed removal's exit
 * code, or 0.
 */
export function removeLeftovers(project: string, cwd: string, env: NodeJS.ProcessEnv): number {
  let failed = 0
  for (const kind of ['container', 'network', 'volume'] as const) {
    const found = runDocker(labelListArgs(kind, project), cwd)
    const ids = found.status === 0 ? found.stdout.trim().split('\n').filter(Boolean) : []
    if (!ids.length)
      continue
    step(`Removing ${ids.length} leftover ${kind}(s) of ${project}`)
    const rm = kind === 'container' ? ['rm', '-f'] : [kind, 'rm']
    failed = run('docker', [...rm, ...ids], { cwd, env, allowFail: true }) || failed
  }
  return failed
}

/**
 * Removes the images compose built for one project, found by the project's
 * label matched whole, so another project's are never touched: a sandbox
 * builds its `app` image under its own name, and `down --rmi` cannot reach
 * one whose compose file is gone. The build cache is kept, so the next build
 * is quick. Returns the removal's exit code, or 0.
 */
export function removeImages(project: string, cwd: string): number {
  const found = runDocker(labelListArgs('image', project), cwd)
  const ids = [...new Set(found.status === 0 ? found.stdout.trim().split('\n').filter(Boolean) : [])]
  if (!ids.length)
    return 0
  step(`Removing ${ids.length} leftover image(s) of ${project}`)
  return run('docker', ['rmi', '-f', ...ids], { cwd, allowFail: true, unattended: true })
}

export interface TakeDownOptions extends Pick<CommandOptions, 'unattended'> {
  /** The stack's compose file: compose is asked only when it is there. */
  composeFile: string
  /** The images compose built for the project go too. */
  rmi?: boolean
}

/**
 * Takes a checkout's compose project down with its volumes: by compose when
 * its compose file is there, then whatever compose could not reach, by the
 * project's label (`removeLeftovers`), from `mainRoot`, which is there
 * whatever state the checkout is in. Returns 0, or the exit code of the
 * first step that failed; every step is tried.
 */
export function takeDownStack(s: StackContext, mainRoot: string, opts: TakeDownOptions): number {
  step(`Removing compose project ${s.projectName} with its volumes...`)
  const down = fs.existsSync(opts.composeFile)
    ? compose(s, ['down', '-v', '--remove-orphans', ...(opts.rmi ? ['--rmi', 'local'] : [])], { allowFail: true, unattended: opts.unattended })
    : 0
  const left = removeLeftovers(s.projectName, mainRoot, s.env)
  return down || left
}
