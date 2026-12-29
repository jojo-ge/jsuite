// `slot destroy` (slot-command-fixtures.ts).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines, listening } from './command-fixtures.js'
import { cleanUp, created, repoWith, slot } from './slot-command-fixtures.js'

afterEach(cleanUp)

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
