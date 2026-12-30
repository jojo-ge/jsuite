// The session that asked a graph's questions reports back, and the run's first
// build starts (postGraphQuestions, server/utils/graphRun.ts).
//
// Body: { answered: [TICK-n], skipped: [TICK-n], handsOn: [TICK-n], summary? }
//   answered   each has a comment with the question and the answer, and reads AFK
//   skipped    asked, and left by the operator: still HITL
//   handsOn    not asked, it needs the operator's hands: still HITL
//
// 400 while the report doesn't hold: an answered ticket that still reads HITL
// or has no comment, a ticket still HITL that is in neither list, a key the
// run doesn't ask about. 409 when the run is off or is asking nothing.
// Returns the run as GET …/run answers it.
export default defineEventHandler(async (event) => postGraphQuestions(getRouterParam(event, 'id'), await readBody(event)))
