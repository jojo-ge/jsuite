// Write a codebase's fleet record (?repo=) — the fleet setup session calls
// this once it has proven the commands. Replaces the whole record:
//   { state: argv, run?: argv template, locks?: argv, notes?: markdown, sources?: [repo-relative paths], verified?: bool, author?: string }
// The state command — and the locks command, when there is one — is run once
// here and checked against the contract (GET /api/fleet/contract): a record
// whose output doesn't hold is refused (400) with the first problem, so a
// broken one is never saved. A repo
// jTicket hasn't seen yet is remembered, as long as it is a real clone.
export default defineEventHandler(async (event) => {
  const path = resolveRepoParam(loadStore(), getQuery(event).repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const body = (await readBody<Record<string, unknown>>(event)) ?? {}

  const probe = findKnownRepo(loadStore(), path) ? null : await probeRepo(path)
  if (probe && !probe.ok) throw createError({ statusCode: 400, statusMessage: `${probe.error}: ${probe.path}` })

  const built = buildFleetRecord(path, body, now())
  if (!built.ok) throw createError({ statusCode: 400, statusMessage: built.error })
  const proof = await readContractState(path, built.record)
  if (!proof.ok) throw createError({ statusCode: 400, statusMessage: `the state command does not hold the contract — ${proof.error}` })
  const locks = built.record.locks.length ? await runLocksCommand(path, built.record.locks) : null
  if (locks && !locks.ok) throw createError({ statusCode: 400, statusMessage: `the locks command does not hold the contract — ${locks.error}` })

  // The proof took a moment — write into the store as it is now.
  const store = loadStore()
  if (probe?.ok && !findKnownRepo(store, path)) {
    rememberRepo(store, { path: probe.path, slug: probe.slug ?? '', defaultBranch: probe.defaultBranch }, { touch: false })
  }
  const repo = findKnownRepo(store, path)
  if (!repo) throw createError({ statusCode: 404, statusMessage: `not a known codebase: ${path}` })
  repo.fleet = built.record
  saveStore(store)
  return { repo: path, record: built.record, ...fleetRecordState(path, built.record), environments: proof.environments.length, locks: locks?.ok ? locks.locks.length : 0 }
})
