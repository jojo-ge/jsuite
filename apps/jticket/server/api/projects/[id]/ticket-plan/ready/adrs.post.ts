// The readying session's ADRs: one per decision doc of the plan, each linking
// back to its doc. jTicket commits them in one commit onto the integration
// branch of every build that starts now (nothing checked out) and pushes each,
// so the builds stacked on them take them in when they sync from upstream.
//
// Body: { files: [{ doc: "DOC-n", path: "docs/adr/0007-….md", content }] }
//
// 400 with data.problems: a doc missing or twice, a doc that isn't a decision
// doc, an unsafe path, an ADR that doesn't link back. 409: no decision docs, no
// build with a branch to carry them, or a path already on any of those
// branches with other content (data.problems names each build; nothing is
// committed anywhere). A failed commit or push on one build is an answer
// ({ ok: false }) recorded on that build with why; the others go ahead.
// Returns { ok, adrs: [one per build], builds: [{key, branch, ok, written, unchanged}] }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ files?: unknown }>(event)) ?? {}
  return commitPlanAdrs(String(getRouterParam(event, 'id')), body)
})
