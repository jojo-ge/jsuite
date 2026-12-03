// Grill Figure-outs, server side — what a plan project's Figure-out queue
// picks, why it can't start, and how it reads. The rules are
// app/utils/figureOutRun.ts; the run itself is auto mode with `queue:
// 'figure-out'`, so the auto loop's plugin and watchdog drive it
// (figureOutStep, server/utils/autoLoop.ts) and nothing here dispatches a
// session. Start, stop and retry are every queue run's
// (server/utils/queueRun.ts), handed FIGURE_OUT_RUN.
//
// Each function mutates the store it is handed and leaves the save — and the
// first tick's nudge — to the endpoint (server/api/projects/[id]/figure-out-run.*).
import { createError } from 'h3'
import type { AutoLoop } from '../../app/utils/autoLoop'
import { isPlanFigureOut } from '../../app/utils/decisionDocs'
import { figureOutRunBlocker, figureOutRunPick, figureOutRunView, type FigureOutRunView } from '../../app/utils/figureOutRun'
import { projectTypeNoun } from '../../app/utils/projectType'
import { isPeerOwned } from './ownership'
import { ticketIsFrontier, type Project, type Store } from './store'
import { startQueue, stopQueue, type QueueRunKind } from './queueRun'

export interface FigureOutRunReading {
  project: string
  /** The queue on right now — null when none is. */
  run: FigureOutRunView | null
  /** Why a run can't start right now — null when Grill Figure-outs would start one. */
  blocked: string | null
  /** The tickets a run started now would take, in queue order. */
  wouldRun: string[]
}



/** The open Figure-outs a run would take now, in key order. */
export function figureOutPick(store: Store, project: Project): string[] {
  return figureOutRunPick(
    store.tickets
      .filter((t) => t.projectId === project.id)
      .map((t) => ({
        key: t.key,
        status: t.status,
        figureOut: isPlanFigureOut(t, project),
        paused: t.labels.includes('paused'),
        ours: !isPeerOwned(t, project.share) && !t.transfer,
      })),
  )
}

/** GET /api/projects/:id/figure-out-run — the queue as it stands. 409 for any project that isn't a plan. */
export function readFigureOutRun(store: Store, project: Project): FigureOutRunReading {
  if (project.mode !== 'plan') throw createError({ statusCode: 409, statusMessage: FIGURE_OUT_RUN.wrongType(project) })
  const picked = figureOutPick(store, project)
  const tickets = store.tickets
    .filter((t) => t.projectId === project.id)
    .map((t) => ({ key: t.key, status: t.status, frontier: ticketIsFrontier(t, store.tickets, project.share), paused: t.labels.includes('paused') }))
  return {
    project: project.key,
    run: figureOutRunView(project.auto, tickets),
    blocked: figureOutRunBlocker(project, projectTypeNoun(project.mode), picked.length),
    wouldRun: project.auto?.enabled ? [] : picked,
  }
}

/** Grill Figure-outs' own part of a queue run (server/utils/queueRun.ts). */
export const FIGURE_OUT_RUN: QueueRunKind = {
  queue: 'figure-out',
  mode: 'plan',
  wrongType: (project) => `${project.key} is a ${projectTypeNoun(project.mode)} project — only a plan project has a Figure-out queue`,
  noneOn: (project) => `no Figure-out queue is on for ${project.key} — press Grill Figure-outs first`,
  pick: (store, project) => {
    const picked = figureOutPick(store, project)
    return { picked, blocked: figureOutRunBlocker(project, projectTypeNoun(project.mode), picked.length) }
  },
}

/**
 * Grill Figure-outs: start a queue over the plan's open Figure-out tickets,
 * the set fixed here. 409 — with the reason — for any other project type,
 * while a run is on, and with no open Figure-out to grill.
 */
export const startFigureOut = (store: Store, project: Project): AutoLoop => startQueue(store, project, FIGURE_OUT_RUN)

/** Stop: no further Figure-out starts; the run ends once the grilling in flight is finished (`stop: false` takes it back). */
export const stopFigureOut = (project: Project, stop = true): AutoLoop => stopQueue(project, FIGURE_OUT_RUN, stop)
