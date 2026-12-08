// Record a decision in the register of a project's codebase, by the project:
//   { kind?: 'risk' | 'scoping' | 'gate' | 'other', statement, why?, source? }
// `source` defaults to the project's key — where the decision was made. The
// same rules as POST /api/repos/register: only what the operator decided, one
// already there word for word answered as it is (`existing: true`).
//
// Returns { entry, existing } (201 when written). 409 for a project with no
// codebase; 400 for an unknown kind or an empty statement.
import { addRegisterEntry, registerInputProblem } from '../../../../app/utils/register'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) ?? {}
  const store = loadStore()
  const project = findByRef(store.projects, getRouterParam(event, 'id'))
  if (!project) throw createError({ statusCode: 404, statusMessage: 'project not found' })
  const path = projectRepoPath(project)
  if (!path) throw createError({ statusCode: 409, statusMessage: `${project.key} has no codebase — a register belongs to one` })
  const problem = registerInputProblem(body)
  if (problem) throw createError({ statusCode: 400, statusMessage: problem })
  rememberRepo(store, { path }, { touch: false })
  const repo = findKnownRepo(store, path)!
  const source = typeof body.source === 'string' && body.source.trim() ? body.source : project.key
  const { entry, existing } = addRegisterEntry((repo.register ??= []), { ...body, source }, () => newId('reg'), now())
  saveStore(store)
  if (!existing) setResponseStatus(event, 201)
  return { entry, existing }
})
