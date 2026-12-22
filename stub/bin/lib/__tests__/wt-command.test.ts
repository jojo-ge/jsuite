// The `wt-*` commands and `slot destroy-sandbox`, run against a fake `docker`
// and a fake `pnpm` first on PATH, in a scratch git repo of its own with the
// commands committed. git is real: a sandbox is a real worktree. The fake
// docker logs every call and answers `docker info` as OrbStack; it lists the
// containers `ps.txt` names (`<project>\t<service>\t<state>\t<status>`) and
// the volumes `volumes.txt` names (one project a line). Every command runs
// with stdin a pipe, as under an agent: no terminal.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parseEnv } from '../env-text.js'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { SLOT_COMPOSE_FILE } from '../slot.js'
import { WT_COMPOSE_FILE } from '../wt.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const scratch: string[] = []

interface Repo { dir: string, docker: string, pnpm: string, fakes: string, ps: string, volumes: string }

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

function repoWith({ ps = [] as string[], volumes = [] as string[] } = {}): Repo {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-command-')))
  scratch.push(dir)
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  for (const f of ['package.json', COMPOSE_FILE, SLOT_COMPOSE_FILE, WT_COMPOSE_FILE, CADDYFILE, '.env.example', 'pnpm-lock.yaml'])
    fs.copyFileSync(path.join(root, f), path.join(dir, f))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: 21000 }))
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
function cmd(repo: Repo, script: string, args: string[], { cwd = repo.dir } = {}): Promise<{ status: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(tsx, [path.join(cwd, 'bin', `${script}.ts`), ...args], {
      cwd,
      env: { ...process.env, PWD: cwd, PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.stdin.end()
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
}

function lines(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []
}

function composeOf(dir: string, project: string): string {
  return `compose -p ${project} -f ${dir}/docker-compose.wt.yml --project-directory ${dir}`
}

async function created(repo: Repo, args: string[], cwd = repo.dir): Promise<string> {
  const result = await cmd(repo, 'wt-create', args, { cwd })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('wt-create', () => {
  it('makes a worktree with a sleeping app container and its own test database under <app>-wt-<slug>', async () => {
    const repo = repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'on feature')
    git(repo.dir, 'switch', '-q', 'main')
    await created(repo, ['feat/Note-7_an-Export', '--from', 'feature'])
    const dir = path.join(repo.dir, '.worktrees', 'feat-note-7-an-export')

    expect(git(dir, 'branch', '--show-current')).toBe('feat/Note-7_an-Export')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
    const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    expect(env.DATABASE_URL_TEST).toBe('postgresql://brain_test:t-secret@db-test:5432/brain_test')
    expect(env.SOME_KEY).toBe('kept')

    const compose = composeOf(dir, 'brain-wt-feat-note-7-an-export')
    expect(lines(repo.docker)).toEqual([
      'info --format {{.OperatingSystem}}',
      'ps -aq --filter label=com.docker.compose.project=brain-wt-feat-note-7-an-export',
      `${compose} up -d --wait`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])
    // No host install: the sandbox's node_modules is its container's.
    expect(lines(repo.pnpm)).toEqual([])
  }, 30_000)

  it('starts a new branch from the local default branch when there is no --from and no origin', async () => {
    const repo = repoWith()
    git(repo.dir, 'switch', '-q', '-c', 'elsewhere')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'not on main')
    await created(repo, ['tick-8'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-8')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))
    expect(lines(repo.docker).some(l => l.startsWith('fetch'))).toBe(false)
  }, 30_000)

  it('starts from origin\'s default branch, fetched, when there is an origin', async () => {
    const repo = repoWith()
    const origin = path.join(repo.dir, '.fakes', 'origin.git')
    git(repo.dir, 'init', '-q', '--bare', origin)
    git(repo.dir, 'remote', 'add', 'origin', origin)
    git(repo.dir, 'push', '-q', 'origin', 'main')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'local only')
    await created(repo, ['tick-9'])
    expect(git(path.join(repo.dir, '.worktrees', 'tick-9'), 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'origin/main'))
    expect(git(repo.dir, 'rev-parse', 'origin/main')).not.toBe(git(repo.dir, 'rev-parse', 'main'))
  }, 30_000)

  it('makes a sandbox inside a slot, from the slot\'s HEAD, among the slot\'s own', async () => {
    const repo = repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'the slot\'s branch')
    git(repo.dir, 'switch', '-q', 'main')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    fs.writeFileSync(path.join(slot, '.env'), 'POSTGRES_TEST_PASSWORD=slot-secret\n')
    await created(repo, ['tick-10'], slot)
    const dir = path.join(slot, '.worktrees', 'tick-10')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
    expect(parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')).DATABASE_URL_TEST).toBe('postgresql://brain_test:slot-secret@db-test:5432/brain_test')
    expect(lines(repo.docker)).toContain(`${composeOf(dir, 'brain-wt-tick-10')} up -d --wait`)
    // Switched to a new branch with no --from, it starts from the slot's HEAD
    // again, not from where the sandbox stood.
    expect((await cmd(repo, 'wt-switch', ['--detach', 'main'], { cwd: dir })).status).toBe(0)
    expect((await cmd(repo, 'wt-switch', ['tick-10b'], { cwd: dir })).status).toBe(0)
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
  }, 30_000)

  it('refuses inside a sandbox, one that exists here or in another home, and a name that reads as a slot', async () => {
    const repo = repoWith()
    await created(repo, ['tick-11'])
    const inside = path.join(repo.dir, '.worktrees', 'tick-11')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    for (const [args, cwd, why] of [
      [['tick-12'], inside, /from the checkout that cut this sandbox/],
      [['tick-11'], repo.dir, /sandbox tick-11 already exists.*destroy-sandbox 0 tick-11/],
      [['tick-11'], slot, /sandbox tick-11 already exists in the main checkout, and the two would share brain-wt-tick-11.*destroy-sandbox 0 tick-11/],
      [['slot-2'], repo.dir, /reads as a slot's directory/],
    ] as const) {
      const result = await cmd(repo, 'wt-create', [...args], { cwd })
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^wt-create: .*${why.source}`))])
    }
  }, 40_000)

  it('checks out a branch that exists as it is, --from or not: the guide always passes one', async () => {
    const repo = repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'work already on the branch')
    git(repo.dir, 'switch', '-q', 'main')
    expect(await created(repo, ['feature', '--from', 'main'])).toMatch(/Branch feature exists, so it is checked out as it is; --from main is not used/)
    const dir = path.join(repo.dir, '.worktrees', 'feature')
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'feature'))
  }, 30_000)
})

describe('a pooled sandbox', () => {
  it('is made detached under a name, and switched from branch to branch', async () => {
    const repo = repoWith()
    git(repo.dir, 'switch', '-q', 'feature')
    fs.appendFileSync(path.join(repo.dir, 'pnpm-lock.yaml'), '\n# moved\n')
    git(repo.dir, 'commit', '-q', '-am', 'the lockfile moves')
    git(repo.dir, 'switch', '-q', 'main')
    await created(repo, ['pool-1', '--detach'])
    const dir = path.join(repo.dir, '.worktrees', 'pool-1')
    const compose = composeOf(dir, 'brain-wt-pool-1')
    expect(git(dir, 'branch', '--show-current')).toBe('')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))

    fs.rmSync(repo.docker)
    const toFeature = await cmd(repo, 'wt-switch', ['feature'], { cwd: dir })
    expect(toFeature.status, toFeature.stderr).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('feature')
    // The lockfile moved: the container's install follows it, unattended.
    expect(lines(repo.docker).filter(l => l.startsWith('compose'))).toEqual([
      `${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])

    fs.rmSync(repo.docker)
    const toNew = await cmd(repo, 'wt-switch', ['tick-13', '--from', 'main'], { cwd: dir })
    expect(toNew.status, toNew.stderr).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('tick-13')
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(repo.dir, 'rev-parse', 'main'))
    expect(lines(repo.docker).filter(l => l.startsWith('compose'))).toContain(`${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`)

    expect((await cmd(repo, 'wt-switch', ['--detach', 'main'], { cwd: dir })).status).toBe(0)
    expect(git(dir, 'branch', '--show-current')).toBe('')
  }, 40_000)

  it('refuses to switch with uncommitted work, or outside a sandbox', async () => {
    const repo = repoWith()
    await created(repo, ['pool-2', '--detach'])
    const dir = path.join(repo.dir, '.worktrees', 'pool-2')
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const dirty = await cmd(repo, 'wt-switch', ['feature'], { cwd: dir })
    expect(dirty.status).toBe(1)
    expect(dirty.stderr.trim()).toMatch(/^wt-switch: the sandbox has 1 uncommitted change/)
    expect(git(dir, 'branch', '--show-current')).toBe('')
    const outside = await cmd(repo, 'wt-switch', ['feature'])
    expect(outside.status).toBe(2)
    expect(outside.stderr.trim()).toMatch(/^wt-switch: run it inside the sandbox/)
  }, 30_000)
})

describe('wt-sync', () => {
  it('runs with no terminal attached: no TTY asked of compose, and pnpm\'s purge question answered', async () => {
    const repo = repoWith()
    await created(repo, ['tick-14'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-14')
    fs.rmSync(repo.docker)
    const result = await cmd(repo, 'wt-sync', [], { cwd: dir })
    expect(result.status, result.stderr).toBe(0)
    const compose = composeOf(dir, 'brain-wt-tick-14')
    expect(lines(repo.docker)).toEqual([
      `${compose} exec -T app pnpm install --frozen-lockfile --config.confirm-modules-purge=false`,
      `${compose} exec -T app pnpm nuxt prepare`,
    ])
  }, 30_000)

  it('refuses outside a sandbox, naming a slot\'s own sync', async () => {
    const repo = repoWith()
    const main = await cmd(repo, 'wt-sync', [])
    expect(main.status).toBe(2)
    expect(main.stderr.trim()).toMatch(/^wt-sync: this checkout is the main stack/)
    const slot = path.join(repo.dir, '.worktrees', 'slot-2')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    const inSlot = await cmd(repo, 'wt-sync', [], { cwd: slot })
    expect(inSlot.stderr.trim()).toMatch(/slot sync 2/)
  }, 30_000)
})

describe('wt-list and wt-nuke', () => {
  // Docker holds this app's sandboxes, another app's whose name starts the
  // same, a third app's, a slot's stack, and a sandbox cut in slot 1.
  const ps = [
    'brain-wt-tick-20\tapp\trunning\tUp',
    'brain-wt-tick-20\tdb-test\trunning\tUp',
    'brain-wt-gone\tapp\texited\tExited',
    'brainx-wt-tick-20\tapp\trunning\tUp',
    'brainx-wt-other\tapp\trunning\tUp',
    'other-wt-tick-20\tapp\trunning\tUp',
    'brain-slot-1\tdb\trunning\tUp',
    'brain-wt-in-slot\tapp\trunning\tUp',
  ]
  // `vol-only` is a sandbox with nothing left but its test database's volume.
  const volumes = ['brain-wt-tick-20', 'brainx-wt-tick-20', 'brainx-wt-other', 'other-wt-tick-20', 'brain-wt-in-slot', 'brain-wt-vol-only']

  async function withSandboxes(): Promise<Repo> {
    const repo = repoWith({ ps, volumes })
    git(repo.dir, 'worktree', 'add', '-q', path.join(repo.dir, '.worktrees', 'tick-20'), '-b', 'tick-20')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    git(repo.dir, 'worktree', 'add', '-q', path.join(slot, '.worktrees', 'in-slot'), '-b', 'in-slot')
    return repo
  }

  // A project whose directory is gone belongs to no checkout, so each lists it.
  it('lists only this checkout\'s sandboxes of this app: never another app\'s, a slot\'s, or another checkout\'s', async () => {
    const repo = await withSandboxes()
    const result = await cmd(repo, 'wt-list', ['--json'])
    expect(result.status, result.stderr).toBe(0)
    const listed = JSON.parse(result.stdout) as { slug: string, dir: string | null, project: string, branch: string | null, services: { service: string }[] }[]
    expect(listed.map(s => [s.slug, s.project, s.branch])).toEqual([['gone', 'brain-wt-gone', null], ['tick-20', 'brain-wt-tick-20', 'tick-20'], ['vol-only', 'brain-wt-vol-only', null]])
    expect(listed[0]!.dir).toBeNull()
    expect(listed[1]!.services.map(s => s.service)).toEqual(['app', 'db-test'])

    const inSlot = await cmd(repo, 'wt-list', ['--json'], { cwd: path.join(repo.dir, '.worktrees', 'slot-1') })
    expect(JSON.parse(inSlot.stdout).map((s: { slug: string }) => s.slug)).toEqual(['gone', 'in-slot', 'vol-only'])
  }, 30_000)

  it('nukes only those: another app\'s, a slot\'s and another checkout\'s projects are never touched', async () => {
    const repo = await withSandboxes()
    const unasked = await cmd(repo, 'wt-nuke', [])
    expect(unasked.status).toBe(2)
    expect(unasked.stderr).toMatch(/pass --yes/)

    fs.rmSync(repo.docker)
    const result = await cmd(repo, 'wt-nuke', ['--yes'])
    expect(result.status, result.stderr).toBe(0)
    const removals = lines(repo.docker).filter(l => /^(rm|volume rm|network rm|rmi)/.test(l))
    expect(removals).toEqual([
      'rm -f brain-wt-gone-app',
      'rm -f brain-wt-tick-20-app brain-wt-tick-20-db-test',
      'volume rm brain-wt-tick-20_pgdata_test',
      'rmi -f brain-wt-tick-20-app',
      'volume rm brain-wt-vol-only_pgdata_test',
      'rmi -f brain-wt-vol-only-app',
    ])
    const touched = lines(repo.docker).join('\n')
    expect(touched).not.toMatch(/brainx-|other-|brain-slot-1|brain-wt-in-slot/)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'tick-20'))).toBe(false)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'slot-1', '.worktrees', 'in-slot'))).toBe(true)
    expect(git(repo.dir, 'branch', '--list', 'tick-20')).toContain('tick-20')
  }, 40_000)
})

