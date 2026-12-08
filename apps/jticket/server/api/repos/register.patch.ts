// Change one entry of a codebase's decision register (?repo=&key=REG-n):
//   { kind?, statement?, why?, source? }   only the fields sent change
// Returns { entry }. 404 for an entry the register doesn't hold; 400 for an
// unknown kind or an empty statement.
import { findRegisterEntry, patchRegisterEntry, registerInputProblem } from '../../../app/utils/register'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const store = loadStore()
  const q = getQuery(event)
  const path = resolveRepoParam(store, q.repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const entry = findRegisterEntry(findKnownRepo(store, path)?.register ?? [], String(q.key ?? ''))
  if (!entry) throw createError({ statusCode: 404, statusMessage: `no register entry ${q.key ?? ''} in this codebase` })
  const problem = registerInputProblem(body, true)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  patchRegisterEntry(entry, body, now())
  saveStore(store)
  return { entry }
})
