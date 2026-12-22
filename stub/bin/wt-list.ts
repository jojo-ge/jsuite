#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-list [--json]` lists the sandboxes of the checkout it runs in
 * (inside a sandbox, of the checkout that cut it): each directory under its
 * `.worktrees/` that is one, and each compose project `stubapp-wt-<slug>`
 * Docker has that no other checkout's directory claims, with its branch and
 * containers. Only projects starting `stubapp-wt-` are read, so another app's
 * are never listed (bin/lib/wt.ts, `ownSandboxProjects`).
 */
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readSandboxes, Refusal } from './lib/sandbox.js'
import { checkoutEnvironment } from './lib/slot.js'
import { banner, gray, info } from './lib/ui.js'

try {
  const args = process.argv.slice(2)
  if (args.some(a => a !== '--json'))
    throw new Refusal('takes no arguments but --json.', 2)
  const checkout = fileURLToPath(new URL('..', import.meta.url))
  const home = checkoutEnvironment(checkout).sandbox?.home ?? checkout
  const sandboxes = readSandboxes(home)
  if (args.includes('--json')) {
    console.log(JSON.stringify(sandboxes, null, 2))
    process.exit(0)
  }
  banner('Sandboxes')
  if (!sandboxes.length)
    info('(none)')
  for (const sb of sandboxes) {
    const up = sb.services.filter(s => s.state === 'running').length
    const state = sb.services.length ? `${up}/${sb.services.length} container(s) up` : 'no containers'
    console.log(`  ${sb.slug.padEnd(40)} ${(sb.branch ?? '(no worktree)').padEnd(40)} ${state}`)
    console.log(`  ${gray(sb.dir ? path.relative(process.cwd(), sb.dir) || '.' : '(directory gone)')}`)
  }
  process.exit(0)
}
catch (error) {
  console.error(`wt-list: ${(error as Error).message.split('\n')[0]}`)
  process.exit(error instanceof Refusal ? error.code : 1)
}
