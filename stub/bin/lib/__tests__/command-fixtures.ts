// What the specs that run a `bin/` command in a scratch repo share: a port
// block no other test process uses, a runner that knows the commands still
// running, git, the logs of the fakes and the page a fake `pnpm dev` serves. A
// spec that uses one calls its clean-up in its own `afterEach`, in this order:
// `killCommands`, `killDevServers`, the scratch folders, `releaseBlocks`.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE_MAX, BASE_MIN, BLOCK_SIZE, ENVIRONMENTS, portsFor } from '../app.js'
import { suiteTagVarFor } from '../docker.js'
import { devPidFile } from '../slot.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')

/** The port of a block that claims it: the last of those app.ts keeps back, which no environment uses. */
export const CLAIM_OFFSET = BLOCK_SIZE - 1

const claims: net.Server[] = []

/** Binds `port` on 127.0.0.1; null when another process has it. */
function bind(port: number): Promise<net.Server | null> {
  return new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.destroy())
    server.once('error', (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE' ? resolve(null) : reject(error))
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

function closed(server: net.Server): Promise<void> {
  return new Promise(resolve => server.close(() => resolve()))
}

/** Whether anything answers on `port` here. */
export function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: 'localhost' })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

/**
 * The base of a port block that is this case's alone until `releaseBlocks`.
 * Looking at a block's ports is not enough: two test processes that look at
 * the same moment both find them free. So a block is claimed by a bind, which
 * only one process gets, and its environments' ports are looked at after, for
 * whatever listens there without a claim. It starts below the top three
 * blocks, which the specs of the stub's own wizard make apps on.
 */
export async function claimBlock(): Promise<number> {
  for (let base = BASE_MAX - 300; base >= BASE_MIN; base -= BLOCK_SIZE) {
    const claim = await bind(base + CLAIM_OFFSET)
    if (!claim)
      continue
    const ports = ENVIRONMENTS.flatMap(n => Object.values(portsFor(base, n)))
    if (!(await Promise.all(ports.map(listening))).some(Boolean)) {
      claims.push(claim)
      return base
    }
    await closed(claim)
  }
  throw new Error('No block base is free on this machine.')
}

/** Gives up every block claimed here. Last in an `afterEach`: what used the ports is gone by then. */
export async function releaseBlocks(): Promise<void> {
  await Promise.all(claims.splice(0).map(closed))
}

export interface CommandResult { status: number | null, stdout: string, stderr: string }

interface Running { pid: number | undefined, ended: Promise<unknown> }

const running = new Set<Running>()

/**
 * SIGKILL to the whole process group `pid` leads. An empty pid file reads as 0,
 * and `kill(-0)` is this process's own group; `kill(-1)` is every process of
 * the user's. So neither is ever sent.
 */
export function killGroup(pid: number | undefined): void {
  if (!pid || pid <= 1)
    return
  try { process.kill(-pid, 'SIGKILL') }
  catch {}
}

/**
 * Runs a `bin/` script with the stub's tsx, to its end, without blocking this
 * process, so a server the case started can answer it; stdin is closed, as
 * under an agent. It leads a process group of its own: tsx runs the script in
 * a child, and that child outlives a signal to tsx alone.
 */
export function runCommand(script: string, args: string[], { cwd, env }: { cwd: string, env: NodeJS.ProcessEnv }): Promise<CommandResult> {
  const child = spawn(tsx, [script, ...args], { cwd, env, detached: true })
  const result = new Promise<CommandResult>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.stdin.end()
    child.on('error', reject)
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
  const command: Running = { pid: child.pid, ended: result.catch(() => {}).then(() => running.delete(command)) }
  running.add(command)
  return result
}

/**
 * Kills every command still running, with the programs it started, and waits
 * until they are gone: a case that passes its time limit stops waiting for its
 * command, and does not stop it.
 */
export async function killCommands(): Promise<void> {
  const left = [...running]
  for (const { pid } of left)
    killGroup(pid)
  await Promise.all(left.map(command => command.ended))
}

/** Kills the slots' dev servers that a scratch repo's pid files name. */
export function killDevServers(mainRoot: string): void {
  for (const n of ENVIRONMENTS) {
    const file = devPidFile(mainRoot, n)
    if (fs.existsSync(file))
      killGroup(Number(fs.readFileSync(file, 'utf8')))
  }
}

/** How long a fake dev server lives when nothing stops it: longer than any case's time limit. */
const DEV_SERVER_LIFE_MS = 120_000

/**
 * What a fake `pnpm dev` runs with `node -e "…" <port>`: a page on that port,
 * as `nuxt dev` serves one, with the database URL it was given. It ends by
 * itself, so one that no clean-up reached does not hold its port for days.
 * With no `$`, backquote or double quote, it can stand in a double-quoted
 * shell word.
 */
export function fakeDevServer(lifeMs = DEV_SERVER_LIFE_MS): string {
  return `setTimeout(() => process.exit(), ${lifeMs}); require('http').createServer((q, s) => s.end(process.env.NUXT_DATABASE_URL + ' ' + process.env.NUXT_APP_URL)).listen(Number(process.argv[1]))`
}

/**
 * The environment a command under test runs with: the host's, with `extra`
 * over it, less the fixture app's suite tag. The scratch app is named `brain`,
 * so the sweep of an app made from the stub under that name sets
 * BRAIN_SUITE_TAG, and the command under test would hand it on to every
 * container step it logs (`appExecArgs`).
 */
export function childEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra }
  delete env[suiteTagVarFor('brain')]
  return env
}

/** Runs git in `cwd` as a user of its own, and gives what it printed. */
export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/** The lines of a fake's log; none when it was never written. */
export function lines(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
}
