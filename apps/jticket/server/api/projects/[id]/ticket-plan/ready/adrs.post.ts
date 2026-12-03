// The readying session's ADRs: one per decision doc of the plan, each linking
// back to its doc. jTicket commits them in one commit onto the first build's
// integration branch (nothing checked out) and pushes it, so the builds
// stacked on it take them in when they sync from upstream.
//
// Body: { files: [{ doc: "DOC-n", path: "docs/adr/0007-….md", content }] }
//
// 400 with data.problems: a doc missing or twice, a doc that isn't a decision
// doc, an unsafe path, an ADR that doesn't link back. 409: no decision docs, no
// build with a branch to carry them, or a path already on the branch with
// other content. A failed commit or push is an answer ({ ok: false }) recorded
// on the plan with why.
// Returns { ok, adrs, written, unchanged }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ files?: unknown }>(event)) ?? {}
  return commitPlanAdrs(String(getRouterParam(event, 'id')), body)
})
