import type { DockerRun } from './stack.js'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { environmentProject, environmentUrl, ENVIRONMENTS, portsFor, readAppFile } from './app.js'
import { checkoutEnvironment, devPidFile, isSandboxDirName, SLOT_NUMBERS, slotDir, WORKTREES_DIR } from './slot.js'
import { PROJECT_LABEL, runDocker } from './stack.js'
import { ownSandboxProjects, parseWorktreeList, sandboxDir, sandboxProject, sandboxSlugOf } from './wt.js'

/**
 * The app's environments as they are now: the main stack and slots 1 to 4,
 * each with its checkout, its branch, its containers, its dev server and the
 * sandboxes cut in it. This is the one reader of that state. `./stubapp slot
 * list` prints it, and `./stubapp slot list --json` prints it as JSON for
 * other tooling (a Fleet adapter); a script in the repo can import
 * `readEnvironments` instead. `wt-list` prints one home's slice of the same
 * read (`readSandboxes`), so the two never disagree about a container.
 *
 * It reads and changes nothing: git runs with `--no-optional-locks`, so a
 * poll never takes `index.lock` from a commit running beside it.
 */

/** One of a home's sandboxes, as `slot list --json` nests it and `wt-list` shows it. */
export interface SandboxStatus {
  slug: string
  /** Its checkout; null for a project whose directory is gone. */
  dir: string | null
  project: string
  /** Its branch, `detached` with no branch, null with no git worktree there. */
  branch: string | null
  services: { service: string, state: string, status: string }[]
}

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
  /** `branch` is what to show; detached, it names the branches on the commit, and `detached` is true. */
  git: { branch: string, detached: boolean, sha: string, subject: string, dirty: number } | null
  /** The project's containers, by compose service, sorted. */
  services: { service: string, state: string, status: string }[]
  /**
   * What serves the page: the `app` container in the main stack, the host
   * `nuxt dev` in a slot (with its pid). `ready` is its port answering.
   */
  dev: { running: boolean, ready: boolean, pid: number | null }
  /** The sandboxes cut in this checkout, by slug; none for a free slot. */
  sandboxes: SandboxStatus[]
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

/** The `docker volume ls` arguments that list the compose project of every volume, one a line. */
export const VOLUME_ARGS = ['volume', 'ls', '--filter', `label=${PROJECT_LABEL}`, '--format', `{{.Label "${PROJECT_LABEL}"}}`]

/** The sandbox directories under `home`'s `.worktrees/`, by slug, sorted; none when there is no such directory. */
export function listSandboxDirs(home: string): string[] {
  const root = path.join(path.resolve(home), WORKTREES_DIR)
  if (!fs.existsSync(root))
    return []
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(d => d.isDirectory() && isSandboxDirName(d.name))
    .map(d => d.name)
    .sort()
}

/** Every checkout that can cut sandboxes: the main checkout, then each slot that exists. */
export function sandboxHomes(mainRoot: string): string[] {
  return [path.resolve(mainRoot), ...SLOT_NUMBERS.map(n => slotDir(mainRoot, n)).filter(d => fs.existsSync(d))]
}

/** Whether `dir` is the top of a git worktree of its own (not a plain directory inside its home's). */
export function isWorktreeTop(dir: string, git: StatusProbes['git'] = REAL_PROBES.git): boolean {
  if (!fs.existsSync(dir))
    return false
  const top = git(dir, ['rev-parse', '--show-toplevel'])
  return top !== '' && top === fs.realpathSync(dir)
}

/** What Docker said, asked once: every compose project's containers, and every project that holds a volume. */
interface DockerRead {
  projects: Map<string, EnvironmentStatus['services']>
  volumeProjects: string[]
}

/** A slot that exists, with each form of its checkout's path git may print (as given, and real). */
export interface SlotPaths { n: number, paths: string[] }

/**
 * Pure. The home a directory-less sandbox belongs to: the first slot whose
 * `.worktrees/<slug>` git's worktree list still names (`records`, the
 * worktree paths as git prints them), else the main checkout (0). So a
 * project no home has a directory for is listed under exactly one home, and
 * one slot's teardown never takes another checkout's.
 */
export function orphanHome(slug: string, slots: SlotPaths[], records: Set<string>): number {
  return slots.find(s => s.paths.some(p => records.has(sandboxDir(p, slug))))?.n ?? 0
}

/**
 * The sandboxes of one home (the main checkout or a slot): every directory
 * under its `.worktrees/` that is one (`home.dirs`), and the app's sandbox
 * projects Docker has (containers or a volume) that no home has a directory
 * for and `orphanHome` gives this one (`home.orphans`).
 */
function sandboxesIn(app: string, home: { dir: string, dirs: string[], orphans: string[] }, docker: DockerRead, git: StatusProbes['git']): SandboxStatus[] {
  const slugs = new Set([...home.dirs, ...home.orphans])
  return [...slugs].sort().map((slug) => {
    const dir = home.dirs.includes(slug) ? sandboxDir(home.dir, slug) : null
    const project = sandboxProject(app, slug)
    const branch = dir && isWorktreeTop(dir, git) ? (git(dir, ['branch', '--show-current']) || 'detached') : null
    return { slug, dir, project, branch, services: docker.projects.get(project) ?? [] }
  })
}

