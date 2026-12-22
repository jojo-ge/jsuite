#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-switch <branch> [--from <ref>]`, run inside a sandbox, checks
 * another branch out there: an existing one, or a new one from `--from` (else
 * the default base `wt-create` would take). `./stubapp wt-switch --detach
 * <ref>` leaves it on no branch. It is how an orchestrator moves its pooled
 * sandbox from ticket to ticket. Uncommitted work is refused. When the
 * lockfile moved with the branch, the `app` container's install follows it
 * (as `wt-sync`); Nuxt's types are prepared either way.
 *
 * Refusals are one line on stderr, `wt-switch: <why>`.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { switchSandbox } from './lib/sandbox.js'
import { Refusal } from './lib/stack-commands.js'

const USAGE = 'usage: wt-switch <branch> [--from <ref>] | wt-switch --detach <ref>'

function parse(args: string[]): { branch?: string, detach?: string, from?: string } {
  const out: { branch?: string, detach?: string, from?: string } = {}
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--from' || arg === '--detach') {
      const value = args[++i]
      if (value === undefined || value.startsWith('-'))
        throw new Refusal(`${arg} takes a ref.`, 2)
      out[arg === '--from' ? 'from' : 'detach'] = value
    }
    else if (arg.startsWith('-')) {
      throw new Refusal(`takes no ${arg}. ${USAGE}`, 2)
    }
    else {
      positional.push(arg)
    }
  }
  const ok = out.detach !== undefined ? positional.length === 0 && out.from === undefined : positional.length === 1
  if (!ok)
    throw new Refusal(USAGE, 2)
  return { ...out, branch: positional[0] }
}

try {
  switchSandbox(fileURLToPath(new URL('..', import.meta.url)), parse(process.argv.slice(2)))
  process.exit(0)
}
catch (error) {
  console.error(`wt-switch: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
