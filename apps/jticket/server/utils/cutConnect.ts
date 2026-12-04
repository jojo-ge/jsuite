// Cut, then connect: the second half of POST /api/projects/:id/integration-branch.
//
// The cut is git and jTicket does it — in the main clone, checked out nowhere.
// Where the branch then LIVES (which worktree, which long-lived environment)
// is the codebase's call, made by the 'worktree:connect' session following
// its worktree guide and the project's variables (app/utils/projectVars.ts).
// This dispatches that session (Sonnet 5.5 — CONNECT_MODEL) right after the
// cut, unless the caller said connect: false — so one press does both.
//
// It never fails the cut: the branch is cut and recorded either way, and when
// the session isn't started the answer's `why` says why (the Connect worktree
// button on the card is the retry).
//
// Choosing a slot connects too (TICK-1307): whoever sets or changes the slot
// variable — the Variables editor (connectOnSlotChange), Move on
// (server/utils/graphs.ts), the plan's readying step (assignSlot) — dispatches
// the same session, which reads the variables and the guide and decides; a
// branch checked out elsewhere doesn't skip it (cutConnectPlan).
import { guideSlotVar } from '../../app/utils/fleetSlots'
import { connectAgentName } from '../../app/utils/slotGate'
import { cutConnectPlan, hasProjectVars, slotVarChanged, type ProjectVars } from '../../app/utils/projectVars'
import { isRecordOnlyMode } from '../../app/utils/reviewFindings'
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
      agent: connectAgentName(project.key),
      model: CONNECT_MODEL,
    })
    return { dispatched: true, why: '', agent: res.agent }
  } catch (err: any) {
    const text = String(err?.statusMessage || err?.message || err).trim().slice(0, 300)
    return { dispatched: false, why: `the connect session could not start: ${text}`, agent: null }
  }
}

/**
 * The Variables editor's connect (TICK-1307): when the PATCH set or changed
 * the codebase's slot variable (the one its worktree guide names) and the
 * project has an integration branch, dispatch the connect session. null when
 * there was nothing to connect: no slot variable changed, no branch yet (a
 * cut connects it), or a record-only project. A project whose run is on is
 * not moved under it — the answer says so, and Connect worktree is the way
 * once the run ends. Never throws — like the cut, the save stands either way.
 */
export async function connectOnSlotChange(store: Store, project: Project, before: ProjectVars | null | undefined): Promise<CutConnectAnswer | null> {
  if (isRecordOnlyMode(project.mode) || !project.integrationBranch.trim()) return null
  const path = projectRepoPath(project)
  const repo = path ? findKnownRepo(store, path) : undefined
  if (!slotVarChanged(before, project.vars, guideSlotVar(repo?.worktreeGuide?.body))) return null
  return connectChosenSlot(store, project)
}

/**
 * Why a slot just chosen must not be connected now: the project's run is on,
 * and the connect session would move its integration branch under the run's
 * sessions and sweeps. null = connect. A run still held on its slot
 * (TICK-1308) has dispatched nothing — connecting is what it waits for.
 */
export function slotConnectRefusal(project: Pick<Project, 'key' | 'auto'>): string | null {
  if (project.auto?.enabled && !project.auto.slotGate) {
    return `${project.key}'s run is on, and the connect session would move its integration branch under it — press Connect worktree once the run ends`
  }
  return null
}

/**
 * A slot was chosen for a project whose branch is cut: connect it there. The
 * one entry every path that sets the slot goes through — the Variables editor
 * (connectOnSlotChange), Move on (server/utils/graphs.ts) and the plan's
 * readying step (assignSlot) — so the run-is-on rule holds for all of them.
 */
export async function connectChosenSlot(store: Store, project: Project): Promise<CutConnectAnswer> {
  const refusal = slotConnectRefusal(project)
  if (refusal) return { dispatched: false, why: refusal, agent: null }
  return connectAfterCut(store, project, true)
}
