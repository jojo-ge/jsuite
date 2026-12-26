#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp nuke [--yes]` removes the main stack: its containers, its network
 * and its volumes, the databases' data with them. Only the compose project
 * named after the app goes; a slot's, a sandbox's or another app's project is
 * never touched. It asks first in a terminal; `--yes` skips the question, and
 * with no terminal it is required.
 */
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { nukeMainStack } from './lib/main-stack.js'

const root = fileURLToPath(new URL('..', import.meta.url))

process.exit(await nukeMainStack(root, process.argv.slice(2)))
