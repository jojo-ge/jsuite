// The project page's Mark done button: stamp the project's explicit Done mark
// (project.doneAt — kept when it is already there) and launch its retro, one
// session on the global /retro skill that reads the project's sessions and
// reports findings back (POST …/retro/findings).
//
// Body: { retro?: boolean }   // false = mark only, start no session
//
// The mark never waits on the retro: when the session can't start (no repo,
// herdr down, one already out) the project is done all the same and
// `retro.why` says why. Nor on its tickets: `open` lists the ones still
// unfinished ({key, title, status}; drafts and record-only tickets left out).
// 409: a TODO list, or a project in auto mode.
// Returns { project, already, retro: { started, why, agent, paneId }, open }.
export default defineEventHandler(async (event) => {
  const body: { retro?: unknown } = (await readBody<{ retro?: unknown }>(event).catch(() => null)) ?? {}
  return markProjectDone(String(getRouterParam(event, 'id')), { retro: body.retro !== false })
})
