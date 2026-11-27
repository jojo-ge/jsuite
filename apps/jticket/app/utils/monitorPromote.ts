// Move to build — a monitor run's findings, turned into work.
//
// A monitor project holds records: its finding tickets are never dispatched,
// and they have to stay where they are, because the next run tells a
// recurring finding from a new one by reading them. So "moving" a finding
// files a **work ticket** for it and leaves the record in place, marked with
// the ticket it became (`ticket.promoted`).
//
// The human picks a **level** — the run's triage (`monitorFinding.priority`):
// critical only, high and up, medium and up, or all — and every move makes
// its own **new build project** in the run's codebase for the tickets; none
// goes into a project that already exists. A finding is the same finding across runs by its
// fingerprint, so one that an earlier run already moved is not filed twice:
// while its work ticket is open it is skipped, and it is offered again only
// once that ticket was closed and a later run still found it.
//
// Pure: no Nuxt, no store, no I/O — tests/monitorPromote.test.ts. The store
// side is server/utils/monitorPromote.ts.
import { atOrAbove, findingPriority, MONITOR_PRIORITIES, priorityLabel, sortByPriority, type MonitorPriority, type MonitorRun, type MonitorSeverity, type TicketMonitorFinding } from './monitors'
import { projectTypeLabel } from './projectType'

/** What a finding ticket records once it was moved (`ticket.promoted`). */
export interface TicketPromoted {
  /** The work ticket it became, and that ticket's project. The key is kept for display; the id is what's looked up. */
  ticketId: string
  ticketKey: string
  projectId: string
  at: string
}

/** Every ticket a move files carries this label. */
export const PROMOTED_LABEL = 'monitor:promoted'

// ── The level ───────────────────────────────────────────────────────────────

/** A level is a priority read as a threshold: that priority and everything more urgent. */
export type PromoteLevel = MonitorPriority

export const PROMOTE_LEVELS: ReadonlyArray<{ level: PromoteLevel; label: string }> = [
  { level: 'critical', label: 'Critical only' },
  { level: 'high', label: 'High and up' },
  { level: 'medium', label: 'Medium and up' },
  { level: 'low', label: 'All' },
]

export const promoteLevelLabel = (level: PromoteLevel) => PROMOTE_LEVELS.find((l) => l.level === level)!.label

/** A level as a request names it — one of the four priorities, or `all` (= `low` and up); null for anything else. */
export function coercePromoteLevel(v: unknown): PromoteLevel | null {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (s === 'all') return 'low'
  return (MONITOR_PRIORITIES as readonly string[]).includes(s) ? (s as PromoteLevel) : null
}

// ── Whether a run offers it, and where findings may go ──────────────────────

/** Why a project's findings can't be moved — null when they can. */
export function promoteBlocker(project: { key: string; mode: string; monitorRun?: Pick<MonitorRun, 'status' | 'reportedAt'> | null }): string | null {
  if (project.mode !== 'monitor' || !project.monitorRun) return `${project.key} is a ${projectTypeLabel(project.mode)} project — only a monitor run's findings are moved to a build`
  if (project.monitorRun.status === 'running') return `${project.key} is still running — its findings land when it reports`
  if (!project.monitorRun.reportedAt) return `${project.key} never reported, so it has no findings to move`
  return null
}

export const PROMOTE_TITLE_CAP = 200

