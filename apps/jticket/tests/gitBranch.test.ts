// advanceBranch (server/utils/gitBranch.ts) — the one place a branch is moved
// by plumbing — against a real throwaway repo: a branch no worktree holds, one
// a clean linked worktree holds (moved along), one a dirty worktree holds
// (refused, nothing moved), and a branch that moved since the caller looked
// (the guarded update-ref refuses).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { advanceBranch, branchOid, worktreeIsClean, worktreeOf } from '../server/utils/gitBranch'

let root: string
let repo: string

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
const git = (...args: string[]) => gitIn(repo, ...args)

/** A commit on top of `parent` with `file` set to `text`, made by plumbing — no ref moves. */
function commitOnto(parent: string, file: string, text: string): string {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: text, encoding: 'utf8' }).trim()
  const index = join(root, 'index')
  const env = { ...process.env, GIT_INDEX_FILE: index }
  execFileSync('git', ['read-tree', parent], { cwd: repo, env })
  execFileSync('git', ['update-index', '--add', '--cacheinfo', '100644', blob, file], { cwd: repo, env })
  const tree = execFileSync('git', ['write-tree'], { cwd: repo, env, encoding: 'utf8' }).trim()
  rmSync(index, { force: true })
  return git('commit-tree', tree, '-p', parent, '-m', `set ${file}`)
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'gitbranch-')))
  repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'app.txt'), 'one\n')
  git('add', 'app.txt')
  git('commit', '-q', '-m', 'init')
  git('branch', 'proj/x')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('advanceBranch', () => {
  it('moves a branch no worktree holds', async () => {
    const before = (await branchOid(repo, 'proj/x'))!
    const after = commitOnto(before, 'app.txt', 'two\n')

    expect(await advanceBranch(repo, 'proj/x', { before, after, message: 'advance' })).toEqual({ ok: true, worktree: null })
    expect(await branchOid(repo, 'proj/x')).toBe(after)
  })

  it('moves a clean worktree holding the branch along with it', async () => {
    const wt = join(root, 'wt')
    git('worktree', 'add', '-q', wt, 'proj/x')
    expect(await worktreeOf(repo, 'proj/x')).toBe(wt)
    const before = (await branchOid(repo, 'proj/x'))!
    const after = commitOnto(before, 'app.txt', 'two\n')

    expect(await advanceBranch(repo, 'proj/x', { before, after, message: 'advance' })).toEqual({ ok: true, worktree: wt })
    expect(gitIn(wt, 'rev-parse', 'HEAD')).toBe(after)
    expect(readFileSync(join(wt, 'app.txt'), 'utf8')).toBe('two\n')
    expect(await worktreeIsClean(wt)).toBe(true)
  })

  it('refuses a dirty worktree holding the branch, with nothing moved', async () => {
    const wt = join(root, 'wt')
    git('worktree', 'add', '-q', wt, 'proj/x')
    writeFileSync(join(wt, 'scratch.txt'), 'half-edited\n')
    const before = (await branchOid(repo, 'proj/x'))!
    const after = commitOnto(before, 'app.txt', 'two\n')

    expect(await advanceBranch(repo, 'proj/x', { before, after, message: 'advance' })).toEqual({ ok: false, reason: 'dirty-worktree', worktree: wt })
    expect(await branchOid(repo, 'proj/x')).toBe(before)
    expect(readFileSync(join(wt, 'scratch.txt'), 'utf8')).toBe('half-edited\n')
  })

  it('throws when the branch moved since the caller looked, and leaves it where it went', async () => {
    const before = (await branchOid(repo, 'proj/x'))!
    const theirs = commitOnto(before, 'app.txt', 'theirs\n')
    git('update-ref', 'refs/heads/proj/x', theirs)
    const after = commitOnto(before, 'app.txt', 'ours\n')

    await expect(advanceBranch(repo, 'proj/x', { before, after, message: 'advance' })).rejects.toThrow()
    expect(await branchOid(repo, 'proj/x')).toBe(theirs)
  })
})
