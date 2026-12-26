// Fold a codebase's old projects into its standing two: the open tickets of
// every audit board (a mode-predeploy project, one per audit run) move to
// Pre-deploy, those of every follow-ups project ("PROJ-7 follow ups") to
// Post-deploy, and each emptied project is marked done — its finished tickets
// and docs stay with it as its record. A project with work in flight (a run
// on, a ticket in progress or with a local PR open, a share) is skipped whole.
//
// Body: { repo, projects?: [PROJ-n] }   // projects = fold only these
// Returns { folded: [{project, to, into, moved}], skipped: [{project, why}], projects }.
// Starts nothing. GET the same path for a dry run.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ repo?: unknown; projects?: unknown }>(event)) ?? {}
  const store = loadStore()
  const path = monitorRepoParam(store, body.repo)
  const result = foldIn(store, path, body.projects, now())
  saveStore(store)
  return result
})
