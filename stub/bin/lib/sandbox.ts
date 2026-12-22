import type { StackContext } from './docker.js'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { readAppFile } from './app.js'
import { checkoutStackContext, MAIN_ENVIRONMENT } from './docker.js'
import { removeLeftovers } from './main-stack.js'
import { closePrompt, confirm } from './prompt.js'
import { checkoutEnvironment, isSandboxDirName, SLOT_NUMBERS, slotDir, WORKTREES_DIR } from './slot.js'
import { PS_ARGS, servicesByProject } from './slot-status.js'
import { labelListArgs, orbstackProblem, runDocker } from './stack.js'
import { banner, info, step, success, warn } from './ui.js'
import { mergedCandidates, ownSandboxProjects, parseWorktreeList, sandboxDir, sandboxEnvText, sandboxProject, sandboxSlugOf, slugify, WT_COMPOSE_FILE } from './wt.js'

/**
 * Making, switching, syncing, listing and removing sandboxes: what the `wt-*`
 * commands and `slot destroy-sandbox` run. The names and paths are wt.ts's.
 * A refusal or a failed step throws a `Refusal`, one line and an exit code,
 * which the command prints as `<command>: <why>`.
 */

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

export class Refusal extends Error {
  constructor(message: string, readonly code = 1) {
    super(message)
  }
}

interface RunOptions { cwd: string, env?: NodeJS.ProcessEnv, allowFail?: boolean }

/** Runs a command with its output on this terminal; a non-zero exit refuses unless `allowFail`. */
function run(cmd: string, args: string[], opts: RunOptions): number {
  const status = spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], cwd: opts.cwd, env: opts.env ?? process.env }).status ?? 1
  if (status !== 0 && !opts.allowFail)
    throw new Refusal(`\`${cmd} ${args.join(' ')}\` exited ${status}.`, status)
  return status
}

/** One git call's output, trimmed, or null when it fails. `--no-optional-locks`: a read never takes `index.lock`. */
function gitOut(cwd: string, args: string[]): string | null {
  const result = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8' })
  return result.status === 0 ? (result.stdout ?? '').trim() : null
}

function refuseUnlessOrbStack(cwd: string): void {
  const problem = orbstackProblem(runDocker, cwd)
  if (problem)
    throw new Refusal(problem)
}

/**
 * The checkout a `wt-*` command at `checkout` works for: the main checkout or
 * a slot. Inside a sandbox it is refused: a sandbox cuts no sandboxes.
 */
export function sandboxHomeFor(checkout: string, command: string): string {
  const { sandbox } = checkoutEnvironment(checkout)
  if (sandbox)
    throw new Refusal(`run ${command} from the checkout that cut this sandbox, ${sandbox.home}, not from inside it.`, 2)
  return path.resolve(checkout)
}

/** A sandbox's stack, through docker.ts's one constructor, from its home's app.json, so a half-made one can still be removed. */
export function sandboxStack(home: string, slug: string): StackContext {
  const dir = sandboxDir(home, slug)
  const envFile = path.join(dir, '.env')
  return checkoutStackContext(dir, readAppFile(checkoutEnvironment(home).mainRoot), fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '')
}

/** `docker compose exec` with no TTY asked for when there is no terminal, so a run under an agent or a pipe never stops. */
function execArgs(s: StackContext, args: string[]): string[] {
  return [...s.compose, 'exec', ...(process.stdin.isTTY ? [] : ['-T']), 'app', ...args]
}

function compose(s: StackContext, args: string[], allowFail = false): number {
  return run('docker', [...s.compose, ...args], { cwd: s.projectDir, env: s.env, allowFail })
}

function inApp(s: StackContext, args: string[], allowFail = false): number {
  return run('docker', execArgs(s, args), { cwd: s.projectDir, env: s.env, allowFail })
}

function branchExists(cwd: string, branch: string): boolean {
  return gitOut(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]) !== null
}

/**
 * The local default branch: `init.defaultBranch` when that branch exists,
 * else `main`, else `master`; null when the repo has none of them.
 */
export function localDefaultBranch(cwd: string): string | null {
  const configured = gitOut(cwd, ['config', 'init.defaultBranch'])
  return [configured, 'main', 'master'].find((b): b is string => !!b && branchExists(cwd, b)) ?? null
}

