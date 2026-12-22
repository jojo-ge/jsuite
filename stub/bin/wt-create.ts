#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-create <branch> [--from <ref>]` makes a sandbox for a ticket:
 * a git worktree at `.worktrees/<slug>/` of the checkout it runs in (the main
 * checkout or a slot), with a sleeping `app` container and its own test
 * database under the compose project `stubapp-wt-<slug>`, publishing no host
 * port. An existing branch is checked out; a new one starts from `--from`,
 * else from the slot's HEAD in a slot, else from the default branch (origin's
 * when there is an `origin` remote, the local one when there is none).
 *
 * `./stubapp wt-create <name> --detach [--from <ref>]` makes a pooled sandbox:
 * the same, detached, under a name, for an orchestrator to switch from branch
 * to branch with `wt-switch`.
 *
 * Refusals are one line on stderr, `wt-create: <why>`. It refuses, and starts
 * nothing, when Docker is not OrbStack.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { createSandbox, sandboxHomeFor } from './lib/sandbox.js'
import { Refusal } from './lib/stack-commands.js'

const USAGE = 'usage: wt-create <branch> [--from <ref>] | wt-create <name> --detach [--from <ref>]'

function parse(args: string[]): { name: string, from?: string, detach: boolean } {
  let from: string | undefined
  let detach = false
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--from') {
      from = args[++i]
      if (from === undefined || from.startsWith('-'))
        throw new Refusal('--from takes a ref.', 2)
    }
    else if (arg === '--detach') {
      detach = true
    }
    else if (arg.startsWith('-')) {
      throw new Refusal(`takes no ${arg}. ${USAGE}`, 2)
    }
    else {
      positional.push(arg)
    }
  }
  if (positional.length !== 1)
    throw new Refusal(USAGE, 2)
  return { name: positional[0]!, from, detach }
}

try {
  const opts = parse(process.argv.slice(2))
  const home = sandboxHomeFor(fileURLToPath(new URL('..', import.meta.url)), { refuseAs: 'wt-create' })
  await createSandbox(home, opts)
  process.exit(0)
}
catch (error) {
  console.error(`wt-create: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
