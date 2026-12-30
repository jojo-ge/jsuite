// Commit files onto a branch without checking it out: git plumbing in the
// main clone (a throwaway index, hash-object, write-tree, commit-tree, then a
// branch moved by advanceBranch, server/utils/gitBranch.ts). A plan's
// readying step commits its ADRs onto each first build's integration branch
// this way — the branch is checked out nowhere yet, or only in a clean
// worktree, which is moved along with it (as Sync from upstream does).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { advanceBranch, branchOid, runGit as git, tryRunGit as tryGit } from './gitBranch'

const errText = (err: any) => String(err?.stderr || err?.statusMessage || err?.message || err).trim().slice(0, 300)

export type BranchCommitOutcome =
  | {
      ok: true
      /** The new commit; '' when every file was on the branch already, as given. */
      commit: string
      /** The files the commit added or changed. */
      written: string[]
      /** The files already on the branch with exactly this content. */
      unchanged: string[]
      /** The worktree moved along with the branch, if one holds it. */
      worktree: string | null
    }
  | { ok: false; reason: 'missing' | 'exists' | 'dirty-worktree' | 'failed'; detail: string }

export interface BranchFile {
  path: string
  content: string
  /** Take the place of what the branch holds at this path, instead of clashing with it. */
  replace?: boolean
}

/** Which of `files` are on the branch at `oid` already, as given, and which with other content. */
async function filesAgainstBranch(repo: string, oid: string, files: readonly BranchFile[]) {
  const written: string[] = []
  const unchanged: string[] = []
  const clashes: string[] = []
  for (const f of files) {
    const current = await tryGit(repo, ['cat-file', 'blob', `${oid}:${f.path}`])
    if (current === null) written.push(f.path)
    else if (current === f.content) unchanged.push(f.path)
    else if (f.replace) written.push(f.path)
    else clashes.push(f.path)
  }
  return { written, unchanged, clashes }
}

/**
 * The paths of `files` already on `branch` with other content — what
 * commitFilesOnBranch would refuse. [] for a branch not in the clone (the
 * commit says so itself). Lets a caller committing onto several branches
 * refuse before it writes onto any.
 */
export async function branchFileClashes(repo: string, branch: string, files: readonly BranchFile[]): Promise<string[]> {
  const oid = await branchOid(repo, branch)
  return oid ? (await filesAgainstBranch(repo, oid, files)).clashes : []
}

/** The content of `path` on `branch`, or null when the branch or the file isn't there. */
export async function branchFile(repo: string, branch: string, path: string): Promise<string | null> {
  return tryGit(repo, ['cat-file', 'blob', `refs/heads/${branch}:${path}`])
}

/**
 * Add `files` to `branch` in one commit. A file already on the branch with
 * other content is refused (reason `exists`) — nothing is overwritten but a
 * file sent with `replace`; one with the same content is left alone, so a
 * retry is a no-op. A worktree holding the branch must be clean, and is reset
 * to the new commit.
 */
export async function commitFilesOnBranch(
  repo: string,
  branch: string,
  files: readonly BranchFile[],
  message: string,
): Promise<BranchCommitOutcome> {
  const before = await branchOid(repo, branch)
  if (!before) return { ok: false, reason: 'missing', detail: `${branch} is not in this clone` }

  const { written, unchanged, clashes } = await filesAgainstBranch(repo, before, files)
  if (clashes.length) return { ok: false, reason: 'exists', detail: `already on ${branch} with other content: ${clashes.join(', ')}` }
  if (!written.length) return { ok: true, commit: '', written, unchanged, worktree: null }

  const scratch = mkdtempSync(join(tmpdir(), 'jticket-commit-'))
  try {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') }
    await git(repo, ['read-tree', before], env)
    const byPath = new Map(files.map((f) => [f.path, f.content]))
    for (const [i, path] of written.entries()) {
      const tmp = join(scratch, `blob-${i}`)
      writeFileSync(tmp, byPath.get(path)!)
      const oid = (await git(repo, ['hash-object', '-w', tmp])).trim()
      await git(repo, ['update-index', '--add', '--cacheinfo', '100644', oid, path], env)
    }
    const tree = (await git(repo, ['write-tree'], env)).trim()
    const commit = (await git(repo, ['commit-tree', tree, '-p', before, '-m', message])).trim()
    const moved = await advanceBranch(repo, branch, { before, after: commit, message })
    if (!moved.ok) return { ok: false, reason: moved.reason, detail: `${branch} is checked out in ${moved.worktree} with uncommitted changes` }
    return { ok: true, commit, written, unchanged, worktree: moved.worktree }
  } catch (err) {
    return { ok: false, reason: 'failed', detail: errText(err) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** Push `branch` to origin as it is (a fast-forward of what the cut pushed). Never throws. */
export async function pushBranch(repo: string, branch: string): Promise<{ ok: boolean; why: string }> {
  try {
    await git(repo, ['push', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`])
    return { ok: true, why: '' }
  } catch (err) {
    return { ok: false, why: `the push to origin failed: ${errText(err)}` }
  }
}
