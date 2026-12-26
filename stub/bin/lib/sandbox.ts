import type { StackContext } from './docker.js'
import type { CheckoutTarget } from './stack-commands.js'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { readAppFile } from './app.js'
import { MAIN_ENVIRONMENT } from './docker.js'
import { foreignDirLines, isSandboxDir } from './sandbox-mark.js'
import { checkoutEnvironment } from './slot.js'
import { listSandboxDirs, readSandboxes, sandboxHomes } from './slot-status.js'
import { addWorktree, branchExists, checkoutStack, compose, confirmRemoval, gitKnowsWorktree, gitOut, homeEnvText, inApp, Refusal, refuseUnlessOrbStack, removeImages, removeWorktree, run, switchCheckout, takeDownStack, uncommitted } from './stack-commands.js'
import { labelListArgs, runDocker } from './stack.js'
import { banner, info, step, success, warn } from './ui.js'
import { hostMirrorDir, hostMirrorsRoot, mergedCandidates, parseWorktreeList, sandboxDir, sandboxEnvText, sandboxProject, slugify, WT_COMPOSE_FILE } from './wt.js'

/**
 * Making, switching, syncing and removing sandboxes: what the `wt-*`
 * commands and `slot destroy-sandbox` run. The names and paths are wt.ts's;
 * reading them, with every environment, is slot-status.ts's (`readSandboxes`).
 * A refusal or a failed step throws stack-commands.ts's `Refusal`, one line
 * and an exit code, which the command prints as `<command>: <why>`. Every
 * command runs unattended (stack-commands.ts, `unattended`): an agent runs
 * these with no terminal.
 */

/**
 * The checkout whose sandboxes a `wt-*` command at `checkout` works on: the
 * main checkout or a slot. Inside a sandbox, the checkout that cut it, for a
 * command that only reads (`wt-list`); a command that makes or removes them
 * names itself as `refuseAs`, and is refused there: a sandbox cuts no
 * sandboxes.
 */
export function sandboxHomeFor(checkout: string, opts: { refuseAs?: string } = {}): string {
  const { sandbox } = checkoutEnvironment(checkout)
  if (sandbox && opts.refuseAs)
    throw new Refusal(`run ${opts.refuseAs} from the checkout that cut this sandbox, ${sandbox.home}, not from inside it.`, 2)
  return path.resolve(sandbox?.home ?? checkout)
}

/** A sandbox's stack, through docker.ts's one constructor, from its home's app.json, so a half-made one can still be removed. */
export function sandboxStack(home: string, slug: string): StackContext {
  return checkoutStack(sandboxDir(home, slug), checkoutEnvironment(home).mainRoot)
}

