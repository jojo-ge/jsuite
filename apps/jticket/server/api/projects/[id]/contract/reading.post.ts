// What the operator's words mean: {decision, ask, pick | own | gaps | unsure,
// clashes?, reply?, source?, change?: {decisions?, clashes?, drop?}}.
// `late: true` = those words were replaced meanwhile, and nothing changed.
export default defineEventHandler(async (event) => postContractReading(getRouterParam(event, 'id'), await readBody(event)))
