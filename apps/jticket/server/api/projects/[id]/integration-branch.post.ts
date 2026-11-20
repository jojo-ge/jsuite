// Cut the project's integration branch: an EMPTY branch off its base — the
// repo's default branch, or the integration branch of the build it stacks on
// (identical to it at creation) — pushed to origin so the project's PRs
// can target it. The branch name is recorded on the project, which is what
// makes GET /api/projects/:id/github able to find the project's PRs.
//
// Idempotent: if the branch already exists locally or on origin it is adopted
// (recorded on the project) rather than re-cut, so a re-click after a partial
// failure — or wiring up a branch you cut by hand — does the right thing.
//
// Body: { branch?: string, base?: string, connect?: boolean }  (all optional)
//   branch  — defaults to 'proj/<KEY>-<title-slug>'
//   base    — defaults to the repo's default branch; another build's
//             integration branch stacks this project on it. Recorded as
//             project.integrationBase ('' = default) — see app/utils/stacking.ts
//   connect — also dispatch the 'worktree:connect' session, which checks the
//             branch out where the codebase's worktree guide and the project's
//             variables say (server/utils/cutConnect.ts). Left out, a project
//             with variables connects and one without doesn't. It never fails
//             the cut: the answer's `connect` is { dispatched, why, agent }.
import { diffTabUrl } from '../../../../app/utils/diffTarget'
import { normalizeBase } from '../../../../app/utils/stacking'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<{ branch?: string; base?: string; connect?: boolean }>(event)
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const path = resolveRepoDir(project.repo)
  const previousBranch = project.integrationBranch.trim()
  const branch = (body?.branch ?? '').trim() || project.integrationBranch.trim() || suggestBranchName(project)
  if (!isSafeRef(branch)) throw createError({ statusCode: 400, statusMessage: `not a usable branch name: ${branch}` })

  const ctx = await repoContext(path)
  const base = (body?.base ?? '').trim() || ctx.defaultBranch
  if (!isSafeRef(base)) throw createError({ statusCode: 400, statusMessage: `not a usable base: ${base}` })
  if (base === branch) throw createError({ statusCode: 400, statusMessage: `a branch cannot be its own base: ${base}` })

  const hadLocal = await localBranchExists(path, branch)
  const hadRemote = await remoteBranchExists(path, branch)

  if (!hadLocal && !hadRemote) {
    // Cut from origin's tip of the base, not whatever the local checkout has
    // lying around — an integration branch that starts behind main is a lie.
    // A failed fetch is survivable (offline, no remote): fall back to the
    // local base ref below.
    await tryFetch(path, base)
    const startPoint = (await remoteRefExists(path, base)) ? `refs/remotes/origin/${base}` : base
    await run('git', ['branch', branch, startPoint], path)
  }
  if (!hadRemote) {
    await run('git', ['push', '--set-upstream', 'origin', `${branch}:${branch}`], path)
  }

  project.integrationBranch = branch
  // The base is what the roll-up PR targets and every "this project's work"
  // diff measures from ('' = the default branch). Recorded when cut, or when
  // the caller names one; adopting a branch with no base given keeps what was
  // recorded for that same branch, else resets to the default.
  if (body?.base?.trim() || !hadLocal && !hadRemote) project.integrationBase = normalizeBase(base, ctx.defaultBranch)
  else if (branch !== previousBranch) project.integrationBase = ''
  project.updatedAt = now()
  saveStore(store)
  // The branch may be on origin now: the GitHub panel must not answer from
  // what it held before the push.
  forgetRepoGithub(path)

  // The cut put the branch nowhere; where it lives is the connect session's job.
  const connect = await connectAfterCut(store, project, typeof body?.connect === 'boolean' ? body.connect : undefined)

  return {
    branch,
    base,
    // What actually happened, so the UI can say "created" vs "adopted".
    created: !hadLocal && !hadRemote,
    pushed: !hadRemote,
    adopted: hadLocal || hadRemote,
    diffUrl: diffTabUrl(project.key),
    githubUrl: ctx.slug ? `https://github.com/${ctx.slug}/tree/${encodeURIComponent(branch)}` : null,
    connect,
  }
})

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
