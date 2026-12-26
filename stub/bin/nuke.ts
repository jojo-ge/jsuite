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
import { Refusal, runCommand } from './lib/stack-commands.js'

// A refusal, a failed step, or a bad app.json (which throws its own one line)
// is printed and exited with by runCommand.
await runCommand('nuke', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const { environment, sandbox } = checkoutEnvironment(root)
  if (sandbox)
    throw new Refusal(`this checkout is the sandbox ${sandbox.slug}, and nuke removes the main stack. To remove the sandbox, run \`slot destroy-sandbox ${environment} ${sandbox.slug}\`.`, 2)
  if (environment !== 0)
    throw new Refusal(`this checkout is slot ${environment}, and nuke removes the main stack. To remove the slot, run \`slot destroy ${environment}\`.`, 2)
  await nukeMainStack(root, process.argv.slice(2))
})
