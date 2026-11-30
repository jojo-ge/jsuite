// Cancel the outcome session: clear project.researchOutcomes.running and close
// its herdr pane (best-effort). Outcomes already reported stay.
// Returns { cancelled: boolean }.
export default defineEventHandler(async (event) => ({ cancelled: await cancelResearchOutcome(getRouterParam(event, 'id')) }))