/**
 * What a new branch or a detached sandbox starts from when no `--from` names
 * it. In a slot, the slot's HEAD: a slot shows one branch, and a ticket cut
 * inside it starts there. In the main checkout, the default branch: from
 * `origin` when the repo has that remote (fetched first), else the local one,
 * so an app with no remote yet works.
 */
export function defaultBase(home: string): { ref: string, said: string } {
  const { environment } = checkoutEnvironment(home)
  if (environment !== MAIN_ENVIRONMENT) {
    // Resolved here, in the slot, so a caller standing in a sandbox of it
    // starts from the slot's HEAD and not its own.
    const head = gitOut(home, ['rev-parse', 'HEAD'])
    if (!head)
      throw new Refusal(`slot ${environment} has no HEAD to start from. Pass --from <ref>.`, 2)
    return { ref: head, said: `slot ${environment}'s HEAD` }
  }
  const branch = localDefaultBranch(home)
  const remotes = (gitOut(home, ['remote']) ?? '').split('\n')
  if (remotes.includes('origin')) {
    const name = branch ?? 'main'
    step(`Fetching origin ${name}...`)
    if (run('git', ['fetch', 'origin', name], { cwd: home, allowFail: true }) !== 0)
      throw new Refusal(`\`git fetch origin ${name}\` failed. Pass --from <ref> to start from something local.`)
    return { ref: `origin/${name}`, said: `origin/${name}` }
  }
  if (!branch)
    throw new Refusal('no --from, and the repo has no origin remote and no local main or master to start from. Pass --from <ref>.', 2)
  return { ref: branch, said: `the local default branch, ${branch}` }
}

export interface CreateOptions {
  /** The branch to check out or make, or, with `detach`, the pooled sandbox's name. */
  name: string
  from?: string
  detach?: boolean
}

/**
 * Makes a sandbox in `home` (the main checkout or a slot): the git worktree
 * at `.worktrees/<slug>/` on the branch (made from `from`, else the default
 * base, when it does not exist) or detached; its `.env`; its stack under
 * `<app>-wt-<slug>`, publishing no host port; and Nuxt's types in its `app`
 * container. A failure after the worktree is made leaves it for
 * `slot destroy-sandbox`, which the refusal names.
 */
export async function createSandbox(home: string, opts: CreateOptions): Promise<string> {
  const { environment, mainRoot } = checkoutEnvironment(home)
  const app = readAppFile(mainRoot)
  let slug: string
  try {
    slug = slugify(opts.name)
  }
  catch (error) {
    throw new Refusal((error as Error).message, 2)
  }
  const dir = sandboxDir(home, slug)
  const project = sandboxProject(app.name, slug)
  const destroyCommand = `./${app.name} slot destroy-sandbox ${environment} ${slug} --yes --force`
  if (fs.existsSync(dir))
    throw new Refusal(`sandbox ${slug} already exists, at ${dir}. To start over: ${destroyCommand}`, 2)
  // The project is named by the slug alone, so one slug is one sandbox in the
  // whole app: a second, cut in another home, would share its stack.
  const elsewhere = sandboxHomes(mainRoot).find(h => h !== path.resolve(home) && listSandboxDirs(h).includes(slug))
  if (elsewhere) {
    const there = checkoutEnvironment(elsewhere).environment
    throw new Refusal(`sandbox ${slug} already exists in ${there === MAIN_ENVIRONMENT ? 'the main checkout' : `slot ${there}`}, and the two would share ${project}. Pick another name, or remove it: ./${app.name} slot destroy-sandbox ${there} ${slug} --yes --force`, 2)
  }
  refuseUnlessOrbStack(home)
  const leftovers = runDocker(labelListArgs('container', project), home)
  if (leftovers.stdout.trim())
    throw new Refusal(`compose project ${project} already has containers. \`./${app.name} wt-list\` shows them; ${destroyCommand} removes them.`, 2)

  banner(`Create sandbox ${slug}`)
  let gitArgs: string[]
  if (opts.detach) {
    const base = opts.from ? { ref: opts.from, said: opts.from } : defaultBase(home)
    step(`Making the git worktree ${path.relative(home, dir)}, detached at ${base.said}...`)
    gitArgs = ['worktree', 'add', '--detach', dir, base.ref]
  }
  else if (branchExists(home, opts.name)) {
    // A ticket dispatched again, or carried over, finds its branch made: it
    // goes on from there, and `--from` names only where a new one starts.
    if (opts.from !== undefined)
      info(`Branch ${opts.name} exists, so it is checked out as it is; --from ${opts.from} is not used.`)
    step(`Making the git worktree ${path.relative(home, dir)} on ${opts.name}...`)
    gitArgs = ['worktree', 'add', dir, opts.name]
  }
  else {
    const base = opts.from ? { ref: opts.from, said: opts.from } : defaultBase(home)
    step(`Making the git worktree ${path.relative(home, dir)} on a new branch ${opts.name}, from ${base.said}...`)
    gitArgs = ['worktree', 'add', '-b', opts.name, dir, base.ref]
  }
  run('git', gitArgs, { cwd: home })

  step('Writing the sandbox\'s .env...')
  const homeEnv = ['.env', '.env.example'].map(f => path.join(home, f)).find(f => fs.existsSync(f))
  fs.writeFileSync(path.join(dir, '.env'), sandboxEnvText(homeEnv ? fs.readFileSync(homeEnv, 'utf8') : '', app, environment))

  const s = sandboxStack(home, slug)
  step(`Starting compose project ${project}: its test database and the runners' container...`)
  if (compose(s, ['up', '-d', '--wait'], true) !== 0)
    throw new Refusal(`\`docker compose up\` failed for ${project}; the worktree is left. To remove it: ${destroyCommand}`)
  step('Preparing Nuxt in the runners\' container...')
  if (inApp(s, ['pnpm', 'nuxt', 'prepare'], true) !== 0)
    throw new Refusal(`\`nuxt prepare\` failed in ${project}; the sandbox is left. To remove it: ${destroyCommand}`)
  console.log()
  success(`Sandbox ${slug} ready, on ${opts.detach ? 'no branch (detached)' : opts.name}, in ${project}.`)
  info(`cd ${path.relative(process.cwd(), dir) || '.'}`)
  info(`Remove it with: ${destroyCommand}`)
  return dir
}

