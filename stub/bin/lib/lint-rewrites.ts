/**
 * `bin/check`'s lint step runs `eslint --fix`, and its rewrites used
 * to stay in the tree behind a green gate. That let a lint preset add two pnpm
 * settings nobody asked for to `pnpm-workspace.yaml` and reformat
 * `.gitleaks.toml` after the gate had started, so a supply-chain
 * setting could reach a commit unread.
 *
 * The fix stays — it is the quick way to a clean tree — but the gate fails when
 * it rewrites anything, and names the files. The check fingerprints every file
 * `git status` lists before the step and again after it: a path whose content
 * changed, appeared or left the list was rewritten during the step. A file the
 * session had already edited counts too when eslint changes it again. The
 * comparison is within one run, so a rerun after the session has read and kept
 * the rewrite (committed or not) passes.
 *
 * Host-only: git answers here and not in a sandbox's container. Anything else
 * that writes the tree while the step runs is reported as well, which is the
 * point: the gate judged a tree that was moving.
 */
import type { Git } from './changed-files.js'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Repo-relative path → sha256 of the working-tree file, or null when there is no file. */
export type DirtyTree = Map<string, string | null>

const isRenameOrCopy = (code: string) => code === 'R' || code === 'C'

/**
 * The paths in `git status --porcelain=v1 -z` output. A rename or copy entry
 * carries its source as the next NUL-separated field, which is skipped: the
 * source is gone from the working tree. The code sits in either column: the
 * index (`R `, `RM`) for a staged rename, the worktree (` R`) for one git sees
 * only in the working tree, as after `mv a b && git add -N b`.
 */
export function parseStatusPaths(out: string): string[] {
  const fields = out.split('\0')
  const paths: string[] = []
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!
    if (field === '')
      continue
    if (field.length < 4 || field[2] !== ' ')
      throw new Error(`git status: cannot read the entry ${JSON.stringify(field)}`)
    paths.push(field.slice(3))
    if (isRenameOrCopy(field[0]!) || isRenameOrCopy(field[1]!))
      i++
  }
  return paths
}

const STATUS_ARGS = ['status', '--porcelain=v1', '-z', '--untracked-files=all'] as const

function fingerprint(file: string): string | null {
  try {
    if (!statSync(file).isFile())
      return null
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  }
  catch {
    return null
  }
}

/** Git on the host, in `cwd`. */
export function hostGit(cwd: string): Git {
  return (args) => {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (res.error)
      return { status: null, stdout: '', stderr: res.error.message }
    return { status: res.status, stdout: res.stdout, stderr: res.stderr }
  }
}

/** Fingerprint every file git lists as changed or untracked in `root`. Throws when git fails. */
export function snapshotDirtyFiles(root: string, git: Git): DirtyTree {
  const res = git(STATUS_ARGS)
  if (res.status !== 0)
    throw new Error(`git ${STATUS_ARGS.join(' ')} failed: ${res.stderr.trim() || `exit ${res.status}`}`)
  return new Map(parseStatusPaths(res.stdout).map(path => [path, fingerprint(join(root, path))]))
}

/** The paths whose content differs between two snapshots, sorted. */
export function rewrittenFiles(before: DirtyTree, after: DirtyTree): string[] {
  const changed = new Set<string>()
  for (const [path, hash] of after) {
    if (!before.has(path) || before.get(path) !== hash)
      changed.add(path)
  }
  for (const path of before.keys()) {
    if (!after.has(path))
      changed.add(path)
  }
  return [...changed].sort()
}

/** What `bin/check` prints when the lint step rewrote files. */
export function lintRewriteMessage(files: readonly string[]): string {
  return [
    `eslint --fix rewrote ${files.length === 1 ? 'a file' : `${files.length} files`} during the check:`,
    ...files.map(file => `    ${file}`),
    '  Read each rewrite (git diff -- <file>), keep or revert it, then run bin/check again.',
    '  A rewrite of a config file (pnpm-workspace.yaml, .gitleaks.toml, …) is a change to review, not a format fix.',
  ].join('\n')
}

export interface LintStepResult {
  /** The exit code `bin/check` takes from the step: the linter's when it failed, else 1 when it rewrote files. */
  status: number
  rewritten: string[]
}

/**
 * Run `lint` between two snapshots. The rewrites are read even when the linter
 * fails, since `--fix` writes the fixable problems before it reports the rest.
 */
export function runLintStep(snapshot: () => DirtyTree, lint: () => number): LintStepResult {
  const before = snapshot()
  const lintStatus = lint()
  const rewritten = rewrittenFiles(before, snapshot())
  return { status: lintStatus !== 0 ? lintStatus : rewritten.length > 0 ? 1 : 0, rewritten }
}
