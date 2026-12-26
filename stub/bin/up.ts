#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp up` starts the main stack: the app, its database, its test
 * database and Caddy, under the compose project named after the app, and
 * waits until the page answers. As in the source, it is `slot up 0`, the slot
 * command's main-stack mode. It refuses, with one line and nothing started,
 * when Docker is not OrbStack.
 *
 * `./stubapp up --app-only` starts the main stack's `app` container alone:
 * no database, no test database and no Caddy. It is for a run of the suites
 * that only exec into that container (`check`, `test-unit`, `test-fe`). It
 * waits for no page, and refuses the same way when Docker is not OrbStack.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { upAppAlone } from './lib/main-stack.js'
import { checkoutEnvironment } from './lib/slot.js'
import { Refusal, runCommand } from './lib/stack-commands.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)

// A refusal, a failed step, or a bad app.json (which throws its own one line)
// is printed and exited with by runCommand, as in every other stack command.
await runCommand('up', () => {
  // The main stack's container, from the main checkout, a slot or a sandbox, as `up` is.
  if (args.length === 1 && args[0] === '--app-only')
    return upAppAlone(checkoutEnvironment(root).mainRoot)
  if (args.length > 0)
    throw new Refusal(`takes no arguments but --app-only; got ${args.join(' ')}.`, 2)
  // The whole stack is `slot up 0`, which prints its own refusals: this run ends with its status.
  return spawnSync(path.join(root, 'bin', 'slot.ts'), ['up', '0'], { stdio: 'inherit', cwd: root }).status ?? 1
})
