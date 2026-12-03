// Grill Figure-outs — a plan project's one button, and its Stop.
//
// Body: { stop?: boolean, retry?: boolean } — neither (or no body) starts a
// run; anything else in the body is a 400.
//   (start)   the plan's open Figure-out tickets (isPlanFigureOut; not paused,
//             this machine's), in key order, each a grilling on the plan's
//             /jplan hand-off — ONE at a time: the next starts once the one
//             in flight is done. The set is fixed here. The run ends when
//             every one of its tickets is finished, and nothing follows it
//             (no merge, review or push). 409 for any other project type,
//             while a run is on, and with no open Figure-out (the message
//             says which).
//   stop      true = start no further Figure-out; the grilling in flight is
//             left alone and the run ends once it is finished. false = carry
//             on after all. 409 with no queue on.
//   retry     clear a pause (a herdr dispatch that failed) and hand the next
//             ticket out again. 409 with no queue on.
//
// Returns the project's run state (project.auto). The queue is auto mode with
// `figureOut` set, advanced by server/plugins/autoLoop.ts; starting nudges
// the first tick straight away. GET reads the queue counted.
import { figureOutRunBodyProblem } from '../../../../app/utils/figureOutRun'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const raw = await readBody<unknown>(event)
  const body = (raw ?? {}) as { stop?: unknown; retry?: unknown }
  // Only an empty body starts a run: a mistyped stop must never start a grilling.
  const problem = figureOutRunBodyProblem(raw)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  if (typeof body.stop === 'boolean') {
    const auto = stopFigureOut(project, body.stop)
    saveStore(store)
    // Nothing in flight: the next tick ends the run — don't make the page wait for it.
    void advanceAutoLoop(project.id)
    return auto
  }
  if (body.retry === true) {
    // The retry itself is the engine's (retryStep) — only a Figure-out queue's is this endpoint's to ask for.
    figureOutRunOn(project)
    const auto = setAutoMode(store, project, { retry: true })
    saveStore(store)
    void advanceAutoLoop(project.id)
    return auto
  }

  const auto = startFigureOut(store, project)
  saveStore(store)
  void advanceAutoLoop(project.id)
  return auto
})
