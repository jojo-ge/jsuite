// Get-or-create a codebase's two standing projects — Pre-deploy (what must be
// settled before the next deploy) and Post-deploy (what waits until after it)
// — the only place they are made (app/utils/deploys.ts). Idempotent: the
// first call for a repo creates them (201), every later call returns the same
// two (200), so an agent calls it before filing without checking first.
//
// Body: { repo }   // a path, ~/… or owner/name
// Returns { predeploy, postdeploy, created: ['predeploy' | 'postdeploy'] }.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ repo?: string }>(event)
  const probe = await probeRepo(String(body?.repo ?? ''))
  if (!probe.ok) throw createError({ statusCode: 400, statusMessage: `${probe.error}: ${probe.path}` })
  const store = loadStore()
  rememberRepo(store, { path: probe.path, slug: probe.slug ?? '', defaultBranch: probe.defaultBranch })
  const standing = ensureStanding(store, probe.path)
  if (standing.created.length) {
    saveStore(store)
    setResponseStatus(event, 201)
  }
  return standing
})
