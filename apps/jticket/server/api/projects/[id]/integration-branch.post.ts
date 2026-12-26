// Cut the project's integration branch: an EMPTY branch off its base — the
// repo's default branch, or the integration branch of the build it stacks on
// (identical to it at creation) — pushed to origin so the project's PRs
// can target it; a codebase with no origin gets it locally only, the answer's
// `pushWhy` saying so. The branch name is recorded on the project, which is what
// makes GET /api/projects/:id/github able to find the project's PRs.
//
// Idempotent: if the branch already exists locally or on origin it is adopted
// (recorded on the project) rather than re-cut, so a re-click after a partial
// failure — or wiring up a branch you cut by hand — does the right thing.
// The git work is server/utils/integrationCut.ts, shared with a plan's
// readying step.
//
// Body: { branch?: string, base?: string, connect?: boolean }  (all optional)
//   branch  — defaults to 'proj/<KEY>-<title-slug>'
//   base    — defaults to the repo's default branch; another build's
//             integration branch stacks this project on it. Recorded as
//             project.integrationBase ('' = default) — see app/utils/stacking.ts
//   connect — also dispatch the 'worktree:connect' session, which checks the
//             branch out where the codebase's worktree guide and the project's
//             variables say (server/utils/cutConnect.ts). Left out, it
//             connects; only false skips it. It never fails the cut: the
//             answer's `connect` is { dispatched, why, agent }.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<{ branch?: string; base?: string; connect?: boolean }>(event)
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const { record, ...answer } = await cutIntegrationBranch(project, { branch: body?.branch, base: body?.base })
  applyCut(project, record, now())
  saveStore(store)

  // The cut put the branch nowhere; where it lives is the connect session's job.
  const connect = await connectAfterCut(store, project, typeof body?.connect === 'boolean' ? body.connect : undefined)

  return { ...answer, connect }
})
