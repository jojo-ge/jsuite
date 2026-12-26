import type { StackContext } from './docker.js'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { environmentUrl, portsFor, readAppFile, renderEnv } from './app.js'
import { parseEnv } from './env-text.js'
import { hostInstallCommand } from './host-install.js'
import { statusAt } from './main-stack.js'
import type { DestroyOptions } from './sandbox.js'
import { destroySandbox } from './sandbox.js'
import { foreignDirs } from './sandbox-mark.js'
import { devLogFile, devPidFile, devServerEnv, SLOT_COMPOSE_FILE, SLOT_NUMBERS, slotDir, slotStateDir, WORKTREES_DIR } from './slot.js'
import { portOpen, readDevPid, readSandboxes } from './slot-status.js'
import { addWorktree, branchExists, checkoutStack, compose, confirmRemoval, homeEnvText, inApp, isWorktree, Refusal, refuseUnlessOrbStack, removeWorktree, run, switchCheckout, takeDownStack, uncommitted } from './stack-commands.js'
import { banner, info, step, success, warn } from './ui.js'

/**
 * What `slot <command>` does to slot n (1 to 4) of the main checkout at
 * `mainRoot`: make it, start and stop its stack and its host dev server,
 * sync, migrate, seed, switch its branch, and remove it. bin/slot.ts parses
 * the arguments and calls these; the names and paths are slot.ts's, and the
 * steps a slot shares with a sandbox (its worktree, its stack's teardown) are
 * stack-commands.ts's. A refusal or a failed step throws a `Refusal`, which
 * the command prints as `slot <command>: <why>`. Unlike a sandbox's, a slot's
 * commands hand the terminal on, for a host install that asks; with none (Fleet
 * runs `slot` with stdin closed), the host install confirms a purge itself.
 */

/** How long `create`, `up` and `dev-start` wait for the dev server to open its port. */
const DEV_READY_MS = 120_000

/** The app's name, for the commands a refusal names; `stubapp` when app.json cannot be read. */
export function appName(mainRoot: string): string {
  try {
    return readAppFile(mainRoot).name
  }
  catch {
    return 'stubapp'
  }
}

/** Slot n's directory, refused when the slot does not exist. */
export function existingSlot(mainRoot: string, n: number): string {
  const dir = slotDir(mainRoot, n)
  if (!fs.existsSync(dir))
    throw new Refusal(`slot ${n} does not exist. Make it with \`./${appName(mainRoot)} slot create ${n}\`.`, 2)
  return dir
}

/** The first slot nothing occupies, or undefined when every one is taken. */
export function firstFreeSlot(mainRoot: string): number | undefined {
  return SLOT_NUMBERS.find(k => !fs.existsSync(slotDir(mainRoot, k)))
}

/**
 * Slot n's stack: its project, compose file, ports and environment. From the
 * main checkout's app.json, so a slot whose checkout is gone can still be
 * cleaned up.
 */
export function slotStack(mainRoot: string, n: number): StackContext {
  return checkoutStack(slotDir(mainRoot, n), mainRoot)
}

function hostInstall(dir: string): void {
  step('Installing dependencies on the host...')
  // HUSKY=0: the hooks are set up once, in the main checkout's git config.
  // A slot is below the main checkout: `hostInstallCommand` keeps pnpm from taking
  // the main checkout for its workspace when the slot's branch has no file of its own,
  // and confirms a modules purge itself when there is no terminal to ask on.
  const { args, unattended } = hostInstallCommand(dir)
  run('pnpm', args, { cwd: dir, env: { ...process.env, HUSKY: '0' }, unattended })
}

function slotUrl(s: StackContext): string {
  return environmentUrl(s.app.name, s.environment)
}

/** Stops slot n's host dev server, its whole process group; false when none was running. */
async function stopDev(mainRoot: string, n: number): Promise<boolean> {
  const pid = readDevPid(mainRoot, n)
  if (pid === null) {
    fs.rmSync(devPidFile(mainRoot, n), { force: true })
    return false
  }
  step(`Stopping the dev server (pid ${pid})...`)
  // The whole process group: `pnpm dev` is pnpm, then nuxt, then its workers.
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(-pid, signal)
    }
    catch {
      break
    }
    for (let i = 0; i < 25 && readDevPid(mainRoot, n) !== null; i++)
      await sleep(200)
    if (readDevPid(mainRoot, n) === null)
      break
  }
  fs.rmSync(devPidFile(mainRoot, n), { force: true })
  return true
}

