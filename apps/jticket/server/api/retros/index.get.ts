// The retro backlog (app/utils/retroBacklog.ts): every finding the projects'
// retros reported, kept once however many retros raised it, each owned by the
// codebase that must make the fix.
//
//   ?repo=     a codebase (path, ~/… or slug): the findings it owns, whichever
//              codebase's retros reported them, and in `reportedForOthers`
//              what its own retros reported that another codebase owns, every
//              status — the Retros page
//   ?project=  a project (PROJ-n or id): every codebase's findings, and
//              `codebases`, those a retro can name as owner — what a retro
//              session reads before it reports, so the fixed ones are listed
//              too, after the open ones
//   ?ticket=   a ticket (TICK-n or id): the findings it lists, every status, in
//              its order — the ticket's window
//   ?findings= findings by key or id, comma-separated: those, every status, in
//              that order, one that no longer exists left out — a project's
//              Retro tab, and a session reading one whole
//   ?full=1    each finding whole, with its detail, its suggestion, every
//              sighting's evidence and `cameBack`; without it a short row
//              (RetroFindingRow), enough to match a finding against
//   ?all=1     every finding, not only those listed by default: the open ones
//              (open or filed), and with ?project= the fixed ones
//   ?status=   only those of one status: open | filed | fixed | dismissed
//
// A finding seen before is then sent as another sighting (`matches: RF-n`, the
// same fingerprint) rather than a new one. Most-seen first.
// A row is { key, owner, status, category, fingerprint, title, projects,
// ticketNow }: `projects` how many projects' retros reported it, `ticketNow`
// the ticket that holds it ({key, status, projectKey, finishedAt}). `cameBack`
// is every time a fixed one opened again, oldest first, with the ticket whose
// fix did not hold and when that had finished.
// Returns { repo, findings, counts }, with ?repo= { reportedForOthers }, and
// with ?project= { codebases: [{path, slug}] }; `repo` is then the project's.
// ?ticket= returns { ticket, findings }, ?findings= { findings }.
import { RETRO_FINDING_STATUSES, retroFindingRow, type RetroFindingRow, type RetroFindingStatus } from '../../../app/utils/retroBacklog'

export default defineEventHandler((event) => {
  const store = loadStore()
  const q = getQuery(event)
  const status = q.status === undefined ? null : String(q.status)
  if (status && !(RETRO_FINDING_STATUSES as readonly string[]).includes(status)) {
    throw createError({ statusCode: 400, statusMessage: `status is one of ${RETRO_FINDING_STATUSES.join(', ')}` })
  }
  const on = (v: unknown) => v === '1' || v === 'true'
  const opts = { all: on(q.all), status: status as RetroFindingStatus | null }
  const shown = (findings: RetroFindingRow[]) => (on(q.full) ? findings : findings.map(retroFindingRow))
  if (q.findings) return { findings: shown(namedRetroFindings(store, String(q.findings).split(',').map((ref) => ref.trim()))) }
  if (q.ticket) {
    const ticket = findByRef(store.tickets, String(q.ticket))
    if (!ticket) throw createError({ statusCode: 404, statusMessage: `ticket ${q.ticket} not found` })
    return { ticket: ticket.key, findings: shown(ticketRetroFindings(store, ticket)) }
  }
  const repo = resolveRepoParam(store, q.repo)
  if (repo) return { repo, findings: shown(listRetroFindings(store, repo, opts)), counts: retroBacklogCounts(store, repo), reportedForOthers: shown(listReportedForOthers(store, repo)) }
  if (!q.project) throw createError({ statusCode: 400, statusMessage: 'missing ?repo= (or ?project=, ?ticket= or ?findings=)' })
  const project = findByRef(store.projects, String(q.project))
  if (!project) throw createError({ statusCode: 404, statusMessage: `project ${q.project} not found` })
  const { findings, ...rest } = retroBacklogForProject(store, opts)
  return { repo: projectRepoPath(project), ...rest, findings: shown(findings) }
})
