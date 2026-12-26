#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp slot <command> <n>`: the app's environments. Environment 0 is the
 * main stack; it is the only one this app has so far, so `up` and `down` take
 * 0 alone.
 *
 *   up 0      start the main stack (`./stubapp up` is the same)
 *   down 0    stop it; its data is kept
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { downMainStack, upMainStack } from './lib/main-stack.js'

const USAGE = `Usage: slot <command> <n>

  up <n>      start the environment's stack (0, the main stack)
  down <n>    stop it; its data is kept

  <n> is 0, the main stack. Slots 1 to 4 are not set up in this app yet.`

const root = fileURLToPath(new URL('..', import.meta.url))
const [command, ...args] = process.argv.slice(2)

/** Whether `args` name the main stack and nothing else; when not, says why in one line. */
function namesMainStack(): boolean {
  if (args.length === 1 && args[0] === '0')
    return true
  console.error(args.length === 1
    ? `slot ${command}: there is no environment "${args[0]}" here: 0, the main stack, is the only one so far.`
    : `slot ${command}: expected one environment number, 0.`)
  return false
}

switch (command) {
  case 'up':
    process.exit(namesMainStack() ? await upMainStack(root, 'slot up') : 2)
    break
  case 'down':
    process.exit(namesMainStack() ? downMainStack(root, 'slot down') : 2)
    break
  case undefined:
  case 'help':
    console.log(USAGE)
    break
  default:
    console.error(`slot: no command "${command}". Run \`./stubapp slot\` to list them.`)
    process.exit(2)
}
