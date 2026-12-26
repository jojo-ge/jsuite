/**
 * The files a branch changes, read from git on the host: what `lint-fix`
 * lints when it is given no paths. They are the diff from a base to the working tree —
 * committed, staged and unstaged alike — plus the untracked files git does not
 * ignore. The base is the merge base with the default branch, or with the
 * `--since` ref. A merge base never gives a smaller diff than the ref itself,
 * so a ticket stacked on an integration branch is read wider, never narrower.
 *
 * Any git failure is a result, not a throw, which the caller prints. A sandbox's `app` container has no gitdir, so the scan refuses to
 * run inside a container at all.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

/** One changed path, or a rename or copy with both of its paths. */
export type ChangedFile = string | { from: string, to: string }

export interface GitResult {
  status: number | null
  stdout: string
  stderr: string
}

/** Runs one git command. Injected so the spec needs no repository. */
export type Git = (args: readonly string[]) => GitResult

export type ChangeScan =
  | {
    ok: true
    /** The checked-out branch, or null on a detached HEAD. */
    branch: string | null
    /**
     * On a detached HEAD, the branches whose tip HEAD is: local ones, and
     * `origin`'s with the remote prefix dropped. Empty on a branch, which
     * names itself. A review or merge worktree checks an integration tip out
     * detached, and still needs to know which branch's tip it is.
     */
    tipOf: string[]
    defaultBranch: string
    /** The ref the merge base was taken with: the default branch or `--since`. */
    baseRef: string
    /** The merge-base commit. */
    base: string
    files: ChangedFile[]
  }
  | { ok: false, error: string }

export class GitFailure extends Error {}

function run(git: Git, args: readonly string[]): string {
  const res = git(args)
  if (res.status !== 0) {
    const why = res.stderr.trim().split('\n')[0] || `exit ${res.status ?? 'by signal'}`
    throw new GitFailure(`git ${args.join(' ')}: ${why}`)
  }
  return res.stdout
}

function succeeds(git: Git, args: readonly string[]): boolean {
  return git(args).status === 0
}

/** A git failure inside `scan` is its result: the one place a `GitFailure` becomes a `ChangeScan`. */
function failureAsResult(scan: () => ChangeScan): ChangeScan {
  try {
    return scan()
  }
  catch (err) {
    if (err instanceof GitFailure)
      return { ok: false, error: err.message }
    throw err
  }
}

/**
 * Pure. Reads `git diff --name-status -z`. A rename or a copy carries two
 * paths, and both are kept.
 */
export function parseNameStatus(out: string): ChangedFile[] {
  const fields = out.split('\0')
  if (fields.at(-1) === '')
    fields.pop()
  const files: ChangedFile[] = []
  for (let i = 0; i < fields.length; i++) {
    const status = fields[i]!
    if (/^[RC]\d*$/.test(status)) {
      const from = fields[++i]
      const to = fields[++i]
      if (from === undefined || to === undefined)
        throw new GitFailure(`git diff --name-status: a ${status} row is missing a path`)
      files.push({ from, to })
    }
    else if (/^[ADMTUX]$/.test(status)) {
      const file = fields[++i]
      if (file === undefined)
        throw new GitFailure(`git diff --name-status: a ${status} row is missing its path`)
      files.push(file)
    }
    else {
      throw new GitFailure(`git diff --name-status: unknown status "${status}"`)
    }
  }
  return files
}

/** Pure. Reads a `-z` path list. */
export function parsePathList(out: string): string[] {
  return out.split('\0').filter(Boolean)
}

/**
 * The default branch: what `origin/HEAD` points at, else a local `master`,
 * else a local `main`. The merge base is taken with the local branch when one
 * exists — it can lag the remote, which only widens the diff.
 */
export function defaultBranchOf(git: Git): { name: string, ref: string } {
  const remoteHead = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const fromRemote = remoteHead.status === 0 ? remoteHead.stdout.trim().replace(/^origin\//, '') : ''
  for (const name of [fromRemote, 'master', 'main'].filter(Boolean)) {
    if (succeeds(git, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]))
      return { name, ref: name }
    if (name === fromRemote && succeeds(git, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]))
      return { name, ref: `origin/${name}` }
  }
  throw new GitFailure('no default branch: origin/HEAD is unset and there is no master or main')
}

const LOCAL_HEADS = 'refs/heads/'
const ORIGIN_HEADS = 'refs/remotes/origin/'

/** Pure. Reads `git for-each-ref --format=%(refname)` into branch names, deduplicated, in order. */
export function parseTipRefs(out: string): string[] {
  const names = out.split('\n').map(line => line.trim()).flatMap((ref) => {
    if (ref.startsWith(LOCAL_HEADS))
      return [ref.slice(LOCAL_HEADS.length)]
    if (ref.startsWith(ORIGIN_HEADS) && ref !== `${ORIGIN_HEADS}HEAD`)
      return [ref.slice(ORIGIN_HEADS.length)]
    return []
  })
  return [...new Set(names)]
}

/** Reads the changed files through `git`, which must run at the repository's top level. */
export function scanChanges(git: Git, options: { since?: string } = {}): ChangeScan {
  return failureAsResult(() => {
    const head = run(git, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    const branch = head === 'HEAD' ? null : head
    const tipOf = branch === null
      ? parseTipRefs(run(git, ['for-each-ref', '--points-at', 'HEAD', '--format=%(refname)', LOCAL_HEADS, ORIGIN_HEADS]))
      : []
    const defaultBranch = defaultBranchOf(git)
    const baseRef = options.since ?? defaultBranch.ref
    const base = run(git, ['merge-base', baseRef, 'HEAD']).trim()
    const diff = run(git, ['diff', '--name-status', '-z', '--find-renames', '--no-ext-diff', base])
    const untracked = run(git, ['ls-files', '-z', '--others', '--exclude-standard'])
    return {
      ok: true,
      branch,
      tipOf,
      defaultBranch: defaultBranch.name,
      baseRef,
      base,
      files: [...parseNameStatus(diff), ...parsePathList(untracked)],
    }
  })
}

/**
 * The scan at the top level of the repository that holds `dir`. `at` gives
 * git in a folder. A folder outside any repository is a git failure like the
 * rest.
 */
export function scanRepositoryOf(dir: string, at: (cwd: string) => Git, options: { since?: string } = {}): ChangeScan {
  return failureAsResult(() => {
    const top = run(at(dir), ['rev-parse', '--show-toplevel']).trim()
    return scanChanges(at(top), options)
  })
}

/** Git on the host, at the top level of the repository that holds `dir`. */
export function hostChanges(dir: string, options: { since?: string } = {}): ChangeScan {
  if (fs.existsSync('/.dockerenv'))
    return { ok: false, error: 'this runs inside a container, where git has no repository' }
  return scanRepositoryOf(dir, cwd => (args) => {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (res.error)
      return { status: null, stdout: '', stderr: res.error.message }
    return { status: res.status, stdout: res.stdout, stderr: res.stderr }
  }, options)
}
