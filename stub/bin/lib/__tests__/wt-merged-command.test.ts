// `wt-merged` (wt-command-fixtures.ts).
import type { Repo } from './wt-command-fixtures.js'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { git, lines } from './command-fixtures.js'
import { cleanUp, cmd, composeOf, mirrorWith, repoWith, sandboxMade } from './wt-command-fixtures.js'

afterEach(cleanUp)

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
    const repo = await repoWith()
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
    const repo = await repoWith()
    for (const [args, why] of [[[], /usage: wt-merged <base>/], [['no-such-base'], /git knows no no-such-base/], [['main', '--force'], /usage: wt-merged <base>/]] as const) {
      const result = await cmd(repo, 'wt-merged', [...args])
      expect(result.status, args.join(' ')).toBe(2)
      expect(result.stderr.trim().split('\n'), args.join(' ')).toEqual([expect.stringMatching(new RegExp(`^wt-merged: .*${why.source}`))])
    }
  }, 30_000)
})
