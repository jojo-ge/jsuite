// Reopen a project: take its Done mark off. Its retro and the findings that
// came back stay; a retro still running carries on.
// Returns { project, wasDone }.
export default defineEventHandler((event) => reopenProject(String(getRouterParam(event, 'id'))))
