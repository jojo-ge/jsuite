// What a monitor run's Move to build would work with — the modal asks before
// it opens. { offered, why, monitor, findings, counts, titles }:
//
//   findings  the run's findings, most urgent first: { key, title, priority,
//             severity, state, movable, work, note } — `work` is the ticket an
//             earlier move (from this run or another of the monitor's) made
//             for the same fingerprint; not `movable` while that one is open
//   counts    per level (critical | high | medium | low = all): how many
//             findings it takes in, and how many of those can be moved now
//   titles    per level: what the new build project is called when the
//             request names no title
//
// Not offered (`why` says so) for a project that isn't a monitor run, or a
// run that is still out or never reported.
export default defineEventHandler((event) => {
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  return promotePlace(store, project, now())
})
