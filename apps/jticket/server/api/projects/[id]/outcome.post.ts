// Produce outcome — on the operator's confirmation only. Body {confirm: true}
// (400 without it: nothing ever starts by itself). Dispatches ONE session
// (prompt kind `research:outcome`, Opus 5.5 high, ledgered as
// `research-outcome`) that reads the brief, the outcome instruction and every
// findings document, makes what the instruction asks for and reports back
// (POST …/outcome/report). project.researchOutcomes.running marks it out
// until then, or until DELETE …/outcome cancels it.
//
// 409: not a research project, no repo, shared from the other side, a research
// run on, an outcome session already out, no outcome instruction, or no
// findings document.
// Returns { agent, paneId, sessionId } (202).
export default defineEventHandler(async (event) => {
  const res = await startResearchOutcome(getRouterParam(event, 'id'), await readBody(event).catch(() => null))
  setResponseStatus(event, 202)
  return res
})