function lockHash(dir: string): string {
  const file = path.join(dir, 'pnpm-lock.yaml')
  return fs.existsSync(file) ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') : ''
}

/**
 * The container install from the sandbox's lockfile, unattended. The image
 * installs from the store under /root; in the container pnpm picks
 * /app/.pnpm-store, on the bind mount's filesystem. A store change makes pnpm
 * purge `node_modules` first, and without a TTY it asks and aborts
 * (ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY), so the purge is confirmed in
 * the command and compose is asked for no TTY when there is no terminal. Then
 * Nuxt's types, for the branch now checked out.
 */
export function syncSandbox(s: StackContext): void {
  step(`Installing from pnpm-lock.yaml in ${s.projectName}'s app container...`)
  inApp(s, ['pnpm', 'install', '--frozen-lockfile', '--config.confirm-modules-purge=false'])
  step('Preparing Nuxt in the runners\' container...')
  inApp(s, ['pnpm', 'nuxt', 'prepare'])
}

/** Uncommitted paths in a worktree; none for a directory git does not know as a worktree of its own. */
export function uncommitted(dir: string): number {
  if (!isWorktree(dir))
    return 0
  const out = gitOut(dir, ['status', '--porcelain'])
  return out ? out.split('\n').length : 0
}

/** Whether `dir` is the top of a git worktree of its own (not a plain directory inside its home's). */
function isWorktree(dir: string): boolean {
  if (!fs.existsSync(dir))
    return false
  const top = gitOut(dir, ['rev-parse', '--show-toplevel'])
  return top !== null && top === fs.realpathSync(dir)
}

/** Whether git, from `home`, lists a worktree at `dir`, there or not. */
function gitKnowsWorktree(home: string, dir: string): boolean {
  const want = [path.resolve(dir), fs.existsSync(dir) ? fs.realpathSync(dir) : null]
  return parseWorktreeList(gitOut(home, ['worktree', 'list', '--porcelain']) ?? '').some(e => want.includes(e.dir))
}

/**
 * Switches the sandbox at `dir` (a pooled one, or any) to another branch: an
 * existing one, a new one from `from` (else the default base), or, detached,
 * a ref. Refuses on uncommitted work. When the lockfile moved, the container
 * install follows it (`syncSandbox`); Nuxt's types are prepared either way.
 */
