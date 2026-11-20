// Split a build project into stacked builds — what the `/jrunplan` session
// calls once the human has ACCEPTED the split it proposed with the question
// tool (never before: the proposal is the human's to take or leave).
//
// Body: { builds: [{ title, note, tickets: ["TICK-n", …] }, …] }
//   The LATER builds, in order. Every open ticket left out stays in this
//   project, which keeps the first slice. `note` says what the slice
//   delivers, roughly how large, and why the cut before it is safe to ship.
//
// Makes the project's graph when it sits in none, chains a build node per
// entry after it, gives each its project and moves its tickets in (blockers
// carry over). Starts nothing, enters nothing, cuts no branch: each later
// build waits for Move on and Start.
//
// Returns { graph: {id, key, created}, source: {key, nodeId, open}, builds:
// [{nodeId, project: {id, key, title}, moved}] }. 409 when the project can't
// be split (not a build, shared, in auto mode); 400 with data.problems when
// the cut doesn't hold (a ticket in progress or with a PR open, a blocker
// pointing at a later build, nothing left behind).
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ builds?: unknown }>(event)) ?? {}
  return splitRunPlan(getRouterParam(event, 'id'), body)
})
