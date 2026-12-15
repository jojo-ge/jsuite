// Move to build, on the store: a monitor run's findings at a priority level
// and up become work tickets on a NEW build project in the run's codebase —
// one project per move, never one that already exists — and each finding
// records the ticket it became. The rules — the levels, what was
// moved before, what a work ticket carries — are app/utils/monitorPromote.ts;
// this file looks things up, mints and reports.
//
// Explicit imports, no Nitro globals: tests/monitorPromote.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code.
import {
  coercePromoteLevel,
  levelCounts,
  planPromote,
  promoteBlocker,
  promoteDraft,
  promoteProjectDescription,
  promoteProjectTitle,
  promoteRows,
  PROMOTE_TITLE_CAP,
  type PromoteLevel,
  type PromoteRow,
  type PromotedWork,
} from '../../app/utils/monitorPromote'
import { findingPriority, type MonitorPriority } from '../../app/utils/monitors'
import { monitorRuns, runFindingTickets } from './monitors'
import { mintTicket } from './reviewTickets'
import { codebasePath } from '../../app/utils/codebasePath'
import { cleanLabels, isFinishedStatus, newId, nextKey, type Project, type Store } from './store'

/** The build project a move made. */
export interface PromotedProject {
  id: string
  key: string
  title: string
  url: string
}

/** A new, empty build project in `repo` on `store` (the caller saves) — where one move's tickets go. */
function createBuildProject(store: Store, input: { title: string; description: string; repo: string }, at: string): Project {
  const project: Project = {
    id: newId('proj'),
    key: nextKey(store, 'project'),
    title: input.title,
    description: input.description,
    mode: 'standard',
    repo: codebasePath(input.repo),
    integrationBranch: '',
    integrationBase: '',
    starred: false,
    position: null,
    hidden: false,
    share: null,
    prompts: {},
    vars: {},
    createdAt: at,
    updatedAt: at,
  }
  store.projects.push(project)
  return project
}

/**
 * The work ticket each fingerprint of a monitor was last moved into, over all
 * of its runs — a finding is the same finding in every run that reports it.
 * A record whose ticket was deleted counts for nothing (it can be moved again).
 */
export function promotedWork(store: Pick<Store, 'projects' | 'tickets'>, monitorId: string): Map<string, PromotedWork> {
  const byId = new Map(store.tickets.map((t) => [t.id, t]))
  const projectKey = new Map(store.projects.map((p) => [p.id, p.key]))
  const latest = new Map<string, { at: string; work: PromotedWork }>()
  for (const run of monitorRuns(store, { id: monitorId })) {
    for (const finding of runFindingTickets(store, run)) {
      const moved = finding.promoted
      const ticket = moved ? byId.get(moved.ticketId) : undefined
      if (!moved || !ticket) continue
      const had = latest.get(finding.monitorFinding.fingerprint)
      if (had && had.at >= moved.at) continue
      latest.set(finding.monitorFinding.fingerprint, {
        at: moved.at,
        work: {
          ticketId: ticket.id,
          ticketKey: ticket.key,
          projectKey: projectKey.get(ticket.projectId ?? '') ?? '',
          status: ticket.status,
          finished: isFinishedStatus(ticket.status),
          completedAt: ticket.completedAt,
        },
      })
    }
  }
  return new Map([...latest].map(([fingerprint, v]) => [fingerprint, v.work]))
}

export interface PromotePlace {
  /** Whether the run's banner offers Move to build: a reported run. */
  offered: boolean
  /** Why it isn't offered — '' otherwise. */
  why: string
  monitor: { key: string; name: string } | null
  /** The run's findings, most urgent first, each with whether it can be moved now. */
  findings: PromoteRow[]
  /** Per level: how many findings it takes in and how many of those can be moved. */
  counts: Record<PromoteLevel, { findings: number; movable: number }>
  /** Per level: the title the new build project gets when the request names none. */
  titles: Record<PromoteLevel, string>
}

const titlesFor = (monitor: { name: string }, at: string): Record<PromoteLevel, string> => ({
  critical: promoteProjectTitle(monitor, 'critical', at),
  high: promoteProjectTitle(monitor, 'high', at),
  medium: promoteProjectTitle(monitor, 'medium', at),
  low: promoteProjectTitle(monitor, 'low', at),
})

