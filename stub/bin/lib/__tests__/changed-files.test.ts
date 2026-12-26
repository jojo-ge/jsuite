import type { Git, GitResult } from '../changed-files.js'
import { describe, expect, it } from 'vitest'
import { defaultBranchOf, parseNameStatus, parsePathList, parseTipRefs, scanChanges, scanRepositoryOf } from '../changed-files.js'

const ok = (stdout = ''): GitResult => ({ status: 0, stdout, stderr: '' })
const no = (stderr = ''): GitResult => ({ status: 1, stdout: '', stderr })

/** A git that answers by the joined argument list; anything unlisted fails. */
function fakeGit(answers: Record<string, GitResult>): Git & { calls: string[] } {
  const calls: string[] = []
  const git = ((args: readonly string[]) => {
    const key = args.join(' ')
    calls.push(key)
    return answers[key] ?? no(`fatal: unexpected ${key}`)
  }) as Git & { calls: string[] }
  git.calls = calls
  return git
}

const BRANCH = 'rev-parse --abbrev-ref HEAD'
const ORIGIN_HEAD = 'symbolic-ref --quiet --short refs/remotes/origin/HEAD'
const DIFF = (base: string) => `diff --name-status -z --find-renames --no-ext-diff ${base}`
const UNTRACKED = 'ls-files -z --others --exclude-standard'
const TIPS = 'for-each-ref --points-at HEAD --format=%(refname) refs/heads/ refs/remotes/origin/'

function repo(overrides: Record<string, GitResult> = {}) {
  return fakeGit({
    [BRANCH]: ok('tick/t-1-x\n'),
    [ORIGIN_HEAD]: ok('origin/master\n'),
    'rev-parse --verify --quiet refs/heads/master': ok('abc\n'),
    'merge-base master HEAD': ok('base123\n'),
    [DIFF('base123')]: ok('M\0server/a.ts\0R100\0app/old.vue\0app/new.vue\0D\0docs/gone.md\0'),
    [UNTRACKED]: ok('bin/new.ts\0'),
    ...overrides,
  })
}

describe('parseNameStatus', () => {
  it('reads one path per plain row and two per rename or copy', () => {
    expect(parseNameStatus('A\0a.ts\0M\0b.ts\0D\0c.ts\0T\0d\0R087\0e\0f\0C100\0g\0h\0')).toEqual([
      'a.ts',
      'b.ts',
      'c.ts',
      'd',
      { from: 'e', to: 'f' },
      { from: 'g', to: 'h' },
    ])
  })

  it('keeps paths with spaces and newlines whole', () => {
    expect(parseNameStatus('M\0a b/c\nd.ts\0')).toEqual(['a b/c\nd.ts'])
  })

  it('reads an empty diff as no files', () => {
    expect(parseNameStatus('')).toEqual([])
  })

  it('refuses a status it does not know, and a row cut short', () => {
    expect(() => parseNameStatus('Q\0a\0')).toThrow(/unknown status "Q"/)
    expect(() => parseNameStatus('R100\0a\0')).toThrow(/R100 row is missing a path/)
    expect(() => parseNameStatus('M\0')).toThrow(/M row is missing its path/)
  })
})

describe('parsePathList', () => {
  it('splits on NUL and drops the trailing empty field', () => {
    expect(parsePathList('a\0b c\0')).toEqual(['a', 'b c'])
    expect(parsePathList('')).toEqual([])
  })
})

describe('parseTipRefs', () => {
  it('names local and origin branches once each, and drops origin/HEAD and other refs', () => {
    expect(parseTipRefs('refs/heads/proj/p-18-x\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/proj/p-18-x\nrefs/remotes/origin/master\nrefs/remotes/fork/main\nrefs/tags/v1\n'))
      .toEqual(['proj/p-18-x', 'master'])
  })

  it('reads no refs as no branches', () => {
    expect(parseTipRefs('')).toEqual([])
  })
})

describe('defaultBranchOf', () => {
  it('follows origin/HEAD to the local branch', () => {
    const git = fakeGit({ [ORIGIN_HEAD]: ok('origin/trunk\n'), 'rev-parse --verify --quiet refs/heads/trunk': ok() })
    expect(defaultBranchOf(git)).toEqual({ name: 'trunk', ref: 'trunk' })
  })

  it('takes the remote branch when there is no local one', () => {
    const git = fakeGit({ [ORIGIN_HEAD]: ok('origin/trunk\n'), 'rev-parse --verify --quiet refs/remotes/origin/trunk': ok() })
    expect(defaultBranchOf(git)).toEqual({ name: 'trunk', ref: 'origin/trunk' })
  })

  it('falls back to master, then main, with no origin/HEAD', () => {
    expect(defaultBranchOf(fakeGit({ 'rev-parse --verify --quiet refs/heads/master': ok() }))).toEqual({ name: 'master', ref: 'master' })
    expect(defaultBranchOf(fakeGit({ 'rev-parse --verify --quiet refs/heads/main': ok() }))).toEqual({ name: 'main', ref: 'main' })
  })

  it('fails with no candidate', () => {
    expect(() => defaultBranchOf(fakeGit({}))).toThrow(/no default branch/)
  })
})

