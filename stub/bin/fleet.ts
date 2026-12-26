#!/usr/bin/env -S pnpm exec tsx
/**
 * `bin/fleet.ts`: the app's environments for jTicket's Fleet page (its
 * contract: `GET http://localhost:43000/api/fleet/contract`).
 *
 * `state` prints, as one line of JSON, the main checkout, slots 1 to 4 (a free
 * one as a place with nothing in it yet) and the sandboxes cut in each, with
 * the actions valid right now (bin/lib/fleet.ts). It reads with
 * `readEnvironments`, as `slot list` does, and changes nothing.
 *
 * `run <env> <action> <params-json>` runs one of those actions: it reads the
 * state again, refuses an environment or an action that is not in it now,
 * checks the parameters against the action's, prints the one `./<app> slot …`
 * command it stands for (`fleetSlotCommand`) and runs it, exiting with its
 * status. So Fleet can do nothing the terminal cannot. Nothing asks: jTicket
 * has asked the human already.
 *
 * jTicket polls `state` every few seconds, so its Fleet record calls tsx
 * directly, from the main checkout's root, not through `./<app>`:
 *
 *   "state": ["node_modules/.bin/tsx", "bin/fleet.ts", "state"]
 *   "run":   ["node_modules/.bin/tsx", "bin/fleet.ts", "run", "{env}", "{action}", "{params}"]
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readAppFile } from './lib/app.js'
import { fleetSlotCommand, readFleetState } from './lib/fleet.js'
import { checkoutEnvironment } from './lib/slot.js'
import { Refusal, runCommand } from './lib/stack-commands.js'

const USAGE = 'usage: fleet state | fleet run <env> <action> <params-json>'

const [command, ...rest] = process.argv.slice(2)
const { mainRoot } = checkoutEnvironment(fileURLToPath(new URL('..', import.meta.url)))

/** A pipe's stdout is asynchronous on macOS, and runCommand exits: wait for the write to land. */
function write(text: string): Promise<void> {
  return new Promise<void>((resolve, reject) => process.stdout.write(text, error => (error ? reject(error) : resolve())))
}

/** Whether `ref` is a well-formed branch name, by git's own rule. */
function isRef(ref: string): boolean {
  return spawnSync('git', ['check-ref-format', '--allow-onelevel', ref], { cwd: mainRoot }).status === 0
}

async function state(): Promise<void> {
  if (rest.length)
    throw new Refusal(`takes no arguments; ${USAGE}`, 2)
  await write(`${JSON.stringify(await readFleetState(mainRoot))}\n`)
}

async function run(): Promise<number> {
  const [env, action, rawParams = '{}', ...extra] = rest
  if (!env || !action || extra.length)
    throw new Refusal(USAGE, 2)
  let params: unknown
  try {
    params = JSON.parse(rawParams)
  }
  catch {
    throw new Refusal(`the parameters are not JSON: ${rawParams}`, 2)
  }
  if (typeof params !== 'object' || params === null || Array.isArray(params))
    throw new Refusal(`the parameters are a JSON object, not ${rawParams}`, 2)
  const args = fleetSlotCommand(await readFleetState(mainRoot), env, action, params as Record<string, unknown>, isRef)
  const app = readAppFile(mainRoot).name
  await write(`$ ./${app} slot ${args.join(' ')}\n`)
  // No terminal is handed on: nothing may ask, and a removal has its --yes.
  const result = spawnSync(path.join(mainRoot, app), ['slot', ...args], { cwd: mainRoot, stdio: ['ignore', 'inherit', 'inherit'] })
  if (result.error)
    throw new Refusal(`could not run ./${app}: ${result.error.message}`)
  return result.status ?? 1
}

await runCommand(command === 'state' || command === 'run' ? `fleet ${command}` : 'fleet', async () => {
  if (command === 'state')
    return state()
  if (command === 'run')
    return run()
  throw new Refusal(command === undefined ? USAGE : `no command "${command}"; ${USAGE}`, 2)
})
