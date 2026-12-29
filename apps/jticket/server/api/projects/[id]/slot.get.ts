// The slots a build could be given, for the integration-branch card's picker.
//
// Returns { slotVar, why, value, slots, proposed }: `value` is the slot set on
// the project ('' = none: its run takes one when it starts), `why` says why
// there are none to choose from. Runs the codebase's fleet state command.
export default defineEventHandler(async (event) => {
  const project = findByRef(loadStore().projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const read = await readSlots(project.repo)
  const choice = read.choose(loadStore(), { exclude: project.key })
  return { slotVar: read.slotVar, why: read.why, value: (project.vars?.[read.slotVar] ?? '').trim(), slots: choice?.slots ?? [], proposed: choice?.proposed ?? null }
})
