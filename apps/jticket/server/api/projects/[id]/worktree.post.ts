// Record that a project's integration branch is connected to a worktree — the
// last step of the 'worktree:connect' prompt. Body: { path, notes?, author? }.
//
// Checked against git, not taken on trust: `path` must be a worktree of the
// project's repo (not its main checkout) with the integration branch checked
// out. One link per branch; re-posting replaces it. A run waiting for its slot
// (server/utils/slotGate.ts) is nudged to check again straight away.
//
// The slot it ended up in is recorded as the project's slot variable, whatever
// the variable said: what the project says is where its branch is. When that
// changed it, the answer's `slot` says so: { slotVar, was, value, note }.
//
// Body { blocked: "<one sentence>", slot? } instead: the session can't connect
// it — uncommitted changes in the slot, say. `slot` is the one it was sent to:
// a late report on a slot the run has moved on from refuses nothing. A run waiting on it settles another
// slot (or tells the operator, for a slot set by hand, giving this reason in its
// pause); with no run waiting, nothing changes and the operator is told. The
// answer says which: { blocked, state, report: refused | late | none, note }.
import { slotReportNote } from '../../../../app/utils/slotGate'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const body = await readBody<{ path?: string; notes?: string; author?: string; blocked?: string; slot?: string }>(event)
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  const repoPath = resolveRepoDir(project.repo)
  const branch = project.integrationBranch.trim()
  if (!branch) throw createError({ statusCode: 400, statusMessage: `${project.key} has no integration branch` })
  const blocked = String(body?.blocked ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (blocked) {
    const slot = String(body?.slot ?? '').trim()
    const report = slotBlocked(project.id, blocked, slot)
    if (report !== 'none') void advanceAutoLoop(project.id)
    else notifyNow([{ category: 'waiting', title: `${project.key} wasn't connected`, subtitle: project.title, body: blocked, group: `project-${project.key}`, attention: true, click: { path: `/projects/${project.key}` } }])
    return { blocked, state: 'blocked' as const, report, note: slotReportNote(report, project.key, slot) }
  }
  const wanted = expandHome(String(body?.path ?? ''))
  if (!wanted && body?.blocked !== undefined) throw createError({ statusCode: 400, statusMessage: 'blocked needs a reason — one sentence on what stops the connection' })
  if (!wanted) throw createError({ statusCode: 400, statusMessage: 'path is required — the worktree directory' })

  const entries = await listWorktrees(repoPath)
  const hit = entries.find((e) => samePath(e.path, wanted))
  if (!hit) {
    throw createError({ statusCode: 409, statusMessage: `${wanted} is not a worktree of ${repoPath} (git worktree list)` })
  }
  if (entries[0] && samePath(hit.path, entries[0].path)) {
    throw createError({ statusCode: 409, statusMessage: `${wanted} is the repo's own checkout — connect a separate worktree` })
  }
  if (hit.branch !== branch) {
    throw createError({
      statusCode: 409,
      statusMessage: `${wanted} has ${hit.branch || 'a detached HEAD'} checked out, not ${branch}`,
    })
  }

  if (!findKnownRepo(store, repoPath)) rememberRepo(store, { path: repoPath }, { touch: false })
  const repo = findKnownRepo(store, repoPath)!
  const link = {
    branch,
    path: hit.path,
    notes: String(body?.notes ?? '').trim().slice(0, LINK_NOTES_CAP),
    author: String(body?.author ?? '').trim().slice(0, 80),
    linkedAt: now(),
  }
  repo.worktreeLinks = [...repo.worktreeLinks.filter((l) => l.branch !== branch), link]
  saveStore(store)
  const slot = await recordSlotUsed(project.id, hit.path)
  // A run held until its slot is connected (TICK-1308) checks again now, not on its next tick.
  if (project.auto?.enabled && project.auto.slotGate) void advanceAutoLoop(project.id)
  return { link, state: 'linked' as const, slot }
})