describe('scanChanges', () => {
  it('diffs the working tree against the merge base with the default branch, plus untracked files', () => {
    expect(scanChanges(repo())).toEqual({
      ok: true,
      branch: 'tick/t-1-x',
      tipOf: [],
      defaultBranch: 'master',
      baseRef: 'master',
      base: 'base123',
      files: ['server/a.ts', { from: 'app/old.vue', to: 'app/new.vue' }, 'docs/gone.md', 'bin/new.ts'],
    })
  })

  it('takes the merge base with --since instead', () => {
    const git = repo({ 'merge-base proj/p-1 HEAD': ok('since456\n'), [DIFF('since456')]: ok('M\0app/x.vue\0'), [UNTRACKED]: ok() })
    expect(scanChanges(git, { since: 'proj/p-1' })).toMatchObject({ ok: true, baseRef: 'proj/p-1', base: 'since456', files: ['app/x.vue'] })
  })

  it('reads a detached HEAD as no branch, with the branches whose tip it is', () => {
    const git = repo({ [BRANCH]: ok('HEAD\n'), [TIPS]: ok('refs/heads/proj/p-18-x\nrefs/remotes/origin/master\n') })
    expect(scanChanges(git)).toMatchObject({ ok: true, branch: null, tipOf: ['proj/p-18-x', 'master'] })
  })

  it('asks for tips only on a detached HEAD', () => {
    const git = repo()
    scanChanges(git)
    expect(git.calls).not.toContain(TIPS)
  })

  it('returns a failed tip read as a git failure', () => {
    expect(scanChanges(repo({ [BRANCH]: ok('HEAD\n'), [TIPS]: no('fatal: bad') }))).toEqual({ ok: false, error: `git ${TIPS}: fatal: bad` })
  })

  it('returns a git failure with the command and its first stderr line, never a throw', () => {
    expect(scanChanges(repo({ 'merge-base master HEAD': no('fatal: Not a valid object name master\nmore') }))).toEqual({
      ok: false,
      error: 'git merge-base master HEAD: fatal: Not a valid object name master',
    })
    expect(scanChanges(repo({ [UNTRACKED]: { status: null, stdout: '', stderr: '' } }))).toEqual({
      ok: false,
      error: `git ${UNTRACKED}: exit by signal`,
    })
  })

  it('returns an unreadable diff as a git failure', () => {
    expect(scanChanges(repo({ [DIFF('base123')]: ok('Q\0a\0') }))).toMatchObject({ ok: false, error: expect.stringMatching(/unknown status/) })
  })
})

describe('scanRepositoryOf', () => {
  const TOP = 'rev-parse --show-toplevel'

  it('scans at the top level of the repository that holds the folder', () => {
    const folders: string[] = []
    const scan = scanRepositoryOf('/repo/bin/lib', (cwd) => {
      folders.push(cwd)
      return cwd === '/repo' ? repo() : fakeGit({ [TOP]: ok('/repo\n') })
    })
    expect(scan).toMatchObject({ ok: true, branch: 'tick/t-1-x', base: 'base123' })
    expect(folders).toEqual(['/repo/bin/lib', '/repo'])
  })

  it('hands the scan its options', () => {
    const git = repo({ [TOP]: ok('/repo\n'), 'merge-base proj/p-1 HEAD': ok('since456\n'), [DIFF('since456')]: ok(), [UNTRACKED]: ok() })
    expect(scanRepositoryOf('/repo', () => git, { since: 'proj/p-1' })).toMatchObject({ ok: true, baseRef: 'proj/p-1', base: 'since456' })
  })

  it('returns a folder outside any repository as a git failure, worded as every other one', () => {
    // The same wording as a failure inside the scan, from the same place.
    expect(scanRepositoryOf('/tmp', () => fakeGit({ [TOP]: no('fatal: not a git repository (or any of the parent directories): .git\nmore') }))).toEqual({
      ok: false,
      error: `git ${TOP}: fatal: not a git repository (or any of the parent directories): .git`,
    })
    expect(scanRepositoryOf('/tmp', () => fakeGit({ [TOP]: { status: null, stdout: '', stderr: '' } }))).toEqual({
      ok: false,
      error: `git ${TOP}: exit by signal`,
    })
  })
})
