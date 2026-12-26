// `bin/fleet.ts run`, in a scratch git repo with the commands copied in and a
// fake `docker` first on PATH that answers `docker ps` with the containers the
// case says are running. The app's runner, `./brain`, is either a fake that
// logs the arguments it was run with and exits as the case asks, or the real
// runner, so a destroy meets `slot`'s own refusal. git is real.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { SLOT_COMPOSE_FILE } from '../slot.js'
import { COMPOSE_FILE } from '../stack.js'
import { SANDBOX_ENV_MARK } from '../wt.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const scratch: string[] = []

interface Repo { dir: string, runs: string, docker: string, fakes: string }

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=spec', '-c', 'user.email=spec@example.com', ...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

/**
 * A scratch app named brain. `running` lists the main stack's running
 * services; `runner` is `fake`, logging its arguments and exiting `exit`, or
 * `real`, the stub's own runner.
 */
function repoWith({ running = [] as string[], runner = 'fake' as 'fake' | 'real', exit = 0 } = {}): Repo {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-command-')))
  scratch.push(dir)
  fs.cpSync(path.join(root, 'bin'), path.join(dir, 'bin'), { recursive: true, filter: src => !src.includes('__tests__') })
  for (const f of ['package.json', COMPOSE_FILE, SLOT_COMPOSE_FILE, '.env.example'])
    fs.copyFileSync(path.join(root, f), path.join(dir, f))
  fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({ name: 'brain', portBase: 25600 }))
  fs.writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n.env\nnode_modules\n.fakes/\n')
  const fakes = path.join(dir, '.fakes')
  const runs = path.join(fakes, 'runs.log')
  const docker = path.join(fakes, 'docker.log')
  fs.mkdirSync(fakes)
  if (runner === 'real')
    fs.copyFileSync(path.join(root, 'stubapp'), path.join(dir, 'brain'))
  else
    fs.writeFileSync(path.join(dir, 'brain'), ['#!/bin/sh', `echo "$*" >> '${runs}'`, `exit ${exit}`].join('\n'))
  fs.chmodSync(path.join(dir, 'brain'), 0o755)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  git(dir, 'branch', 'feature')
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'))
  const ps = path.join(fakes, 'ps.txt')
  fs.writeFileSync(ps, running.map(service => `brain\t${service}\trunning\tUp 2 hours`).join('\n'))
  fs.writeFileSync(path.join(fakes, 'docker'), [
    '#!/bin/sh',
    `echo "$*" >> '${docker}'`,
    `[ "$1" = info ] && echo OrbStack`,
    `[ "$1" = ps ] && [ "$2" = -a ] && cat '${ps}'`,
    'exit 0',
  ].join('\n'))
  fs.chmodSync(path.join(fakes, 'docker'), 0o755)
  return { dir, runs, docker, fakes }
}

