// The `wt-*` commands, `slot destroy-sandbox` and the test runners inside a
// sandbox, run against a fake `docker` and a fake `pnpm` first on PATH, in a
// scratch git repo of its own with the commands committed. git is real: a
// sandbox is a real worktree. The fake docker logs every call, answers
// `docker info` as OrbStack and the install probe as a match; it lists the
// containers `ps.txt` names (`<project>\t<service>\t<state>\t<status>`) and
// the volumes `volumes.txt` names (one project a line). Every command runs
// with stdin a pipe, as under an agent: no terminal.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { suiteTagVarFor } from '../docker.js'
import { parseEnv } from '../env-text.js'
import { CADDYFILE, COMPOSE_FILE } from '../stack.js'
import { SLOT_COMPOSE_FILE } from '../slot.js'
import { SANDBOX_ENV_MARK, WT_COMPOSE_FILE } from '../wt.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const scratch: string[] = []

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
function cmd(repo: Repo, script: string, args: string[], { cwd = repo.dir } = {}): Promise<{ status: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(tsx, [path.join(cwd, 'bin', `${script}.ts`), ...args], {
      cwd,
      env: childEnv({ PWD: cwd, PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` }),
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

/**
 * Makes `dir` a worktree on a new branch as `wt-create` leaves a sandbox,
 * less its stack: with the `.env` whose first line marks it as one.
 */
function sandboxMade(repo: Repo, dir: string, ...branch: string[]): string {
  git(repo.dir, 'worktree', 'add', '-q', dir, ...branch)
  fs.writeFileSync(path.join(dir, '.env'), `${SANDBOX_ENV_MARK}\n`)
  return dir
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
    git(repo.dir, 'worktree', 'add', '-q', path.join(repo.dir, '.worktrees', 'by-hand'), '-b', 'by-hand')
    for (const [args, cwd, why] of [
      [['tick-12'], inside, /from the checkout that cut this sandbox/],
      [['tick-11'], repo.dir, /sandbox tick-11 already exists.*destroy-sandbox 0 tick-11/],
      [['tick-11'], slot, /sandbox tick-11 already exists in the main checkout, and the two would share brain-wt-tick-11.*destroy-sandbox 0 tick-11/],
      [['slot-2'], repo.dir, /reads as a slot's directory/],
      // A directory there that wt-create did not make is no sandbox to start over.
      [['by-hand'], repo.dir, /\.worktrees\/by-hand is already there, and wt-create did not make it/],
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

describe('the test runners in a sandbox', () => {
  const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  // Each runner, run from inside the sandbox with a spec filter, probes and
  // runs in the sandbox's own app container (`<app>-wt-<slug>`, on its own
  // compose file and directory), never the main stack's or a slot's, and
  // passes the filter on as given.
  it('runs a filtered unit, frontend and backend spec in the sandbox\'s own app container, the filter passed on', async () => {
    const repo = repoWith()
    await created(repo, ['tick-40'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-40')
    const compose = composeOf(dir, 'brain-wt-tick-40')
    for (const [script, project, spec] of [
      ['test-unit', 'unit', 'test/unit/app-file.test.ts'],
      ['test-fe', 'nuxt', 'test/nuxt/notes-page.test.ts'],
      ['test-be', 'server', 'test/server/routes/notes.test.ts'],
    ] as const) {
      fs.rmSync(repo.docker, { force: true })
      const result = await cmd(repo, script, [spec], { cwd: dir })
      expect(result.status, `${script}: ${result.stderr}`).toBe(0)
      const calls = lines(repo.docker)
      expect(calls.filter(l => l.startsWith('compose ')).every(l => l.startsWith(`${compose} `)), `${script}:\n${calls.join('\n')}`).toBe(true)
      expect(calls, script).toContainEqual(expect.stringMatching(new RegExp(`^${escapeRegExp(compose)} exec -T app node -e .*lockfile`)))
      // Between `exec` and `app` only `-T` and `-e NAME=value` may stand (a runner's
      // env and suite tag): a `-w` workdir or another service fails the match.
      expect(calls.filter(l => l.includes(' vitest run ')), script).toEqual([
        expect.stringMatching(new RegExp(`^${escapeRegExp(compose)} exec( -T)?( -e \\S+)* app pnpm exec vitest run --project ${project} ${escapeRegExp(spec)}$`)),
      ])
    }
  }, 60_000)
})

describe('wt-list and wt-nuke', () => {
  // Docker holds this app's sandboxes, another app's whose name starts the
  // same, a third app's, a slot's stack, and two sandboxes cut in slot 1:
  // `in-slot`, and `slot-gone`, whose directory was deleted by hand (git
  // still has its worktree record). `gone` and `vol-only` have no directory
  // and no record anywhere: the main checkout's.
  const ps = [
    'brain-wt-tick-20\tapp\trunning\tUp',
    'brain-wt-tick-20\tdb-test\trunning\tUp',
    'brain-wt-gone\tapp\texited\tExited',
    'brainx-wt-tick-20\tapp\trunning\tUp',
    'brainx-wt-other\tapp\trunning\tUp',
    'other-wt-tick-20\tapp\trunning\tUp',
    'brain-slot-1\tdb\trunning\tUp',
    'brain-wt-in-slot\tapp\trunning\tUp',
    'brain-wt-slot-gone\tapp\texited\tExited',
  ]
  // `vol-only` is a sandbox with nothing left but its test database's volume.
  const volumes = ['brain-wt-tick-20', 'brainx-wt-tick-20', 'brainx-wt-other', 'other-wt-tick-20', 'brain-wt-in-slot', 'brain-wt-vol-only']

  async function withSandboxes(): Promise<Repo> {
    const repo = repoWith({ ps, volumes })
    sandboxMade(repo, path.join(repo.dir, '.worktrees', 'tick-20'), '-b', 'tick-20')
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    sandboxMade(repo, path.join(slot, '.worktrees', 'in-slot'), '-b', 'in-slot')
    git(repo.dir, 'worktree', 'add', '-q', path.join(slot, '.worktrees', 'slot-gone'), '-b', 'slot-gone')
    fs.rmSync(path.join(slot, '.worktrees', 'slot-gone'), { recursive: true })
    return repo
  }

  // A project whose directory is gone has one home: the one git's worktree
  // record names, else the main checkout. No other checkout lists it.
  it('lists only this checkout\'s sandboxes of this app: never another app\'s, a slot\'s, or another checkout\'s', async () => {
    const repo = await withSandboxes()
    const result = await cmd(repo, 'wt-list', ['--json'])
    expect(result.status, result.stderr).toBe(0)
    const listed = JSON.parse(result.stdout) as { slug: string, dir: string | null, project: string, branch: string | null, services: { service: string }[] }[]
    expect(listed.map(s => [s.slug, s.project, s.branch])).toEqual([['gone', 'brain-wt-gone', null], ['tick-20', 'brain-wt-tick-20', 'tick-20'], ['vol-only', 'brain-wt-vol-only', null]])
    expect(listed[0]!.dir).toBeNull()
    expect(listed[1]!.services.map(s => s.service)).toEqual(['app', 'db-test'])

    const inSlot = await cmd(repo, 'wt-list', ['--json'], { cwd: path.join(repo.dir, '.worktrees', 'slot-1') })
    expect(JSON.parse(inSlot.stdout).map((s: { slug: string }) => s.slug)).toEqual(['in-slot', 'slot-gone'])
  }, 30_000)

  // One reader: `slot list` reads Docker once for every
  // environment and its sandboxes, and `wt-list` is its home's slice of that read.
  it('nests each home\'s sandboxes in `slot list --json`, read from one docker ps and one volume ls, the slice wt-list prints', async () => {
    const repo = await withSandboxes()
    const result = await cmd(repo, 'slot', ['list', '--json'])
    expect(result.status, result.stderr).toBe(0)
    // The two calls run side by side, so they are logged in either order.
    expect(lines(repo.docker).sort()).toEqual([
      expect.stringMatching(/^ps -a --filter label=com\.docker\.compose\.project --format /),
      expect.stringMatching(/^volume ls --filter label=com\.docker\.compose\.project --format /),
    ])
    const environments = JSON.parse(result.stdout) as { n: number, sandboxes: { slug: string }[] }[]
    expect(environments.map(e => [e.n, e.sandboxes.map(s => s.slug)])).toEqual([
      [0, ['gone', 'tick-20', 'vol-only']],
      [1, ['in-slot', 'slot-gone']],
      [2, []],
      [3, []],
      [4, []],
    ])

    const main = await cmd(repo, 'wt-list', ['--json'])
    const inSlot = await cmd(repo, 'wt-list', ['--json'], { cwd: path.join(repo.dir, '.worktrees', 'slot-1') })
    expect(JSON.parse(main.stdout)).toEqual(environments[0]!.sandboxes)
    expect(JSON.parse(inSlot.stdout)).toEqual(environments[1]!.sandboxes)

    const table = await cmd(repo, 'slot', ['list'])
    expect(table.stdout).toMatch(/sandbox in-slot +in-slot +1\/1 container\(s\) up/)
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
    expect(touched).not.toMatch(/brainx-|other-|brain-slot-1|brain-wt-in-slot|brain-wt-slot-gone/)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'tick-20'))).toBe(false)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'slot-1', '.worktrees', 'in-slot'))).toBe(true)
    expect(git(repo.dir, 'branch', '--list', 'tick-20')).toContain('tick-20')
  }, 40_000)

  it('slot destroy and a slot\'s wt-nuke take only the slot\'s own: never the main checkout\'s directory-less projects', async () => {
    const repo = await withSandboxes()
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    const nuked = await cmd(repo, 'wt-nuke', ['--yes'], { cwd: slot })
    expect(nuked.status, nuked.stderr).toBe(0)
    const removedBy = () => lines(repo.docker).filter(l => /^(rm|volume rm|rmi)/.test(l)).join('\n')
    expect(removedBy()).toMatch(/brain-wt-in-slot/)
    expect(removedBy()).toMatch(/brain-wt-slot-gone/)
    expect(removedBy()).not.toMatch(/brain-wt-gone|brain-wt-vol-only|brain-wt-tick-20/)
    // The record of the directory deleted by hand goes with it, so its slug can be cut again.
    expect(git(repo.dir, 'worktree', 'list')).not.toMatch(/slot-gone/)

    const again = await withSandboxes()
    const destroyed = await cmd(again, 'slot', ['destroy', '1', '--yes'])
    expect(destroyed.status, destroyed.stderr).toBe(0)
    expect(destroyed.stdout.match(/Sandbox \S+ destroyed/g)).toEqual(['Sandbox in-slot destroyed', 'Sandbox slot-gone destroyed'])
    expect(destroyed.stdout).toMatch(/Slot 1 destroyed, with 2 sandbox\(es\)/)
    expect(lines(again.docker).join('\n')).not.toMatch(/brain-wt-gone|brain-wt-vol-only|brain-wt-tick-20/)
  }, 60_000)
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

// A worktree put under `.worktrees/` by hand sits where a sandbox does and is
// none: wt-create did not make it, so its `.env` (it has none here) does not
// start with a sandbox's line. No command that works from the list of
// sandboxes removes it; only `slot destroy-sandbox`, given its name and --force.
describe('a directory under .worktrees/ that wt-create did not make', () => {
  async function withOneByHand(docker: { ps?: string[], volumes?: string[] } = {}): Promise<{ repo: Repo, slot: string, byHand: string, inSlot: string }> {
    const repo = repoWith(docker)
    await created(repo, ['made'])
    const slot = path.join(repo.dir, '.worktrees', 'slot-1')
    git(repo.dir, 'worktree', 'add', '-q', slot, 'feature')
    await created(repo, ['made-in-slot'], slot)
    const byHand = path.join(repo.dir, '.worktrees', 'by-hand')
    const inSlot = path.join(slot, '.worktrees', 'by-hand-too')
    git(repo.dir, 'worktree', 'add', '-q', byHand, '-b', 'by-hand')
    git(repo.dir, 'worktree', 'add', '-q', inSlot, '-b', 'by-hand-too')
    for (const dir of [byHand, inSlot])
      fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    fs.rmSync(repo.docker, { force: true })
    return { repo, slot, byHand, inSlot }
  }
  const removals = (repo: Repo) => lines(repo.docker).filter(l => /^(rm|volume rm|network rm|rmi)|\bdown\b/.test(l))

  it('is never listed as a sandbox: wt-list and `slot list` leave it out, and wt-list names it as left alone', async () => {
    const { repo, slot } = await withOneByHand()
    const json = await cmd(repo, 'wt-list', ['--json'])
    expect(JSON.parse(json.stdout).map((s: { slug: string }) => s.slug)).toEqual(['made'])
    const environments = JSON.parse((await cmd(repo, 'slot', ['list', '--json'])).stdout) as { n: number, sandboxes: { slug: string }[] }[]
    expect(environments.slice(0, 2).map(e => e.sandboxes.map(s => s.slug))).toEqual([['made'], ['made-in-slot']])

    const table = await cmd(repo, 'wt-list', [])
    expect(table.stdout).toMatch(/\.worktrees\/by-hand is not a sandbox: wt-create did not make it/)
    const inSlot = await cmd(repo, 'wt-list', [], { cwd: slot })
    expect(inSlot.stdout).toMatch(/\.worktrees\/by-hand-too is not a sandbox/)
    expect(inSlot.stdout).not.toMatch(/by-hand is not/)
  }, 40_000)

  it('is left by wt-nuke with its uncommitted work, and named, while the sandboxes go', async () => {
    const { repo, byHand } = await withOneByHand()
    const result = await cmd(repo, 'wt-nuke', ['--yes'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toMatch(/\.worktrees\/by-hand is not a sandbox: wt-create did not make it/)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'made'))).toBe(false)
    expect(fs.readFileSync(path.join(byHand, 'work.txt'), 'utf8')).toBe('unsaved')
    expect(git(repo.dir, 'worktree', 'list')).toMatch(/by-hand/)
    expect(lines(repo.docker).join('\n')).not.toMatch(/brain-wt-by-hand/)
  }, 40_000)

  // Docker holds a project of its name (a sandbox once sat there): the project
  // is listed with no directory, and the teardown still leaves the directory.
  it('is left by wt-nuke even when Docker holds a project of its name, and wt-nuke says so and fails', async () => {
    const { repo, byHand } = await withOneByHand({ ps: ['brain-wt-by-hand\tapp\texited\tExited'] })
    const listed = JSON.parse((await cmd(repo, 'wt-list', ['--json'])).stdout) as { slug: string, dir: string | null }[]
    expect(listed.map(s => [s.slug, s.dir === null])).toEqual([['by-hand', true], ['made', false]])
    fs.rmSync(repo.docker, { force: true })
    const result = await cmd(repo, 'wt-nuke', ['--yes'])
    expect(result.status).toBe(1)
    expect(result.stdout).toMatch(/by-hand: .*is not a sandbox wt-create made.*nothing was removed.*slot destroy-sandbox 0 by-hand --yes --force/)
    expect(fs.readFileSync(path.join(byHand, 'work.txt'), 'utf8')).toBe('unsaved')
    expect(removals(repo).join('\n')).not.toMatch(/brain-wt-by-hand/)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', 'made'))).toBe(false)
  }, 40_000)

  it('stops slot destroy, --force or not, before anything is removed', async () => {
    const { repo, slot, inSlot } = await withOneByHand()
    for (const flags of [['--yes'], ['--yes', '--force']]) {
      const result = await cmd(repo, 'slot', ['destroy', '1', ...flags])
      expect(result.status, flags.join(' ')).toBe(1)
      expect(result.stderr.trim().split('\n'), flags.join(' ')).toEqual([expect.stringMatching(/^slot destroy: slot 1 holds .*\.worktrees\/slot-1\/\.worktrees\/by-hand-too, which wt-create did not make; nothing was removed\./)])
    }
    expect(removals(repo)).toEqual([])
    expect(fs.readFileSync(path.join(inSlot, 'work.txt'), 'utf8')).toBe('unsaved')
    expect(fs.existsSync(path.join(slot, '.worktrees', 'made-in-slot'))).toBe(true)

    // Once it is moved out of the slot, the slot goes, with the sandbox cut in it.
    git(repo.dir, 'worktree', 'move', inSlot, path.join(repo.dir, '.fakes', 'moved-out'))
    const destroyed = await cmd(repo, 'slot', ['destroy', '1', '--yes'])
    expect(destroyed.status, destroyed.stderr).toBe(0)
    expect(fs.existsSync(slot)).toBe(false)
    expect(fs.readFileSync(path.join(repo.dir, '.fakes', 'moved-out', 'work.txt'), 'utf8')).toBe('unsaved')
  }, 60_000)

  it('goes with slot destroy-sandbox only when it is named with --force', async () => {
    const { repo, byHand } = await withOneByHand()
    fs.rmSync(path.join(byHand, 'work.txt'))
    const unforced = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'by-hand', '--yes'])
    expect(unforced.status).toBe(1)
    expect(unforced.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy-sandbox: .*\.worktrees\/by-hand is not a sandbox wt-create made .*nothing was removed\. .*slot destroy-sandbox 0 by-hand --yes --force$/)])
    expect(fs.existsSync(byHand)).toBe(true)
    expect(removals(repo)).toEqual([])

    const forced = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'by-hand', '--yes', '--force'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(fs.existsSync(byHand)).toBe(false)
    expect(git(repo.dir, 'branch', '--list', 'by-hand')).toContain('by-hand')
  }, 40_000)
})

describe('wt-merged', () => {
  // `integ` is the base. Merged into it: t1 by a squash, t2 (a sandbox cut in
  // slot 1) by a merge commit, `outside` (a worktree outside .worktrees) by a
  // squash, and, each by a squash, the branches of the main checkout
  // (`main`), of slot 1 (`s1`), of a `.worktrees/slot-5` checkout (`s5`), of a
  // pooled sandbox left detached at its tip (`pooled`) and of one switched
  // onto a branch (`pool-2` on `p2`). A review checkout outside .worktrees
  // is detached at `pooled`'s tip too. Not merged: t3. `fresh` has no commits
  // of its own.
  async function withMergedWorktrees(): Promise<{ repo: Repo, wt: (slug: string) => string, slot: string, outside: string }> {
    const repo = repoWith()
    const wt = (slug: string) => path.join(repo.dir, '.worktrees', slug)
    const slot = wt('slot-1')
    const outside = path.join(repo.dir, '.fakes', 'outside')
    const commitOn = (dir: string, file: string) => {
      fs.writeFileSync(path.join(dir, file), `${file}\n`)
      git(dir, 'add', file)
      git(dir, 'commit', '-q', '-m', `add ${file}`)
    }
    git(repo.dir, 'branch', 'integ')
    git(repo.dir, 'worktree', 'add', '-q', wt('integ'), 'integ')
    git(repo.dir, 'worktree', 'add', '-q', slot, '-b', 's1', 'integ')
    for (const [dir, branch] of [[wt('t1'), 't1'], [wt('t3'), 't3'], [wt('fresh'), 'fresh'], [path.join(slot, '.worktrees', 't2'), 't2'], [wt('pool-2'), 'p2']] as const)
      sandboxMade(repo, dir, '-b', branch, 'integ')
    for (const [dir, branch] of [[outside, 'outside'], [wt('slot-5'), 's5']] as const)
      git(repo.dir, 'worktree', 'add', '-q', dir, '-b', branch, 'integ')
    for (const [dir, file] of [[wt('t1'), 't1.txt'], [wt('t3'), 't3.txt'], [path.join(slot, '.worktrees', 't2'), 't2.txt'], [outside, 'outside.txt'], [slot, 's1.txt'], [repo.dir, 'main.txt'], [wt('slot-5'), 's5.txt'], [wt('pool-2'), 'p2.txt']] as const)
      commitOn(dir, file)
    git(repo.dir, 'branch', 'pooled', 'integ')
    sandboxMade(repo, wt('pool-1'), 'pooled')
    commitOn(wt('pool-1'), 'pool.txt')
    git(wt('pool-1'), 'switch', '-q', '--detach')
    git(repo.dir, 'worktree', 'add', '-q', '--detach', path.join(repo.dir, '.fakes', 'review'), 'pooled')
    for (const branch of ['t1', 'outside', 's1', 'main', 'pooled', 's5', 'p2']) {
      git(wt('integ'), 'merge', '-q', '--squash', branch)
      git(wt('integ'), 'commit', '-q', '-m', `squash ${branch}`)
    }
    git(wt('integ'), 'merge', '-q', '--no-ff', '-m', 'merge t2', 't2')
    return { repo, wt, slot, outside }
  }

  it('lists the worktrees whose branch the base contains, by a squash or a merge commit, and never an unmerged one', async () => {
    const { repo, wt, slot, outside } = await withMergedWorktrees()
    const merged = [wt('t1'), path.join(slot, '.worktrees', 't2'), outside]
    const listed = await cmd(repo, 'wt-merged', ['integ'])
    expect(listed.status, listed.stderr).toBe(0)
    expect(listed.stdout.trim().split('\n').sort()).toEqual(merged.sort())
    // The same from inside a slot, a sandbox, or a worktree outside
    // .worktrees/: it is the repo's list.
    for (const cwd of [slot, wt('t3'), outside])
      expect((await cmd(repo, 'wt-merged', ['integ'], { cwd })).stdout.trim().split('\n').sort(), cwd).toEqual(merged.sort())
    expect((await cmd(repo, 'wt-merged', ['integ', 't1'])).stdout.trim()).toBe(wt('t1'))
    expect((await cmd(repo, 'wt-merged', ['integ', 't3'])).stdout.trim()).toBe('')
  }, 40_000)

  it('never lists the main checkout, a slot, the base\'s own worktree, a detached worktree or a pooled sandbox, even named', async () => {
    const { repo, wt, slot } = await withMergedWorktrees()
    // Each is on a branch the base contains: only its kind keeps it out.
    for (const branch of ['main', 's1', 's5', 'integ', 'p2']) {
      const result = await cmd(repo, 'wt-merged', ['integ', branch])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout.trim(), branch).toBe('')
    }
    const listed = (await cmd(repo, 'wt-merged', ['integ'])).stdout.trim().split('\n')
    for (const dir of [repo.dir, slot, wt('slot-5'), wt('integ'), wt('pool-1'), wt('pool-2'), path.join(repo.dir, '.fakes', 'review')])
      expect(listed, dir).not.toContain(dir)
  }, 40_000)

  it('lists a branch with no commits of its own only when it is named', async () => {
    const { repo, wt } = await withMergedWorktrees()
    expect((await cmd(repo, 'wt-merged', ['integ'])).stdout).not.toContain(wt('fresh'))
    expect((await cmd(repo, 'wt-merged', ['integ', 'fresh'])).stdout.trim()).toBe(wt('fresh'))
  }, 40_000)

  it('--remove removes them with their compose projects and branches, and leaves the rest', async () => {
    const { repo, wt, slot, outside } = await withMergedWorktrees()
    const t2 = path.join(slot, '.worktrees', 't2')
    fs.writeFileSync(path.join(wt('t1'), 'leftover.txt'), 'uncommitted')
    fs.rmSync(repo.docker, { force: true })
    const result = await cmd(repo, 'wt-merged', ['integ', '--remove'])
    expect(result.status, result.stderr).toBe(0)
    for (const dir of [wt('t1'), t2, outside])
      expect(fs.existsSync(dir), dir).toBe(false)
    expect(lines(repo.docker)).toEqual(expect.arrayContaining([
      `${composeOf(wt('t1'), 'brain-wt-t1')} down -v --remove-orphans --rmi local`,
      `${composeOf(t2, 'brain-wt-t2')} down -v --remove-orphans --rmi local`,
    ]))
    expect(git(repo.dir, 'branch', '--list', 't1', 't2', 'outside')).toBe('')
    for (const dir of [repo.dir, slot, wt('integ'), wt('pool-1'), wt('t3'), wt('fresh')])
      expect(fs.existsSync(dir), dir).toBe(true)
    expect(git(repo.dir, 'branch', '--list', 't3')).toContain('t3')
    expect(git(repo.dir, 'worktree', 'list')).not.toMatch(/t1|t2|outside/)
  }, 40_000)

  it('--remove removes one whose directory is gone, sandbox or not, with its branch', async () => {
    const { repo, wt, outside } = await withMergedWorktrees()
    fs.rmSync(wt('t1'), { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
    const result = await cmd(repo, 'wt-merged', ['integ', '--remove'])
    expect(result.status, result.stderr).toBe(0)
    expect(git(repo.dir, 'branch', '--list', 't1', 'outside')).toBe('')
    expect(git(repo.dir, 'worktree', 'list')).not.toMatch(/t1|outside/)
  }, 40_000)

  it('--remove removes one wt-create did not make as a worktree, never as a sandbox', async () => {
    const { repo, wt } = await withMergedWorktrees()
    fs.rmSync(path.join(wt('t1'), '.env'))
    fs.rmSync(repo.docker, { force: true })
    const result = await cmd(repo, 'wt-merged', ['integ', 't1', '--remove'])
    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(wt('t1'))).toBe(false)
    expect(git(repo.dir, 'branch', '--list', 't1')).toBe('')
    expect(lines(repo.docker)).toEqual([])
  }, 40_000)

  it('--remove with a branch removes that one only', async () => {
    const { repo, wt, outside } = await withMergedWorktrees()
    const result = await cmd(repo, 'wt-merged', ['integ', 't1', '--remove'])
    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(wt('t1'))).toBe(false)
    expect(fs.existsSync(outside)).toBe(true)
  }, 40_000)

  it('--remove removes a sandbox\'s host mirror with it, in the main checkout or a slot, and leaves the others\'', async () => {
    const { repo, wt, slot } = await withMergedWorktrees()
    const t1 = mirrorWith(repo.dir, 't1')
    const t2 = mirrorWith(slot, 't2')
    const t3 = mirrorWith(repo.dir, 't3')
    const result = await cmd(repo, 'wt-merged', ['integ', '--remove'])
    expect(result.status, result.stderr).toBe(0)
    expect(fs.existsSync(t1)).toBe(false)
    expect(fs.existsSync(t2)).toBe(false)
    expect(fs.existsSync(t3)).toBe(true)
    expect(fs.existsSync(wt('t3'))).toBe(true)
  }, 40_000)

  it('refuses, in one line, no base, a base git does not know, and an unknown flag', async () => {
    const repo = repoWith()
    for (const [args, why] of [[[], /usage: wt-merged <base>/], [['no-such-base'], /git knows no no-such-base/], [['main', '--force'], /usage: wt-merged <base>/]] as const) {
      const result = await cmd(repo, 'wt-merged', [...args])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^wt-merged: .*${why.source}`))])
    }
  }, 30_000)
})

