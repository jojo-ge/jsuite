// Cut, then connect: the second half of POST /api/projects/:id/integration-branch.
//
// The cut is git and jTicket does it — in the main clone, checked out nowhere.
// Where the branch then LIVES (which worktree, which long-lived environment)
// is the codebase's call, made by the 'worktree:connect' session following
// its worktree guide and the project's variables (app/utils/projectVars.ts).
// This dispatches that session (Sonnet 5.5 — CONNECT_MODEL) right after the
// cut, so one press does both.
//
// It never fails the cut: the branch is cut and recorded either way, and when
// the session isn't started the answer's `why` says why (the Connect worktree
// button on the card is the retry).
import { cutConnectPlan, hasProjectVars } from '../../app/utils/projectVars'
import type { Project, Store } from './store'

export interface CutConnectAnswer {
  /** A connect session was started in herdr ('PROJ-n · worktree'). */
  dispatched: boolean
  /** Why not, when one was wanted; '' when it was started or never wanted. */
  why: string
  agent: string | null
}

export async function connectAfterCut(store: Store, project: Project, asked: boolean | undefined): Promise<CutConnectAnswer> {
  const path = projectRepoPath(project)
  const branch = project.integrationBranch.trim()
  const repo = path ? findKnownRepo(store, path) : undefined

  // An adopted branch may be connected already — re-checked against git, like
  // GET /api/projects/:id/worktree, not taken from the record alone.
  let linked = false
  if (path && branch) {
    try {
      const entries = await listWorktrees(path)
      const link = repo?.worktreeLinks.find((l) => l.branch === branch) ?? null
      linked = linkState(link, entries, branch, entries[0]?.path ?? path).state === 'linked'
    } catch { /* unreadable worktree list — let the connect session find out */ }
  }

  const plan = cutConnectPlan({
    asked,
    hasVars: hasProjectVars(project.vars),
    hasGuide: !!repo?.worktreeGuide,
    linked,
  })
  if (!plan.dispatch) return { dispatched: false, why: plan.why, agent: null }

  try {
    const res = await dispatchProjectSession(project, 'worktree', connectWorktreePrompt(store, project), {
      agent: `worktree-${project.key}`,
      model: CONNECT_MODEL,
    })
    return { dispatched: true, why: '', agent: res.agent }
  } catch (err: any) {
    const text = String(err?.statusMessage || err?.message || err).trim().slice(0, 300)
    return { dispatched: false, why: `the connect session could not start: ${text}`, agent: null }
  }
}
