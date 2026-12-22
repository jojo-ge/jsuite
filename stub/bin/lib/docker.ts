import type { AppFile } from './app.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { environmentProject, readAppFile } from './app.js'
import { checkoutEnvironment, SLOT_COMPOSE_FILE } from './slot.js'
import { COMPOSE_FILE, composeArgs, stackEnv } from './stack.js'
import { bold, cyan, dim, elapsed, fail, gray, info, step, success } from './ui.js'

const SERVICE = 'app'

/**
 * The variable that names the suite a process belongs to: the app's name in
 * capitals, then `_SUITE_TAG`, so two apps' tags never meet. A runner that
 * watches a suite for silence (hung-suite.ts) sets it for the container
 * steps it starts, and `appExecArgs` hands it on to the container, where
 * `killTaggedInApp` finds a hung suite's processes by it (suite-tag.ts).
 */
export const suiteTagVarFor = (app: string): string => `${app.toUpperCase()}_SUITE_TAG`

/** The checkout this runner belongs to: `bin/lib/` is two levels below it. */
const CHECKOUT = fileURLToPath(new URL('../..', import.meta.url))

/**
 * The environment the main stack is: 0. Environments 1 to 4 are the slots.
 * `checkoutStackContext` is the one place that says which environment a
 * checkout is; everything else reads `environment` off its StackContext.
 */
export const MAIN_ENVIRONMENT = 0

/**
 * The stack a command runs against: the app it belongs to, which environment
 * of the app's port block it is (`environment`), its compose project, the
 * folder compose runs from, the `docker` arguments that start every compose
 * call on it, compose's environment, and the test database as a process on
 * the host reaches it (`testDatabaseUrl`). This module is its one
 * constructor: `stackContext` for a command that refuses in its own words,
 * `activeStack` for one that exits on a bad app.json. The E2E database
 * (e2e.ts) and the verify locks (host-lock.ts) take the environment from
 * here, so a run inside a slot takes that slot's lock and its databases.
 */
export interface StackContext {
  app: AppFile
  environment: number
  projectName: string
  projectDir: string
  compose: string[]
  env: NodeJS.ProcessEnv
  testDatabaseUrl: string
}

export interface RunOptions {
  env?: Record<string, string>
  workdir?: string
  noexit?: boolean
}

/**
 * Pure. The stack of the checkout at `root`, given app.json and the text of
 * its `.env`. A checkout at `<main>/.worktrees/slot-<n>` is slot n, on
 * `docker-compose.slot.yml` under `<app>-slot-<n>`; any other is the main
 * stack (slot.ts, `checkoutEnvironment`). The values app.json decides are laid
 * over `hostEnv`, as `up` and `slot` lay them, so a call here reaches the
 * stack they started.
 */
export function checkoutStackContext(root: string, app: AppFile, envText: string, hostEnv: NodeJS.ProcessEnv = process.env): StackContext {
  const { environment } = checkoutEnvironment(root)
  const env = stackEnv(app, environment, envText)
  const projectName = environmentProject(app.name, environment)
  return {
    app,
    environment,
    projectName,
    projectDir: path.resolve(root),
    compose: composeArgs(root, projectName, environment === MAIN_ENVIRONMENT ? COMPOSE_FILE : SLOT_COMPOSE_FILE),
    env: { ...hostEnv, ...env },
    testDatabaseUrl: env.DATABASE_URL_TEST!,
  }
}

/** The stack of the checkout at `root`, as app.json and `.env` describe it; throws, with why, when app.json is bad. */
export function stackContext(root: string = CHECKOUT): StackContext {
  const app = readAppFile(root)
  const envFile = path.join(root, '.env')
  return checkoutStackContext(root, app, fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '')
}

/** `stackContext`, or, when app.json is bad, why on stderr and exit 2. */
export function activeStack(root: string = CHECKOUT): StackContext {
  try {
    return stackContext(root)
  }
  catch (err) {
    fail(err instanceof Error ? err.message : String(err))
    process.exit(2)
  }
}

export function composePrefix(ctx: Pick<StackContext, 'compose'>): string[] {
  return [...ctx.compose]
}

/**
 * Pure. The `docker` arguments that run a command in the stack's `app` container.
 * A suite tag in the host environment goes to the container with it
 * (`suiteTagVarFor`).
 */
export function appExecArgs(
  ctx: Pick<StackContext, 'app' | 'compose'>,
  cmd: string,
  args: readonly string[] = [],
  opts: Pick<RunOptions, 'env' | 'workdir'> & { noTty?: boolean } = {},
  hostEnv: NodeJS.ProcessEnv = process.env,
): string[] {
  const dockerArgs = composePrefix(ctx)
  dockerArgs.push('exec')

  // A caller that reads the output through a pipe has no TTY to give compose.
  if (opts.noTty)
    dockerArgs.push('-T')

  if (opts.workdir)
    dockerArgs.push('-w', opts.workdir)

  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env))
      dockerArgs.push('-e', `${k}=${v}`)
  }

  const tagVar = suiteTagVarFor(ctx.app.name)
  const suiteTag = hostEnv[tagVar]
  if (suiteTag)
    dockerArgs.push('-e', `${tagVar}=${suiteTag}`)

  dockerArgs.push(SERVICE, cmd, ...args)
  return dockerArgs
}

/** Run a command inside the active stack's `app` container via docker compose. */
export function runInApp(
  cmd: string,
  args: string[] = [],
  opts: RunOptions = {},
): number {
  const ctx = activeStack()
  const dockerArgs = appExecArgs(ctx, cmd, args, opts)

  step(`${bold('run')} ${cyan([cmd, ...args].join(' '))}`)
  info(gray(`docker ${dockerArgs.join(' ')}`))
  console.log()

  const start = Date.now()
  const result = spawnSync('docker', dockerArgs, { stdio: 'inherit', cwd: ctx.projectDir, env: ctx.env })
  console.log()

  if (result.status === 0) {
    success(`Done ${dim(`(${elapsed(start)})`)}`)
  }
  else {
    fail(`Exited with code ${result.status ?? 'unknown'} ${dim(`(${elapsed(start)})`)}`)
    if (!opts.noexit)
      process.exit(result.status ?? 1)
  }
  return result.status ?? 1
}
