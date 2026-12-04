// A codebase's retro backlog (app/utils/retroBacklog.ts): every finding its
// projects' retros reported, kept once however many retros raised it.
//
//   ?repo=     the codebase (path, ~/… or slug) — or
//   ?project=  a project (PROJ-n or id), read as its codebase
//   ?all=1     every finding, not only the open ones (open or filed)
//   ?status=   only those of one status: open | filed | fixed | dismissed
//
// A retro session reads this before it reports, so a finding seen before is
// sent as another sighting (`matches: RF-n`, the same fingerprint) rather
// than a new one. Most-seen first.
// Returns { repo, findings: [{...entry, status, projects, ticketNow}], counts }.
import { RETRO_FINDING_STATUSES, type RetroFindingStatus } from '../../../app/utils/retroBacklog'

export default defineEventHandler((event) => {
  const store = loadStore()
  const q = getQuery(event)
  let repo = resolveRepoParam(store, q.repo)
  if (!repo && q.project) {
    const project = findByRef(store.projects, String(q.project))
    if (!project) throw createError({ statusCode: 404, statusMessage: `project ${q.project} not found` })
    repo = projectRepoPath(project)
  }
  if (!repo) throw createError({ statusCode: 400, statusMessage: 'missing ?repo= (or ?project=)' })
  const status = q.status === undefined ? null : String(q.status)
  if (status && !(RETRO_FINDING_STATUSES as readonly string[]).includes(status)) {
    throw createError({ statusCode: 400, statusMessage: `status is one of ${RETRO_FINDING_STATUSES.join(', ')}` })
  }
  const all = q.all === '1' || q.all === 'true'
  return {
    repo,
    findings: listRetroFindings(store, repo, { all, status: status as RetroFindingStatus | null }),
    counts: retroBacklogCounts(store, repo),
  }
})