/** GET /api/projects/:id/monitor-run/promote — what Move to build would work with. `at` is now (it dates the titles). */
export function promotePlace(store: Store, project: Project, at: string): PromotePlace {
  const why = promoteBlocker(project)
  const run = project.monitorRun
  const monitor = { key: run?.monitorKey ?? '', name: run?.monitorName ?? '' }
  if (why || !run) return { offered: false, why: why ?? '', monitor: null, findings: [], counts: levelCounts([]), titles: titlesFor(monitor, at) }
  const work = promotedWork(store, run.monitorId)
  const findings = promoteRows(runFindingTickets(store, project), (fp) => work.get(fp) ?? null, run.reportedAt)
  return { offered: true, why: '', monitor, findings, counts: levelCounts(findings), titles: titlesFor(monitor, at) }
}

export interface PromoteResult {
  /** The new build project the tickets were filed on; null when there was nothing to move (none is made). */
  project: PromotedProject | null
  level: PromoteLevel | null
  /** Each finding moved now, and the work ticket it became. */
  sent: Array<{ key: string; ticketKey: string; priority: MonitorPriority }>
  /** Findings whose work ticket already exists — nothing new filed. */
  already: Array<{ key: string; ticketKey: string }>
  refused: Array<{ key: string; why: string }>
}

/**
 * POST /api/projects/:id/monitor-run/promote {level?, ticketKeys?, title?,
 * agency?} on a store the caller loaded (and saves when something was sent):
 * a new build project is made in the run's codebase (`title`, or one named
 * after the monitor, the level and the day), and every finding of the run at
 * `level` and up — or the named ones, or the named ones among those at the
 * level — becomes a `bug` ticket on it (AFK unless `agency: 'hitl'`) and
 * records it (`promoted`). One whose fingerprint already has an open work
 * ticket files nothing; with nothing to move, no project is made.
 */
export function promoteFindings(
  store: Store,
  project: Project,
  body: { level?: unknown; ticketKeys?: unknown; title?: unknown; agency?: unknown },
  ts: string,
  base: string,
): { ok: true; result: PromoteResult } | { ok: false; status: number; error: string } {
  const blocked = promoteBlocker(project)
  const run = project.monitorRun
  if (blocked || !run) return { ok: false, status: 409, error: blocked ?? `${project.key} is not a monitor run` }

  const level = body.level === undefined || body.level === null ? null : coercePromoteLevel(body.level)
  if (body.level !== undefined && body.level !== null && !level) return { ok: false, status: 400, error: 'level is critical, high, medium or low (that priority and up) — or all' }
  const keys = Array.isArray(body.ticketKeys) ? body.ticketKeys.map(String) : null
  if (!level && !keys?.length) return { ok: false, status: 400, error: 'send {level: critical|high|medium|low|all} — the findings at that priority and up — or {ticketKeys: [...]}' }
  if (body.agency !== undefined && body.agency !== 'afk' && body.agency !== 'hitl') return { ok: false, status: 400, error: 'agency is afk (agents pick the tickets up) or hitl (a human looks first)' }

  if (body.title !== undefined && typeof body.title !== 'string') return { ok: false, status: 400, error: "title must be text — the new build project's title" }
  if (!project.repo) return { ok: false, status: 409, error: `${project.key} has no codebase, so there is nowhere to make its build project` }
  const monitor = { key: run.monitorKey, name: run.monitorName }

  const work = promotedWork(store, run.monitorId)
  const plan = planPromote({
    level,
    keys,
    tickets: store.tickets.filter((t) => t.projectId === project.id),
    workFor: (fp) => work.get(fp) ?? null,
    runReportedAt: run.reportedAt,
    projectKey: project.key,
  })
  const sent: PromoteResult['sent'] = []
  // Nothing to move makes no project: an empty build would only be litter.
  if (!plan.send.length) return { ok: true, result: { project: null, level, sent, already: plan.already, refused: plan.refused } }
  const to = createBuildProject(
    store,
    {
      title: (typeof body.title === 'string' ? body.title.trim().slice(0, PROMOTE_TITLE_CAP) : '') || promoteProjectTitle(monitor, level, ts),
      description: promoteProjectDescription({ monitor, run: project.key, level, count: plan.send.length, base }),
      repo: project.repo,
    },
    ts,
  )
  for (const { source, again } of plan.send) {
    const draft = promoteDraft(source, {
      monitor,
      run: project.key,
      base,
      agency: body.agency === 'hitl' ? 'hitl' : 'afk',
      again,
    })
    const ticket = mintTicket(store, to, { ...draft, labels: cleanLabels(draft.labels) }, ts)
    source.promoted = { ticketId: ticket.id, ticketKey: ticket.key, projectId: to.id, at: ts }
    source.updatedAt = ts
    sent.push({ key: source.key, ticketKey: ticket.key, priority: findingPriority(source.monitorFinding) })
  }
  return { ok: true, result: { project: { id: to.id, key: to.key, title: to.title, url: `/projects/${to.key}` }, level, sent, already: plan.already, refused: plan.refused } }
}
