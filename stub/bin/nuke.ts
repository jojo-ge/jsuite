#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp nuke [--yes]` removes the main stack: its containers, its network
 * and its volumes, the databases' data with them. Only the compose project
 * named after the app goes; a slot's, a sandbox's or another app's project is
 * never touched. It asks first in a terminal; `--yes` skips the question, and
 * with no terminal it is required. Inside a slot or a sandbox it refuses: a
 * slot goes with `slot destroy <n>`, a sandbox with `slot destroy-sandbox`.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { nukeMainStack } from './lib/main-stack.js'
import { checkoutEnvironment } from './lib/slot.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const { environment, sandbox } = checkoutEnvironment(root)
if (sandbox) {
  console.error(`nuke: this checkout is the sandbox ${sandbox.slug}, and nuke removes the main stack. To remove the sandbox, run \`slot destroy-sandbox ${environment} ${sandbox.slug}\`.`)
  process.exit(2)
}
if (environment !== 0) {
  console.error(`nuke: this checkout is slot ${environment}, and nuke removes the main stack. To remove the slot, run \`slot destroy ${environment}\`.`)
  process.exit(2)
}

process.exit(await nukeMainStack(root, process.argv.slice(2)))
