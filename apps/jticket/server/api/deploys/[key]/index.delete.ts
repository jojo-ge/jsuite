// Remove a deploy record — one opened by mistake. Its tickets, the audit's
// report and any release notes stay; the sessions still out for it are
// closed. The next audit's base is then the last deploy that went out before it.
export default defineEventHandler(async (event) => {
  const key = getRouterParam(event, 'key')
  await cancelDeployInspection(key).catch(() => false)
  await cancelDeployNotes(key).catch(() => false)
  const store = loadStore()
  const deploy = deployByRef(store, key)
  store.deploys = (store.deploys ?? []).filter((d) => d.id !== deploy.id)
  saveStore(store)
  return { ok: true }
})
