// One deploy (DEP-n or its id): its window, the audit's verdict and report,
// the answer, the pre-deploy tickets its audit filed (`filed`) and the
// post-deploy tickets due for it (`dueTickets`) as they stand now, its
// inspection and its release notes.
export default defineEventHandler((event) => {
  const store = loadStore()
  return deployView(store, deployByRef(store, getRouterParam(event, 'key')))
})
