// Run research — a research project's one button, and its Stop.
//
// Body: { stop?: boolean, retry?: boolean, dismiss?: boolean } — none of them
// (or no body) starts a run; anything else in the body is a 400.
//   (start)   every ticket open right now, each in its own /jresearch session
//             (Opus 5.5 high; JTICKET_RESEARCH_MODEL / _EFFORT override), at
//             most 4 at once, the rest queued in key order and started as
//             sessions free. The set is fixed here: a ticket filed while the
//             run is on waits for the next one. The run ends when every one
//             of its tickets is finished, and nothing follows it. 409 for any
//             other project type, while a run is on, and with no open ticket
//             (the message says which).
//   stop      true = start no further ticket; the sessions in flight are left
//             alone and the run ends once they finish. false = carry on after
//             all. 409 with no run on.
//   retry     clear a pause (a herdr dispatch that failed) and hand the
//             unstarted tickets out again. 409 with no run on.
//   dismiss   the last run ended with tickets filed during it and the
//             operator isn't running them now: stop flagging the project as
//             waiting on them. 409 with no ended run.
//
// Returns the project's run state (project.auto). The run is auto mode with
// `research` set, advanced by server/plugins/autoLoop.ts; starting nudges the
// first tick straight away. GET reads the run counted.
import { researchRunBodyProblem } from '../../../../app/utils/researchRun'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const raw = await readBody<unknown>(event)
  const body = (raw ?? {}) as { stop?: unknown; retry?: unknown; dismiss?: unknown }
  // Only an empty body starts a run: a mistyped stop must never dispatch sessions.
  const problem = researchRunBodyProblem(raw)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  if (body.dismiss === true) {
    const auto = dismissResearch(store, project)
    saveStore(store)
    return auto
  }
  if (typeof body.stop === 'boolean') {
    const auto = stopResearch(project, body.stop)
    saveStore(store)
    // Nothing in flight: the next tick ends the run — don't make the page wait for it.
    void advanceAutoLoop(project.id)
    return auto
  }
  if (body.retry === true) {
    // The retry itself is the engine's (retryStep) — only a research run's is this endpoint's to ask for.
    researchRunOn(project)
    const auto = setAutoMode(store, project, { retry: true })
    saveStore(store)
    void advanceAutoLoop(project.id)
    return auto
  }

  const auto = startResearch(store, project)
  saveStore(store)
  void advanceAutoLoop(project.id)
  return auto
})
