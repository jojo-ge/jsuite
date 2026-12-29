// `slot destroy-sandbox`, and the host mirror that goes with a sandbox
// (wt-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, composeOf, created, mirrorWith, repoWith } from './wt-command-fixtures.js'

afterEach(cleanUp)

describe('slot destroy-sandbox', () => {
  it('removes a sandbox with uncommitted work only with --force, and keeps its branch', async () => {
    const repo = await repoWith()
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
    const repo = await repoWith({ ps: ['brain-wt-dir-gone\tapp\trunning\tUp'], volumes: ['brain-wt-dir-gone', 'brain-wt-only-docker'] })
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
    const repo = await repoWith()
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
    const repo = await repoWith()
    for (const [args, why] of [[['0', 'nothing-here'], /there is no sandbox nothing-here/], [['0', 'slot-1'], /A slot goes with `slot destroy 1`/], [['5', 'x'], /There is no slot 5/]] as const) {
      const result = await cmd(repo, 'slot', ['destroy-sandbox', ...args, '--yes'])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^slot destroy-sandbox: .*${why.source}`))])
    }
  }, 30_000)

  it('goes with its slot: slot destroy removes the sandboxes cut in it, and refuses while one has uncommitted work', async () => {
    const repo = await repoWith()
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

// A sandbox whose branch moved the lockfile has no host install to borrow:
// `test-e2e` runs on one of its own, in the sandbox's host mirror, and every
// teardown of the sandbox removes the mirror with it.
describe('the host mirror', () => {
  it('is where test-e2e runs when the branch moved the lockfile, installed from it, never refused for a slot', async () => {
    const repo = await repoWith()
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
    const repo = await repoWith()
    const mirror = mirrorWith(repo.dir, 'tick-43')
    const destroyed = await cmd(repo, 'slot', ['destroy-sandbox', '0', 'tick-43', '--yes', '--force'])
    expect(destroyed.status, destroyed.stderr).toBe(0)
    expect(fs.existsSync(mirror)).toBe(false)
  }, 30_000)

  it('goes with wt-nuke, a sandbox\'s and one whose sandbox is gone, and is never listed as a sandbox', async () => {
    const repo = await repoWith()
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
