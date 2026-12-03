// Run research, server side — starting, stopping and reading a research
// project's run. The rules are app/utils/researchRun.ts; the run itself is
// auto mode with `research` set, so the auto loop's plugin, queue and watchdog
// drive it (server/utils/autoLoop.ts) and nothing here dispatches a session.
//
// Each function mutates the store it is handed and leaves the save — and the
// first tick's nudge — to the endpoint (server/api/projects/[id]/research-run.*).
import { createError } from 'h3'
import { isTicketFinished, startResearchRun, type AutoLoop } from '../../app/utils/autoLoop'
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
    throw createError({ statusCode: 409, statusMessage: `${project.key} is a ${projectTypeNoun(project.mode)} project — only a research project has a research run` })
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

/**
 * Run research: start a run over every open ticket of `project`, the set
 * fixed here. 409 — with the reason — for any other project type, while a run
 * is on, and when there is no open ticket to run.
 */
export function startResearch(store: Store, project: Project): AutoLoop {
  const { open, picked } = pick(store, project)
  const blocked = researchRunBlocker(project, projectTypeNoun(project.mode), open, picked.length)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const at = now()
  project.auto = startResearchRun(project.auto, picked, at)
  project.updatedAt = at
  return project.auto
}

/** The research run on `project`, or a 409 saying there is none. */
export function researchRunOn(project: Project): AutoLoop {
  if (project.mode !== 'research') {
    throw createError({ statusCode: 409, statusMessage: `${project.key} is a ${projectTypeNoun(project.mode)} project — only a research project has a research run` })
  }
  if (!project.auto?.enabled || !project.auto.research) {
    throw createError({ statusCode: 409, statusMessage: `no research run is on for ${project.key} — press Run research first` })
  }
  return project.auto
}

/**
 * Stop: the run starts no further ticket and leaves the sessions in flight
 * alone; the engine ends it once they finish (`stop: false` takes the request
 * back while the run is still on).
 */
export function stopResearch(project: Project, stop = true): AutoLoop {
  const auto = researchRunOn(project)
  project.auto = { ...auto, stopRequested: stop }
  project.updatedAt = now()
  return project.auto
}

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
