// Commit files onto a branch without checking it out: git plumbing in the
// main clone (a throwaway index, hash-object, write-tree, commit-tree, then a
// ref update guarded by the old oid). A plan's readying step commits its ADRs
// onto the first build's integration branch this way — the branch is checked
// out nowhere yet, or only in a clean worktree, which is moved along with it
// (as Sync from upstream does, server/utils/integrationSync.ts).
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assertCommandAllowed } from './sandbox'
import { branchOid, worktreeOf } from './localPrs'

const pExecFile = promisify(execFile)

async function git(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  assertCommandAllowed('git', args, cwd)
  const { stdout } = await pExecFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env })
  return stdout
}

async function tryGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    return await git(cwd, args)
  } catch {
    return null
  }
}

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

/**
 * Add `files` to `branch` in one commit. A file already on the branch with
 * other content is refused (reason `exists`) — nothing is overwritten; one
 * with the same content is left alone, so a retry is a no-op. A worktree
 * holding the branch must be clean, and is reset to the new commit.
 */
export async function commitFilesOnBranch(
  repo: string,
  branch: string,
  files: ReadonlyArray<{ path: string; content: string }>,
  message: string,
): Promise<BranchCommitOutcome> {
  const before = await branchOid(repo, branch)
  if (!before) return { ok: false, reason: 'missing', detail: `${branch} is not in this clone` }

  const written: string[] = []
  const unchanged: string[] = []
  const clashes: string[] = []
  for (const f of files) {
    const current = await tryGit(repo, ['cat-file', 'blob', `${before}:${f.path}`])
    if (current === null) written.push(f.path)
    else if (current === f.content) unchanged.push(f.path)
    else clashes.push(f.path)
  }
  if (clashes.length) return { ok: false, reason: 'exists', detail: `already on ${branch} with other content: ${clashes.join(', ')}` }
  if (!written.length) return { ok: true, commit: '', written, unchanged, worktree: null }

  const worktree = await worktreeOf(repo, branch)
  if (worktree) {
    const status = await tryGit(worktree, ['status', '--porcelain'])
    if (status === null || status.trim()) return { ok: false, reason: 'dirty-worktree', detail: `${branch} is checked out in ${worktree} with uncommitted changes` }
  }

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
    // Guarded by the old oid: if the branch moved since we looked, fail rather
    // than drop whatever moved it.
    await git(repo, ['update-ref', '-m', message, `refs/heads/${branch}`, commit, before])
    if (worktree) await git(worktree, ['reset', '--hard', '--quiet', commit])
    return { ok: true, commit, written, unchanged, worktree }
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
