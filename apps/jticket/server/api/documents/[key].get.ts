// GET /api/documents/:key — the documents layer's route, overridden here (an
// app route wins over a layer's at the same path) so the key may also be a
// jTicket doc's key or id: /api/documents/DOC-94 answers the document DOC-94
// wraps, with no /api/docs lookup for its documentKey first. A pool key still
// answers exactly as the layer's route does. See server/utils/documentRef.ts.
export default defineEventHandler(async (event) => {
  const doc = await readDocumentByRef(loadStore().docs, getRouterParam(event, 'key') || '')
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'No such explainer' })
  return doc
})
