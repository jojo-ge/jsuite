#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp wt-list [--json]` lists the sandboxes of the checkout it runs in
 * (inside a sandbox, of the checkout that cut it): each directory under its
 * `.worktrees/` that is one, and each compose project `stubapp-wt-<slug>`
 * Docker has that no checkout has a directory for and that is this one's (the
 * slot git's worktree record names, else the main checkout), with its branch
 * and containers. Only projects starting `stubapp-wt-` are read, so another app's
 * are never listed (bin/lib/wt.ts, `ownSandboxProjects`). It is its home's
 * slice of the read `slot list` prints (bin/lib/slot-status.ts,
 * `readSandboxes`). A directory under `.worktrees/` that `wt-create` did not
 * make is no sandbox (bin/lib/sandbox-mark.ts): it is named in a line below
 * the list, and left out of `--json`.
 */
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { sandboxHomeFor } from './lib/sandbox.js'
import { foreignDirLines } from './lib/sandbox-mark.js'
import { readSandboxes } from './lib/slot-status.js'
import { Refusal, runCommand } from './lib/stack-commands.js'
import { banner, gray, info } from './lib/ui.js'

await runCommand('wt-list', async () => {
  const args = process.argv.slice(2)
  if (args.some(a => a !== '--json'))
    throw new Refusal('takes no arguments but --json.', 2)
  const home = sandboxHomeFor(fileURLToPath(new URL('..', import.meta.url)))
  const sandboxes = await readSandboxes(home)
  if (args.includes('--json')) {
    console.log(JSON.stringify(sandboxes, null, 2))
    return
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
  foreignDirLines(home).forEach(line => info(line))
})
