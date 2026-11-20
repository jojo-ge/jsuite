export default defineEventHandler((event) => {
  const id = getRouterParam(event, 'id')
  const store = loadStore()
  const project = findByRef(store.projects, id)
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })

  // A monitor run's finding tickets are its record: they go with it rather
  // than landing in the backlog (anything added beside them is orphaned as usual).
  if (project.mode === 'monitor') {
    deleteMonitorRun(store, project, now())
    saveStore(store)
    return { ok: true }
  }
  store.projects = store.projects.filter((p) => p.id !== project.id)
  // Orphan the project's tickets and docs rather than deleting them.
  for (const t of store.tickets) {
    if (t.projectId === project.id) {
      t.projectId = null
      // A ticket-plan draft leaves its plan as a plain backlog ticket.
      t.plannedFor = null
      t.updatedAt = now()
    }
  }
  for (const d of store.docs) {
    if (d.projectId === project.id) {
      d.projectId = null
      d.updatedAt = now()
    }
  }
  // Local PRs are meaningless without their project's repo — drop the records
  // (branches on disk are untouched).
  store.prs = store.prs.filter((pr) => pr.projectId !== project.id)
  // Its graph node stays, proposed again under the project's title.
  detachProjectFromGraphs(store, project)
  saveStore(store)
  return { ok: true }
})
