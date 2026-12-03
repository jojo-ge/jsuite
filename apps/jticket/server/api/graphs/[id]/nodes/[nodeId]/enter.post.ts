// Move on into a node. Body: { note?, stackOn?, slot? }. Always works — it
// starts nothing: creates the node's project if it is still proposed, records
// the stacking choice, sets a build's confirmed slot as the codebase's slot
// variable ('' = none), and stamps enteredAt with the briefing shown.
// Returns { graph, node, project, created, briefing, slot, flags }.
export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  return enterGraphNode(String(getRouterParam(event, 'id')), String(getRouterParam(event, 'nodeId')), body)
})
