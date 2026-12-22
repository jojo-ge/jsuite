import type { StackContext } from './docker.js'
import { spawnSync } from 'node:child_process'
import { environmentUrl, portsFor } from './app.js'
import { stackContext } from './docker.js'
import { confirmRemoval, Refusal } from './stack-commands.js'
import { labelListArgs, orbstackProblem, runDocker } from './stack.js'
import { banner, fail, info, step, success } from './ui.js'

/**
 * Starting, stopping and removing the main stack, for `up`, `slot up 0`,
 * `slot down 0` and `nuke`, each given the main checkout; and removing a
 * project's leftovers, which `slot destroy` uses too. Each returns the exit code for its command. A
 * refusal is one line on stderr, `<command>: <why>`, and runs nothing.
 */

/** How long `up` waits for the app to answer on its port once compose is done. */
const APP_READY_MS = 180_000

function refuse(command: string, why: string, code = 1): number {
  console.error(`${command}: ${why}`)
  return code
}

/** The main stack, through docker.ts's one constructor, or the one-line refusal when app.json is bad. */
function contextOrRefusal(root: string, command: string): StackContext | { refused: number } {
  try {
    return stackContext(root)
  }
  catch (error) {
    return { refused: refuse(command, (error as Error).message) }
  }
}

function docker(s: StackContext, args: string[]): number {
  return spawnSync('docker', args, { stdio: 'inherit', cwd: s.projectDir, env: s.env }).status ?? 1
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The status the app answers `url` with, or null when nothing answers. The dev
 * server answers 503 while it builds, so `up` waits for less than 500.
 */
export async function statusAt(url: string): Promise<number | null> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).status
  }
  catch {
    return null
  }
}

/**
 * `up`: refuses unless Docker is OrbStack, then starts the main stack's four
 * services, waits for the databases' health checks, and waits for the page to
 * answer on its `localhost` port with less than a 500.
 */
export async function upMainStack(root: string, command: string): Promise<number> {
  const s = contextOrRefusal(root, command)
  if ('refused' in s)
    return s.refused
  const problem = orbstackProblem(runDocker, root)
  if (problem)
    return refuse(command, problem)

  const project = s.projectName
  const port = portsFor(s.app.portBase, s.environment).app
  banner(`Start ${project}`)
  step(`Starting compose project ${project}: the app, its database, its test database and Caddy...`)
  const status = docker(s, [...s.compose, 'up', '-d', '--wait'])
  if (status !== 0) {
    fail(`docker compose up exited ${status}.`)
    return status
  }

  const local = `http://localhost:${port}`
  step(`Waiting for the app at ${local}...`)
  const deadline = Date.now() + APP_READY_MS
  for (let answered = await statusAt(local); answered === null || answered >= 500; answered = await statusAt(local)) {
    if (Date.now() > deadline) {
      fail(`The app did not answer at ${local} within ${APP_READY_MS / 1000}s (${answered === null ? 'nothing listens' : `last answer ${answered}`}). Its log: docker compose -p ${project} logs app`)
      return 1
    }
    await sleep(1000)
  }
  success(`Ready: ${environmentUrl(s.app.name, s.environment)}`)
  info(`From a shell: ${local}`)
  return 0
}

/** `slot down 0`: stops the main stack's containers. Their data is kept. */
export function downMainStack(root: string, command: string): number {
  const s = contextOrRefusal(root, command)
  if ('refused' in s)
    return s.refused
  step(`Stopping compose project ${s.projectName}...`)
  return docker(s, [...s.compose, 'stop'])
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
    failed = (spawnSync('docker', [...rm, ...ids], { stdio: 'inherit', cwd, env }).status ?? 1) || failed
  }
  return failed
}

/**
 * `nuke`: removes the main stack's containers, networks and volumes, the
 * databases' data with them. Only the app's own project goes: compose is
 * called with its name, and anything compose could not reach is found by the
 * project's label, matched whole, so `<app>-slot-1` or another app's project
 * is never touched. The image is kept, so the next `up` starts quickly.
 */
export async function nukeMainStack(root: string, args: string[]): Promise<number> {
  const s = contextOrRefusal(root, 'nuke')
  if ('refused' in s)
    return s.refused
  const unknown = args.filter(a => a !== '--yes')
  if (unknown.length)
    return refuse('nuke', `Usage: ./${s.app.name} nuke [--yes]; got ${unknown.join(' ')}.`, 2)
  const project = s.projectName
  try {
    await confirmRemoval(args.includes('--yes'), {
      what: `removing ${project}'s containers and volumes`,
      title: `Nuke ${project}`,
      warnings: [`This removes compose project ${project}: its containers, its network and its volumes, the databases' data with them.`],
      question: `Nuke ${project}?`,
    })
  }
  catch (error) {
    if (!(error instanceof Refusal))
      throw error
    // This module's refusals start with a capital.
    return refuse('nuke', error.message[0]!.toUpperCase() + error.message.slice(1), error.code)
  }

  step(`Removing compose project ${project} with its volumes...`)
  const status = docker(s, [...s.compose, 'down', '-v', '--remove-orphans'])
  const leftovers = removeLeftovers(project, root, s.env)
  if (status !== 0 || leftovers !== 0) {
    fail(status !== 0 ? `docker compose down exited ${status}.` : `Some of ${project}'s leftovers could not be removed; see above.`)
    return status || leftovers
  }
  success(`${project} is gone: containers, network and volumes.`)
  return 0
}