/** What a detached checkout is on: the branches on the same commit. */
function detachedAt(git: StatusProbes['git'], dir: string): string {
  const at = git(dir, ['branch', '--points-at', 'HEAD', '--format=%(refname:short)']).split('\n').filter(b => b && !b.startsWith('('))
  return at.length ? `detached at ${at.slice(0, 3).join(', ')}${at.length > 3 ? `, +${at.length - 3}` : ''}` : 'detached'
}

/** The `git status` arguments whose output carries the commit, the branch and one line per uncommitted file. */
export const GIT_STATUS_ARGS = ['status', '--porcelain=v2', '--branch', '--no-ahead-behind']

/**
 * Pure. `GIT_STATUS_ARGS`'s output: the commit (null before the first one),
 * the branch ('' when detached) and the count of uncommitted files.
 */
export function parseGitStatus(stdout: string): { oid: string, branch: string, dirty: number } | null {
  const lines = stdout.split('\n').filter(Boolean)
  const header = (key: string) => lines.find(l => l.startsWith(`# branch.${key} `))?.slice(`# branch.${key} `.length) ?? ''
  const oid = header('oid')
  if (!/^[0-9a-f]{7,}$/.test(oid))
    return null
  const head = header('head')
  return { oid, branch: head === '(detached)' ? '' : head, dirty: lines.filter(l => !l.startsWith('#')).length }
}

/**
 * A checkout's commit, branch (or, detached, the branches on its commit) and
 * uncommitted files: one `git status` and one `git log`, as few spawns as
 * the read can make, since jTicket's Fleet page polls it.
 */
function readGit(git: StatusProbes['git'], dir: string): EnvironmentStatus['git'] {
  const status = parseGitStatus(git(dir, GIT_STATUS_ARGS))
  if (!status)
    return null
  return { branch: status.branch || detachedAt(git, dir), detached: !status.branch, sha: status.oid.slice(0, 7), subject: git(dir, ['log', '-1', '--format=%s']), dirty: status.dirty }
}

/**
 * Every environment of the app whose main checkout is `mainRoot`: the main
 * stack first, then slots 1 to 4, each with its sandboxes. Docker is asked
 * twice, once for every compose container and once for every volume, and
 * every environment and sandbox is read from those two answers.
 */
export async function readEnvironments(mainRoot: string, probes: StatusProbes = REAL_PROBES): Promise<EnvironmentStatus[]> {
  const app = readAppFile(mainRoot)
  const ps = probes.docker(PS_ARGS, mainRoot)
  const projects = servicesByProject(ps.status === 0 ? ps.stdout : '')
  // A sandbox whose containers are gone can still hold its test database's volume.
  const vols = probes.docker(VOLUME_ARGS, mainRoot)
  const docker: DockerRead = { projects, volumeProjects: vols.status === 0 ? vols.stdout.split('\n').map(l => l.trim()).filter(Boolean) : [] }
  const existing = sandboxHomes(mainRoot)
  const homes = ENVIRONMENTS.map((n) => {
    const dir = n === 0 ? path.resolve(mainRoot) : slotDir(mainRoot, n)
    const exists = existing.includes(dir)
    return { n, dir, exists, dirs: exists ? listSandboxDirs(dir) : [] }
  })
  // Another app's projects, and every one a home's directory claims, are never orphans.
  const orphans = ownSandboxProjects(app.name, [...projects.keys(), ...docker.volumeProjects], homes.flatMap(h => h.dirs)).map(p => sandboxSlugOf(app.name, p)!)
  const records = new Set(parseWorktreeList(probes.git(mainRoot, ['worktree', 'list', '--porcelain'])).map(e => e.dir))
  const slots = homes.filter(h => h.n !== 0 && h.exists).map(h => ({ n: h.n, paths: [h.dir, fs.realpathSync(h.dir)] }))
  const orphanOf = new Map(orphans.map(slug => [slug, orphanHome(slug, slots, records)]))
  return Promise.all(homes.map(async (home): Promise<EnvironmentStatus> => {
    const { n, dir, exists } = home
    const project = environmentProject(app.name, n)
    const ports = portsFor(app.portBase, n)
    const services = projects.get(project) ?? []
    const pid = n === 0 ? null : readDevPid(mainRoot, n, probes.pidAlive)
    const running = n === 0 ? services.some(s => s.service === 'app' && s.state === 'running') : pid !== null
    const own = orphans.filter(slug => orphanOf.get(slug) === n)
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
      sandboxes: exists ? sandboxesIn(app.name, { ...home, orphans: own }, docker, probes.git) : [],
    }
  }))
}

/**
 * Pure. `home`'s slice of a read: the sandboxes of the environment whose
 * checkout `home` is (the main checkout or a slot); none for a directory
 * that is neither.
 */
export function sandboxesOf(environments: EnvironmentStatus[], home: string): SandboxStatus[] {
  const want = path.resolve(home)
  return environments.find(e => path.resolve(e.dir) === want)?.sandboxes ?? []
}

/**
 * `home`'s sandboxes, read now: `sandboxesOf` over `readEnvironments` of its
 * app. That is the whole read, every environment's git state and dev server
 * included, so one home's listing costs what `slot list` does.
 */
export async function readSandboxes(home: string, probes: StatusProbes = REAL_PROBES): Promise<SandboxStatus[]> {
  return sandboxesOf(await readEnvironments(checkoutEnvironment(home).mainRoot, probes), home)
}
