// `slot` for slots 1 to 4, run against a fake `docker` and a fake `pnpm` first
// on PATH, in a scratch git repo of its own with the commands copied in. The
// fake docker logs every call with the ports compose was handed and answers
// `docker info` as the case asks; the fake pnpm logs every call, and `pnpm dev
// --port <p>` serves a page on that port, as `nuxt dev` would. git is real:
// the slot is a real worktree.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BASE_MAX, BASE_MIN, BLOCK_SIZE } from '../app.js'
import { suiteTagVarFor } from '../docker.js'
import { parseEnv } from '../env-text.js'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { SLOT_COMPOSE_FILE } from '../slot.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const scratch: string[] = []
const pids: number[] = []

/**
 * The environment a command under test runs with: the host's, with `extra`
 * over it, less the fixture app's suite tag. The scratch app is named `brain`,
 * so the sweep of an app made from the stub under that name sets
 * BRAIN_SUITE_TAG, and the command under test would hand it on to every
 * container step it logs (`appExecArgs`).
 */
function childEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra }
  delete env[suiteTagVarFor('brain')]
  return env
}

interface Repo { dir: string, base: number, docker: string, pnpm: string, fakes: string }

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: 'localhost' })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

/** A block base whose slot ports, every environment's, are free here. */
async function freeBase(): Promise<number> {
  for (let base = BASE_MAX - 300; base >= BASE_MIN; base -= BLOCK_SIZE) {
    const ports = [10, 11, 12, 20, 21, 22].map(o => base + o)
    if (!(await Promise.all(ports.map(listening))).some(Boolean))
      return base
  }
  throw new Error('No block base is free on this machine.')
}

async function repoWith({ os: dockerOs = 'OrbStack', psLines = [] as string[] } = {}): Promise<Repo> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slot-command-')))
  scratch.push(dir)
  const base = await freeBase()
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
    `  exec node -e "require('http').createServer((q, s) => s.end(process.env.NUXT_DATABASE_URL + ' ' + process.env.NUXT_APP_URL)).listen(Number(process.argv[1]))" "$3"`,
    'fi',
    'exit 0',
  ].join('\n'))
  fs.chmodSync(path.join(fakes, 'docker'), 0o755)
  fs.chmodSync(path.join(fakes, 'pnpm'), 0o755)
  return { dir, base, docker, pnpm, fakes }
}

function slot(repo: Repo, args: string[], { cwd = repo.dir } = {}): Promise<{ status: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(tsx, [path.join(cwd, 'bin', 'slot.ts'), ...args], {
      cwd,
      env: childEnv({ PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` }),
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.stdin.end()
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
}

// `slot` runs here with stdin closed, as Fleet runs it, so the host install
// confirms a modules purge itself instead of asking.
const INSTALL = 'install --frozen-lockfile --config.confirm-modules-purge=false'

function lines(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
}

function devPid(repo: Repo, n: number): number | null {
  const file = path.join(repo.dir, '.worktrees', '.slots', `slot-${n}`, 'dev.pid')
  return fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : null
}

async function page(port: number): Promise<string> {
  return (await fetch(`http://localhost:${port}`)).text()
}

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try { process.kill(-pid, 'SIGKILL') }
    catch {}
  }
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** Slot 1, made with `create`, its dev server's pid kept for the clean-up. */
async function created(repo: Repo, args: string[] = ['1']): Promise<string> {
  const result = await slot(repo, ['create', ...args])
  expect(result.status, result.stderr).toBe(0)
  const pid = devPid(repo, 1)
  if (pid)
    pids.push(pid)
  return path.join(repo.dir, '.worktrees', 'slot-1')
}

describe('slot create', () => {
  it('makes slot n a worktree with its own compose project on base + 10n, migrates, seeds and serves it', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', 'feature'])
    const { base } = repo

    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(git(repo.dir, 'worktree', 'list')).toContain(dir)

    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.APP_URL).toBe('https://wt1.brain.local')
    expect(env.DATABASE_URL).toBe(`postgresql://brain:main-secret@localhost:${base + 11}/brain`)
    expect(env.DATABASE_URL_TEST).toBe(`postgresql://brain_test:brain_test@localhost:${base + 12}/brain_test`)
    expect([env.POSTGRES_DB, env.POSTGRES_TEST_DB]).toEqual(['brain', 'brain_test'])
    expect(env.SOME_KEY).toBe('kept')

    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual([
      'info --format {{.OperatingSystem}}',
      `${compose} up -d --wait`,
      `${compose} exec app pnpm nuxt prepare`,
      `${compose} exec app pnpm exec tsx server/database/migrate-cli.ts`,
      `${compose} exec app pnpm exec tsx server/database/seed.ts`,
    ])
    expect(lines(repo.docker)[2]).toBe(`  PORT_APP=${base + 10} PORT_DB=${base + 11} PORT_DB_TEST=${base + 12}`)
    expect(lines(repo.pnpm)).toEqual([`${INSTALL} (in ${dir})`, `dev --port ${base + 10} (in ${dir})`])

    // The dev server runs on the host, on the slot's app port, on the slot's own database.
    expect(await page(base + 10)).toBe(`postgresql://brain:main-secret@localhost:${base + 11}/brain https://wt1.brain.local`)
  }, 30_000)

  it('takes the first free slot when given no number, detached at HEAD with no branch', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['--no-seed'])
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'HEAD'))
    expect(git(dir, 'branch', '--show-current')).toBe('')
    expect(lines(repo.docker).some(l => l.includes('seed.ts'))).toBe(false)
  }, 30_000)

  it('says how to start over when the slot is there already, and refuses --from for a branch that exists', async () => {
    const repo = await repoWith()
    await created(repo, ['1', '--no-seed'])
    const again = await slot(repo, ['create', '1'])
    expect(again.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot create: slot 1 already exists, .*slot destroy 1/)])
    const from = await slot(repo, ['create', '2', 'feature', '--from', 'main'])
    expect(from.status).toBe(2)
    expect(from.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot create: branch feature exists already/)])
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'slot-2'))).toBe(false)
  }, 30_000)

  it('refuses a slot that exists, or a number that is no slot, in one line', async () => {
    const repo = await repoWith()
    await created(repo)
    for (const args of [['1'], ['5'], ['0'], ['1', 'a', 'b']]) {
      const result = await slot(repo, ['create', ...args])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(/^slot create: /)])
    }
  }, 30_000)
})

