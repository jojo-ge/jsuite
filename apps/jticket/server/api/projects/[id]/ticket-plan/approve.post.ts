// Approve the ticket plan: each build node with drafts gets its project and
// its drafts move in (projectId ← the build, plannedFor ← null; blockers carry
// over). Starts nothing and enters nothing; review and plan review nodes stay
// proposed until the human moves on into them.
//
// Then the plan's last step readies the builds: every approved build's
// integration branch is cut (later ones stacked on their upstream) and one
// session writes the ADRs and amends the build tickets copied up (server/utils/planReady.ts).
//
// Body: { nodes?: [nodeId], ready?: boolean }   // nodes: only these builds;
//   omitted = every build with drafts. ready: false skips the readying.
//
// Returns { approved: [{ nodeId, project, created, moved: [TICK-n], notes }], plan, warning, ready }:
// `warning` says when the plan's review of its spec and ticket plan hasn't
// run, is still running, or ran on an older draft ('' when it read these) —
// it warns, never refuses. `ready` is { started, why, issues }: the readying
// never fails the approve.
// 409: not a plan, shared, a session still drafting, or no drafts to approve.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ nodes?: unknown; ready?: unknown }>(event)) ?? {}
  return approveTicketPlan(String(getRouterParam(event, 'id')), body)
})
