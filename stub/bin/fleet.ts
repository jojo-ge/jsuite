#!/usr/bin/env -S pnpm exec tsx
/**
 * `bin/fleet.ts state`: the app's environments as jTicket's Fleet page reads
 * them (its contract: `GET http://localhost:43000/api/fleet/contract`). It
 * prints, as one line of JSON, the main checkout, slots 1 to 4 (a free one as
 * a place with nothing in it yet) and the sandboxes cut in each, with the
 * actions valid right now (bin/lib/fleet.ts). It reads with `readEnvironments`,
 * as `slot list` does, and changes nothing.
 *
 * jTicket polls it every few seconds, so its Fleet record calls tsx directly,
 * from the main checkout's root, not through `./stubapp`:
 *
 *   "state": ["node_modules/.bin/tsx", "bin/fleet.ts", "state"]
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readFleetState } from './lib/fleet.js'
import { checkoutEnvironment } from './lib/slot.js'
import { Refusal, runCommand } from './lib/stack-commands.js'

const USAGE = 'usage: fleet state'

const [command, ...rest] = process.argv.slice(2)

await runCommand(command === 'state' ? 'fleet state' : 'fleet', async () => {
  if (command !== 'state')
    throw new Refusal(command === undefined ? USAGE : `no command "${command}"; ${USAGE}`, 2)
  if (rest.length)
    throw new Refusal(`takes no arguments; ${USAGE}`, 2)
  const { mainRoot } = checkoutEnvironment(fileURLToPath(new URL('..', import.meta.url)))
  const json = `${JSON.stringify(await readFleetState(mainRoot))}\n`
  // A pipe's stdout is asynchronous on macOS, and runCommand exits: wait for the write to land.
  await new Promise<void>((resolve, reject) => process.stdout.write(json, error => (error ? reject(error) : resolve())))
})
