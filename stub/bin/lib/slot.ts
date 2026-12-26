import path from 'node:path'
import { portsFor } from './app.js'

/**
 * A slot is environment 1 to 4 of the app's port block: a second full
 * checkout, a git worktree at `.worktrees/slot-<n>/` of the main checkout, with
 * its own databases in Docker (`docker-compose.slot.yml`, under the compose
 * project `<app>-slot-<n>`) and its own `nuxt dev` on the host, on the slot's
 * app port. The main stack's Caddy routes `wt<n>.<app>.local` to that port.
 *
 * Everything here is pure. `bin/slot.ts` parses the command,
 * `bin/lib/slot-ops.ts` does the running, and `bin/lib/slot-status.ts` the
 * reading.
 */

/**
 * The slots: every environment but the main stack. This is the list. Two
 * files write one entry a slot out by hand: the Caddyfile's `wt<n>` site
 * blocks and docker-compose.yml's `SLOT_<n>_UPSTREAM` lines.
 * `__tests__/stack-files.test.ts` fails when either differs from it.
 */
export const SLOT_NUMBERS = [1, 2, 3, 4] as const

/** A slot's compose file. It sits in every checkout, so a slot runs the one its own branch holds. */
export const SLOT_COMPOSE_FILE = 'docker-compose.slot.yml'

/** The directory of the main checkout that holds the slots, and the sandboxes beside them. */
export const WORKTREES_DIR = '.worktrees'

/**
 * The directory under `.worktrees/` that holds each slot's dev server pid
 * file and log. It is outside the slot's worktree, so nothing there shows in
 * the slot's `git status`, whatever its branch ignores.
 */
export const SLOT_STATE_PARENT = '.slots'

const SLOT_DIR = /^slot-(\d+)$/

export function isSlot(n: number): boolean {
  return (SLOT_NUMBERS as readonly number[]).includes(n)
}

/** What is wrong with a slot number, in one line, or null for 1 to 4. */
export function slotProblem(n: number): string | null {
  return isSlot(n) ? null : `There is no slot ${n}: the slots are ${SLOT_NUMBERS.join(', ')}, and 0 is the main stack.`
}

export function slotDirName(n: number): string {
  return `slot-${n}`
}

/** The slot a `.worktrees/` entry names, or null when it names none (a sandbox, the state directory). */
export function parseSlotDirName(name: string): number | null {
  const match = SLOT_DIR.exec(name)
  const n = match ? Number(match[1]) : Number.NaN
  return isSlot(n) ? n : null
}

/** Slot n's checkout, under the main checkout at `mainRoot`. */
export function slotDir(mainRoot: string, n: number): string {
  return path.join(path.resolve(mainRoot), WORKTREES_DIR, slotDirName(n))
}

/** Slot n's state: its dev server's pid file and log. */
export function slotStateDir(mainRoot: string, n: number): string {
  return path.join(path.resolve(mainRoot), WORKTREES_DIR, SLOT_STATE_PARENT, slotDirName(n))
}

export function devPidFile(mainRoot: string, n: number): string {
  return path.join(slotStateDir(mainRoot, n), 'dev.pid')
}

export function devLogFile(mainRoot: string, n: number): string {
  return path.join(slotStateDir(mainRoot, n), 'dev.log')
}

const SLOT_LIKE = /^slot-\d+$/

/**
 * Whether an entry of `.worktrees/` is a sandbox's directory: anything but a
 * dot-name (`.slots/`, `.DS_Store`) and a name of the form `slot-<n>`, a
 * slot's or one that would read as a slot's.
 */
export function isSandboxDirName(name: string): boolean {
  return !!name && !name.startsWith('.') && !SLOT_LIKE.test(name)
}

/** A sandbox: its directory's name under `.worktrees/`, and the checkout that cut it (the main checkout or a slot). */
export interface SandboxOf {
  slug: string
  home: string
}

/** Which environment a checkout is, the main checkout it belongs to, and, for a sandbox, which one it is. */
export interface CheckoutEnvironment {
  environment: number
  mainRoot: string
  sandbox: SandboxOf | null
}

/** The main stack or a slot: `<main>/.worktrees/slot-<n>` is slot n, any other checkout the main stack. */
function slotOrMain(dir: string): { environment: number, mainRoot: string } {
  const parent = path.dirname(dir)
  const n = path.basename(parent) === WORKTREES_DIR ? parseSlotDirName(path.basename(dir)) : null
  return n === null ? { environment: 0, mainRoot: dir } : { environment: n, mainRoot: path.dirname(parent) }
}

/**
 * Which environment the checkout at `root` is, and the main checkout it
 * belongs to: a slot's checkout is `<main>/.worktrees/slot-<n>`; a sandbox is
 * `<home>/.worktrees/<slug>`, cut in the main checkout or in a slot, and is
 * its home's environment, so its runs take its home's lock; any other
 * checkout is the main stack's. Decided from the path alone, so docker.ts can
 * say it without asking git, and a half-made sandbox reads as one too.
 */
export function checkoutEnvironment(root: string): CheckoutEnvironment {
  const dir = path.resolve(root)
  const parent = path.dirname(dir)
  const name = path.basename(dir)
  if (path.basename(parent) === WORKTREES_DIR && isSandboxDirName(name)) {
    const home = path.dirname(parent)
    return { ...slotOrMain(home), sandbox: { slug: name, home } }
  }
  return { ...slotOrMain(dir), sandbox: null }
}

/** The Caddy variable that names slot n's upstream: `SLOT_1_UPSTREAM`. */
export function slotUpstreamVar(n: number): string {
  return `SLOT_${n}_UPSTREAM`
}

/**
 * Where the main stack's Caddy sends each slot's `wt<n>.<app>.local`: the
 * slot's dev server, on the host, at the slot's app port. Handed to compose
 * with every stack's variables, so the Caddyfile and the compose file hold no
 * port of their own.
 */
export function slotUpstreams(portBase: number): Record<string, string> {
  return Object.fromEntries(SLOT_NUMBERS.map(n => [slotUpstreamVar(n), `host.docker.internal:${portsFor(portBase, n).app}`]))
}

/**
 * The environment a host `nuxt dev` runs with in a slot: the slot's `.env`
 * laid over the shell, since Nuxt fills only the keys the environment lacks
 * and a shell that sourced the main checkout's `.env` would win otherwise. On
 * the host the app reaches its database on the slot's published port, which
 * `.env`'s DATABASE_URL names; the runtime config takes it as
 * NUXT_DATABASE_URL, and the app's address as NUXT_APP_URL, as compose sets
 * both in a container.
 */
export function devServerEnv(slotEnv: Record<string, string>, hostEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...hostEnv,
    ...slotEnv,
    NUXT_DATABASE_URL: slotEnv.DATABASE_URL ?? '',
    NUXT_APP_URL: slotEnv.APP_URL ?? '',
    FORCE_COLOR: '0',
  }
}
