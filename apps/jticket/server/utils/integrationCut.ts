// Cut a project's integration branch: an EMPTY branch off its base — the
// repo's default branch, or the integration branch of the build it stacks on
// (identical to it at creation) — pushed to origin, when the codebase has one,
// so the project's PRs can target it. Shared by POST /api/projects/:id/integration-branch and a plan's
// readying step (server/utils/planReady.ts).
//
// Idempotent: a branch that already exists locally or on origin is adopted
// rather than re-cut. A codebase with no `origin` remote (a generated app has
// none by decision, DOC-304) is cut locally and not pushed: the answer's
// `pushWhy` says so, and the cut is otherwise the same. The git work happens
// here; what to record on the project is returned (`record`) for the caller to
// apply and save — the git takes seconds, and a caller that re-reads the store
// first never writes over what changed meanwhile.
import { diffTabUrl } from '../../app/utils/diffTarget'
import { normalizeBase } from '../../app/utils/stacking'
import { forgetRepoGithub, isSafeRef, localBranchExists, remoteBranchExists, repoContext, resolveRepoDir, run, suggestBranchName } from './github'
import type { Project } from './store'

export interface CutAnswer {
  branch: string
  base: string
  /** What actually happened, so a caller can say "created" vs "adopted". */
  created: boolean
  pushed: boolean
  /** Why the branch was not pushed ('' when it was): already on origin, or no origin to push to. */
  pushWhy: string
  adopted: boolean
  diffUrl: string
  githubUrl: string | null
  /** What to write on the project: its branch, and its base when it changes (undefined = keep). */
  record: { integrationBranch: string; integrationBase?: string }
}

export async function cutIntegrationBranch(project: Project, opts: { branch?: string; base?: string } = {}): Promise<CutAnswer> {
  const path = resolveRepoDir(project.repo)
  const previousBranch = project.integrationBranch.trim()
  const branch = (opts.branch ?? '').trim() || previousBranch || suggestBranchName(project)
  if (!isSafeRef(branch)) throw createError({ statusCode: 400, statusMessage: `not a usable branch name: ${branch}` })

  const ctx = await repoContext(path)
  const base = (opts.base ?? '').trim() || ctx.defaultBranch
  if (!isSafeRef(base)) throw createError({ statusCode: 400, statusMessage: `not a usable base: ${base}` })
  if (base === branch) throw createError({ statusCode: 400, statusMessage: `a branch cannot be its own base: ${base}` })

  const hadLocal = await localBranchExists(path, branch)
  const origin = await hasOrigin(path)
  const hadRemote = origin && (await remoteBranchExists(path, branch))

  if (!hadLocal && !hadRemote) {
    // Cut from origin's tip of the base, not whatever the local checkout has
    // lying around — an integration branch that starts behind main is a lie.
    // A failed fetch is survivable (offline, no remote): fall back to the
    // local base ref below.
    if (origin) await tryFetch(path, base)
    const startPoint = origin && (await remoteRefExists(path, base)) ? `refs/remotes/origin/${base}` : base
    await run('git', ['branch', branch, startPoint], path)
  }
  const pushed = origin && !hadRemote
  if (pushed) {
    await run('git', ['push', '--set-upstream', 'origin', `${branch}:${branch}`], path)
  }

  // The base is what the roll-up PR targets and every "this project's work"
  // diff measures from ('' = the default branch). Recorded when cut, or when
  // the caller names one; adopting a branch with no base given keeps what was
  // recorded for that same branch, else resets to the default.
  const record: CutAnswer['record'] = { integrationBranch: branch }
  if (opts.base?.trim() || (!hadLocal && !hadRemote)) record.integrationBase = normalizeBase(base, ctx.defaultBranch)
  else if (branch !== previousBranch) record.integrationBase = ''

  // The branch may be on origin now: the GitHub panel must not answer from
  // what it held before the push.
  if (pushed) forgetRepoGithub(path)

  return {
    branch,
    base,
    created: !hadLocal && !hadRemote,
    pushed,
    pushWhy: pushed ? '' : origin ? ALREADY_ON_ORIGIN_WHY : NO_ORIGIN_WHY,
    adopted: hadLocal || hadRemote,
    diffUrl: diffTabUrl(project.key),
    githubUrl: ctx.slug ? `https://github.com/${ctx.slug}/tree/${encodeURIComponent(branch)}` : null,
    record,
  }
}

/** Write a cut's record onto the project (the caller saves). */
export function applyCut(project: Project, record: CutAnswer['record'], at: string) {
  project.integrationBranch = record.integrationBranch
  if (record.integrationBase !== undefined) project.integrationBase = record.integrationBase
  project.updatedAt = at
}

// Why a cut pushed nothing: there is no origin, or the branch is on it already.
export const NO_ORIGIN_WHY = 'this codebase has no origin remote, so the branch was made locally only'
export const ALREADY_ON_ORIGIN_WHY = 'it is already on origin'

/** Whether the repo has an `origin` remote to fetch from and push to. */
async function hasOrigin(path: string): Promise<boolean> {
  try {
    return !!(await run('git', ['remote', 'get-url', 'origin'], path)).trim()
  } catch {
    return false
  }
}

async function tryFetch(path: string, base: string): Promise<void> {
  try {
    await run('git', ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], path)
  } catch { /* offline or no origin — the local base ref will have to do */ }
}

async function remoteRefExists(path: string, base: string): Promise<boolean> {
  try {
    const out = await run('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`], path)
    return !!out.trim()
  } catch {
    return false
  }
}
