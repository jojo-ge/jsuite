#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-nuke [--yes]` removes every sandbox of the checkout it runs in
 * (the main checkout or a slot), each in any state, its uncommitted work lost:
 * its stack with its volumes, and its worktree. Branches are kept. Only
 * projects starting `stubapp-wt-` are touched, and of those none another
 * checkout's directory claims: another checkout's sandboxes, the slots and
 * another app's projects are never removed. It asks first in a terminal;
 * `--yes` skips the question, and with no terminal it is required.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { nukeSandboxes, sandboxHomeFor } from './lib/sandbox.js'
import { Refusal } from './lib/stack-commands.js'

try {
  const args = process.argv.slice(2)
  if (args.some(a => a !== '--yes'))
    throw new Refusal('takes no arguments but --yes.', 2)
  const home = sandboxHomeFor(fileURLToPath(new URL('..', import.meta.url)), { refuseAs: 'wt-nuke' })
  process.exit(await nukeSandboxes(home, { yes: args.includes('--yes') }))
}
catch (error) {
  console.error(`wt-nuke: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
