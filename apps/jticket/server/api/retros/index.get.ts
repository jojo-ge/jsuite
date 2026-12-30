// The retro backlog (app/utils/retroBacklog.ts): every finding the projects'
// retros reported, kept once however many retros raised it, each owned by the
// codebase that must make the fix.
//
//   ?repo=     a codebase (path, ~/… or slug): the findings it owns, whichever
//              codebase's retros reported them, and in `reportedForOthers`
//              what its own retros reported that another codebase owns, every
//              status — the Retros page
//   ?project=  a project (PROJ-n or id): every codebase's findings, and
//              `codebases`, those its retro can name as owner — what a retro
//              session reads before it reports, so the fixed ones are listed
//              too, after the open ones — and the project's Retro tab
//   ?ticket=   a ticket (TICK-n or id): the findings it lists, every status, in
//              its order — the ticket's window
//   ?all=1     every finding, not only those listed by default: the open ones
//              (open or filed), and with ?project= the fixed ones
//   ?status=   only those of one status: open | filed | fixed | dismissed
//
// A finding seen before is then sent as another sighting (`matches: RF-n`, the
// same fingerprint) rather than a new one. Most-seen first.
// `ticketNow` is the ticket that holds a finding ({key, status, projectKey,
// finishedAt}); `cameBack` every time a fixed one opened again, oldest first,
// with the ticket whose fix did not hold and when that had finished.
// Returns { repo, findings: [{...entry, status, projects, ticketNow}], counts },
// with ?repo= { reportedForOthers }, and with ?project= { codebases: [{path, slug}] }; `repo` is then the project's.
// ?ticket= returns { ticket, findings }.
import { RETRO_FINDING_STATUSES, type RetroFindingStatus } from '../../../app/utils/retroBacklog'

export default defineEventHandler((event) => {
  const store = loadStore()
  const q = getQuery(event)
  const status = q.status === undefined ? null : String(q.status)
  if (status && !(RETRO_FINDING_STATUSES as readonly string[]).includes(status)) {
    throw createError({ statusCode: 400, statusMessage: `status is one of ${RETRO_FINDING_STATUSES.join(', ')}` })
  }
  const opts = { all: q.all === '1' || q.all === 'true', status: status as RetroFindingStatus | null }
  if (q.ticket) {
    const ticket = findByRef(store.tickets, String(q.ticket))
    if (!ticket) throw createError({ statusCode: 404, statusMessage: `ticket ${q.ticket} not found` })
    return { ticket: ticket.key, findings: ticketRetroFindings(store, ticket) }
  }
  const repo = resolveRepoParam(store, q.repo)
  if (repo) return { repo, findings: listRetroFindings(store, repo, opts), counts: retroBacklogCounts(store, repo), reportedForOthers: listReportedForOthers(store, repo) }
  if (!q.project) throw createError({ statusCode: 400, statusMessage: 'missing ?repo= (or ?project= or ?ticket=)' })
  const project = findByRef(store.projects, String(q.project))
  if (!project) throw createError({ statusCode: 404, statusMessage: `project ${q.project} not found` })
  return { repo: projectRepoPath(project), ...retroBacklogForProject(store, project, opts) }
})
