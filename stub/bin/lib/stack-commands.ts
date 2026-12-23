import type { StackContext } from './docker.js'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { appExecArgs } from './docker.js'
import { closePrompt, confirm } from './prompt.js'
import { orbstackProblem, runDocker } from './stack.js'
import { banner, warn } from './ui.js'

/**
 * What the commands that make, run and remove the app's stacks share: `slot`,
 * the `wt-*` commands (through sandbox.ts) and `nuke`. A refusal or a failed
 * step throws a `Refusal`, one line and an exit code. `slot` and the `wt-*`
 * commands end through `runCommand`, which prints it as `<command>: <why>` and
 * exits with its code; `nuke` prints its own (main-stack.ts).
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
 * 1 for anything else. The one copy of that policy for `slot` and the `wt-*`
 * commands.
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
   * terminal on, for a host install that asks.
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
