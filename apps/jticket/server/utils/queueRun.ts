// A queue run, server side — starting, stopping and retrying one, and the POST
// that does it, once for every kind (Run research, Grill Figure-outs). Only
// what a kind picks, why it can't start, and how it reads stay per kind
// (server/utils/researchRun.ts, server/utils/figureOutRun.ts): each hands its
// QueueRunKind here. The run itself is auto mode with `queue` set, driven by
// the auto loop's plugin (server/utils/autoLoop.ts); nothing here dispatches a
// session.
//
// start/stop/on mutate the store they are handed and leave the save — and the
// first tick's nudge — to the caller; queueRunPost is the whole endpoint.
import { createError, getRouterParam, readBody, type H3Event } from 'h3'
import { startQueueRun, type AutoLoop, type QueueKind } from '../../app/utils/autoLoop'
import { queueRunBodyProblem, type QueueRunCall } from '../../app/utils/queueRun'
import { advanceAutoLoop, setAutoMode } from './autoLoop'
import { findByRef } from './ids'
import { loadStore, now, saveStore, type Project, type Store } from './store'

/** One queue kind's own part: the project type it runs on, what it would take, and its texts. */
export interface QueueRunKind {
  queue: QueueKind
  /** The project mode it runs on. */
  mode: Project['mode']
  /** The 409 for a project of another type. */
  wrongType: (project: Project) => string
  /** The 409 when none of this kind is on. */
  noneOn: (project: Project) => string
  /** What a run started now would take, in queue order, and why it can't start (null = it can). */
  pick: (store: Store, project: Project) => { picked: string[]; blocked: string | null }
  /** A kind that offers `{dismiss: true}`: what it does. */
  dismiss?: (store: Store, project: Project) => AutoLoop
}

/** The calls a kind's POST takes besides the start. */
export function queueRunCalls(kind: QueueRunKind): QueueRunCall[] {
  return ['stop', 'retry', ...(kind.dismiss ? (['dismiss'] as const) : [])]
}

/** Start a run of `kind` over what it picks now — the set fixed here. 409, with the reason, when it can't start. */
export function startQueue(store: Store, project: Project, kind: QueueRunKind): AutoLoop {
  const { picked, blocked } = kind.pick(store, project)
  if (blocked) throw createError({ statusCode: 409, statusMessage: blocked })
  const at = now()
  project.auto = startQueueRun(kind.queue, project.auto, picked, at)
  project.updatedAt = at
  return project.auto
}

/** The run of `kind` on `project`, or a 409 saying why there is none. */
export function queueRunOn(project: Project, kind: QueueRunKind): AutoLoop {
  if (project.mode !== kind.mode) throw createError({ statusCode: 409, statusMessage: kind.wrongType(project) })
  if (!project.auto?.enabled || project.auto.queue !== kind.queue) throw createError({ statusCode: 409, statusMessage: kind.noneOn(project) })
  return project.auto
}

/**
 * Stop: no further ticket starts and the sessions in flight are left alone;
 * the engine ends the run once they finish (`stop: false` takes the request
 * back while the run is still on).
 */
export function stopQueue(project: Project, kind: QueueRunKind, stop = true): AutoLoop {
  const auto = queueRunOn(project, kind)
  project.auto = { ...auto, stopRequested: stop }
  project.updatedAt = now()
  return project.auto
}

/**
 * POST /api/projects/:id/<kind>-run. An empty body starts a run; `{stop}`,
 * `{retry: true}` and — where the kind offers it — `{dismiss: true}` are the
 * other calls; anything else is a 400 (queueRunBodyProblem). Returns the
 * project's run state; every call but dismiss nudges the next tick straight
 * away.
 */
export async function queueRunPost(event: H3Event, kind: QueueRunKind): Promise<AutoLoop> {
  const raw = await readBody<unknown>(event)
  // Only an empty body starts a run: a mistyped stop must never dispatch sessions.
  const problem = queueRunBodyProblem(raw, queueRunCalls(kind))
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  const body = (raw ?? {}) as { stop?: unknown; retry?: unknown; dismiss?: unknown }
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  if (body.dismiss === true && kind.dismiss) {
    const auto = kind.dismiss(store, project)
    saveStore(store)
    return auto
  }
  let auto: AutoLoop
  if (typeof body.stop === 'boolean') {
    // Nothing in flight: the next tick ends the run — don't make the page wait for it.
    auto = stopQueue(project, kind, body.stop)
  } else if (body.retry === true) {
    // The retry itself is the engine's (retryStep) — only this kind's run is this endpoint's to ask for.
    queueRunOn(project, kind)
    auto = setAutoMode(store, project, { retry: true })
  } else {
    auto = startQueue(store, project, kind)
  }
  saveStore(store)
  void advanceAutoLoop(project.id)
  return auto
}
