// What the `wt-*-command` specs share. They run the `wt-*` commands, `slot
// destroy-sandbox` and the test runners inside a sandbox against a fake
// `docker` and a fake `pnpm` first on PATH, in a scratch git repo of its own
// with the commands committed. git is real: a sandbox is a real worktree. The
// fake docker logs every call, answers `docker info` as OrbStack and the
// install probe as a match; it lists the containers `ps.txt` names
// (`<project>\t<service>\t<state>\t<status>`) and the volumes `volumes.txt`
// names (one project a line). Every command runs with stdin a pipe, as under an
// agent: no terminal.
import type { CommandResult } from './command-fixtures.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'
import { SLOT_COMPOSE_FILE } from '../slot.js'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { SANDBOX_ENV_MARK, WT_COMPOSE_FILE } from '../wt.js'
import { childEnv, claimBlock, git, killCommands, releaseBlocks, runCommand } from './command-fixtures.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const scratch: string[] = []

export interface Repo { dir: string, docker: string, pnpm: string, fakes: string, ps: string, volumes: string }

export async function repoWith({ ps = [] as string[], volumes = [] as string[] } = {}): Promise<Repo> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-command-')))
  scratch.push(dir)
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  for (const f of ['package.json', COMPOSE_FILE, SLOT_COMPOSE_FILE, WT_COMPOSE_FILE, CADDYFILE, '.env.example', 'pnpm-lock.yaml'])
    fs.copyFileSync(path.join(root, f), path.join(dir, f))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: await claimBlock() }))
  fs.writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n.env\nnode_modules\n.fakes/\n')
  fs.writeFileSync(path.join(dir, '.env'), 'POSTGRES_TEST_PASSWORD=t-secret\nSOME_KEY=kept\n')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  git(dir, 'branch', 'feature')
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'))

  const fakes = path.join(dir, '.fakes')
  const docker = path.join(fakes, 'docker.log')
  const pnpm = path.join(fakes, 'pnpm.log')
  const psFile = path.join(fakes, 'ps.txt')
  const volFile = path.join(fakes, 'volumes.txt')
  fs.mkdirSync(fakes)
  fs.writeFileSync(psFile, ps.join('\n'))
  fs.writeFileSync(volFile, volumes.join('\n'))
  fs.writeFileSync(path.join(fakes, 'docker'), [
    '#!/bin/sh',
    `echo "$*" >> '${docker}'`,
    // The install probe (install-freshness.ts) in any stack's app container: the install matches its lockfile.
    `case "$*" in *' app node -e '*lockfile*) printf '%s' '{"lockfile":"same","installed":"same"}' ;; esac`,
    'case "$1" in',
    `  info) echo OrbStack ;;`,
    // PS_ARGS: every compose container; `ps -aq --filter label=…=<project>`: that project's, by id.
    `  ps) if [ "$2" = -a ]; then cat '${psFile}'; else p="\${4#label=com.docker.compose.project=}"; grep "^$p	" '${psFile}' | cut -f2 | sed "s/^/$p-/"; fi ;;`,
    // `volume ls` by the bare label: every project that holds a volume; by `label=…=<project>`: that project's volumes.
    `  volume) [ "$2" = ls ] && if [ "$4" = label=com.docker.compose.project ]; then cat '${volFile}'; else p="\${5#label=com.docker.compose.project=}"; grep -x "$p" '${volFile}' | sed 's/$/_pgdata_test/'; fi ;;`,
    // An image compose built for a project that has a volume: `<project>-app`.
    `  images) p="\${4#label=com.docker.compose.project=}"; grep -x "$p" '${volFile}' | sed 's/$/-app/' ;;`,
    'esac',
    'exit 0',
  ].join('\n'))
  fs.writeFileSync(path.join(fakes, 'pnpm'), ['#!/bin/sh', `echo "$* (in $(pwd))" >> '${pnpm}'`, 'exit 0'].join('\n'))
  fs.chmodSync(path.join(fakes, 'docker'), 0o755)
  fs.chmodSync(path.join(fakes, 'pnpm'), 0o755)
  return { dir, docker, pnpm, fakes, ps: psFile, volumes: volFile }
}

/** Runs `bin/<script>.ts` of the checkout `cwd` (the scratch repo unless named), from `cwd`, with no terminal. */
export function cmd(repo: Repo, script: string, args: string[], { cwd = repo.dir } = {}): Promise<CommandResult> {
  return runCommand(path.join(cwd, 'bin', `${script}.ts`), args, {
    cwd,
    env: childEnv({ PWD: cwd, PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` }),
  })
}

export function composeOf(dir: string, project: string): string {
  return `compose -p ${project} -f ${dir}/docker-compose.wt.yml --project-directory ${dir}`
}

export async function created(repo: Repo, args: string[], cwd = repo.dir): Promise<string> {
  const result = await cmd(repo, 'wt-create', args, { cwd })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

/**
 * Makes `dir` a worktree on a new branch as `wt-create` leaves a sandbox,
 * less its stack: with the `.env` whose first line marks it as one.
 */
export function sandboxMade(repo: Repo, dir: string, ...branch: string[]): string {
  git(repo.dir, 'worktree', 'add', '-q', dir, ...branch)
  fs.writeFileSync(path.join(dir, '.env'), `${SANDBOX_ENV_MARK}\n`)
  return dir
}

/** A host mirror of sandbox `slug` of `home`, as a `test-e2e` run leaves it: a copy with an install of its own. */
export function mirrorWith(home: string, slug: string): string {
  const mirror = path.join(home, '.worktrees', '.host', slug)
  fs.mkdirSync(path.join(mirror, 'node_modules', '.pnpm'), { recursive: true })
  fs.writeFileSync(path.join(mirror, 'node_modules', '.pnpm', 'lock.yaml'), 'installed')
  fs.writeFileSync(path.join(mirror, 'package.json'), '{}')
  return mirror
}

/** The clean-up after each case: every spec here hands it to its own `afterEach`. */
export async function cleanUp(): Promise<void> {
  await killCommands()
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
  await releaseBlocks()
}
