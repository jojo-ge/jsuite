// Which one-job sessions are over, so that their herdr pane can close: the one
// that builds a run plan and the ones that connect a worktree. Neither is a
// run's own work, so the run's sweep (panesToClean, autoLoop.ts) never sees
// them, and most of them end with no run on at all.
//
// A stopped agent alone says nothing: it may have stopped to say what is in
// its way. What says the job is over is what the session handed in.

/** How long a session must have been stopped: it still writes its last words after it reports. */
export const JOB_PANE_IDLE_MS = 2 * 60_000

export interface JobPane {
  paneId: string
  /** The ledger's role for the session in it. */
  role: string
  dispatchedAt: string
  /** How long its agent has been stopped, in ms; null = it is working, asking, gone or unknown. */
  stoppedFor: number | null
  /** The operator is in it: never closed under them. */
  focused: boolean
  /** Background tasks of its own still running: closing the pane would kill them. */
  background: number
}

/** What the pane's project says about these jobs. */
export interface JobFacts {
  /** The pane of the run plan build that hasn't reported yet, '' = none. */
  planBuildPane: string
  /** When the worktree link of its integration branch was last recorded, '' = never. */
  linkedAt: string
  /** When its connect session was last told of another slot, '' = never. */
  toldAt: string
  /** Its run is waiting for its slot, and may still send a connect session there. */
  slotWait: boolean
}

const JOB_OVER: Record<string, (p: JobPane, f: JobFacts) => boolean> = {
  // Its report takes the mark off.
  'runplan-build': (p, f) => f.planBuildPane !== p.paneId,
  // The branch was linked since it was sent, by it or by the session after it. One that reported it can't connect stays until then.
  worktree: (p, f) => !f.slotWait && !!f.linkedAt && f.linkedAt > p.dispatchedAt && f.linkedAt > f.toldAt,
}

/** Is this a pane these rules close at all? */
export const closesWhenOver = (role: string): boolean => Object.hasOwn(JOB_OVER, role)

/** Has the session in this pane done its job, with nobody and nothing in it any more? */
export function jobPaneOver(pane: JobPane, facts: JobFacts): boolean {
  if (!closesWhenOver(pane.role)) return false
  if (pane.focused || pane.background > 0) return false
  if (pane.stoppedFor === null || pane.stoppedFor < JOB_PANE_IDLE_MS) return false
  return JOB_OVER[pane.role]!(pane, facts)
}