export function switchSandbox(dir: string, target: { branch?: string, detach?: string, from?: string }): void {
  const { sandbox } = checkoutEnvironment(dir)
  if (!sandbox)
    throw new Refusal('run it inside the sandbox to switch: this checkout is no sandbox.', 2)
  const dirty = uncommitted(dir)
  if (dirty)
    throw new Refusal(`the sandbox has ${dirty} uncommitted change(s); nothing was switched. Commit them, or stash them, first.`)
  const s = sandboxStack(sandbox.home, sandbox.slug)
  refuseUnlessOrbStack(dir)
  const before = lockHash(dir)
  if (target.detach !== undefined) {
    run('git', ['switch', '--detach', target.detach], { cwd: dir })
  }
  else if (branchExists(dir, target.branch!)) {
    if (target.from !== undefined)
      info(`Branch ${target.branch} exists, so it is checked out as it is; --from ${target.from} is not used.`)
    run('git', ['switch', target.branch!], { cwd: dir })
  }
  else {
    const base = target.from ?? defaultBase(sandbox.home).ref
    run('git', ['switch', '-c', target.branch!, base], { cwd: dir })
  }
  if (lockHash(dir) !== before) {
    info('pnpm-lock.yaml moved with the branch.')
    syncSandbox(s)
  }
  else {
    step('Preparing Nuxt in the runners\' container...')
    inApp(s, ['pnpm', 'nuxt', 'prepare'])
  }
  success(`Sandbox ${sandbox.slug} is on ${target.detach !== undefined ? `${target.detach} (detached)` : target.branch}.`)
}

/**
 * Removes the images compose built for one sandbox's project, found by the
 * project's label matched whole: each sandbox builds its `app` image under its
 * own name, and `down --rmi` cannot reach one whose compose file is gone.
 * The build cache is kept, so the next sandbox builds quickly.
 */
function removeImages(project: string, cwd: string): number {
  const found = runDocker(['images', '-q', '--filter', `label=com.docker.compose.project=${project}`], cwd)
  const ids = [...new Set(found.status === 0 ? found.stdout.trim().split('\n').filter(Boolean) : [])]
  if (!ids.length)
    return 0
  step(`Removing ${ids.length} leftover image(s) of ${project}`)
  return spawnSync('docker', ['rmi', '-f', ...ids], { stdio: ['ignore', 'inherit', 'inherit'], cwd }).status ?? 1
}

/** Whether `dirs` (the process's directory, the shell's `$PWD`) holds `target` or a directory below it. */
function standsIn(target: string, dirs: (string | undefined)[]): boolean {
  const real = (d: string) => fs.existsSync(d) ? fs.realpathSync(d) : path.resolve(d)
  const root = real(target)
  return dirs.some(d => !!d && (real(d) === root || real(d).startsWith(root + path.sep)))
}

export interface DestroyOptions { force?: boolean, yes?: boolean }

/**
 * Removes sandbox `slug` of `home`, in any state: its stack with its volumes
 * and image (by compose when its file is there, then by the project's label
 * for whatever compose could not reach, images included), its worktree (git's, or a directory
 * git no longer knows, and git's record of one whose directory is gone). The
 * branch is kept. Uncommitted work is refused unless `force`; with no "yes"
 * and no terminal it refuses too. Run from inside the sandbox, it steps out to
 * the home first, and says so: the shell's directory is gone after it.
 */
