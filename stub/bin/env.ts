#!/usr/bin/env -S pnpm exec tsx
/**
 * `./stubapp env [n]` writes environment n's `.env` (0, the main stack, when no
 * number is given): the values app.json decides — the host, the database URLs
 * on the environment's ports, the databases' names and users, and every
 * `PORT_<NAME>` compose reads — over the `.env` already there, or over
 * `.env.example` when there is none. Every other line is kept.
 *
 * A bad app.json, or a number that is not an environment, is refused with one
 * line, and nothing is written. Run it in the checkout whose `.env` it is:
 * inside a slot, with that slot's number.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { environmentProblem, readAppFile, renderEnv } from './lib/app.js'
import { checkoutEnvironment } from './lib/slot.js'

const DIGITS = /^\d+$/

const root = fileURLToPath(new URL('..', import.meta.url))

function main(args: string[]): void {
  const { sandbox } = checkoutEnvironment(root)
  if (sandbox)
    throw new Error(`This checkout is the sandbox ${sandbox.slug}: its .env is wt-create's, pointed at its own test database. Nothing was written.`)
  const app = readAppFile(root)
  if (args.length > 1)
    throw new Error(`Usage: ./${app.name} env [n]: n is 0 (the main stack) or a slot from 1 to 4.`)
  const n = args.length ? (DIGITS.test(args[0]!) ? Number(args[0]) : Number.NaN) : 0
  const problem = environmentProblem(n)
  if (problem)
    throw new Error(Number.isNaN(n) ? `"${args[0]}" is not an environment number: 0 is the main stack and 1 to 4 are the slots.` : problem)
  const envFile = path.join(root, '.env')
  const from = fs.existsSync(envFile) ? envFile : path.join(root, '.env.example')
  const text = fs.existsSync(from) ? fs.readFileSync(from, 'utf8') : ''
  fs.writeFileSync(envFile, renderEnv(text, app, n))
  process.stdout.write(`Wrote .env for environment ${n}.\n`)
}

try {
  main(process.argv.slice(2))
}
catch (error) {
  console.error(`env: ${(error as Error).message}`)
  process.exit(1)
}
