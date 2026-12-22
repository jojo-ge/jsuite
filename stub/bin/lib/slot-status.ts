import type { DockerRun } from './stack.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import { environmentProject, environmentUrl, ENVIRONMENTS, portsFor, readAppFile } from './app.js'
import { devPidFile, slotDir } from './slot.js'
import { PROJECT_LABEL, runDocker } from './stack.js'

/**
 * The app's environments as they are now: the main stack and slots 1 to 4,
 * each with its checkout, its branch, its containers and its dev server. This
 * is the one reader of that state. `./stubapp slot list` prints it, and
 * `./stubapp slot list --json` prints it as JSON for other tooling (a Fleet
 * adapter); a script in the repo can import `readEnvironments` instead.
 *
 * It reads and changes nothing: git runs with `--no-optional-locks`, so a
 * poll never takes `index.lock` from a commit running beside it.
 */

export interface EnvironmentStatus {
  /** 0 is the main stack; 1 to 4 are the slots. */
  n: number
  name: string
  /** The checkout. A slot's may not exist yet: then `exists` is false and the slot is free. */
  dir: string
  exists: boolean
  /** The compose project. */
  project: string
  url: string
  /** Each service of the table's host port. */
  ports: Record<string, number>
  git: { branch: string, sha: string, subject: string, dirty: number } | null
  /** The project's containers, by compose service, sorted. */
  services: { service: string, state: string, status: string }[]
  /**
   * What serves the page: the `app` container in the main stack, the host
   * `nuxt dev` in a slot (with its pid). `ready` is its port answering.
   */
  dev: { running: boolean, ready: boolean, pid: number | null }
}

/** What the reader asks the machine; the specs pass their own. */
export interface StatusProbes {
  docker: DockerRun
  git: (dir: string, args: string[]) => string
  portOpen: (port: number) => Promise<boolean>
  pidAlive: (pid: number) => boolean
}

function realGit(dir: string, args: string[]): string {
  const result = spawnSync('git', ['--no-optional-locks', '-C', dir, ...args], { encoding: 'utf8' })
  return result.status === 0 ? (result.stdout ?? '').trim() : ''
}

/** Whether something answers on `localhost:<port>`. */
export function portOpen(port: number, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: 'localhost' })
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Whether a process with this pid is alive (or alive under another user). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const REAL_PROBES: StatusProbes = { docker: runDocker, git: realGit, portOpen, pidAlive }

/** The pid a slot's dev server pid file names, when that process is alive. */
export function readDevPid(mainRoot: string, n: number, alive: (pid: number) => boolean = pidAlive): number | null {
  const file = devPidFile(mainRoot, n)
  if (!fs.existsSync(file))
    return null
  const pid = Number(fs.readFileSync(file, 'utf8').trim())
  return Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : null
}

/** The `docker ps` arguments that list every compose container with its project, service, state and status. */
export const PS_ARGS = ['ps', '-a', '--filter', `label=${PROJECT_LABEL}`, '--format', `{{.Label "${PROJECT_LABEL}"}}\t{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Status}}`]

/** Pure. `docker ps` output in `PS_ARGS`'s format, by project, each project's services sorted. */
export function servicesByProject(stdout: string): Map<string, EnvironmentStatus['services']> {
  const projects = new Map<string, EnvironmentStatus['services']>()
  for (const line of stdout.split('\n')) {
    const [project, service, state, status] = line.split('\t')
    if (!project || !service)
      continue
    if (!projects.has(project))
      projects.set(project, [])
    projects.get(project)!.push({ service, state: state ?? '', status: status ?? '' })
  }
  for (const services of projects.values())
    services.sort((a, b) => a.service.localeCompare(b.service))
  return projects
}

/** What a checkout is on: its branch, or, detached, the branches on the same commit. */
function currentBranch(git: StatusProbes['git'], dir: string): string {
  const branch = git(dir, ['branch', '--show-current'])
  if (branch)
    return branch
  const at = git(dir, ['branch', '--points-at', 'HEAD', '--format=%(refname:short)']).split('\n').filter(b => b && !b.startsWith('('))
  return at.length ? `detached at ${at.slice(0, 3).join(', ')}${at.length > 3 ? `, +${at.length - 3}` : ''}` : 'detached'
}

function readGit(git: StatusProbes['git'], dir: string): EnvironmentStatus['git'] {
  const sha = git(dir, ['rev-parse', '--short', 'HEAD'])
  if (!sha)
    return null
  const status = git(dir, ['status', '--porcelain'])
  return { branch: currentBranch(git, dir), sha, subject: git(dir, ['log', '-1', '--format=%s']), dirty: status ? status.split('\n').length : 0 }
}

/** Every environment of the app whose main checkout is `mainRoot`: the main stack first, then slots 1 to 4. */
export async function readEnvironments(mainRoot: string, probes: StatusProbes = REAL_PROBES): Promise<EnvironmentStatus[]> {
  const app = readAppFile(mainRoot)
  const ps = probes.docker(PS_ARGS, mainRoot)
  const projects = servicesByProject(ps.status === 0 ? ps.stdout : '')
  return Promise.all(ENVIRONMENTS.map(async (n): Promise<EnvironmentStatus> => {
    const dir = n === 0 ? mainRoot : slotDir(mainRoot, n)
    const exists = n === 0 || fs.existsSync(dir)
    const project = environmentProject(app.name, n)
    const ports = portsFor(app.portBase, n)
    const services = projects.get(project) ?? []
    const pid = n === 0 ? null : readDevPid(mainRoot, n, probes.pidAlive)
    const running = n === 0 ? services.some(s => s.service === 'app' && s.state === 'running') : pid !== null
    return {
      n,
      name: n === 0 ? 'main' : `slot ${n}`,
      dir,
      exists,
      project,
      url: environmentUrl(app.name, n),
      ports,
      git: exists ? readGit(probes.git, dir) : null,
      services,
      dev: { running, ready: running && await probes.portOpen(ports.app!), pid },
    }
  }))
}