function fleet(repo: Repo, args: string[]): Promise<{ status: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(tsx, [path.join(repo.dir, 'bin', 'fleet.ts'), ...args], {
      cwd: repo.dir,
      env: { ...process.env, PATH: `${repo.fakes}${path.delimiter}${process.env.PATH}` },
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

/** Slot n as a plain worktree on `branch`: made, with no stack and no dev server. */
function slotMade(repo: Repo, n: number, branch = 'feature'): string {
  const dir = path.join(repo.dir, '.worktrees', `slot-${n}`)
  git(repo.dir, 'worktree', 'add', '-q', dir, branch)
  return dir
}

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('fleet run', () => {
  it('prints and runs exactly one `./<app> slot …` command, and exits with its status', async () => {
    const repo = repoWith({ running: ['app', 'db', 'db-test', 'caddy'], exit: 7 })
    const result = await fleet(repo, ['run', 'main', 'seed', '{}'])
    expect(result.status, result.stderr).toBe(7)
    expect(result.stdout).toBe('$ ./brain slot seed 0\n')
    expect(lines(repo.runs)).toEqual(['slot seed 0'])
  }, 20_000)

  it('turns a free slot\'s create, with its parameters, into one `slot create`', async () => {
    const repo = repoWith()
    const result = await fleet(repo, ['run', 'slot-2', 'create', JSON.stringify({ branch: 'feat/notes-9', from: 'main', seed: false })])
    expect(result.status, result.stderr).toBe(0)
    expect(lines(repo.runs)).toEqual(['slot create 2 feat/notes-9 --from main --no-seed'])
  }, 20_000)

  it('takes {params} left out as none, and names a sandbox by its home and slug', async () => {
    const repo = repoWith()
    slotMade(repo, 1)
    fs.mkdirSync(path.join(repo.dir, '.worktrees', 'slot-1', '.worktrees', 'tick-7'), { recursive: true })
    fs.writeFileSync(path.join(repo.dir, '.worktrees', 'slot-1', '.worktrees', 'tick-7', '.env'), `${SANDBOX_ENV_MARK}\n`)
    expect((await fleet(repo, ['run', 'slot-1', 'up'])).status).toBe(0)
    expect((await fleet(repo, ['run', 'slot-1/tick-7', 'destroy-sandbox', '{"force":true}'])).status).toBe(0)
    expect(lines(repo.runs)).toEqual(['slot up 1', 'slot destroy-sandbox 1 tick-7 --yes --force'])
  }, 20_000)

  it('refuses an environment or an action that is not in the state now, and runs nothing', async () => {
    const repo = repoWith({ running: [] })
    const cases: [string[], RegExp][] = [
      [['run', 'slot-9', 'up', '{}'], /^fleet run: there is no environment "slot-9" in the fleet now/],
      [['run', 'slot-1/tick-7', 'destroy-sandbox', '{}'], /^fleet run: there is no environment "slot-1\/tick-7" in the fleet now/],
      [['run', 'main', 'seed', '{}'], /^fleet run: main offers no "seed" now; it offers up\.$/],
      [['run', 'main', 'down', '{}'], /^fleet run: main offers no "down" now/],
      [['run', 'slot-1', 'up', '{}'], /^fleet run: slot 1 offers no "up" now; it offers create\.$/],
      [['run', 'slot-1', 'create', '{"branch":"--orphan"}'], /^fleet run: branch may not start with "-"/],
      [['run', 'slot-1', 'create', '{"branch":"a..b"}'], /^fleet run: branch "a\.\.b" is not a valid branch name\.$/],
      [['run', 'slot-1', 'create', '[]'], /^fleet run: the parameters are a JSON object/],
      [['run', 'slot-1', 'create', 'not json'], /^fleet run: the parameters are not JSON/],
      [['run', 'slot-1'], /^fleet run: usage: /],
      [['nope'], /^fleet: no command "nope"/],
    ]
    for (const [args, message] of cases) {
      const result = await fleet(repo, args)
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(message)])
      expect(result.stdout, args.join(' ')).toBe('')
    }
    expect(lines(repo.runs)).toEqual([])
  }, 40_000)

  it('destroys a slot with uncommitted work only when force is given', async () => {
    const repo = repoWith({ runner: 'real' })
    const dir = slotMade(repo, 1)
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const refused = await fleet(repo, ['run', 'slot-1', 'destroy', '{}'])
    expect(refused.status).toBe(1)
    expect(refused.stdout).toMatch(/^\$ \.\/brain slot destroy 1 --yes\n/)
    expect(refused.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy: slot 1 has 1 uncommitted change/)])
    expect(fs.existsSync(path.join(dir, 'work.txt'))).toBe(true)
    const forced = await fleet(repo, ['run', 'slot-1', 'destroy', '{"force":true}'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(forced.stdout).toMatch(/^\$ \.\/brain slot destroy 1 --yes --force\n/)
    expect(fs.existsSync(dir)).toBe(false)
    expect(git(repo.dir, 'branch', '--list', 'feature')).toContain('feature')
  }, 60_000)

  it('destroys a sandbox with uncommitted work only when force is given', async () => {
    const repo = repoWith({ runner: 'real' })
    const dir = path.join(repo.dir, '.worktrees', 'tick-7')
    git(repo.dir, 'worktree', 'add', '-q', dir, 'feature')
    fs.writeFileSync(path.join(dir, '.env'), `${SANDBOX_ENV_MARK}\n`)
    fs.writeFileSync(path.join(dir, 'work.txt'), 'unsaved')
    const refused = await fleet(repo, ['run', 'main/tick-7', 'destroy-sandbox', '{}'])
    expect(refused.status).toBe(1)
    expect(refused.stdout).toMatch(/^\$ \.\/brain slot destroy-sandbox 0 tick-7 --yes\n/)
    expect(refused.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^slot destroy-sandbox: sandbox tick-7 has 1 uncommitted change/)])
    expect(fs.existsSync(path.join(dir, 'work.txt'))).toBe(true)
    const forced = await fleet(repo, ['run', 'main/tick-7', 'destroy-sandbox', '{"force":true}'])
    expect(forced.status, forced.stderr).toBe(0)
    expect(fs.existsSync(dir)).toBe(false)
    expect(git(repo.dir, 'branch', '--list', 'feature')).toContain('feature')
  }, 60_000)
})
