// What the `slot-*-command` specs share. They run `slot` for slots 1 to 4
// against a fake `docker` and a fake `pnpm` first on PATH, in a scratch git
// repo of its own with the commands copied in. The fake docker logs every call
// with the ports compose was handed and answers `docker info` as the case asks;
// the fake pnpm logs every call, and `pnpm dev --port <p>` serves a page on
// that port, as `nuxt dev` would. git is real: the slot is a real worktree.
import type { CommandResult } from './command-fixtures.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { SLOT_COMPOSE_FILE } from '../slot.js'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { childEnv, claimBlock, fakeDevServer, git, killCommands, killDevServers, killGroup, releaseBlocks, runCommand } from './command-fixtures.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const scratch: string[] = []
/** The dev servers a case started, for the clean-up. */
export const pids: number[] = []

export interface Repo { dir: string, base: number, docker: string, pnpm: string, fakes: string }

export async function repoWith({ os: dockerOs = 'OrbStack', psLines = [] as string[] } = {}): Promise<Repo> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slot-command-')))
  scratch.push(dir)
  const base = await claimBlock()
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  for (const f of ['package.json', COMPOSE_FILE, SLOT_COMPOSE_FILE, CADDYFILE, '.env.example', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    fs.copyFileSync(path.join(root, f), path.join(dir, f))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: base }))
  fs.writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n.env\nnode_modules\n.fakes/\n')
  fs.writeFileSync(path.join(dir, '.env'), 'POSTGRES_PASSWORD=main-secret\nSOME_KEY=kept\n')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  git(dir, 'branch', 'feature')
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'))

  const fakes = path.join(dir, '.fakes')
  const docker = path.join(fakes, 'docker.log')
  const pnpm = path.join(fakes, 'pnpm.log')
  const psFile = path.join(fakes, 'ps.txt')
  fs.mkdirSync(fakes)
  fs.writeFileSync(psFile, psLines.join('\n'))
  fs.writeFileSync(path.join(fakes, 'docker'), [
    '#!/bin/sh',
    `echo "$*" >> '${docker}'`,
    `[ "$1" = compose ] && echo "  PORT_APP=$PORT_APP PORT_DB=$PORT_DB PORT_DB_TEST=$PORT_DB_TEST" >> '${docker}'`,
    `[ "$1" = info ] && echo '${dockerOs}'`,
    `[ "$1" = ps ] && [ "$2" = -a ] && cat '${psFile}'`,
    'exit 0',
  ].join('\n'))
  // `pnpm dev --port <p>`: a page on that port, as `nuxt dev` serves one, with the database URL it was given.
  fs.writeFileSync(path.join(fakes, 'pnpm'), [
    '#!/bin/sh',
    `echo "$* (in $(pwd))" >> '${pnpm}'`,
    'if [ "$1" = dev ]; then',
    `  exec node -e "${fakeDevServer()}" "$3"`,
    'fi',
    'exit 0',
  ].join('\n'))
  fs.chmodSync(path.join(fakes, 'docker'), 0o755)
  fs.chmodSync(path.join(fakes, 'pnpm'), 0o755)
  return { dir, base, docker, pnpm, fakes }
}

export function slot(repo: Repo, args: string[], { cwd = repo.dir } = {}): Promise<CommandResult> {
  return bin(repo, 'slot', args, cwd)
}

/** Runs `bin/<script>.ts` of the checkout `cwd`, from `cwd`. */
export function bin(repo: Repo, script: string, args: string[], cwd: string): Promise<CommandResult> {
  return runCommand(path.join(cwd, 'bin', `${script}.ts`), args, {
    cwd,
    env: childEnv({ PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` }),
  })
}

// `slot` runs here with stdin closed, as Fleet runs it, so the host install
// confirms a modules purge itself instead of asking.
export const INSTALL = 'install --frozen-lockfile --config.confirm-modules-purge=false'

export function devPid(repo: Repo, n: number): number | null {
  const file = path.join(repo.dir, '.worktrees', '.slots', `slot-${n}`, 'dev.pid')
  return fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : null
}

export async function page(port: number): Promise<string> {
  return (await fetch(`http://localhost:${port}`)).text()
}

/** Slot 1, made with `create`, its dev server's pid kept for the clean-up. */
export async function created(repo: Repo, args: string[] = ['1']): Promise<string> {
  const result = await slot(repo, ['create', ...args])
  expect(result.status, result.stderr).toBe(0)
  const pid = devPid(repo, 1)
  if (pid)
    pids.push(pid)
  return path.join(repo.dir, '.worktrees', 'slot-1')
}

/** The clean-up after each case: every spec here hands it to its own `afterEach`. */
export async function cleanUp(): Promise<void> {
  await killCommands()
  for (const pid of pids.splice(0))
    killGroup(pid)
  for (const dir of scratch.splice(0)) {
    // Before the folder goes: a case cut short started one it never read the pid of.
    killDevServers(dir)
    fs.rmSync(dir, { recursive: true, force: true })
  }
  await releaseBlocks()
}
