// A codebase's decision register (?repo= path, ~/… or slug): what its operator
// decided about how work is cut and what counts as risky here — the entries a
// planning session reads before it asks (app/utils/register.ts). `?kind=`
// narrows to one kind (risk, scoping, gate, other).
//
// Returns { repo, entries: [{id, key: 'REG-n', kind, statement, why, source,
// createdAt, updatedAt}], markdown } — `markdown` is the register as a
// hand-off carries it ('' when empty). A codebase jTicket hasn't seen yet
// answers an empty register, not a 404: nothing has been decided there.
import { REGISTER_KINDS, registerMarkdown } from '../../../app/utils/register'

export default defineEventHandler((event) => {
  const store = loadStore()
  const q = getQuery(event)
  const path = resolveRepoParam(store, q.repo)
  if (!path) throw createError({ statusCode: 400, statusMessage: 'missing ?repo=' })
  const kind = typeof q.kind === 'string' ? q.kind : ''
  if (kind && !(REGISTER_KINDS as readonly string[]).includes(kind)) throw createError({ statusCode: 400, statusMessage: `kind is one of ${REGISTER_KINDS.join(', ')}` })
  const all = findKnownRepo(store, path)?.register ?? []
  const entries = kind ? all.filter((e) => e.kind === kind) : all
  return { repo: path, entries, markdown: registerMarkdown(entries) }
})
