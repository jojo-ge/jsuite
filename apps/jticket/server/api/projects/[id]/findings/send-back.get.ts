// Where this review project's findings would go back to — the Review tab asks
// before it offers Send back. { offered, why, graph, target, ticketType }:
// offered only for a plan review whose plan still exists.
export default defineEventHandler((event) => {
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const { rule: _rule, ...place } = sendBackPlace(store, project)
  return place
})
