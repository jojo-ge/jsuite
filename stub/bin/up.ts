#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp up` starts the main stack: the app, its database, its test
 * database and Caddy, under the compose project named after the app, and
 * waits until the page answers. As in the source, it is `slot up 0`, the slot
 * command's main-stack mode. It refuses, with one line and nothing started,
 * when Docker is not OrbStack.
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

if (process.argv.length > 2) {
  console.error(`up: takes no arguments; got ${process.argv.slice(2).join(' ')}.`)
  process.exit(2)
}
const res = spawnSync(path.join(root, 'bin', 'slot.ts'), ['up', '0'], { stdio: 'inherit', cwd: root })
process.exit(res.status ?? 1)
