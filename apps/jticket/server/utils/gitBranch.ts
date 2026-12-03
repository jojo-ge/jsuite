// Moving a branch by git plumbing — the one copy of it.
//
// Three writers move a branch without checking it out: a local PR merge
// (localPrs.ts), Sync from upstream (integrationSync.ts) and a commit of files
// onto a branch (branchCommit.ts). Each computes the commit the branch should
// point at by its own plumbing — merge-tree, commit-tree, a throwaway index —
// which writes loose objects only. Moving the branch there is this file's
// `advanceBranch`: a worktree holding the branch must be clean, the ref moves
// guarded by its old oid, and that worktree is reset onto the new tip so files
// and ref agree. A fix to that seam is made here once.
//
// `runGit` / `tryRunGit` are the shared runner: execFile (never a shell), the
// sandbox's command check first, stdout as text.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { assertCommandAllowed } from './sandbox'

const pExecFile = promisify(execFile)

/** Run git in `cwd` and answer its stdout; throws execFile's error (code, stdout, stderr) on a non-zero exit. */
export async function runGit(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  assertCommandAllowed('git', args, cwd)
  const { stdout } = await pExecFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env })
  return stdout
}

/** runGit, with any failure answered as null. */
export async function tryRunGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await runGit(cwd, args)
  } catch {
    return null
  }
}

/** The oid of a local branch tip, or null when the branch doesn't exist. */
export async function branchOid(path: string, branch: string): Promise<string | null> {
  const out = await tryRunGit(path, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
  return (out ?? '').trim() || null
}

/** The directory of the worktree that has `branch` checked out, or null. */
export async function worktreeOf(path: string, branch: string): Promise<string | null> {
  const out = await tryRunGit(path, ['worktree', 'list', '--porcelain'])
  if (!out) return null
  let dir: string | null = null
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice('worktree '.length).trim()
    else if (line === `branch refs/heads/${branch}` && dir) return dir
  }
  return null
}

/** Whether a worktree has nothing uncommitted (untracked files count). false when git can't say. */
export async function worktreeIsClean(dir: string): Promise<boolean> {
  const out = await tryRunGit(dir, ['status', '--porcelain'])
  return out !== null && !out.trim()
}

export type AdvanceOutcome =
  | {
      ok: true
      /** The worktree holding the branch, reset onto `after` — null when none holds it. */
      worktree: string | null
    }
  | { ok: false; reason: 'dirty-worktree'; worktree: string }

/**
 * Move `branch` from `before` to `after` (a commit already made). A worktree
 * holding the branch must be clean — a dirty one refuses with nothing moved —
 * and is reset onto `after` once the ref has moved. The ref update is guarded
 * by `before`: when the branch moved since the caller looked, git refuses and
 * this throws rather than drop whatever moved it.
 *
 * The clean check sits right before the ref update, so the window in which
 * someone could dirty the worktree is as short as it can be without a lock.
 */
export async function advanceBranch(
  repo: string,
  branch: string,
  opts: { before: string; after: string; message: string },
): Promise<AdvanceOutcome> {
  const worktree = await worktreeOf(repo, branch)
  if (worktree && !(await worktreeIsClean(worktree))) return { ok: false, reason: 'dirty-worktree', worktree }
  await runGit(repo, ['update-ref', '-m', opts.message, `refs/heads/${branch}`, opts.after, opts.before])
  // Verified clean above, so reset --hard loses nothing: files follow the ref.
  if (worktree) await runGit(worktree, ['reset', '--hard', '--quiet', opts.after])
  return { ok: true, worktree }
}