/** Every command a sandbox runs: no terminal handed on, no TTY asked of compose without one. */
const UNATTENDED = { unattended: true } as const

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
    if (run('git', ['fetch', 'origin', name], { cwd: home, allowFail: true, ...UNATTENDED }) !== 0)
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
  if (fs.existsSync(dir) && isSandboxDir(dir))
    throw new Refusal(`sandbox ${slug} already exists, at ${dir}. To start over: ${destroyCommand}`, 2)
  if (fs.existsSync(dir))
    throw new Refusal(`${dir} is already there, and wt-create did not make it, or did not finish. Pick another name; only when it is a sandbox left half-made, remove it first: ${destroyCommand}`, 2)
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
  let target: CheckoutTarget
  if (opts.detach) {
    const base = opts.from ? { ref: opts.from, said: opts.from } : defaultBase(home)
    step(`Making the git worktree ${path.relative(home, dir)}, detached at ${base.said}...`)
    target = { detach: base.ref }
  }
  else if (branchExists(home, opts.name)) {
    // A ticket dispatched again, or carried over, finds its branch made: it
    // goes on from there, and `--from` names only where a new one starts.
    if (opts.from !== undefined)
      info(`Branch ${opts.name} exists, so it is checked out as it is; --from ${opts.from} is not used.`)
    step(`Making the git worktree ${path.relative(home, dir)} on ${opts.name}...`)
    target = { branch: opts.name }
  }
  else {
    const base = opts.from ? { ref: opts.from, said: opts.from } : defaultBase(home)
    step(`Making the git worktree ${path.relative(home, dir)} on a new branch ${opts.name}, from ${base.said}...`)
    target = { newBranch: opts.name, from: base.ref }
  }
  addWorktree(home, dir, target, UNATTENDED)

  step('Writing the sandbox\'s .env...')
  fs.writeFileSync(path.join(dir, '.env'), sandboxEnvText(homeEnvText(home), app, environment))

  const s = sandboxStack(home, slug)
  step(`Starting compose project ${project}: its test database and the runners' container...`)
  if (compose(s, ['up', '-d', '--wait'], { allowFail: true, ...UNATTENDED }) !== 0)
    throw new Refusal(`\`docker compose up\` failed for ${project}; the worktree is left. To remove it: ${destroyCommand}`)
  step('Preparing Nuxt in the runners\' container...')
  if (inApp(s, ['pnpm', 'nuxt', 'prepare'], { allowFail: true, ...UNATTENDED }) !== 0)
    throw new Refusal(`\`nuxt prepare\` failed in ${project}; the sandbox is left. To remove it: ${destroyCommand}`)
  console.log()
  success(`Sandbox ${slug} ready, on ${opts.detach ? 'no branch (detached)' : opts.name}, in ${project}.`)
  info(`cd ${path.relative(process.cwd(), dir) || '.'}`)
  info(`Remove it with: ${destroyCommand}`)
  return dir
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
  inApp(s, ['pnpm', 'install', '--frozen-lockfile', '--config.confirm-modules-purge=false'], UNATTENDED)
  step('Preparing Nuxt in the runners\' container...')
  inApp(s, ['pnpm', 'nuxt', 'prepare'], UNATTENDED)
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
  let to: CheckoutTarget
  if (target.detach !== undefined) {
    to = { detach: target.detach }
  }
  else if (branchExists(dir, target.branch!)) {
    if (target.from !== undefined)
      info(`Branch ${target.branch} exists, so it is checked out as it is; --from ${target.from} is not used.`)
    to = { branch: target.branch! }
  }
  else {
    to = { newBranch: target.branch!, from: target.from ?? defaultBase(sandbox.home).ref }
  }
  if (switchCheckout(dir, to, UNATTENDED)) {
    info('pnpm-lock.yaml moved with the branch.')
    syncSandbox(s)
  }
  else {
    step('Preparing Nuxt in the runners\' container...')
    inApp(s, ['pnpm', 'nuxt', 'prepare'], UNATTENDED)
  }
  success(`Sandbox ${sandbox.slug} is on ${target.detach !== undefined ? `${target.detach} (detached)` : target.branch}.`)
}

/** Whether `dirs` (the process's directory, the shell's `$PWD`) holds `target` or a directory below it. */
function standsIn(target: string, dirs: (string | undefined)[]): boolean {
  const real = (d: string) => fs.existsSync(d) ? fs.realpathSync(d) : path.resolve(d)
  const root = real(target)
  return dirs.some(d => !!d && (real(d) === root || real(d).startsWith(root + path.sep)))
}

export interface DestroyOptions {
  force?: boolean
  yes?: boolean
  /**
   * A directory `wt-create` did not make (sandbox-mark.ts) is removed too.
   * Only the command that was given the sandbox by name says so, on
   * `--force` (`slot destroy-sandbox`); one that works from a list never does.
   */
  unmarked?: boolean
}

/** The host mirrors under `home`'s `.worktrees/.host/`, by slug, sorted; none when there are none. */
export function listHostMirrors(home: string): string[] {
  const root = hostMirrorsRoot(home)
  if (!fs.existsSync(root))
    return []
  return fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
}

/**
 * Removes sandbox `slug`'s host mirror (wt.ts, `hostMirrorDir`), the copy of
 * its tree `test-e2e` ran from with a host install of its own, and the
 * `.host/` directory once it holds no other. Nothing when it has none.
 */
export function removeHostMirror(home: string, slug: string): void {
  const mirror = hostMirrorDir(home, slug)
  if (fs.existsSync(mirror)) {
    step(`Removing the host mirror ${path.relative(home, mirror)}...`)
    fs.rmSync(mirror, { recursive: true, force: true })
  }
  const root = hostMirrorsRoot(home)
  if (fs.existsSync(root) && fs.readdirSync(root).length === 0)
    fs.rmdirSync(root)
}

