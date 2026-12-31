// Closes the herdr pane of a run plan builder or a connect session once its
// job is over (jobPaneOver, app/utils/jobPanes.ts), whether a run is on or
// not. On the auto loop's tick (server/plugins/autoLoop.ts). Panes are read
// off the herdr bridge, which costs no herdr call; while it is down nothing
// closes.
import { herdrSessionName } from '@jsuite/herdr'
import { closesWhenOver, jobPaneOver, type JobFacts } from '../../app/utils/jobPanes'
import type { JoinedPane } from '../../app/utils/herdrProjection'
import { agentStopped } from '../../app/utils/slotGate'
import { connectToldAt, unlessConnecting } from './connectLive'
import { joinedPanes } from './herdrBridge'
import { readPulse } from './transcriptPulse'

/** Session id → since when it has been seen stopped, and herdr's count of its status changes then. Lost on a restart: the wait only starts over. */
const stoppedSince = new Map<string, { seq: number; at: number }>()

function stoppedFor(p: JoinedPane, at: number): number | null {
  if (!agentStopped(p.pane.status)) {
    stoppedSince.delete(p.sessionId)
    return null
  }
  const seen = stoppedSince.get(p.sessionId)
  // A short turn between two looks shows only in the count.
  if (seen?.seq === p.pane.seq) return at - seen.at
  stoppedSince.set(p.sessionId, { seq: p.pane.seq, at })
  return 0
}

function factsOf(projectKey: string, agent: string): JobFacts | null {
  const store = loadStore()
  const project = store.projects.find((p) => p.key === projectKey)
  if (!project) return null
  const path = projectRepoPath(project)
  const branch = project.integrationBranch.trim()
  const link = path && branch ? findKnownRepo(store, path)?.worktreeLinks.find((l) => l.branch === branch) : undefined
  return {
    planBuildPane: project.runPlanBuild?.paneId ?? '',
    linkedAt: link?.linkedAt ?? '',
    toldAt: connectToldAt(agent),
    slotWait: !!project.auto?.enabled && !!project.auto.slotGate,
  }
}

/** Close every such pane whose job is over. Best-effort: one that won't close is tried again on the next tick. Returns how many closed. */
export async function closeFinishedJobPanes(at = Date.now()): Promise<number> {
  const panes = joinedPanes().filter((p) => p.session === herdrSessionName() && p.row && p.projectKey && closesWhenOver(p.row.role))
  const out = new Set(panes.map((p) => p.sessionId))
  for (const id of stoppedSince.keys()) if (!out.has(id)) stoppedSince.delete(id)

  let closed = 0
  for (const p of panes) {
    const stopped = stoppedFor(p, at)
    const over = () => {
      const facts = factsOf(p.projectKey, p.row!.agent ?? '')
      const pane = { paneId: p.pane.paneId, role: p.row!.role, dispatchedAt: p.row!.dispatchedAt, stoppedFor: stopped, focused: p.pane.focused, background: 0 }
      // The transcript is read last: only for a pane that would close.
      return !!facts && jobPaneOver(pane, facts) && jobPaneOver({ ...pane, background: readPulse(p.sessionId)?.background ?? 0 }, facts)
    }
    const close = async () => {
      if (!over()) return
      try {
        await herdrJson(['pane', 'close', p.pane.paneId])
        closed++
      } catch { /* already gone, or herdr refused */ }
    }
    // Never while a session is being sent or told for this project: the one told would be closed with its new work.
    if (p.row!.role === 'worktree') await unlessConnecting(p.projectKey, close)
    else await close()
  }
  if (closed) invalidateHerdrState()
  return closed
}