export async function destroySandbox(home: string, slug: string, opts: DestroyOptions = {}): Promise<void> {
  // Docker runs from the main checkout, which is there whatever state the sandbox, or its slot, is in.
  const { mainRoot } = checkoutEnvironment(home)
  const app = readAppFile(mainRoot)
  const dir = sandboxDir(home, slug)
  const s = sandboxStack(home, slug)
  const known = fs.existsSync(dir) || gitKnowsWorktree(home, dir)
  const docker = runDocker(labelListArgs('container', s.projectName), mainRoot).stdout.trim()
    || runDocker(labelListArgs('volume', s.projectName), mainRoot).stdout.trim()
  if (!known && !docker)
    throw new Refusal(`there is no sandbox ${slug} in ${home}: no directory, no git worktree and no containers or volumes of ${s.projectName}. \`./${app.name} wt-list\` shows them.`, 2)
  const dirty = uncommitted(dir)
  if (dirty && !opts.force)
    throw new Refusal(`sandbox ${slug} has ${dirty} uncommitted change(s); nothing was removed. Commit them, or pass --force to lose them.`)
  if (!opts.yes) {
    if (!process.stdin.isTTY)
      throw new Refusal(`removing sandbox ${slug} needs a "yes": pass --yes when there is no terminal to ask in.`, 2)
    banner(`Destroy sandbox ${slug}`)
    warn(`This removes compose project ${s.projectName} with its volumes, and the worktree at ${dir}. The branch is kept.`)
    const ok = await confirm(`Destroy sandbox ${slug}?`)
    closePrompt()
    if (!ok)
      throw new Refusal('aborted. Nothing was removed.')
  }

  const inside = standsIn(dir, [process.cwd(), process.env.PWD])
  if (inside)
    process.chdir(home)
  step(`Removing compose project ${s.projectName} with its volumes...`)
  const down = fs.existsSync(path.join(dir, WT_COMPOSE_FILE))
    ? compose(s, ['down', '-v', '--remove-orphans', '--rmi', 'local'], true)
    : 0
  const left = [removeLeftovers(s.projectName, mainRoot, s.env), removeImages(s.projectName, mainRoot)].find(code => code !== 0) ?? 0
  if (isWorktree(dir) || gitKnowsWorktree(home, dir)) {
    step(`Removing the worktree ${path.relative(home, dir)}...`)
    // Twice --force: a locked worktree too. .env and node_modules are ignored files, which go with it.
    const removed = run('git', ['worktree', 'remove', ...(opts.force ? ['--force', '--force'] : []), dir], { cwd: home, allowFail: true })
    if (removed !== 0 && !opts.force)
      throw new Refusal(`git worktree remove failed for sandbox ${slug}. Its stack and volumes are gone; pass --force to remove the directory.`)
  }
  // A directory git never knew, or no longer knows, as a worktree. (One git
  // knows whose directory is gone, or locked, `worktree remove` took above.)
  fs.rmSync(dir, { recursive: true, force: true })
  if (down !== 0 || left !== 0)
    throw new Refusal(`sandbox ${slug}'s worktree is gone, but some of ${s.projectName} could not be removed; see above.`)
  success(`Sandbox ${slug} destroyed. Its branch is kept.`)
  if (inside)
    info(`Your shell stood inside it, and that directory is gone: cd ${home}`)
}

/** One of a home's sandboxes as `wt-list` shows it. */
export interface SandboxStatus {
  slug: string
  /** Its checkout; null for a project whose directory is gone. */
  dir: string | null
  project: string
  /** Its branch, `detached` with no branch, null with no git worktree there. */
  branch: string | null
  services: { service: string, state: string, status: string }[]
}

/**
 * `home`'s sandboxes: every directory under its `.worktrees/` that is one,
 * and every compose project of the app's sandboxes Docker has that no other
 * home's directory claims. Another app's projects are never listed.
 */
export function readSandboxes(home: string): SandboxStatus[] {
  const { mainRoot } = checkoutEnvironment(home)
  const app = readAppFile(mainRoot)
  const ps = runDocker(PS_ARGS, home)
  const projects = servicesByProject(ps.status === 0 ? ps.stdout : '')
  // A sandbox whose containers are gone can still hold its test database's volume.
  const vols = runDocker(['volume', 'ls', '--filter', 'label=com.docker.compose.project', '--format', '{{.Label "com.docker.compose.project"}}'], home)
  const volumeProjects = vols.status === 0 ? vols.stdout.split('\n').map(l => l.trim()).filter(Boolean) : []
  const others = sandboxHomes(mainRoot).filter(h => h !== path.resolve(home)).flatMap(listSandboxDirs)
  const dirs = listSandboxDirs(home)
  const slugs = new Set([...dirs, ...ownSandboxProjects(app.name, [...projects.keys(), ...volumeProjects], others).map(p => sandboxSlugOf(app.name, p)!)])
  return [...slugs].sort().map((slug) => {
    const dir = dirs.includes(slug) ? sandboxDir(home, slug) : null
    const project = sandboxProject(app.name, slug)
    const branch = dir && isWorktree(dir) ? (gitOut(dir, ['branch', '--show-current']) || 'detached') : null
    return { slug, dir, project, branch, services: projects.get(project) ?? [] }
  })
}

/**
 * Removes every one of `home`'s sandboxes (`readSandboxes`): each in any
 * state, its uncommitted work lost. Another home's sandboxes, the slots and
 * another app's projects are never touched.
 */
