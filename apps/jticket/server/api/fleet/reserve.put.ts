// Reserve one of a codebase's environments (?repo=), or let it go again:
//   { env: "<environment id>", reserved: true | false, why? }
// A reserved environment is the operator's own: no run, graph or picker takes
// it for a build. The mark is jTicket's (KnownRepo.reservedSlots); nothing is
// run and nothing in the environment changes. Returns { reserved: [...] }.
import { cleanReservedSlots } from '../../../app/utils/fleet'

export default defineEventHandler(async (event) => {
  const path = fleetRepoParam(loadStore(), getQuery(event).repo)
  const body = (await readBody<{ env?: unknown; reserved?: unknown; why?: unknown }>(event)) ?? {}
  if (typeof body.env !== 'string' || typeof body.reserved !== 'boolean') throw createError({ statusCode: 400, statusMessage: 'env and reserved (true or false) are required' })
  const env = body.env
  // Letting go of one the fleet no longer lists is fine; reserving one it doesn't is a typo.
  if (body.reserved && !(await getFleet(path)).environments.some((e) => e.id === env)) throw createError({ statusCode: 400, statusMessage: `no environment ${env} in this codebase's fleet` })
  const store = loadStore()
  if (!findKnownRepo(store, path)) rememberRepo(store, { path }, { touch: false })
  const repo = findKnownRepo(store, path)!
  const others = (repo.reservedSlots ?? []).filter((r) => r.env !== env)
  repo.reservedSlots = body.reserved ? cleanReservedSlots([...others, { env, why: body.why ?? '', at: now() }]) : others
  saveStore(store)
  // Every open Fleet page hears it without waiting for the next poll.
  void getFleet(path, 0).catch(() => {})
  return { reserved: repo.reservedSlots }
})
