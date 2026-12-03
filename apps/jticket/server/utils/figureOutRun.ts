// Grill Figure-outs, server side — starting, stopping and reading a plan
// project's Figure-out queue. The rules are app/utils/figureOutRun.ts; the run
// itself is auto mode with `figureOut` set, so the auto loop's plugin and
// watchdog drive it (figureOutStep, server/utils/autoLoop.ts) and nothing
// here dispatches a session.
//
// Each function mutates the store it is handed and leaves the save — and the
// first tick's nudge — to the endpoint (server/api/projects/[id]/figure-out-run.*).
import { createError } from 'h3'
import { startFigureOutRun, type AutoLoop } from '../../app/utils/autoLoop'
import { isPlanFigureOut } from '../../app/utils/decisionDocs'
import { figureOutRunBlocker, figureOutRunPick, figureOutRunView, type FigureOutRunView } from '../../app/utils/figureOutRun'
import { projectTypeNoun } from '../../app/utils/projectType'
import { isPeerOwned } from './ownership'
import { now, ticketIsFrontier, type Project, type Store } from './store'

export interface FigureOutRunReading {
  project: string
  /** The queue on right now — null when none is. */
  run: FigureOutRunView | null
  /** Why a run can't start right now — null when Grill Figure-outs would start one. */
  blocked: string | null
  /** The tickets a run started now would take, in queue order. */
  wouldRun: string[]
}

function notAPlan(project: Project) {
  return createError({ statusCode: 409, statusMessage: `${project.key} is a ${projectTypeNoun(project.mode)} project — only a plan project has a Figure-out queue` })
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
  if (project.mode !== 'plan') throw notAPlan(project)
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

/**
 * Grill Figure-outs: start a queue over the plan's open Figure-out tickets,
 * the set fixed here. 409 — with the reason — for any other project type,
 * while a run is on, and with no open Figure-out to grill.
 */
export function startFigureOut(store: Store, project: Project): AutoLoop {
  const picked = figureOutPick(store, project)
  const blocked = figureOutRunBlocker(project, projectTypeNoun(project.mode), picked.length)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const at = now()
  project.auto = startFigureOutRun(project.auto, picked, at)
  project.updatedAt = at
  return project.auto
}

/** The Figure-out queue on `project`, or a 409 saying there is none. */
export function figureOutRunOn(project: Project): AutoLoop {
  if (project.mode !== 'plan') throw notAPlan(project)
  if (!project.auto?.enabled || !project.auto.figureOut) {
    throw createError({ statusCode: 409, statusMessage: `no Figure-out queue is on for ${project.key} — press Grill Figure-outs first` })
  }
  return project.auto
}

/**
 * Stop: no further Figure-out starts and the grilling in flight is left
 * alone; the engine ends the run once it is finished (`stop: false` takes the
 * request back while the run is still on).
 */
export function stopFigureOut(project: Project, stop = true): AutoLoop {
  const auto = figureOutRunOn(project)
  project.auto = { ...auto, stopRequested: stop }
  project.updatedAt = now()
  return project.auto
}
