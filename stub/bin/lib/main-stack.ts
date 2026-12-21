import type { AppFile } from './app.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { appNames, environmentHost, portsFor, readAppFile } from './app.js'
import { closePrompt, confirm } from './prompt.js'
import { composeArgs, labelListArgs, mainStackEnv, orbstackProblem, runDocker } from './stack.js'
import { banner, fail, info, step, success, warn } from './ui.js'

/**
 * Starting, stopping and removing the main stack, for `up`, `slot up 0`,
 * `slot down 0` and `nuke`. Each returns the exit code for its command. A
 * refusal is one line on stderr, `<command>: <why>`, and runs nothing.
 */

/** How long `up` waits for the app to answer on its port once compose is done. */
const APP_READY_MS = 180_000

function refuse(command: string, why: string, code = 1): number {
  console.error(`${command}: ${why}`)
  return code
}

interface Stack {
  root: string
  app: AppFile
  /** compose's environment: the shell's, with the values app.json decides laid over it. */
  env: NodeJS.ProcessEnv
  compose: string[]
}

/** The main stack as app.json and `.env` describe it, or the one-line refusal when app.json is bad. */
function stack(root: string, command: string): Stack | { refused: number } {
  try {
    const app = readAppFile(root)
    const envFile = path.join(root, '.env')
    const envText = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : ''
    return { root, app, env: { ...process.env, ...mainStackEnv(app, envText) }, compose: composeArgs(root, app) }
  }
  catch (error) {
    return { refused: refuse(command, (error as Error).message) }
  }
}

function docker(s: Stack, args: string[]): number {
  return spawnSync('docker', args, { stdio: 'inherit', cwd: s.root, env: s.env }).status ?? 1
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * The status the app answers `url` with, or null when nothing answers. The dev
 * server answers 503 while it builds, so `up` waits for less than 500.
 */
async function statusAt(url: string): Promise<number | null> {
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
  const s = stack(root, command)
  if ('refused' in s)
    return s.refused
  const problem = orbstackProblem(runDocker, root)
  if (problem)
    return refuse(command, problem)

  const { project } = appNames(s.app.name)
  const port = portsFor(s.app.portBase, 0).app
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
  success(`Ready: https://${environmentHost(s.app.name, 0)}`)
  info(`From a shell: ${local}`)
  return 0
}

/** `slot down 0`: stops the main stack's containers. Their data is kept. */
export function downMainStack(root: string, command: string): number {
  const s = stack(root, command)
  if ('refused' in s)
    return s.refused
  step(`Stopping compose project ${appNames(s.app.name).project}...`)
  return docker(s, [...s.compose, 'stop'])
}

/**
 * `nuke`: removes the main stack's containers, networks and volumes, the
 * databases' data with them. Only the app's own project goes: compose is
 * called with its name, and anything compose could not reach is found by the
 * project's label, matched whole, so `<app>-slot-1` or another app's project
 * is never touched. The image is kept, so the next `up` starts quickly.
 */
export async function nukeMainStack(root: string, args: string[]): Promise<number> {
  const s = stack(root, 'nuke')
  if ('refused' in s)
    return s.refused
  const unknown = args.filter(a => a !== '--yes')
  if (unknown.length)
    return refuse('nuke', `Usage: ./${s.app.name} nuke [--yes]; got ${unknown.join(' ')}.`, 2)
  const { project } = appNames(s.app.name)
  if (!args.includes('--yes')) {
    if (!process.stdin.isTTY)
      return refuse('nuke', `Removing ${project}'s containers and volumes needs a "yes": pass --yes when there is no terminal to ask in.`, 2)
    banner(`Nuke ${project}`)
    warn(`This removes compose project ${project}: its containers, its network and its volumes, the databases' data with them.`)
    const ok = await confirm(`Nuke ${project}?`)
    closePrompt()
    if (!ok)
      return refuse('nuke', 'Aborted. Nothing was removed.')
  }

  step(`Removing compose project ${project} with its volumes...`)
  const status = docker(s, [...s.compose, 'down', '-v', '--remove-orphans'])
  let leftovers = 0
  for (const kind of ['container', 'network', 'volume'] as const) {
    const found = runDocker(labelListArgs(kind, project), root)
    const ids = found.status === 0 ? found.stdout.trim().split('\n').filter(Boolean) : []
    if (!ids.length)
      continue
    step(`Removing ${ids.length} leftover ${kind}(s) of ${project}`)
    const rm = kind === 'container' ? ['rm', '-f'] : [kind, 'rm']
    leftovers = docker(s, [...rm, ...ids]) || leftovers
  }
  if (status !== 0 || leftovers !== 0) {
    fail(status !== 0 ? `docker compose down exited ${status}.` : `Some of ${project}'s leftovers could not be removed; see above.`)
    return status || leftovers
  }
  success(`${project} is gone: containers, network and volumes.`)
  return 0
}
