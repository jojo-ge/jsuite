#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp slot <command>`: the app's environments. Environment 0 is the
 * main stack; 1 to 4 are the slots. A slot is a git worktree of the main
 * checkout at `.worktrees/slot-<n>/`, with its databases in Docker on the
 * slot's ten ports (`docker-compose.slot.yml`, the compose project
 * `<app>-slot-<n>`) and its `nuxt dev` on the host, at
 * `https://wt<n>.<app>.local` through the main stack's Caddy.
 *
 * Every command works on the main checkout's slots, from the main checkout,
 * from inside a slot or from inside a sandbox. `destroy-sandbox` removes a
 * sandbox (bin/lib/sandbox.ts), the one teardown the `wt-*` commands name. A refusal is one line on stderr,
 * `slot <command>: <why>`. A command that starts or runs a stack refuses, and
 * starts nothing, when Docker is not OrbStack.
 */
import type { StackContext } from './lib/docker.js'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { environmentUrl, portsFor, readAppFile, renderEnv } from './lib/app.js'
import { checkoutStackContext } from './lib/docker.js'
import { parseEnv } from './lib/env-text.js'
import { hostInstallArgs } from './lib/host-install.js'
import { downMainStack, removeLeftovers, statusAt, upMainStack } from './lib/main-stack.js'
import { closePrompt, confirm } from './lib/prompt.js'
import { destroySandbox, readSandboxes, Refusal, uncommitted } from './lib/sandbox.js'
import { checkoutEnvironment, devLogFile, devPidFile, devServerEnv, isSandboxDirName, parseSlotDirName, SLOT_NUMBERS, slotDir, slotProblem, slotStateDir } from './lib/slot.js'
import { portOpen, readDevPid, readEnvironments } from './lib/slot-status.js'
import { orbstackProblem, runDocker } from './lib/stack.js'
import { banner, gray, info, step, success, warn } from './lib/ui.js'

const USAGE = `Usage: slot <command>

  list [--json]                     the main stack and every slot: branch,
                                    containers, dev server, address
  path <n>                          the slot's directory (0: the main checkout's):
                                    cd "$(./stubapp slot path 1)"
  create [n] [branch] [--from <ref>] [--no-seed]
                                    make slot n (the first free one when no
                                    number is given) on the branch (detached at
                                    the main checkout's HEAD when none is named),
                                    then install, start, migrate, seed and serve it
  up <n>                            start the stack, then the dev server
  down <n>                          stop the dev server and the stack; data is kept
  dev-start | dev-stop | dev-restart <n>
                                    the host \`nuxt dev\` alone
  switch <n> <branch> [--from <ref>]
                                    check another branch out, sync when the
                                    lockfile moved, and migrate
  sync <n>                          install on the host and rebuild the slot's
                                    app container from the slot's lockfile
  migrate <n>                       run pending migrations on the slot's database
  seed <n>                          drop, migrate and seed the slot's database
  destroy <n> [--yes] [--force]     remove the slot: its dev server, its stack
                                    with its volumes, its worktree, and every
                                    sandbox cut in it (branches are kept);
                                    --force loses uncommitted work, and cleans
                                    up a slot whose checkout is gone
  destroy-sandbox <n> <slug> [--yes] [--force]
                                    remove one sandbox cut in slot n (0: the
                                    main checkout), in any state and from
                                    anywhere, inside it too: its stack with its
                                    volumes and its worktree (the branch is
                                    kept); --force loses uncommitted work

  <n> is ${SLOT_NUMBERS.join(', ')}. \`up\`, \`down\` and \`destroy-sandbox\` also take 0, the main stack.`

const COMMANDS = ['help', 'list', 'path', 'create', 'up', 'down', 'dev-start', 'dev-stop', 'dev-restart', 'switch', 'sync', 'migrate', 'seed', 'destroy', 'destroy-sandbox']

/** How long `create`, `up` and `dev-start` wait for the dev server to open its port. */
const DEV_READY_MS = 120_000

const DIGITS = /^\d+$/

/** A refusal or a failed step: one line, and the exit code. */
class Stop extends Error {
  constructor(message: string, readonly code = 1) {
    super(message)
  }
}

const here = fileURLToPath(new URL('..', import.meta.url))
const mainRoot = checkoutEnvironment(here).mainRoot
const [command, ...rest] = process.argv.slice(2)
const flags = new Map<string, string | true>()
const positional: string[] = []