/** Starts `nuxt dev` on the host for slot n, on its app port, and waits for it to answer. */
async function startDev(mainRoot: string, n: number): Promise<void> {
  const dir = existingSlot(mainRoot, n)
  const s = slotStack(mainRoot, n)
  if (readDevPid(mainRoot, n) !== null) {
    info(`The dev server is already running: ${slotUrl(s)}`)
    return
  }
  const port = portsFor(s.app.portBase, s.environment).app!
  if (await portOpen(port))
    throw new Refusal(`port ${port}, slot ${n}'s app port, is taken by another process.`)

  fs.mkdirSync(slotStateDir(mainRoot, n), { recursive: true })
  const log = devLogFile(mainRoot, n)
  const out = fs.openSync(log, 'w')
  const envFile = path.join(dir, '.env')
  const env = devServerEnv(fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {}, process.env)
  step(`Starting \`nuxt dev\` on the host, on port ${port}...`)
  const child = spawn('pnpm', ['dev', '--port', String(port)], { cwd: dir, env, detached: true, stdio: ['ignore', out, out] })
  child.unref()
  fs.closeSync(out)
  fs.writeFileSync(devPidFile(mainRoot, n), `${child.pid}\n`)

  // Ready once the page answers with less than a 500: the dev server answers
  // 503 while it builds.
  const local = `http://localhost:${port}`
  const deadline = Date.now() + DEV_READY_MS
  let answered: number | null = null
  while (Date.now() < deadline) {
    answered = await statusAt(local)
    if (answered !== null && answered < 500) {
      success(`Dev server ready: ${slotUrl(s)}`)
      info(`From a shell: ${local}`)
      return
    }
    if (readDevPid(mainRoot, n) === null)
      throw new Refusal(`the dev server exited while it started. Its log: ${log}`)
    await sleep(250)
  }
  warn(`The dev server has not answered at ${local} yet (${answered === null ? 'nothing listens' : `last answer ${answered}`}). Its log: ${log}`)
}

function stackUp(s: StackContext): void {
  step(`Starting compose project ${s.projectName}: its database, its test database and the runners' container...`)
  compose(s, ['up', '-d', '--wait'])
}

function migrate(s: StackContext): void {
  step(`Running migrations on ${s.environment === 0 ? 'the main stack' : `slot ${s.environment}`}'s database...`)
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/migrate-cli.ts'])
}

/** Environment n's stack for the database commands: the main checkout's for 0, else the slot's, refused when it does not exist. */
function databaseStack(mainRoot: string, n: number): StackContext {
  if (n === 0)
    return checkoutStack(mainRoot, mainRoot)
  existingSlot(mainRoot, n)
  return slotStack(mainRoot, n)
}

