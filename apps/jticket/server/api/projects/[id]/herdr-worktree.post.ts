// Dispatch the integration branch's connect prompt into Herdr: a single-pane
// 'PROJ-n · worktree' tab in the project's workspace, running claude with the
// 'worktree:connect' prompt — check the branch out in a worktree the
// codebase's way, set it up, and POST the link back. Created --no-focus.
// Runs on Sonnet 5.6 (CONNECT_MODEL), like the connect a cut dispatches.
//
// Refused (409) until the codebase has a worktree guide: the connect prompt's
// whole job is to follow it. The kickoff lives on codebase settings.
//
// Body: { prompt: string }  (built by the client, same text the copy button copies).
// With a slot set on the project, the server adds that it is settled
// (settledConnect) — or refuses (409) one that can't be switched now.
//
// A connect session already out is sent the slot instead of a second one being
// started: { agent, told: true }; 409 when it can't be told (it is asking).
// Either way a run waiting for that slot waits on this session from now on: what
// an earlier one reported comes off its pause (connectSentAgain).
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<{ prompt?: string }>(event)
  const prompt = (body?.prompt ?? '').trim()
  if (!prompt) throw createError({ statusCode: 400, statusMessage: 'prompt is required' })

  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const cwd = resolveRepoDir(project.repo)
  if (!project.integrationBranch.trim()) {
    throw createError({ statusCode: 400, statusMessage: `${project.key} has no integration branch to connect` })
  }
  if (!findKnownRepo(store, cwd)?.worktreeGuide) {
    throw createError({
      statusCode: 409,
      statusMessage: "this codebase has no worktree guide yet — run its worktree kickoff from codebase settings first",
    })
  }

  const settled = await settledConnect(store, project, project.auto?.slotGate?.by)
  if (settled.refusal) throw createError({ statusCode: 409, statusMessage: settled.refusal })

  // 'PROJ-n · worktree' tab, locked and logged like every other project session.
  const res = await connectOnce(project, repoSlotVar(store, project.repo), settled.text, () =>
    dispatchProjectSession(project, 'worktree', settled.text ? `${prompt} ${settled.text}` : prompt, { agent: `worktree-${project.key}`, model: CONNECT_MODEL }))
  if (!res.live) {
    connectSentAgain(project.id, res.started.agent)
    return res.started
  }
  if (res.live.why) throw createError({ statusCode: 409, statusMessage: res.live.why })
  connectSentAgain(project.id, res.live.agent)
  return { agent: res.live.agent, project: project.key, told: true as const }
})