/** A host mirror of sandbox `slug` of `home`, as a `test-e2e` run leaves it: a copy with an install of its own. */
function mirrorWith(home: string, slug: string): string {
  const mirror = path.join(home, '.worktrees', '.host', slug)
  fs.mkdirSync(path.join(mirror, 'node_modules', '.pnpm'), { recursive: true })
  fs.writeFileSync(path.join(mirror, 'node_modules', '.pnpm', 'lock.yaml'), 'installed')
  fs.writeFileSync(path.join(mirror, 'package.json'), '{}')
  return mirror
}

// A sandbox whose branch moved the lockfile has no host install to borrow:
// `test-e2e` runs on one of its own, in the sandbox's host mirror, and every
// teardown of the sandbox removes the mirror with it.
describe('the host mirror', () => {
  it('is where test-e2e runs when the branch moved the lockfile, installed from it, never refused for a slot', async () => {
    const repo = repoWith()
    await created(repo, ['tick-41'])
    const dir = path.join(repo.dir, '.worktrees', 'tick-41')
    const mirror = path.join(repo.dir, '.worktrees', '.host', 'tick-41')
    const moved = `${fs.readFileSync(path.join(dir, 'pnpm-lock.yaml'), 'utf8')}# the branch moved it\n`
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), moved)
    fs.writeFileSync(path.join(dir, 'untracked.ts'), 'new work')

    fs.rmSync(repo.pnpm, { force: true })
    const result = await cmd(repo, 'test-e2e', [], { cwd: dir })
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/in a slot|E2E runs on the host:/)
    expect(result.stdout).toMatch(/is not its home's/)
    expect(result.stdout).toContain(`Mirroring the sandbox into ${mirror}`)
    // The run goes on to the sandbox's test database (the fake docker answers no port, so it stops there).
    expect(result.stdout).toMatch(/Relaying the sandbox's test database/)
    expect(fs.readFileSync(path.join(mirror, 'pnpm-lock.yaml'), 'utf8')).toBe(moved)
    expect(fs.readFileSync(path.join(mirror, 'untracked.ts'), 'utf8')).toBe('new work')
    expect(fs.readFileSync(path.join(mirror, '.env'), 'utf8')).toBe(fs.readFileSync(path.join(dir, '.env'), 'utf8'))
    const installs = lines(repo.pnpm).filter(l => l.startsWith('install '))
    expect(installs).toEqual([expect.stringMatching(new RegExp(`^install --frozen-lockfile .*\\(in ${mirror}\\)$`))])
    // Playwright's own checks run from the mirror too.
    expect(lines(repo.pnpm).filter(l => l.startsWith('exec ')).every(l => l.endsWith(`(in ${mirror})`))).toBe(true)

    const destroyed = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-41', '--yes', '--force'])
    expect(destroyed.status, destroyed.stderr).toBe(0)
    expect(fs.existsSync(mirror)).toBe(false)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', '.host'))).toBe(false)
  }, 60_000)

  it('goes with slot destroy-sandbox when nothing else of the sandbox is left', async () => {
    const repo = repoWith()
    const mirror = mirrorWith(repo.dir, 'tick-43')
    const destroyed = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-43', '--yes', '--force'])
    expect(destroyed.status, destroyed.stderr).toBe(0)
    expect(fs.existsSync(mirror)).toBe(false)
  }, 30_000)

  it('goes with wt-nuke, a sandbox\'s and one whose sandbox is gone, and is never listed as a sandbox', async () => {
    const repo = repoWith()
    await created(repo, ['tick-42'])
    const own = mirrorWith(repo.dir, 'tick-42')
    const stray = mirrorWith(repo.dir, 'gone-1')
    const listed = await cmd(repo, 'wt-list', [])
    expect(listed.stdout).not.toMatch(/\.host|gone-1/)

    const nuked = await cmd(repo, 'wt-nuke', ['--yes'])
    expect(nuked.status, nuked.stderr).toBe(0)
    expect(fs.existsSync(own)).toBe(false)
    expect(fs.existsSync(stray)).toBe(false)
    expect(fs.existsSync(path.join(repo.dir, '.worktrees', '.host'))).toBe(false)
  }, 40_000)
})