/** The new build project's title when the human gave none: the monitor, the level and the day — `Aikido Scan fixes — high and up · 2026-11-28`. */
export function promoteProjectTitle(monitor: { name: string }, level: PromoteLevel | null, at: string): string {
  const scope = level ? ` — ${promoteLevelLabel(level).toLowerCase()}` : ''
  // The day as the human's clock has it, like a run's own title (monitorRunTitle).
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = Number.isNaN(d.getTime()) ? at.slice(0, 10) : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${monitor.name} fixes${scope} · ${day}`.slice(0, PROMOTE_TITLE_CAP)
}

/** The new build project's description: where its tickets came from. `base` is jTicket's public URL. */
export function promoteProjectDescription(ctx: { monitor: { key: string; name: string }; run: string; level: PromoteLevel | null; count: number; base: string }): string {
  const what = ctx.level ? `its findings at ${promoteLevelLabel(ctx.level).toLowerCase()}` : 'the findings picked there'
  return `Work on what the monitor ${ctx.monitor.key} — ${ctx.monitor.name} found in its run [${ctx.run}](${ctx.base}/projects/${ctx.run}): ${what}, ${ctx.count} ticket${ctx.count === 1 ? '' : 's'}. Each ticket links back to the finding it came from; the findings themselves stay on the run as its record.`
}

// ── What was moved before ───────────────────────────────────────────────────

/** The work ticket a finding (by fingerprint, in any run of its monitor) was moved into, as it stands now. */
export interface PromotedWork {
  ticketId: string
  ticketKey: string
  projectKey: string
  status: string
  finished: boolean
  completedAt: string | null
}

/**
 * Whether a finding can be moved now, given the work ticket an earlier move
 * made for its fingerprint (null = none, or that ticket was deleted):
 *
 *   - no work ticket                      → movable
 *   - one still open                      → not movable: that ticket is the work
 *   - one closed BEFORE this run reported → movable again: the fix didn't take,
 *     the run still found it (`again` is the closed ticket)
 *   - one closed after this run reported  → not movable: the work was done
 *     since this run read the thing; a newer run says whether it held
 */
export function promoteStanding(work: PromotedWork | null, runReportedAt: string | null): { movable: boolean; again: PromotedWork | null } {
  if (!work) return { movable: true, again: null }
  if (!work.finished) return { movable: false, again: null }
  const outlived = !!runReportedAt && !!work.completedAt && runReportedAt > work.completedAt
  return outlived ? { movable: true, again: work } : { movable: false, again: null }
}

// ── The plan ────────────────────────────────────────────────────────────────

/** A ticket on the run's project, as the planner reads it. */
export interface PromoteSource {
  id: string
  key: string
  title: string
  description: string
  monitorFinding?: TicketMonitorFinding
}

/** One finding of the run, as the modal lists it. */
export interface PromoteRow {
  key: string
  title: string
  priority: MonitorPriority
  severity: MonitorSeverity
  state: 'new' | 'recurring'
  movable: boolean
  /** The work ticket an earlier move made for it; null when there is none. */
  work: PromotedWork | null
  /** Why it isn't movable, or that it is being moved a second time — '' otherwise. */
  note: string
}

const workNote = (work: PromotedWork, movable: boolean) =>
  movable
    ? `${work.ticketKey} (${work.projectKey}) was closed, and this run still found it`
    : work.finished
      ? `fixed as ${work.ticketKey} (${work.projectKey}) since this run`
      : `already ${work.ticketKey} on ${work.projectKey}`

/** The run's findings, most urgent first, each with whether it can be moved now. */
export function promoteRows<S extends PromoteSource>(tickets: S[], workFor: (fingerprint: string) => PromotedWork | null, runReportedAt: string | null): PromoteRow[] {
  const rows = tickets
    .filter((t): t is S & { monitorFinding: TicketMonitorFinding } => !!t.monitorFinding)
    .map((t) => {
      const work = workFor(t.monitorFinding.fingerprint)
      const { movable } = promoteStanding(work, runReportedAt)
      return {
        key: t.key,
        title: t.title,
        priority: findingPriority(t.monitorFinding),
        severity: t.monitorFinding.severity,
        state: t.monitorFinding.state,
        movable,
        work,
        note: work ? workNote(work, movable) : '',
      }
    })
  return sortByPriority(rows)
}

/** The rows a level takes in: everything at that priority and up. */
export const rowsAtLevel = <R extends Pick<PromoteRow, 'priority'>>(rows: R[], level: PromoteLevel): R[] => rows.filter((r) => atOrAbove(r.priority, level))

/** Per level: how many findings it takes in, and how many of those can be moved now. */
export function levelCounts(rows: ReadonlyArray<Pick<PromoteRow, 'priority' | 'movable'>>): Record<PromoteLevel, { findings: number; movable: number }> {
  const count = (level: PromoteLevel) => {
    const at = rows.filter((r) => atOrAbove(r.priority, level))
    return { findings: at.length, movable: at.filter((r) => r.movable).length }
  }
  return { critical: count('critical'), high: count('high'), medium: count('medium'), low: count('low') }
}

export interface PromotePlan<S extends PromoteSource> {
  /** Findings to move: each gets a work ticket. `again` is the closed ticket an earlier move made. */
  send: Array<{ source: S & { monitorFinding: TicketMonitorFinding }; again: PromotedWork | null }>
  /** Findings whose work ticket already exists — nothing new is filed. */
  already: Array<{ key: string; ticketKey: string }>
  /** Named keys that can't be moved, and why. */
  refused: Array<{ key: string; why: string }>
}

/**
 * What a Move to build press does. `level` takes every finding at that
 * priority and up; `keys` names tickets — on their own they are the pick,
 * beside a level they narrow it (the modal's unticked rows are left out; a
 * named one below the level is refused). `tickets` are the run project's
 * tickets; a key named twice counts once. Most urgent first.
 */
export function planPromote<S extends PromoteSource>(input: {
  level: PromoteLevel | null
  keys: readonly string[] | null
  tickets: S[]
  workFor: (fingerprint: string) => PromotedWork | null
  runReportedAt: string | null
  projectKey: string
}): PromotePlan<S> {
  type Finding = S & { monitorFinding: TicketMonitorFinding }
  const plan: PromotePlan<S> = { send: [], already: [], refused: [] }
  const { level } = input
  const isFinding = (t: S): t is Finding => !!t.monitorFinding
  let picked: Finding[]
  if (input.keys) {
    picked = []
    const byKey = new Map(input.tickets.map((t) => [t.key.toUpperCase(), t]))
    const seen = new Set<string>()
    for (const raw of input.keys) {
      const key = String(raw).trim().toUpperCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      const t = byKey.get(key)
      if (!t) plan.refused.push({ key, why: `not a ticket on ${input.projectKey}` })
      else if (!isFinding(t)) plan.refused.push({ key: t.key, why: 'not a monitor finding — only findings are moved to a build' })
      else if (level && !atOrAbove(findingPriority(t.monitorFinding), level)) plan.refused.push({ key: t.key, why: `its priority is ${findingPriority(t.monitorFinding)}, below ${level}` })
      else picked.push(t)
    }
  } else {
    picked = input.tickets.filter(isFinding).filter((t) => !level || atOrAbove(findingPriority(t.monitorFinding), level))
  }
  const byUrgency = [...picked].sort((a, b) => MONITOR_PRIORITIES.indexOf(findingPriority(a.monitorFinding)) - MONITOR_PRIORITIES.indexOf(findingPriority(b.monitorFinding)))
  for (const source of byUrgency) {
    const work = input.workFor(source.monitorFinding.fingerprint)
    const { movable, again } = promoteStanding(work, input.runReportedAt)
    if (movable) plan.send.push({ source, again })
    else plan.already.push({ key: source.key, ticketKey: work!.ticketKey })
  }
  return plan
}

// ── The work ticket ─────────────────────────────────────────────────────────

/** The footer a run writes on a finding ticket ("A record, not work: …") — wrong on the work ticket it becomes. */
const RECORD_FOOTER = /\n-{3,}\n+A record, not work:[\s\S]*$/

/**
 * The work ticket a finding becomes on the build: the finding's title, its
 * description without the record-only footer, and a link back to the finding
 * and its run. AFK unless the human said to look first (`agency: 'hitl'`).
 * `base` is jTicket's public URL.
 */
export function promoteDraft(
  source: PromoteSource & { monitorFinding: TicketMonitorFinding },
  ctx: { monitor: { key: string; name: string }; run: string; base: string; agency: 'afk' | 'hitl'; again?: PromotedWork | null },
): { title: string; description: string; acceptanceCriteria: string[]; type: 'bug'; labels: string[] } {
  const f = source.monitorFinding
  const { base, monitor, run, again } = ctx
  const body = source.description.replace(RECORD_FOOTER, '').trim()
  const footer =
    `Moved from [${source.key}](${base}/tickets/${source.key}), a finding of the monitor ${monitor.key} (${monitor.name}) in its run [${run}](${base}/projects/${run}). ` +
    (again ? `It was moved before as ${again.ticketKey} (${again.projectKey}), which was closed — the run still found it. ` : '') +
    `Fix it in this build; the next run of ${monitor.key} after the fix is live says whether it is gone.`
  return {
    title: source.title,
    description: [body, '', '---', footer].join('\n').trim(),
    acceptanceCriteria: [`What the finding describes no longer stands: a run of ${monitor.key} would not report it again`],
    type: 'bug',
    labels: [ctx.agency, PROMOTED_LABEL, priorityLabel(findingPriority(f)), `severity:${f.severity}`],
  }
}
