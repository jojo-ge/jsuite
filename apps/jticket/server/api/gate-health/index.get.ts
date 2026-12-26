// Gate health for a codebase (app/utils/gateIssues.ts): its gate issues —
// flaky tests, timeouts, infrastructure failures, tests a monitor found
// failing, and the derived figures over their line — each once, with its
// sightings; and, unless `figures=0`, a row per gate over the window.
//
//   ?repo=      the codebase (path, ~/… or slug) — or
//   ?project=   a project (PROJ-n or id), read as its codebase
//   ?all=1      every issue, not only the unsolved (open or filed)
//   ?status=    only those of one status: open | filed | fixed | dismissed
//   ?days=      the figures' window: 7, 14 (default) or 30
//   ?figures=0  the issues alone — what the page loads first (the figures
//               read every session's transcript: GET /api/gate-health/figures)
//   ?counts=1   only {repo, counts} — the sidebar's number
//
// The list's order: unsolved first, then the most sightings in the last 14
// days, then the most reruns they cost. Returns { repo, issues, counts:
// {open, filed, fixed, dismissed, unsolved}, lastPass, thresholds, gates?,
// runs?, … }.
import { GATE_ISSUE_STATUSES, LOAD_THRESHOLDS, type GateIssueStatus } from '../../../app/utils/gateIssues'
import { DERIVED_THRESHOLDS } from '../../../app/utils/gateFigures'

export default defineEventHandler(async (event) => {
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
  if (status && !(GATE_ISSUE_STATUSES as readonly string[]).includes(status)) {
    throw createError({ statusCode: 400, statusMessage: `status is one of ${GATE_ISSUE_STATUSES.join(', ')}` })
  }
  const all = q.all === '1' || q.all === 'true'
  const { issues, counts } = listGateIssues(store, repo, { all, status: status as GateIssueStatus | null })
  if (q.counts === '1') return { repo, counts }
  const base = {
    repo,
    issues,
    counts,
    lastPass: lastGatePass(store, repo),
    thresholds: { load: LOAD_THRESHOLDS, derived: DERIVED_THRESHOLDS },
  }
  if (q.figures === '0' || q.figures === 'false') return base
  const { all: _runs, ...figures } = await gateFiguresFor(store, repo, gateWindow(q.days))
  return { ...base, ...figures }
})
