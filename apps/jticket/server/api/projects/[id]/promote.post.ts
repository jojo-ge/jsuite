// Promote a backlog item: make the project it turned out to be, and close the
// item. What the `jpromote` skill calls once the operator says so. Body:
//
//   mode:        'research' | 'plan' | 'standard' (a build)
//   title:       the new project's name
//   description: its overview, written from what was agreed
//   research?:   {outcome} — a research project's outcome instruction
//
// The project is a new one, in the item's codebase. The item is marked done
// with `promotedTo` naming it, and keeps its own title and overview: the
// record of what was first asked for. Starts nothing.
//
// 400 for a missing mode, title or description; 409 when the project isn't a
// backlog item, has no codebase, or was promoted already (one whose project
// has been deleted since can be promoted again). 201 { project, item }.
export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => null)
  const store = loadStore()
  const item = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!item) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const res = promoteBacklogItem(store, item, body)
  if (!res.ok) throw createError({ statusCode: res.status, statusMessage: res.error })
  saveStore(store)
  setResponseStatus(event, 201)
  return { project: res.project, item: res.item }
})
