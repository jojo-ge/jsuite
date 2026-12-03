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
// `queue: 'research'`, advanced by server/plugins/autoLoop.ts; starting nudges the
// first tick straight away. GET reads the run counted.
//
// Body parsing, start, stop and retry are every queue run's (queueRunPost,
// server/utils/queueRun.ts); this kind's own part is RESEARCH_RUN.
export default defineEventHandler((event) => queueRunPost(event, RESEARCH_RUN))