/** Splits the arguments after the command into flags (`--from` takes a value) and positionals. */
function parseArgs(args: string[]): void {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--from') {
      const value = args[++i]
      if (value === undefined || value.startsWith('-'))
        throw new Stop('--from takes a ref.', 2)
      flags.set(arg, value)
    }
    else if (arg.startsWith('-')) {
      flags.set(arg, true)
    }
    else {
      positional.push(arg)
    }
  }
}

function appName(): string {
  try {
    return readAppFile(mainRoot).name
  }
  catch {
    return 'stubapp'
  }
}

function takesFlags(...allowed: string[]): void {
  const unknown = [...flags.keys()].filter(f => !allowed.includes(f))
  if (unknown.length)
    throw new Stop(`takes no ${unknown.join(' ')}. Run \`./${appName()} slot\` for the commands.`, 2)
}

/** The slot number in `positional[0]`; with `allowMain`, 0 too. */
function slotArg(allowMain = false): number {
  const raw = positional[0]
  if (raw === undefined)
    throw new Stop(`expected a slot number (${allowMain ? '0, ' : ''}${SLOT_NUMBERS.join(', ')}).`, 2)
  const n = DIGITS.test(raw) ? Number(raw) : Number.NaN
  if (allowMain && n === 0)
    return 0
  if (Number.isNaN(n))
    throw new Stop(`"${raw}" is not a slot number: the slots are ${SLOT_NUMBERS.join(', ')}.`, 2)
  const problem = slotProblem(n)
  if (problem)
    throw new Stop(problem, 2)
  return n
}

/** One number and nothing else, for the commands that take one. */
function onlySlotArg(allowMain = false): number {
  takesFlags()
  const n = slotArg(allowMain)
  if (positional.length > 1)
    throw new Stop(`takes one ${allowMain ? 'environment' : 'slot'} number; got ${positional.join(' ')}.`, 2)
  return n
}

function existingSlot(n: number): string {
  const dir = slotDir(mainRoot, n)
  if (!fs.existsSync(dir))
    throw new Stop(`slot ${n} does not exist. Make it with \`./${appName()} slot create ${n}\`.`, 2)
  return dir
}

function refuseUnlessOrbStack(): void {
  const problem = orbstackProblem(runDocker, mainRoot)
  if (problem)
    throw new Stop(problem)
}

/** Runs a command with its output on this terminal; a non-zero exit stops the command unless `allowFail`. */
function run(cmd: string, args: string[], opts: { cwd: string, env?: NodeJS.ProcessEnv, allowFail?: boolean }): number {
  const status = spawnSync(cmd, args, { stdio: 'inherit', cwd: opts.cwd, env: opts.env ?? process.env }).status ?? 1
  if (status !== 0 && !opts.allowFail)
    throw new Stop(`\`${cmd} ${args.join(' ')}\` exited ${status}.`, status)
  return status
}

/**
 * Slot n's stack, through docker.ts's one constructor: its project, compose
 * file, ports and environment. From the main checkout's app.json, so a slot
 * whose checkout is gone can still be cleaned up.
 */
function slotStack(n: number): StackContext {
  const dir = slotDir(mainRoot, n)
  const envFile = path.join(dir, '.env')
  return checkoutStackContext(dir, readAppFile(mainRoot), fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '')
}

function compose(s: StackContext, args: string[], allowFail = false): number {
  return run('docker', [...s.compose, ...args], { cwd: s.projectDir, env: s.env, allowFail })
}

function inApp(s: StackContext, args: string[], allowFail = false): number {
  return compose(s, ['exec', 'app', ...args], allowFail)
}

function hostInstall(dir: string): void {
  step('Installing dependencies on the host...')
  // HUSKY=0: the hooks are set up once, in the main checkout's git config.
  // A slot is below the main checkout: `hostInstallArgs` keeps pnpm from taking
  // the main checkout for its workspace when the slot's branch has no file of its own.
  run('pnpm', hostInstallArgs(dir), { cwd: dir, env: { ...process.env, HUSKY: '0' } })
}

