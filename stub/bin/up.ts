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
import { runCommand } from './lib/stack-commands.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)

// The main stack's container, from the main checkout, a slot or a sandbox, as `up` is.
if (args.length === 1 && args[0] === '--app-only')
  await runCommand('up', () => upAppAlone(checkoutEnvironment(root).mainRoot))

if (args.length > 0) {
  console.error(`up: takes no arguments but --app-only; got ${args.join(' ')}.`)
  process.exit(2)
}
const res = spawnSync(path.join(root, 'bin', 'slot.ts'), ['up', '0'], { stdio: 'inherit', cwd: root })
process.exit(res.status ?? 1)