/** `slot dev-start <n>`, or with `restart` `dev-restart`: the host dev server alone. */
export async function startSlotDev(mainRoot: string, n: number, opts: { restart?: boolean } = {}): Promise<void> {
  existingSlot(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  if (opts.restart)
    await stopDev(mainRoot, n)
  await startDev(mainRoot, n)
}

/** `slot dev-stop <n>`: false when the dev server was not running. */
export async function stopSlotDev(mainRoot: string, n: number): Promise<boolean> {
  existingSlot(mainRoot, n)
  return stopDev(mainRoot, n)
}

/** `slot up <n>`: its stack, then its dev server. */
export async function upSlot(mainRoot: string, n: number): Promise<void> {
  existingSlot(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  stackUp(slotStack(mainRoot, n))
  await startDev(mainRoot, n)
}

/** `slot down <n>`: its dev server, then its stack's containers; the data is kept. */
export async function downSlot(mainRoot: string, n: number): Promise<void> {
  existingSlot(mainRoot, n)
  await stopDev(mainRoot, n)
  const s = slotStack(mainRoot, n)
  step(`Stopping compose project ${s.projectName}; its data is kept...`)
  compose(s, ['stop'])
}

/** `slot migrate <n>`: pending migrations on the slot's database; 0, the main stack's. */
export function migrateSlot(mainRoot: string, n: number): void {
  const s = databaseStack(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  migrate(s)
}

/** `slot seed <n>`: drop, migrate and seed the slot's database; 0, the main stack's dev database. */
export function seedSlot(mainRoot: string, n: number): void {
  const s = databaseStack(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  // `db-seed` without `db-generate`: seeding runs the migrations the branch has, it authors none. `db-seed` is for that.
  step('Dropping all tables...')
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/drop-all.ts'])
  migrate(s)
  step('Inserting seed data...')
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/seed.ts'])
}

/** The host install and the app container's, both from the slot's lockfile; the dev server stopped and started round them. */
async function sync(mainRoot: string, n: number): Promise<void> {
  const dir = existingSlot(mainRoot, n)
  const wasRunning = await stopDev(mainRoot, n)
  hostInstall(dir)
  // Rebuilt, so the image carries this lockfile, and with its anonymous
  // node_modules volume renewed: a kept volume would shadow the new tree.
  step('Rebuilding the slot\'s app container...')
  compose(slotStack(mainRoot, n), ['up', '-d', '--build', '--force-recreate', '--renew-anon-volumes', '--wait', 'app'])
  if (wasRunning)
    await startDev(mainRoot, n)
}

/** `slot sync <n>`. */
export async function syncSlot(mainRoot: string, n: number): Promise<void> {
  existingSlot(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  await sync(mainRoot, n)
}

export interface CreateSlotOptions {
  /** The branch to check out, or make from `from`; none: detached at `from`. */
  branch?: string
  /** Where a new branch, or the detached checkout, starts; the main checkout's HEAD when not given. */
  from?: string
  seed: boolean
}

/**
 * `slot create`: slot n as a git worktree on the branch (or detached), its
 * `.env` worked out from the main checkout's, its host install, its stack,
 * Nuxt's types, its migrations and seed data, and its dev server.
 */
export async function createSlot(mainRoot: string, n: number, opts: CreateSlotOptions): Promise<void> {
  const name = appName(mainRoot)
  const dir = slotDir(mainRoot, n)
  if (fs.existsSync(dir))
    throw new Refusal(`slot ${n} already exists, at ${dir}. To start it again, \`./${name} slot destroy ${n}\` first.`, 2)
  const exists = !!opts.branch && branchExists(mainRoot, opts.branch)
  if (exists && opts.from !== undefined)
    throw new Refusal(`branch ${opts.branch} exists already, so --from has nothing to start it from.`, 2)
  const app = readAppFile(mainRoot)
  refuseUnlessOrbStack(mainRoot)
  for (const [service, port] of Object.entries(portsFor(app.portBase, n))) {
    if (await portOpen(port))
      throw new Refusal(`port ${port}, slot ${n}'s ${service} port, is taken by another process.`, 2)
  }

  banner(`Create slot ${n}`)
  step(`Making the git worktree ${path.relative(mainRoot, dir)}...`)
  const from = opts.from ?? 'HEAD'
  addWorktree(mainRoot, dir, !opts.branch ? { detach: from } : exists ? { branch: opts.branch } : { newBranch: opts.branch, from })

  // The main checkout's `.env`, its secrets kept, with the slot's own values.
  step('Writing the slot\'s .env...')
  fs.writeFileSync(path.join(dir, '.env'), renderEnv(homeEnvText(mainRoot), app, n))

  // Before the stack: the app container mounts its own node_modules over this
  // directory, and the directory has to be there first.
  hostInstall(dir)
  const s = slotStack(mainRoot, n)
  stackUp(s)
  step('Preparing Nuxt in the runners\' container...')
  inApp(s, ['pnpm', 'nuxt', 'prepare'])
  migrate(s)
  if (opts.seed) {
    step('Inserting seed data...')
    if (inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/seed.ts'], { allowFail: true }) !== 0)
      warn(`Seeding failed; the slot is up with an empty database. Try again with \`./${app.name} slot seed ${n}\`.`)
  }
  await startDev(mainRoot, n)
  console.log()
  success(`Slot ${n} ready: ${slotUrl(s)}`)
  info(`cd ${path.relative(process.cwd(), dir) || '.'}`)
}

/**
 * `slot switch <n> <branch>`: checks the branch out in the slot (made from
 * `from`, else the main checkout's HEAD, when it does not exist), syncs when
 * the lockfile moved, and migrates.
 */
export async function switchSlot(mainRoot: string, n: number, branch: string, opts: { from?: string } = {}): Promise<void> {
  const exists = branchExists(mainRoot, branch)
  if (exists && opts.from !== undefined)
    throw new Refusal(`branch ${branch} exists already, so --from has nothing to start it from.`, 2)
  const dir = existingSlot(mainRoot, n)
  refuseUnlessOrbStack(mainRoot)
  if (switchCheckout(dir, exists ? { branch } : { newBranch: branch, from: opts.from ?? 'HEAD' })) {
    info('pnpm-lock.yaml moved with the branch.')
    await sync(mainRoot, n)
  }
  migrate(slotStack(mainRoot, n))
  success(`Slot ${n} is on ${branch}.`)
}

/**
 * `slot destroy <n>`: its dev server, every sandbox cut in it, its stack with
 * its volumes, and its worktree in any state (stack-commands.ts,
 * `removeWorktree`). Branches are kept. Uncommitted work, the slot's or a
 * sandbox's, is refused unless `force`; with `force`, a slot whose checkout
 * is gone has what it left removed, git's record of its worktree included,
 * so `slot create <n>` works again. A directory under the slot's
 * `.worktrees/` that `wt-create` did not make (sandbox-mark.ts) is refused,
 * `force` or not: it would go with the slot's checkout.
 */
export async function destroySlot(mainRoot: string, n: number, opts: DestroyOptions = {}): Promise<void> {
  const dir = slotDir(mainRoot, n)
  const force = !!opts.force
  // With --force, a slot whose checkout is gone still has its leftovers removed.
  if (!fs.existsSync(dir) && !force)
    throw new Refusal(`slot ${n} does not exist. To remove what its stack left behind anyway, pass --force.`, 2)
  // Git cannot say what such a directory holds, so only --force loses it.
  if (fs.existsSync(dir) && !isWorktree(dir) && !force)
    throw new Refusal(`slot ${n}'s directory, ${dir}, is no git worktree; nothing was removed. Pass --force to remove it with what it holds.`)
  // Removing the slot's checkout would take them with it, and no flag here says whose they are.
  const foreign = foreignDirs(dir)
  if (foreign.length)
    throw new Refusal(`slot ${n} holds ${foreign.map(name => path.join(dir, WORKTREES_DIR, name)).join(', ')}, which wt-create did not make; nothing was removed. Move each out of the slot, or remove it yourself (a sandbox left half-made: \`slot destroy-sandbox ${n} <slug> --yes --force\`), then destroy the slot.`)
  const s = slotStack(mainRoot, n)
  const sandboxes = fs.existsSync(dir) ? await readSandboxes(dir) : []
  // Checked before anything goes, so a refusal leaves the slot and its sandboxes whole.
  const dirty = [[`slot ${n}`, dir] as const, ...sandboxes.filter(sb => sb.dir).map(sb => [`sandbox ${sb.slug}`, sb.dir!] as const)]
    .map(([name, d]) => [name, uncommitted(d)] as const)
    .filter(([, count]) => count > 0)
  if (dirty.length && !force)
    throw new Refusal(`${dirty.map(([name, count]) => `${name} has ${count} uncommitted change(s)`).join(', ')}; nothing was removed. Commit them, or pass --force to lose them.`)
  await confirmRemoval(!!opts.yes, {
    what: `removing slot ${n}`,
    title: `Destroy slot ${n}`,
    warnings: [
      `This removes compose project ${s.projectName} with its volumes, and the worktree at ${dir}. The branch is kept.`,
      ...(sandboxes.length ? [`It also removes the ${sandboxes.length} sandbox(es) cut in it, with their stacks: ${sandboxes.map(sb => sb.slug).join(', ')}.`] : []),
    ],
    question: `Destroy slot ${n}?`,
  })

  await stopDev(mainRoot, n)
  for (const sb of sandboxes)
    await destroySandbox(dir, sb.slug, { force, yes: true })
  const down = takeDownStack(s, mainRoot, { composeFile: path.join(dir, SLOT_COMPOSE_FILE) })
  if (!removeWorktree(mainRoot, dir, { force }))
    throw new Refusal(`git worktree remove failed for slot ${n}. Its stack and volumes are gone; pass --force to remove the directory.`)
  fs.rmSync(slotStateDir(mainRoot, n), { recursive: true, force: true })
  if (down !== 0)
    throw new Refusal(`slot ${n}'s worktree is gone, but some of ${s.projectName} could not be removed; see above.`)
  success(`Slot ${n} destroyed${sandboxes.length ? `, with ${sandboxes.length} sandbox(es)` : ''}. Branches are kept.`)
}
