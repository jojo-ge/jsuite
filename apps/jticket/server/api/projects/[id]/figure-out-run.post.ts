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
// `queue: 'figure-out'`, advanced by server/plugins/autoLoop.ts; starting nudges
// the first tick straight away. GET reads the queue counted.
//
// Body parsing, start, stop and retry are every queue run's (queueRunPost,
// server/utils/queueRun.ts); this kind's own part is FIGURE_OUT_RUN.
export default defineEventHandler((event) => queueRunPost(event, FIGURE_OUT_RUN))
