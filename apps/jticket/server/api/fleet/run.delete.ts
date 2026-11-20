// Stop the action running on an environment (?repo=&env=): SIGTERM to the
// job's process group. `stopped: false` when nothing was running there.
export default defineEventHandler((event) => {
  const query = getQuery(event)
  const path = fleetRepoParam(loadStore(), query.repo)
  const env = String(query.env ?? '')
  if (!env) throw createError({ statusCode: 400, statusMessage: 'missing ?env=' })
  return stopFleetJob(path, env)
})
