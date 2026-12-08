// Record a decision in a codebase's register (?repo=):
//   { kind?: 'risk' | 'scoping' | 'gate' | 'other', statement, why?, source? }
// `statement` is the decision in the operator's words; `source` says where it
// was decided (a project, graph or doc key). One already there word for word
// is answered as it is (`existing: true`, 200) rather than written twice.
//
// A session records only what the operator decided — an answer they gave, a
// correction they made — never its own reading of what they would want.
//
// Returns { entry, existing } (201 when written). 400: no ?repo=, an unknown
// kind, an empty or over-long statement.
import { addRegisterEntry, registerInputProblem } from '../../../app/utils/register'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const store = loadStore()
  const path = resolveRepoParam(store, getQuery(event).repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const problem = registerInputProblem(body)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  rememberRepo(store, { path }, { touch: false })
  const repo = findKnownRepo(store, path)!
  const { entry, existing } = addRegisterEntry((repo.register ??= []), body, () => newId('reg'), now())
  saveStore(store)
  if (!existing) setResponseStatus(event, 201)
  return { entry, existing }
})
