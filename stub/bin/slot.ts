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
 * from inside a slot or from inside a sandbox. This file parses the arguments;
 * what each command does to a slot is bin/lib/slot-ops.ts's, to the main
 * stack bin/lib/main-stack.ts's. `destroy-sandbox` removes a sandbox
 * (bin/lib/sandbox.ts), the one teardown the `wt-*` commands name. A refusal
 * is one line on stderr, `slot <command>: <why>`. A command that starts or
 * runs a stack refuses, and starts nothing, when Docker is not OrbStack.
 */
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { downMainStack, upMainStack } from './lib/main-stack.js'
import { destroySandbox } from './lib/sandbox.js'
import { checkoutEnvironment, isSandboxDirName, parseSlotDirName, SLOT_NUMBERS, slotDir, slotProblem } from './lib/slot.js'
import { appName as appNameOf, createSlot, destroySlot, downSlot, existingSlot, firstFreeSlot, migrateSlot, seedSlot, startSlotDev, stopSlotDev, switchSlot, syncSlot, upSlot } from './lib/slot-ops.js'
import { readEnvironments } from './lib/slot-status.js'
import { Refusal, runCommand } from './lib/stack-commands.js'
import { banner, gray, info } from './lib/ui.js'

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
                                    (0: the main stack's)
  seed <n>                          drop, migrate and seed the slot's database
                                    (0: the main stack's dev database)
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

  <n> is ${SLOT_NUMBERS.join(', ')}. \`up\`, \`down\`, \`migrate\`, \`seed\` and \`destroy-sandbox\` also take 0, the main stack.`

const COMMANDS = ['help', 'list', 'path', 'create', 'up', 'down', 'dev-start', 'dev-stop', 'dev-restart', 'switch', 'sync', 'migrate', 'seed', 'destroy', 'destroy-sandbox']

const DIGITS = /^\d+$/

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
        throw new Refusal('--from takes a ref.', 2)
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
  return appNameOf(mainRoot)
}

function takesFlags(...allowed: string[]): void {
  const unknown = [...flags.keys()].filter(f => !allowed.includes(f))
  if (unknown.length)
    throw new Refusal(`takes no ${unknown.join(' ')}. Run \`./${appName()} slot\` for the commands.`, 2)
}

/** The slot number in `positional[0]`; with `allowMain`, 0 too. */
function slotArg(allowMain = false): number {
  const raw = positional[0]
  if (raw === undefined)
    throw new Refusal(`expected a slot number (${allowMain ? '0, ' : ''}${SLOT_NUMBERS.join(', ')}).`, 2)
  const n = DIGITS.test(raw) ? Number(raw) : Number.NaN
  if (allowMain && n === 0)
    return 0
  if (Number.isNaN(n))
    throw new Refusal(`"${raw}" is not a slot number: the slots are ${SLOT_NUMBERS.join(', ')}.`, 2)
  const problem = slotProblem(n)
  if (problem)
    throw new Refusal(problem, 2)
  return n
}

/** One number and nothing else, for the commands that take one. */
function onlySlotArg(allowMain = false): number {
  takesFlags()
  const n = slotArg(allowMain)
  if (positional.length > 1)
    throw new Refusal(`takes one ${allowMain ? 'environment' : 'slot'} number; got ${positional.join(' ')}.`, 2)
  return n
}

/** `--from`'s ref, when it was given. */
function fromFlag(): string | undefined {
  const from = flags.get('--from')
  return typeof from === 'string' ? from : undefined
}

/** `create [n] [branch]`: with no number, the first slot nothing occupies. */
async function create(): Promise<void> {
  takesFlags('--from', '--no-seed')
  if (positional.length > 2)
    throw new Refusal('takes a slot number and a branch, no more.', 2)
  let n: number
  let branch: string | undefined
  if (positional[0] !== undefined && DIGITS.test(positional[0])) {
    n = slotArg()
    branch = positional[1]
  }
  else {
    if (positional.length > 1)
      throw new Refusal(`"${positional[0]}" is not a slot number: the slots are ${SLOT_NUMBERS.join(', ')}.`, 2)
    const free = firstFreeSlot(mainRoot)
    if (free === undefined)
      throw new Refusal(`every slot is taken (${SLOT_NUMBERS.join(', ')}). \`./${appName()} slot list\` shows them; \`slot switch <n> <branch>\` reuses one.`, 2)
    n = free
    branch = positional[0]
  }
  await createSlot(mainRoot, n, { branch, from: fromFlag(), seed: !flags.has('--no-seed') })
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
    throw new Refusal(`usage: ./${appName()} slot destroy-sandbox <n> <slug> [--yes] [--force]; n is 0 for the main checkout.`, 2)
  if (!isSandboxDirName(slug))
    throw new Refusal(`"${slug}" is no sandbox's name.${parseSlotDirName(slug) !== null ? ` A slot goes with \`slot destroy ${parseSlotDirName(slug)}\`.` : ''}`, 2)
  // The sandbox is named here, so --force takes a directory wt-create did not mark too: a half-made one has none.
  await destroySandbox(n === 0 ? mainRoot : slotDir(mainRoot, n), slug, { force: flags.has('--force'), yes: flags.has('--yes'), unmarked: flags.has('--force') })
}

async function switchBranch(): Promise<void> {
  takesFlags('--from')
  const n = slotArg()
  const branch = positional[1]
  if (!branch || positional.length > 2)
    throw new Refusal(`usage: ./${appName()} slot switch <n> <branch> [--from <ref>]`, 2)
  await switchSlot(mainRoot, n, branch, { from: fromFlag() })
}

async function list(): Promise<void> {
  takesFlags('--json')
  if (positional.length)
    throw new Refusal('takes no arguments but --json.', 2)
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
    for (const sandbox of e.sandboxes) {
      const running = sandbox.services.filter(x => x.state === 'running').length
      const containers = sandbox.services.length ? `${running}/${sandbox.services.length} container(s) up` : 'no containers'
      console.log(`           sandbox ${sandbox.slug.padEnd(30)} ${(sandbox.branch ?? '(no worktree)').padEnd(30)} ${containers}`)
    }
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
      console.log(n === 0 ? mainRoot : existingSlot(mainRoot, n))
      return 0
    }
    case 'create':
      await create()
      return 0
    case 'up': {
      const n = onlySlotArg(true)
      await (n === 0 ? upMainStack(mainRoot) : upSlot(mainRoot, n))
      return 0
    }
    case 'down': {
      const n = onlySlotArg(true)
      if (n === 0)
        downMainStack(mainRoot)
      else
        await downSlot(mainRoot, n)
      return 0
    }
    case 'dev-start':
    case 'dev-restart':
      await startSlotDev(mainRoot, onlySlotArg(), { restart: command === 'dev-restart' })
      return 0
    case 'dev-stop':
      if (!await stopSlotDev(mainRoot, onlySlotArg()))
        info('The dev server is not running.')
      return 0
    case 'switch':
      await switchBranch()
      return 0
    case 'sync':
      await syncSlot(mainRoot, onlySlotArg())
      return 0
    case 'migrate':
      migrateSlot(mainRoot, onlySlotArg(true))
      return 0
    case 'seed':
      seedSlot(mainRoot, onlySlotArg(true))
      return 0
    case 'destroy-sandbox':
      await destroyOneSandbox()
      return 0
    case 'destroy': {
      takesFlags('--yes', '--force')
      const n = slotArg()
      if (positional.length > 1)
        throw new Refusal(`takes one slot number; got ${positional.join(' ')}.`, 2)
      await destroySlot(mainRoot, n, { force: flags.has('--force'), yes: flags.has('--yes') })
      return 0
    }
    default:
      throw new Refusal(`no command "${command}". Run \`./${appName()} slot\` to list them.`, 2)
  }
}

// A refusal, a failed step or a bad app.json ends as one line, `slot <command>: <why>`.
await runCommand(command && COMMANDS.includes(command) ? `slot ${command}` : 'slot', main)