function lockHash(dir: string): string {
  const file = path.join(dir, 'pnpm-lock.yaml')
  return fs.existsSync(file) ? crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') : ''
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function slotUrl(s: StackContext): string {
  return environmentUrl(s.app.name, s.environment)
}

async function devStop(n: number): Promise<boolean> {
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

async function devStart(n: number): Promise<void> {
  const dir = existingSlot(n)
  const s = slotStack(n)
  if (readDevPid(mainRoot, n) !== null) {
    info(`The dev server is already running: ${slotUrl(s)}`)
    return
  }
  const port = portsFor(s.app.portBase, s.environment).app!
  if (await portOpen(port))
    throw new Stop(`port ${port}, slot ${n}'s app port, is taken by another process.`)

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
      throw new Stop(`the dev server exited while it started. Its log: ${log}`)
    await sleep(250)
  }
  warn(`The dev server has not answered at ${local} yet (${answered === null ? 'nothing listens' : `last answer ${answered}`}). Its log: ${log}`)
}

function stackUp(s: StackContext, extra: string[] = []): void {
  step(`Starting compose project ${s.projectName}: its database, its test database and the runners' container...`)
  compose(s, ['up', '-d', '--wait', ...extra])
}

function migrate(s: StackContext): void {
  step('Running migrations on the slot\'s database...')
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/migrate-cli.ts'])
}

function seed(s: StackContext): void {
  // `db-seed` without `db-generate`: a slot shows a branch, it does not author migrations.
  step('Dropping all tables...')
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/drop-all.ts'])
  migrate(s)
  step('Inserting seed data...')
  inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/seed.ts'])
}

/** The host install and the app container's, both from the slot's lockfile. */
async function sync(n: number): Promise<void> {
  const dir = existingSlot(n)
  const wasRunning = await devStop(n)
  hostInstall(dir)
  // Rebuilt, so the image carries this lockfile, and with its anonymous
  // node_modules volume renewed: a kept volume would shadow the new tree.
  step('Rebuilding the slot\'s app container...')
  compose(slotStack(n), ['up', '-d', '--build', '--force-recreate', '--renew-anon-volumes', '--wait', 'app'])
  if (wasRunning)
    await devStart(n)
}

function branchExists(branch: string): boolean {
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: mainRoot }).status === 0
}

function fromRef(): string {
  const from = flags.get('--from')
  return typeof from === 'string' ? from : 'HEAD'
}

/** `create [n] [branch]`: with no number, the first slot nothing occupies. */
function createArgs(): { n: number, branch: string | undefined } {
  if (positional.length > 2)
    throw new Stop('takes a slot number and a branch, no more.', 2)
  if (positional[0] !== undefined && DIGITS.test(positional[0]))
    return { n: slotArg(), branch: positional[1] }
  if (positional.length > 1)
    throw new Stop(`"${positional[0]}" is not a slot number: the slots are ${SLOT_NUMBERS.join(', ')}.`, 2)
  const free = SLOT_NUMBERS.find(k => !fs.existsSync(slotDir(mainRoot, k)))
  if (free === undefined)
    throw new Stop(`every slot is taken (${SLOT_NUMBERS.join(', ')}). \`./${appName()} slot list\` shows them; \`slot switch <n> <branch>\` reuses one.`, 2)
  return { n: free, branch: positional[0] }
}

async function create(): Promise<void> {
  takesFlags('--from', '--no-seed')
  const { n, branch } = createArgs()
  const dir = slotDir(mainRoot, n)
  if (fs.existsSync(dir))
    throw new Stop(`slot ${n} already exists, at ${dir}. To start it again, \`./${appName()} slot destroy ${n}\` first.`, 2)
  if (branch && branchExists(branch) && flags.has('--from'))
    throw new Stop(`branch ${branch} exists already, so --from has nothing to start it from.`, 2)
  const app = readAppFile(mainRoot)
  refuseUnlessOrbStack()
  for (const [service, port] of Object.entries(portsFor(app.portBase, n))) {
    if (await portOpen(port))
      throw new Stop(`port ${port}, slot ${n}'s ${service} port, is taken by another process.`, 2)
  }

  banner(`Create slot ${n}`)
  step(`Making the git worktree ${path.relative(mainRoot, dir)}...`)
  const gitArgs = !branch
    ? ['worktree', 'add', '--detach', dir, fromRef()]
    : branchExists(branch) ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, fromRef()]
  run('git', gitArgs, { cwd: mainRoot })

  // The main checkout's `.env`, its secrets kept, with the slot's own values.
  step('Writing the slot\'s .env...')
  const mainEnv = ['.env', '.env.example'].map(f => path.join(mainRoot, f)).find(f => fs.existsSync(f))
  fs.writeFileSync(path.join(dir, '.env'), renderEnv(mainEnv ? fs.readFileSync(mainEnv, 'utf8') : '', app, n))

  // Before the stack: the app container mounts its own node_modules over this
  // directory, and the directory has to be there first.
  hostInstall(dir)
  const s = slotStack(n)
  stackUp(s)
  step('Preparing Nuxt in the runners\' container...')
  inApp(s, ['pnpm', 'nuxt', 'prepare'])
  migrate(s)
  if (!flags.has('--no-seed')) {
    step('Inserting seed data...')
    if (inApp(s, ['pnpm', 'exec', 'tsx', 'server/database/seed.ts'], true) !== 0)
      warn(`Seeding failed; the slot is up with an empty database. Try again with \`./${app.name} slot seed ${n}\`.`)
  }
  await devStart(n)
  console.log()
  success(`Slot ${n} ready: ${slotUrl(s)}`)
  info(`cd ${path.relative(process.cwd(), dir) || '.'}`)
}

