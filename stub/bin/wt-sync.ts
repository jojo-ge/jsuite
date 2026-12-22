#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-sync`, run inside a sandbox, brings its `app` container's
 * install up to the sandbox's `pnpm-lock.yaml`, then prepares Nuxt's types.
 * The runners that stop on a stale install name it, so it runs with no
 * terminal attached: no question is asked and no TTY is needed
 * (bin/lib/sandbox.ts, `syncSandbox`). A sandbox has no host install: never
 * `pnpm install` on the host inside one.
 *
 * In a slot it refuses and names `slot sync <n>`, which installs on the host
 * too; in the main checkout the install-freshness refusal names its command.
 */
import process from 'node:process'
import { activeStack } from './lib/docker.js'
import { syncSandbox } from './lib/sandbox.js'
import { Refusal } from './lib/stack-commands.js'
import { success } from './lib/ui.js'

try {
  if (process.argv.length > 2)
    throw new Refusal('takes no arguments: run it inside the sandbox to sync.', 2)
  const ctx = activeStack()
  if (!ctx.sandbox)
    throw new Refusal(ctx.environment === 0 ? 'this checkout is the main stack, not a sandbox. Run it inside a sandbox.' : `this checkout is slot ${ctx.environment}, not a sandbox: run \`./${ctx.app.name} slot sync ${ctx.environment}\`.`, 2)
  syncSandbox(ctx)
  console.log()
  success('The app container\'s install matches pnpm-lock.yaml.')
  process.exit(0)
}
catch (error) {
  console.error(`wt-sync: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