export async function nukeSandboxes(home: string, opts: { yes?: boolean } = {}): Promise<number> {
  const sandboxes = readSandboxes(home)
  if (!sandboxes.length) {
    success('No sandboxes here: nothing to remove.')
    return 0
  }
  if (!opts.yes) {
    if (!process.stdin.isTTY)
      throw new Refusal(`removing ${sandboxes.length} sandbox(es) needs a "yes": pass --yes when there is no terminal to ask in.`, 2)
    banner('Nuke every sandbox here')
    for (const sb of sandboxes)
      warn(`  ${sb.slug}  ${sb.project}  ${sb.dir ?? '(directory gone)'}`)
    warn('This removes each one\'s stack with its volumes and its worktree, uncommitted work lost. Branches are kept.')
    const ok = await confirm(`Remove all ${sandboxes.length}?`)
    closePrompt()
    if (!ok)
      throw new Refusal('aborted. Nothing was removed.')
  }
  let failed = 0
  for (const sb of sandboxes) {
    try {
      await destroySandbox(home, sb.slug, { force: true, yes: true })
    }
    catch (error) {
      warn(`${sb.slug}: ${(error as Error).message}`)
      failed++
    }
  }
  return failed ? 1 : 0
}

/**
 * The main checkout of the repo `dir` is in, asked of git (its common
 * directory's parent), so it is found from any worktree of the repo, one
 * outside `.worktrees/` too.
 */
export function repoMainRoot(dir: string): string {
  const common = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common)
    throw new Refusal(`${dir} is in no git repo.`, 2)
  return path.dirname(common)
}

/** A worktree `wt-merged` found: its checkout and its branch. */
export interface MergedWorktree { dir: string, branch: string }

/**
 * The worktrees of the app's repo, from anywhere in it, whose branch `base`
 * already contains, by a merge commit or a squash: merging the branch into
 * `base` would change nothing (`git merge-tree`'s tree is `base`'s). Never
 * the main checkout, a slot, the base's own worktree, a detached one or a
 * pooled sandbox (wt.ts, `mergedCandidates`). A branch with no commits of its own, one
 * whose head is on `base`'s first-parent line, would look merged too, so it
 * is found only when `only` names it. Refuses a base git cannot resolve.
 */
export function findMergedWorktrees(mainRoot: string, base: string, only?: string): MergedWorktree[] {
  const main = fs.realpathSync(mainRoot)
  const baseTree = gitOut(main, ['rev-parse', '--verify', '--quiet', `${base}^{tree}`])
  if (!baseTree)
    throw new Refusal(`git knows no ${base} to compare with: name a branch or a ref.`, 2)
  const entries = parseWorktreeList(gitOut(main, ['worktree', 'list', '--porcelain']) ?? '')
  const firstParents = only === undefined ? new Set((gitOut(main, ['rev-list', '--first-parent', base]) ?? '').split('\n')) : new Set<string>()
  return mergedCandidates(entries, main, base, only)
    .filter(e => !firstParents.has(e.head))
    .filter(e => gitOut(main, ['merge-tree', '--write-tree', base, e.head]) === baseTree)
    .map(e => ({ dir: e.dir, branch: e.branch }))
}

/**
 * Removes each worktree `findMergedWorktrees` finds, with its branch. A
 * sandbox (`<home>/.worktrees/<slug>`, its home the main checkout or a slot)
 * goes with `destroySandbox`, its compose project with its volumes and image
 * too; any other worktree with `git worktree remove`. Its uncommitted work is
 * lost: the branch is merged, so what is left in the tree is a leftover.
 * One whose directory is gone loses git's record of it and its branch too.
 * Returns the worktrees it could not remove, after trying every one.
 */
export async function removeMergedWorktrees(mainRoot: string, found: MergedWorktree[]): Promise<MergedWorktree[]> {
  const main = fs.realpathSync(mainRoot)
  const failed: MergedWorktree[] = []
  for (const wt of found) {
    try {
      const { sandbox } = checkoutEnvironment(wt.dir)
      if (sandbox && checkoutEnvironment(sandbox.home).mainRoot === main) {
        await destroySandbox(sandbox.home, sandbox.slug, { force: true, yes: true })
      }
      else {
        // A directory already gone is taken too: git drops its record. (No
        // prune: it would drop the records of the sandboxes still to come,
        // which destroySandbox reads.)
        step(`Removing the worktree ${wt.dir}...`)
        run('git', ['worktree', 'remove', '--force', '--force', wt.dir], { cwd: main })
      }
      run('git', ['branch', '-D', wt.branch], { cwd: main })
    }
    catch (error) {
      warn(`${wt.dir}: ${(error as Error).message}`)
      failed.push(wt)
    }
  }
  return failed
}
