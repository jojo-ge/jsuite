// A graph's run, driven — the one press that starts a graph's builds one after
// another, and the few buttons that answer it (server/utils/graphRun.ts):
//
//   {}  or {planner: 'runplan' | 'loop'}   start: each build starts when the
//                                          build before it has shipped. 409
//                                          with why when it can't (already on,
//                                          no codebase, no builds, all shipped)
//   {stop: true}                           off now. Nothing further is started;
//                                          builds whose runs are on finish by
//                                          themselves, review and push included
//   {continue: nodeId}                     pass the stop standing before that
//                                          build (a `verify` or `risk` cut, an
//                                          upstream not pushed or left with
//                                          open tickets). 409 with no stop there
//   {retry: nodeId}                        clear what that build is held on;
//                                          start a fork left with no slot; run
//                                          again a build that ended unpushed
//   {mergeDown: nodeId}                    that build changed after the builds
//                                          below took it in: each of them, in
//                                          order, merges it in, is gated on the
//                                          merged tip and pushed once green
//
// Anything else in the body is a 400. Returns the run as GET answers it.
export default defineEventHandler(async (event) => {
  return postGraphRun(getRouterParam(event, 'id'), await readBody(event))
})
