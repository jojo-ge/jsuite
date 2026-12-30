// Run research, server side — what a research project's run picks, why it
// can't start, how it reads, and its dismiss. The rules are
// app/utils/researchRun.ts; the run itself is auto mode with `queue:
// 'research'`, so the auto loop's plugin, queue and watchdog drive it
// (server/utils/autoLoop.ts) and nothing here dispatches a session. Start,
// stop and retry are every queue run's (server/utils/queueRun.ts), handed
// RESEARCH_RUN.
//
// Each function mutates the store it is handed and leaves the save — and the
// first tick's nudge — to the endpoint (server/api/projects/[id]/research-run.*).
import { createError } from 'h3'
import { type AutoLoop } from '../../app/utils/autoLoop'
import { isTicketFinished } from '../../app/utils/ticketState'
import {
  dismissResearchFollowUps,
  lastResearchRun,
  researchRunBlocker,
  researchRunPick,
  researchRunView,
  type ResearchRunEnded,
  type ResearchRunTicket,
  type ResearchRunView,
} from '../../app/utils/researchRun'
import { projectTypeNoun } from '../../app/utils/projectType'
import { isPeerOwned } from './ownership'
import { now, ticketIsFrontier, type Project, type Store } from './store'
import { heldFromAgents } from '../../app/utils/prompts'
import { startQueue, stopQueue, type QueueRunKind } from './queueRun'

/** The project's tickets as the run's readers see them (a plan's drafts don't exist on a research project). */
export function researchRunTickets(store: Store, project: Project): ResearchRunTicket[] {
  return store.tickets
    .filter((t) => t.projectId === project.id)
    .map((t) => ({
      key: t.key,
      status: t.status,
      hitl: heldFromAgents(project.mode, t),
      frontier: ticketIsFrontier(t, store.tickets, project.share),
      createdAt: t.createdAt,
    }))
}

export interface ResearchRunReading {
  project: string
  /** The run on right now — null when none is. */
  run: ResearchRunView | null
  /** The last run, once ended — null while one is on, or before the first. */
  last: ResearchRunEnded | null
  /** Why a run can't start right now — null when Run research would start one. */
  blocked: string | null
  /** The tickets a run started now would take, in queue order. */
  wouldRun: string[]
}

function pick(store: Store, project: Project): { open: number; picked: string[] } {
  const mine = store.tickets.filter((t) => t.projectId === project.id)
  return {
    open: mine.filter((t) => !isTicketFinished(t)).length,
    // researchRunPick is the one filter and order of what a run takes.
    picked: researchRunPick(mine.map((t) => ({ key: t.key, status: t.status, ours: !isPeerOwned(t, project.share) && !t.transfer }))),
  }
}

/** GET /api/projects/:id/research-run — the run as it stands. 409 for any project that isn't a research project. */
export function readResearchRun(store: Store, project: Project): ResearchRunReading {
  if (project.mode !== 'research') {
    throw createError({ statusCode: 409, statusMessage: RESEARCH_RUN.wrongType(project) })
  }
  const tickets = researchRunTickets(store, project)
  const { open, picked } = pick(store, project)
  return {
    project: project.key,
    run: researchRunView(project.auto, tickets),
    last: lastResearchRun(project.auto, tickets),
    blocked: researchRunBlocker(project, projectTypeNoun(project.mode), open, picked.length),
    wouldRun: project.auto?.enabled ? [] : picked,
  }
}

/** Run research's own part of a queue run (server/utils/queueRun.ts). */
export const RESEARCH_RUN: QueueRunKind = {
  queue: 'research',
  mode: 'research',
  wrongType: (project) => `${project.key} is a ${projectTypeNoun(project.mode)} project — only a research project has a research run`,
  noneOn: (project) => `no research run is on for ${project.key} — press Run research first`,
  pick: (store, project) => {
    const { open, picked } = pick(store, project)
    return { picked, blocked: researchRunBlocker(project, projectTypeNoun(project.mode), open, picked.length) }
  },
  dismiss: (store, project) => dismissResearch(store, project),
}

/**
 * Run research: start a run over every open ticket of `project`, the set
 * fixed here. 409 — with the reason — for any other project type, while a run
 * is on, and when there is no open ticket to run.
 */
export const startResearch = (store: Store, project: Project): AutoLoop => startQueue(store, project, RESEARCH_RUN)

/** Stop: no further ticket starts; the run ends once the sessions in flight finish (`stop: false` takes it back). */
export const stopResearch = (project: Project, stop = true): AutoLoop => stopQueue(project, RESEARCH_RUN, stop)

/**
 * The operator has seen the tickets filed during the last run and isn't
 * running them now: the project stops being flagged as waiting on them.
 * 409 when there is no ended run to dismiss.
 */
export function dismissResearch(store: Store, project: Project): AutoLoop {
  const last = project.mode === 'research' ? lastResearchRun(project.auto, researchRunTickets(store, project)) : null
  if (!last || !project.auto) throw createError({ statusCode: 409, statusMessage: `${project.key} has no ended research run to dismiss` })
  project.auto = dismissResearchFollowUps(project.auto, now())
  project.updatedAt = now()
  return project.auto
}
