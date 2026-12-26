// The repos jTicket has been pointed at before, most recently used first.
// Server-side (not per-browser localStorage) so an agent driving the HTTP API
// sees the same list the project form offers.
//
// Each row says whether the path is still there and which projects use it, so
// a clone that moved or a repo nothing points at any more is obvious. Rows
// carry the codebase's settings too: its prompt overrides, its worktree guide
// and links, the guide's derived `worktree` state, and its fleet record with
// that record's `fleetStanding`.
import { statSync } from 'node:fs'
import { VERIFY_CEILING_DEFAULT } from '../../../app/utils/runPlan'

export default defineEventHandler(() => {
  const store = loadStore()
  const repos = store.repos
    .map((r) => ({
      ...r,
      verifyCeiling: r.verifyCeiling ?? VERIFY_CEILING_DEFAULT,
      exists: pathExists(r.path),
      // The worktree guide's standing, re-derived per read (a changed source
      // file makes it stale) — codebase settings and the switcher show it.
      worktree: guideState(r.path, r.worktreeGuide),
      // The fleet record's standing, the same way (see app/utils/fleet.ts).
      fleetStanding: fleetRecordState(r.path, r.fleet),
      // Project keys pointing here. project.repo is stored as typed ('~/…'),
      // so compare on the resolved form.
      projects: store.projects.filter((p) => p.repo && expandHome(p.repo) === r.path).map((p) => p.key),
      // Gate health's unsolved test issues, most seen first: every hand-off
      // the browser builds that runs the checks names them (gateHealthNote).
      knownFlakes: knownFlakesFor(store, r.path),
    }))
    .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
  return { repos }
})

function pathExists(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
