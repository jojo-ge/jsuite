// What the operator's words mean: {decision, ask, pick | own | unsure,
// clashes?}. `late: true` = those words were replaced meanwhile, and nothing
// changed.
export default defineEventHandler(async (event) => postContractReading(getRouterParam(event, 'id'), await readBody(event)))
