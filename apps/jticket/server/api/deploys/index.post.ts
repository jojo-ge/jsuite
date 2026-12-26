// The pre-deploy audit's door: open the record of the deploy being audited.
// A codebase's own audit calls this before it sweeps anything.
//
// Body: { repo, head, base?, verdict?, summary?, reportDoc?, gateUrl?, tickets? }
//   head  the commit being audited
//   base  what is live now — defaults to the last deploy that went out, and
//         is required for a codebase with none on record
//
// It get-or-creates the codebase's Pre-deploy and Post-deploy projects and
// answers { deploy, projects: { predeploy, postdeploy } } — file what the
// audit finds into those two, then PATCH the deploy with its verdict.
// 409 (with data.failed, data.deploy, data.tickets) while the last audited
// deploy has no answer (`unanswered`) or post-deploy tickets from a deploy
// that went out are still open (`due`); 400 for no head, no base, or an
// empty window.
export default defineEventHandler(async (event) => {
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const store = loadStore()
  const path = monitorRepoParam(store, body.repo)
  const opened = openDeploy(store, path, body, now())
  if (!opened.ok) {
    // The standing projects the door made on the way stay made: a refused audit still has somewhere to read.
    saveStore(store)
    throw createError({ statusCode: opened.status, statusMessage: opened.error, data: opened.data })
  }
  saveStore(store)
  setResponseStatus(event, 201)
  return { deploy: deployView(store, opened.deploy), projects: { predeploy: opened.projects.predeploy, postdeploy: opened.projects.postdeploy } }
})