/**
 * Removes sandbox `slug` of `home`, in any state: its stack with its volumes
 * and image (by compose when its file is there, then by the project's label
 * for whatever compose could not reach, images included), its worktree (git's, or a directory
 * git no longer knows, and git's record of one whose directory is gone), and
 * its host mirror, what a `test-e2e` run left on the host. The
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
  const mirror = hostMirrorDir(home, slug)
  const known = fs.existsSync(dir) || gitKnowsWorktree(home, dir) || fs.existsSync(mirror)
  const docker = runDocker(labelListArgs('container', s.projectName), mainRoot).stdout.trim()
    || runDocker(labelListArgs('volume', s.projectName), mainRoot).stdout.trim()
  if (!known && !docker)
    throw new Refusal(`there is no sandbox ${slug} in ${home}: no directory, no git worktree, no host mirror and no containers or volumes of ${s.projectName}. \`./${app.name} wt-list\` shows them.`, 2)
  const dirty = uncommitted(dir)
  if (dirty && !opts.force)
    throw new Refusal(`sandbox ${slug} has ${dirty} uncommitted change(s); nothing was removed. Commit them, or pass --force to lose them.`)
  // A directory there that wt-create did not make is a sandbox's only on its name's word.
  if (fs.existsSync(dir) && !isSandboxDir(dir) && !opts.unmarked)
    throw new Refusal(`${dir} is not a sandbox wt-create made (its .env does not start with a sandbox's line); nothing was removed. To remove it with what it holds: ./${app.name} slot destroy-sandbox ${checkoutEnvironment(home).environment} ${slug} --yes --force`)
  await confirmRemoval(!!opts.yes, {
    what: `removing sandbox ${slug}`,
    title: `Destroy sandbox ${slug}`,
    warnings: [`This removes compose project ${s.projectName} with its volumes, the worktree at ${dir} and its host mirror. The branch is kept.`],
    question: `Destroy sandbox ${slug}?`,
  })

  const inside = standsIn(dir, [process.cwd(), process.env.PWD]) || standsIn(mirror, [process.cwd(), process.env.PWD])
  if (inside)
    process.chdir(home)
  const down = takeDownStack(s, mainRoot, { composeFile: path.join(dir, WT_COMPOSE_FILE), rmi: true, ...UNATTENDED })
  const left = removeImages(s.projectName, mainRoot)
  removeHostMirror(home, slug)
  if (!removeWorktree(home, dir, { force: opts.force, ...UNATTENDED }))
    throw new Refusal(`git worktree remove failed for sandbox ${slug}. Its stack, volumes and host mirror are gone; pass --force to remove the directory.`)
  if (down !== 0 || left !== 0)
    throw new Refusal(`sandbox ${slug}'s worktree is gone, but some of ${s.projectName} could not be removed; see above.`)
  success(`Sandbox ${slug} destroyed. Its branch is kept.`)
  if (inside)
    info(`Your shell stood inside it, and that directory is gone: cd ${home}`)
}

/**
 * Removes every one of `home`'s sandboxes (slot-status.ts, `readSandboxes`): each in any
 * state, its uncommitted work lost, its host mirror with it. A host mirror
 * whose sandbox is otherwise gone goes too. Another home's sandboxes, the
 * slots and another app's projects are never touched.
 */
export async function nukeSandboxes(home: string, opts: { yes?: boolean } = {}): Promise<number> {
  foreignDirLines(home).forEach(line => info(line))
  const sandboxes = await readSandboxes(home)
  const listed = new Set(sandboxes.map(sb => sb.slug))
  const strayMirrors = listHostMirrors(home).filter(slug => !listed.has(slug))
  if (!sandboxes.length && !strayMirrors.length) {
    success('No sandboxes here: nothing to remove.')
    return 0
  }
  await confirmRemoval(!!opts.yes, {
    what: `removing ${sandboxes.length} sandbox(es) and ${strayMirrors.length} lone host mirror(s)`,
    title: 'Nuke every sandbox here',
    warnings: [
      ...sandboxes.map(sb => `  ${sb.slug}  ${sb.project}  ${sb.dir ?? '(directory gone)'}`),
      ...strayMirrors.map(slug => `  ${slug}  (a host mirror alone)  ${hostMirrorDir(home, slug)}`),
      'This removes each one\'s stack with its volumes, its worktree and its host mirror, uncommitted work lost. Branches are kept.',
    ],
    question: `Remove all ${sandboxes.length}${strayMirrors.length ? `, and ${strayMirrors.length} lone host mirror(s)` : ''}?`,
  })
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
  for (const slug of strayMirrors)
    removeHostMirror(home, slug)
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
      // One wt-create did not make is a worktree like any other: it has no stack to take down.
      if (sandbox && checkoutEnvironment(sandbox.home).mainRoot === main && (isSandboxDir(wt.dir) || !fs.existsSync(wt.dir))) {
        await destroySandbox(sandbox.home, sandbox.slug, { force: true, yes: true })
      }
      else {
        // A directory already gone is taken too: git drops its record. (No
        // prune: it would drop the records of the sandboxes still to come,
        // which destroySandbox reads.)
        step(`Removing the worktree ${wt.dir}...`)
        run('git', ['worktree', 'remove', '--force', '--force', wt.dir], { cwd: main, ...UNATTENDED })
      }
      run('git', ['branch', '-D', wt.branch], { cwd: main, ...UNATTENDED })
    }
    catch (error) {
      warn(`${wt.dir}: ${(error as Error).message}`)
      failed.push(wt)
    }
  }
  return failed
}