describe('when Docker is not OrbStack', () => {
  it.each([['create', '1'], ['up', '1'], ['dev-start', '1'], ['sync', '1'], ['migrate', '1'], ['seed', '1'], ['switch', '1', 'feature']])('slot %s refuses with one line and starts nothing', async (...args) => {
    const repo = await repoWith({ os: 'Docker Desktop' })
    if (args[0] !== 'create')
      fs.mkdirSync(path.join(repo.dir, '.worktrees', 'slot-1'), { recursive: true })
    const result = await slot(repo, args)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(new RegExp(`^slot ${args[0]}: Docker here is "Docker Desktop", not OrbStack\\.`))])
    expect(lines(repo.docker)).toEqual(['info --format {{.OperatingSystem}}'])
    expect(lines(repo.pnpm)).toEqual([])
  })
})

describe('the dev server and the stack', () => {
  it('stops, starts and restarts the dev server on the host', async () => {
    const repo = await repoWith()
    await created(repo, ['1', '--no-seed'])
    const port = repo.base + 10
    const first = devPid(repo, 1)!

    expect((await slot(repo, ['dev-stop', '1'])).status).toBe(0)
    expect(await listening(port)).toBe(false)
    expect(devPid(repo, 1)).toBeNull()

    expect((await slot(repo, ['dev-start', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(await listening(port)).toBe(true)

    const before = devPid(repo, 1)
    expect((await slot(repo, ['dev-restart', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(devPid(repo, 1)).not.toBe(before)
    expect(devPid(repo, 1)).not.toBe(first)
    expect(await listening(port)).toBe(true)
  }, 40_000)

  it('stops the dev server and then the stack with down, and starts both with up', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    fs.rmSync(repo.docker)

    expect((await slot(repo, ['down', '1'])).status).toBe(0)
    expect(await listening(repo.base + 10)).toBe(false)
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual([`${compose} stop`])

    fs.rmSync(repo.docker)
    expect((await slot(repo, ['up', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(await listening(repo.base + 10)).toBe(true)
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual(['info --format {{.OperatingSystem}}', `${compose} up -d --wait`])
  }, 40_000)

  it('runs from inside the slot on the main checkout\'s slots', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    expect((await slot(repo, ['path', '1'], { cwd: dir })).stdout.trim()).toBe(dir)
    expect((await slot(repo, ['path', '0'], { cwd: dir })).stdout.trim()).toBe(repo.dir)
  }, 30_000)

  it('keeps nuke, run inside a slot, from the main stack, in one line', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.rmSync(repo.docker)
    const result = await new Promise<{ status: number | null, stderr: string }>((resolve) => {
      const child = spawn(tsx, [path.join(dir, 'bin', 'nuke.ts'), '--yes'], { cwd: dir, env: childEnv({ PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` }) })
      let stderr = ''
      child.stderr.on('data', (d) => { stderr += d })
      child.on('close', status => resolve({ status, stderr }))
    })
    expect(result.status).toBe(2)
    expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^nuke: this checkout is slot 1, .*slot destroy 1/)])
    expect(lines(repo.docker)).toEqual([])
  }, 30_000)
})

describe('sync, migrate, seed and switch', () => {
  it('syncs both installs, the dev server stopped and started round it', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const compose = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir}`
    fs.rmSync(repo.docker)
    fs.rmSync(repo.pnpm)
    expect((await slot(repo, ['sync', '1'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(lines(repo.pnpm)).toEqual([`${INSTALL} (in ${dir})`, `dev --port ${repo.base + 10} (in ${dir})`])
    expect(lines(repo.docker).filter(l => !l.startsWith('  '))).toEqual(['info --format {{.OperatingSystem}}', `${compose} up -d --build --force-recreate --renew-anon-volumes --wait app`])
  }, 40_000)

  it('migrates, and seeds by dropping, migrating and seeding', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    const exec = `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir} exec app pnpm exec tsx server/database/`
    fs.rmSync(repo.docker)
    expect((await slot(repo, ['migrate', '1'])).status).toBe(0)
    expect((await slot(repo, ['seed', '1'])).status).toBe(0)
    expect(lines(repo.docker).filter(l => l.startsWith(exec)).map(l => l.slice(exec.length))).toEqual(['migrate-cli.ts', 'drop-all.ts', 'migrate-cli.ts', 'seed.ts'])
  }, 40_000)

  it('switches the slot\'s branch and migrates, syncing only when the lockfile moved', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.rmSync(repo.pnpm)
    expect((await slot(repo, ['switch', '1', 'feature'])).status).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(lines(repo.pnpm)).toEqual([])
    expect(lines(repo.docker).at(-2)).toMatch(/exec app pnpm exec tsx server\/database\/migrate-cli\.ts$/)

    git(repo.dir, 'switch', '-q', '-c', 'moved')
    fs.appendFileSync(path.join(repo.dir, 'pnpm-lock.yaml'), '\n# moved\n')
    git(repo.dir, 'commit', '-q', '-am', 'lockfile moves')
    git(repo.dir, 'switch', '-q', 'main')
    expect((await slot(repo, ['switch', '1', 'moved'])).status).toBe(0)
    pids.push(devPid(repo, 1)!)
    expect(git(dir, 'branch', '--show-current')).toBe('moved')
    expect(lines(repo.pnpm)[0]).toBe(`${INSTALL} (in ${dir})`)
  }, 40_000)
})

describe('slot destroy', () => {
  it('stops the dev server, removes the stack with its volumes and the worktree, and keeps the branch', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', 'feature', '--no-seed'])
    fs.rmSync(repo.docker)
    const result = await slot(repo, ['destroy', '1', '--yes'])
    expect(result.status, result.stderr).toBe(0)
    expect(await listening(repo.base + 10)).toBe(false)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', '.slots', 'slot-1'))).toBe(false)
    expect(git(repo.dir, 'branch', '--list', 'feature')).toContain('feature')
    // The first reads are the slot's sandboxes (none here), which go with it;
    // those two run side by side, so they are logged in either order.
    const calls = lines(repo.docker).filter(l => !l.startsWith('  '))
    expect([...calls.slice(0, 2).sort(), ...calls.slice(2)]).toEqual([
      expect.stringMatching(/^ps -a --filter label=com\.docker\.compose\.project --format /),
      expect.stringMatching(/^volume ls --filter label=com\.docker\.compose\.project --format /),
      `compose -p brain-slot-1 -f ${dir}/docker-compose.slot.yml --project-directory ${dir} down -v --remove-orphans`,
      'ps -aq --filter label=com.docker.compose.project=brain-slot-1',
      'network ls -q --filter label=com.docker.compose.project=brain-slot-1',
      'volume ls -q --filter label=com.docker.compose.project=brain-slot-1',
    ])
  }, 30_000)

  it('refuses a slot that was never made, and cleans up after one whose checkout is gone with --force', async () => {
    const repo = await repoWith()
    const never = await slot(repo, ['destroy', '3', '--yes'])
    expect(never.status).toBe(2)
    expect(never.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy: slot 3 does not exist/)])
    expect(lines(repo.docker)).toEqual([])
    const forced = await slot(repo, ['destroy', '3', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(lines(repo.docker)).toEqual([
      'ps -aq --filter label=com.docker.compose.project=brain-slot-3',
      'network ls -q --filter label=com.docker.compose.project=brain-slot-3',
      'volume ls -q --filter label=com.docker.compose.project=brain-slot-3',
    ])
  })

  it('with --force, clears a slot whose checkout was deleted by hand from git too, so it can be made again', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.rmSync(dir, { recursive: true, force: true })
    const forced = await slot(repo, ['destroy', '1', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(git(repo.dir, 'worktree', 'list', '--porcelain')).not.toContain(dir)
    const again = await created(repo, ['1', '--no-seed'])
    expect(git(again, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'HEAD'))
  }, 40_000)

  it('with --force, removes a slot whose worktree is locked', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    git(repo.dir, 'worktree', 'lock', dir)
    const forced = await slot(repo, ['destroy', '1', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
    expect(git(repo.dir, 'worktree', 'list', '--porcelain')).not.toContain(dir)
  }, 30_000)

  it('refuses, without --force, a slot directory that is no git worktree, and removes it with --force', async () => {
    const repo = await repoWith()
    const dir = path.join(repo.dir, '.worktrees', 'slot-2')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept')
    const plain = await slot(repo, ['destroy', '2', '--yes'])
    expect(plain.status).toBe(1)
    expect(plain.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy: slot 2's directory, .* is no git worktree; nothing was removed/)])
    expect(fs.existsSync(path.join(dir, 'notes.txt'))).toBe(true)
    expect(lines(repo.docker)).toEqual([])
    expect((await slot(repo, ['destroy', '2', '--yes', '--force'])).status).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
  })

  it('removes nothing with uncommitted work unless --force, or without a "yes" and no terminal', async () => {
    const repo = await repoWith()
    const dir = await created(repo, ['1', '--no-seed'])
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const dirty = await slot(repo, ['destroy', '1', '--yes'])
    expect(dirty.status).toBe(1)
    expect(dirty.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy: slot 1 has 1 uncommitted change/)])
    const unasked = await slot(repo, ['destroy', '1', '--force'])
    expect(unasked.status).toBe(2)
    expect(unasked.stderr).toMatch(/pass --yes/)
    expect(fs.existsSync(dir)).toBe(true)
    expect((await slot(repo, ['destroy', '1', '--yes', '--force'])).status).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
  }, 30_000)
})

describe('slot list', () => {
  it('prints every environment through the one reader, as JSON with --json', async () => {
    const repo = await repoWith({ psLines: ['brain-slot-1\tdb\trunning\tUp 2 minutes', 'brain-slot-1\tapp\trunning\tUp 2 minutes', 'other-slot-1\tdb\trunning\tUp'] })
    const dir = await created(repo, ['1', 'feature', '--no-seed'])
    const result = await slot(repo, ['list', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const environments = JSON.parse(result.stdout)
    expect(environments.map((e: { n: number, exists: boolean }) => [e.n, e.exists])).toEqual([[0, true], [1, true], [2, false], [3, false], [4, false]])
    const one = environments[1]
    expect(one).toMatchObject({ name: 'slot 1', dir, project: 'brain-slot-1', url: 'https://wt1.brain.local', ports: { app: repo.base + 10, db: repo.base + 11, dbTest: repo.base + 12 } })
    expect(one.git.branch).toBe('feature')
    expect(one.services.map((s: { service: string }) => s.service)).toEqual(['app', 'db'])
    expect(one.dev).toMatchObject({ running: true, ready: true, pid: devPid(repo, 1) })
    expect(environments[2]).toMatchObject({ dir: path.join(repo.dir, '.worktrees', 'slot-2'), git: null, services: [] })

    const table = await slot(repo, ['list'])
    expect(table.stdout).toMatch(/slot 1 +feature +2 container\(s\) up +dev ready +https:\/\/wt1\.brain\.local/)
    expect(table.stdout).toMatch(/slot 2 +free/)
  }, 30_000)
})
