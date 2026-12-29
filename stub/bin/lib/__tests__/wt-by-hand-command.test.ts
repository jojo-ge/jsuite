// What the commands do with a directory that is no sandbox
// (wt-command-fixtures.ts).
import type { Repo } from './wt-command-fixtures.js'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, created, repoWith } from './wt-command-fixtures.js'

afterEach(cleanUp)

// A worktree put under `.worktrees/` by hand sits where a sandbox does and is
// none: wt-create did not make it, so its `.env` (it has none here) does not
// start with a sandbox's line. No command that works from the list of
// sandboxes removes it; only `slot destroy-sandbox`, given its name and --force.
describe('a directory under .worktrees/ that wt-create did not make', () => {
  async function withOneByHand(docker: { ps?: string[], volumes?: string[] } = {}): Promise<{ repo: Repo, slot: string, byHand: string, inSlot: string }> {
    const repo = await repoWith(docker)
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
