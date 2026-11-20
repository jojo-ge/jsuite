// Cancel the retro session: clear project.retro.running and close its herdr
// pane (best-effort). Findings an earlier retro reported stay.
// Returns { cancelled: boolean }.
export default defineEventHandler(async (event) => {
  return { cancelled: await cancelProjectRetro(String(getRouterParam(event, 'id'))) }
})