describe('slot destroy-sandbox', () => {
  it('removes a sandbox with uncommitted work only with --force, and keeps its branch', async () => {
    const repo = repoWith()
    await created(repo, ['tick-30'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-30')
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const dirty = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-30', '--yes'])
    expect(dirty.status).toBe(1)
    expect(dirty.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy-sandbox: sandbox tick-30 has 1 uncommitted change/)])
    expect(fs.existsSync(dir)).toBe(true)
    const unasked = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-30', '--force'])
    expect(unasked.status).toBe(2)
    expect(unasked.stderr).toMatch(/pass --yes/)

    fs.rmSync(repo.docker)
    const forced = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-30', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
    expect(git(repo.dir, 'worktree', 'list')).not.toContain('tick-30')
    expect(git(repo.dir, 'branch', '--list', 'tick-30')).toContain('tick-30')
    expect(lines(repo.docker)).toContain(`${composeOf(dir, 'brain-wt-tick-30')} down -v --remove-orphans --rmi local`)
  }, 30_000)

  it('removes one in any state: its directory gone, a directory git never knew, a locked worktree, its containers left', async () => {
    const repo = repoWith({ ps: ['brain-wt-dir-gone\tapp\trunning\tUp'], volumes: ['brain-wt-dir-gone', 'brain-wt-only-docker'] })
    const wt = (slug: string) => path.join(repo.dir, '.worktrees', slug)
    git(repo.dir, 'worktree', 'add', '-q', wt('dir-gone'), '-b', 'dir-gone')
    fs.rmSync(wt('dir-gone'), { recursive: true, force: true })
    fs.mkdirSync(path.join(wt('plain-dir'), 'half'), { recursive: true })
    git(repo.dir, 'worktree', 'add', '-q', wt('locked'), '-b', 'locked')
    git(repo.dir, 'worktree', 'lock', wt('locked'))

    for (const slug of ['dir-gone', 'plain-dir', 'locked', 'only-docker']) {
      const result = await cmd(repo, 'slot', ['destroy-sandbox', '0', slug, '--yes', '--force'])
      expect(result.status, `${slug}: ${result.stderr}`).toBe(0)
      expect(fs.existsSync(wt(slug)), slug).toBe(false)
    }
    expect(git(repo.dir, 'worktree', 'list', '--porcelain')).not.toMatch(/dir-gone|locked/)
    const removals = lines(repo.docker).filter(l => /^(rm|volume rm|rmi)/.test(l))
    expect(removals).toEqual([
      'rm -f brain-wt-dir-gone-app',
      'volume rm brain-wt-dir-gone_pgdata_test',
      'rmi -f brain-wt-dir-gone-app',
      'volume rm brain-wt-only-docker_pgdata_test',
      'rmi -f brain-wt-only-docker-app',
    ])
  }, 40_000)

  it('removes the sandbox it is run from inside, and says where to go', async () => {
    const repo = repoWith()
    const slot = path.join(repo.dir, '.worktrees', 'slot-2')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    await created(repo, ['tick-31'], slot)
    const dir = path.join(slot, '.worktrees', 'tick-31')
    const result = await cmd(repo, 'slot', ['destroy-sandbox', '2', 'tick-31', '--yes', '--force'], { cwd: dir })
    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
    expect(result.stdout).toContain(`cd ${slot}`)
    expect(fs.existsSync(slot)).toBe(true)
  }, 30_000)

  it('refuses, in one line, a sandbox that is nowhere and a slot\'s name', async () => {
    const repo = repoWith()
    for (const [args, why] of [[['0', 'nothing-here'], /there is no sandbox nothing-here/], [['0', 'slot-1'], /A slot goes with `slot destroy 1`/], [['5', 'x'], /There is no slot 5/]] as const) {
      const result = await cmd(repo, 'slot', ['destroy-sandbox', ...args, '--yes'])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^slot destroy-sandbox: .*${why.source}`))])
    }
  }, 30_000)

  it('goes with its slot: slot destroy removes the sandboxes cut in it, and refuses while one has uncommitted work', async () => {
    const repo = repoWith()
    const slot = path.join(repo.dir, '.worktrees', 'slot-3')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    await created(repo, ['tick-32'], slot)
    const dir = path.join(slot, '.worktrees', 'tick-32')
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const dirty = await cmd(repo, 'slot', ['destroy', '3', '--yes'])
    expect(dirty.status).toBe(1)
    expect(dirty.stderr).toMatch(/sandbox tick-32 has 1 uncommitted change/)
    expect(fs.existsSync(dir)).toBe(true)
    fs.rmSync(repo.docker)
    const forced = await cmd(repo, 'slot', ['destroy', '3', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(fs.existsSync(slot)).toBe(false)
    expect(lines(repo.docker)).toContain(`${composeOf(dir, 'brain-wt-tick-32')} down -v --remove-orphans --rmi local`)
    expect(git(repo.dir, 'worktree', 'list')).not.toMatch(/tick-32|slot-3/)
  }, 40_000)
})
