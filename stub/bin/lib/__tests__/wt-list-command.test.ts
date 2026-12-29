// `wt-list` and `wt-nuke` (wt-command-fixtures.ts).
import type { Repo } from './wt-command-fixtures.js'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, repoWith, sandboxMade } from './wt-command-fixtures.js'

afterEach(cleanUp)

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
    const repo = await repoWith({ ps, volumes })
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
