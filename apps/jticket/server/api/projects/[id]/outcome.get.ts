// What a research project's Produce outcome would do right now — what its
// confirmation shows: the outcome instruction verbatim, the findings
// documents the session reads (by key and title), the tickets still open or
// never run (what the outcome will be missing), the model and effort, and
// `blocker` — why it can't start (null when it can). Also the session out
// (`running`) and every outcome reported so far (`records`, oldest first).
// Reads only; nothing is dispatched.
export default defineEventHandler(async (event) => readResearchOutcome(getRouterParam(event, 'id')))
