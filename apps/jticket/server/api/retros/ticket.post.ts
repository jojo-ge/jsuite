// File retro backlog findings, one or several, as ONE ticket — what the pages
// call, for ticked findings and for a row's File as ticket alike
// (POST /api/retros/:id/ticket is the same for one, by its key). Body:
//
//   findings: string[]        RF-n or ids, one or more, all with one owner
//   project:  string          PROJ-n or id — in the codebase that owns them
//   agency?:  'afk' | 'hitl'  afk (default): agents pick it up
//
// The ticket is a `task` labelled `retro:finding` that lists every finding in
// its `retroFindings`: a section each with what happened, the change and the
// evidence, and an acceptance criterion each. They all read filed, and fixed
// once it is finished. Starts nothing. The operator's call: a retro session
// reports findings and never files them.
//
// 400 without findings or a project, for an unknown finding, for findings with
// different owners, for another agency, or with a project in another codebase; 404 for an unknown
// project; 409 for a project whose tickets aren't worked or that is done
// (record-only, research, backlog), or when a finding is filed (its ticket
// still open) or fixed — each named. Refused, no ticket is made.
// Returns { findings, ticket: {id, key, projectKey} }.
export default defineEventHandler(async (event) => {
  const body = (await readBody<{ findings?: unknown; project?: unknown; agency?: unknown }>(event)) ?? {}
  const store = loadStore()
  const res = fileRetroFindings(store, body, now(), JTICKET_PUBLIC)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  return res.value
})