async function destroy(n: number): Promise<void> {
  const dir = slotDir(mainRoot, n)
  const force = flags.has('--force')
  // With --force, a slot whose checkout is gone still has its leftovers removed.
  if (!fs.existsSync(dir) && !force)
    throw new Stop(`slot ${n} does not exist. To remove what its stack left behind anyway, pass --force.`, 2)
  const s = slotStack(n)
  const sandboxes = fs.existsSync(dir) ? readSandboxes(dir) : []
  // Checked before anything goes, so a refusal leaves the slot and its sandboxes whole.
  const dirty = [[`slot ${n}`, dir] as const, ...sandboxes.filter(sb => sb.dir).map(sb => [`sandbox ${sb.slug}`, sb.dir!] as const)]
    .map(([name, d]) => [name, uncommitted(d)] as const)
    .filter(([, count]) => count > 0)
  if (dirty.length && !force)
    throw new Stop(`${dirty.map(([name, count]) => `${name} has ${count} uncommitted change(s)`).join(', ')}; nothing was removed. Commit them, or pass --force to lose them.`)
  if (!flags.has('--yes')) {
    if (!process.stdin.isTTY)
      throw new Stop(`removing slot ${n} needs a "yes": pass --yes when there is no terminal to ask in.`, 2)
    banner(`Destroy slot ${n}`)
    warn(`This removes compose project ${s.projectName} with its volumes, and the worktree at ${dir}. The branch is kept.`)
    if (sandboxes.length)
      warn(`It also removes the ${sandboxes.length} sandbox(es) cut in it, with their stacks: ${sandboxes.map(sb => sb.slug).join(', ')}.`)
    const ok = await confirm(`Destroy slot ${n}?`)
    closePrompt()
    if (!ok)
      throw new Stop('aborted. Nothing was removed.')
  }

  await devStop(n)
  for (const sb of sandboxes)
    await destroySandbox(dir, sb.slug, { force, yes: true })
  step(`Removing compose project ${s.projectName} with its volumes...`)
  const down = fs.existsSync(dir) ? compose(s, ['down', '-v', '--remove-orphans'], true) : 0
  // Whatever compose could not reach: a half-made slot, or one whose checkout is gone.
  const leftovers = removeLeftovers(s.projectName, mainRoot, s.env)
  if (fs.existsSync(dir)) {
    step(`Removing the worktree ${path.relative(mainRoot, dir)}...`)
    // .env and node_modules are ignored files, which git removes with the worktree.
    if (run('git', ['worktree', 'remove', ...(force ? ['--force'] : []), dir], { cwd: mainRoot, allowFail: true }) !== 0)
      throw new Stop(`git worktree remove failed for slot ${n}. Its stack and volumes are gone; pass --force to remove the directory.`)
  }
  fs.rmSync(slotStateDir(mainRoot, n), { recursive: true, force: true })
  if (down !== 0 || leftovers !== 0)
    throw new Stop(`slot ${n}'s worktree is gone, but some of ${s.projectName} could not be removed; see above.`)
  success(`Slot ${n} destroyed${sandboxes.length ? `, with ${sandboxes.length} sandbox(es)` : ''}. Branches are kept.`)
}

/**
 * `destroy-sandbox <n> <slug>`: the one teardown of a sandbox, in any state
 * and from anywhere in the app, inside the sandbox too (bin/lib/sandbox.ts,
 * `destroySandbox`).
 */
