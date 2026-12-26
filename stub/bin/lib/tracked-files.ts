import { execFileSync } from 'node:child_process'

/**
 * What git tracks in `repoRoot`, repo-relative and POSIX-separated. `-z`
 * because a filename may contain anything but NUL, and git quotes the unusual
 * ones on the newline-separated form.
 *
 * The guards judge this list and nothing else.
 * A walk of the directory judges whatever happens to be on one machine's disk
 * instead, build output included.
 *
 * Host-only in practice: `bin/check` calls it there. Inside a sandbox's
 * container the worktree's `.git` is a pointer into a checkout that is not
 * mounted, so git cannot answer.
 */
export function listTrackedFiles(repoRoot: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return out.split('\0').filter(Boolean)
}
