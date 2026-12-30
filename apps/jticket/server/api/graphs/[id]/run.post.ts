// A graph's run, driven — the one press that starts a graph's builds one after
// another, and the few buttons that answer it (server/utils/graphRun.ts):
//
//   {}  or {planner: 'runplan' | 'loop',   start: each build starts when the
//           slot, second}                  build before it has shipped. 409
//                                          with why when it can't (already on,
//                                          no codebase, no builds, all shipped).
//                                          `slot` is the slot the run keeps ('' or
//                                          left out: the first that is free);
//                                          `second` what it may use beside it when
//                                          two builds are ready: 'auto', 'none'
//                                          or a slot (GET …/slots lists them)
//   {slot, second}                         on a run that is on: use these from
//                                          the next build on
//   {stop: true}                           off now. Nothing further is started;
//                                          builds whose runs are on finish by
//                                          themselves, review and push included
//   {continue: nodeId, slot?}              pass the stop standing before that
//                                          build (a `verify` or `risk` cut, an
//                                          upstream not pushed, or a ticket left
//                                          open that one of its own is blocked
//                                          by). 409 with no stop there
//   {retry: nodeId, slot?}                 clear what that build is held on; run
//                                          again a build that ended unpushed
//   {mergeDown: nodeId}                    that build changed after the builds
//                                          below took it in: each of them, in
//                                          order, merges it in, is gated on the
//                                          merged tip and pushed once green
//
// Anything else in the body is a 400. Returns the run as GET answers it.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  return postGraphRun(id, await namedRunSlots(id, await readBody(event)))
})
