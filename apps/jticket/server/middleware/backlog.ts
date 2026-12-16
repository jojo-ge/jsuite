// A backlog item (app/utils/backlog.ts) has a title and an overview and
// nothing to run: every write under /api/projects/:id/… but `promote` — auto
// mode, reviews, a branch, a share, Mark done — is 409 on one. Here rather
// than in each route, so a route added later is covered too.
import { backlogHoldsNothing, projectActionRef } from '../../app/utils/backlog'

export default defineEventHandler((event) => {
  const ref = projectActionRef(event.method, event.path)
  if (!ref) return
  const refused = backlogHoldsNothing(findByRef(loadStore().projects, ref))
  if (refused) throw createError({ statusCode: 409, statusMessage: refused })
})
