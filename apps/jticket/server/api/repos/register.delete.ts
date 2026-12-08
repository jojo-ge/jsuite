// Take one entry out of a codebase's decision register (?repo=&key=REG-n) —
// a decision the operator no longer holds. Returns { removed: entry }; 404
// for an entry the register doesn't hold.
import { findRegisterEntry } from '../../../app/utils/register'

export default defineEventHandler((event) => {
  const store = loadStore()
  const q = getQuery(event)
  const path = resolveRepoParam(store, q.repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const repo = findKnownRepo(store, path)
  const entry = findRegisterEntry(repo?.register ?? [], String(q.key ?? ''))
  if (!repo || !entry) throw createError({ statusCode: 404, statusMessage: `no register entry ${q.key ?? ''} in this codebase` })
  repo.register = (repo.register ?? []).filter((e) => e.id !== entry.id)
  saveStore(store)
  return { removed: entry }
})
