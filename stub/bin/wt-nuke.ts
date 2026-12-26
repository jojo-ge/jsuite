#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-nuke [--yes]` removes every sandbox of the checkout it runs in
 * (the main checkout or a slot), each in any state, its uncommitted work lost:
 * its stack with its volumes, and its worktree. Branches are kept. Only
 * projects starting `stubapp-wt-` are touched, and of those only this
 * checkout's (a directory-less one is the slot git's worktree record names,
 * else the main checkout's): another checkout's sandboxes, the slots and
 * another app's projects are never removed. Nor is a directory under
 * `.worktrees/` that `wt-create` did not make (bin/lib/sandbox-mark.ts): it
 * is named in a line and left as it is. It asks first in a terminal;
 * `--yes` skips the question, and with no terminal it is required.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { nukeSandboxes, sandboxHomeFor } from './lib/sandbox.js'
import { Refusal, runCommand } from './lib/stack-commands.js'

await runCommand('wt-nuke', async () => {
  const args = process.argv.slice(2)
  if (args.some(a => a !== '--yes'))
    throw new Refusal('takes no arguments but --yes.', 2)
  const home = sandboxHomeFor(fileURLToPath(new URL('..', import.meta.url)), { refuseAs: 'wt-nuke' })
  return nukeSandboxes(home, { yes: args.includes('--yes') })
})