async function destroyOneSandbox(): Promise<void> {
  takesFlags('--yes', '--force')
  const n = slotArg(true)
  const slug = positional[1]
  if (!slug || positional.length > 2)
    throw new Stop(`usage: ./${appName()} slot destroy-sandbox <n> <slug> [--yes] [--force]; n is 0 for the main checkout.`, 2)
  if (!isSandboxDirName(slug))
    throw new Stop(`"${slug}" is no sandbox's name.${parseSlotDirName(slug) !== null ? ` A slot goes with \`slot destroy ${parseSlotDirName(slug)}\`.` : ''}`, 2)
  await destroySandbox(n === 0 ? mainRoot : slotDir(mainRoot, n), slug, { force: flags.has('--force'), yes: flags.has('--yes') })
}

async function switchBranch(): Promise<void> {
  takesFlags('--from')
  const n = slotArg()
  const branch = positional[1]
  if (!branch || positional.length > 2)
    throw new Stop(`usage: ./${appName()} slot switch <n> <branch> [--from <ref>]`, 2)
  if (branchExists(branch) && flags.has('--from'))
    throw new Stop(`branch ${branch} exists already, so --from has nothing to start it from.`, 2)
  const dir = existingSlot(n)
  refuseUnlessOrbStack()
  const before = lockHash(dir)
  run('git', branchExists(branch) ? ['switch', branch] : ['switch', '-c', branch, fromRef()], { cwd: dir })
  if (lockHash(dir) !== before) {
    info('pnpm-lock.yaml moved with the branch.')
    await sync(n)
  }
  migrate(slotStack(n))
  success(`Slot ${n} is on ${branch}.`)
}

async function list(): Promise<void> {
  takesFlags('--json')
  if (positional.length)
    throw new Stop('takes no arguments but --json.', 2)
  const environments = await readEnvironments(mainRoot)
  if (flags.has('--json')) {
    console.log(JSON.stringify(environments, null, 2))
    return
  }
  banner('Environments')
  for (const e of environments) {
    if (!e.exists) {
      console.log(`  ${e.name.padEnd(8)} free: ./${appName()} slot create ${e.n} [branch]`)
      continue
    }
    const up = e.services.filter(x => x.state === 'running').length
    const dev = e.dev.ready ? 'dev ready' : e.dev.running ? 'dev starting' : 'dev stopped'
    console.log(`  ${e.name.padEnd(8)} ${(e.git?.branch ?? '?').padEnd(40)} ${`${up} container(s) up`.padEnd(20)} ${dev.padEnd(13)} ${e.url}`)
    console.log(`           ${gray(path.relative(process.cwd(), e.dir) || '.')}`)
  }
}

async function main(): Promise<number> {
  parseArgs(rest)
  switch (command) {
    case undefined:
    case 'help':
      console.log(USAGE)
      return 0
    case 'list':
      await list()
      return 0
    case 'path': {
      const n = onlySlotArg(true)
      console.log(n === 0 ? mainRoot : existingSlot(n))
      return 0
    }
    case 'create':
      await create()
      return 0
    case 'up': {
      const n = onlySlotArg(true)
      if (n === 0)
        return upMainStack(mainRoot, 'slot up')
      existingSlot(n)
      refuseUnlessOrbStack()
      stackUp(slotStack(n))
      await devStart(n)
      return 0
    }
    case 'down': {
      const n = onlySlotArg(true)
      if (n === 0)
        return downMainStack(mainRoot, 'slot down')
      existingSlot(n)
      await devStop(n)
      const s = slotStack(n)
      step(`Stopping compose project ${s.projectName}; its data is kept...`)
      compose(s, ['stop'])
      return 0
    }
    case 'dev-start':
    case 'dev-restart': {
      const n = onlySlotArg()
      existingSlot(n)
      refuseUnlessOrbStack()
      if (command === 'dev-restart')
        await devStop(n)
      await devStart(n)
      return 0
    }
    case 'dev-stop': {
      const n = onlySlotArg()
      existingSlot(n)
      if (!await devStop(n))
        info('The dev server is not running.')
      return 0
    }
    case 'switch':
      await switchBranch()
      return 0
    case 'sync':
    case 'migrate':
    case 'seed': {
      const n = onlySlotArg()
      existingSlot(n)
      refuseUnlessOrbStack()
      if (command === 'sync')
        await sync(n)
      else if (command === 'migrate')
        migrate(slotStack(n))
      else
        seed(slotStack(n))
      return 0
    }
    case 'destroy-sandbox':
      await destroyOneSandbox()
      return 0
    case 'destroy': {
      takesFlags('--yes', '--force')
      const n = slotArg()
      if (positional.length > 1)
        throw new Stop(`takes one slot number; got ${positional.join(' ')}.`, 2)
      await destroy(n)
      return 0
    }
    default:
      throw new Stop(`no command "${command}". Run \`./${appName()} slot\` to list them.`, 2)
  }
}

try {
  process.exit(await main())
}
catch (error) {
  // A refusal, a failed step, or a bad app.json, which throws its own one line.
  const name = command && COMMANDS.includes(command) ? `slot ${command}` : 'slot'
  console.error(`${name}: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Stop || error instanceof Refusal ? error.code : 1)
}
