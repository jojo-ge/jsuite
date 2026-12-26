// A codebase's gate issues, on the store: a report matched into the register
// (a sighting on the entry with its fingerprint, a new GI-n otherwise), the
// list GET /api/gate-health answers, File as ticket, a session's fixed
// report, Dismiss, a monitor's pass, the flakes a merge sweep lists, and the
// known flakes every hand-off names. The rules — fingerprint, status, load
// reading, order — are app/utils/gateIssues.ts.
//
// Explicit imports, no Nitro globals: tests/gateIssues.test.ts runs these
// over a plain Store object. Errors come back as values so the handler owns
// the status code. Nothing here files a ticket or notifies anyone by itself.
import {
  ERROR_EXCERPT_CAP,
  GATES,
  KIND_META,
  MONITOR_PASS_RUNS,
  REPORTED_KINDS,
  RECENT_DAYS,
  SIGHTING_SOURCES,
  addGateSighting,
  familyOfKind,
  gateFingerprint,
  gateHealthUrl,
  gateIssueCameBack,
  gateIssueCounts,
  gateIssueStatus,
  gateTicketDraft,
  gateTicketTargetBlocker,
  isGate,
  isUnsolved,
  kindsSeen,
  loadReading,
  matchGateIssue,
  noteEvent,
  normalizeTestFile,
  sightingsSince,
  sortGateIssues,
  type Gate,
  type GateIssue,
  type GateIssueStatus,
  type GateIssueView,
  type GatePass,
  type GateScope,
  type GateSighting,
  type KnownFlake,
  type SightingKind,
  type SightingLoad,
  type SightingSource,
  type TicketState,
} from '../../app/utils/gateIssues'
import { mintTicket } from './reviewTickets'
import { expandHome } from './github'
import { findByRef } from './ids'
import { cleanLabels, isFinishedStatus, newId, nextKey, type Project, type Store, type Ticket } from './store'

type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

const registerOf = (store: Store): GateIssue[] => (store.gateIssues ??= [])
const passesOf = (store: Store): GatePass[] => (store.gatePasses ??= [])
/** Passes kept per codebase. */
const PASSES_KEPT = 30

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')
const repoOf = (p: Pick<Project, 'repo'>) => expandHome(p.repo ?? '')

/** A codebase jTicket knows: a remembered repo, or one a project points at. */
export function knownCodebase(store: Store, path: string): boolean {
  return !!path && (store.repos.some((r) => r.path === path) || store.projects.some((p) => p.repo && repoOf(p) === path))
}

function resolveRepo(store: Store, raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (s.startsWith('/') || s.startsWith('~')) return expandHome(s).replace(/\/+$/, '')
  return store.repos.find((r) => r.slug === s)?.path ?? ''
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** The entry's current ticket (its last filed) as it stands. */
function ticketOf(store: Store, e: GateIssue): Ticket | undefined {
  const last = e.tickets.at(-1)
  return last ? store.tickets.find((t) => t.id === last.ticketId) : undefined
}

export function gateTicketStateOf(store: Store, e: GateIssue, ticket = ticketOf(store, e)): TicketState {
  if (!ticket) return { state: null }
  return isFinishedStatus(ticket.status) ? { state: 'finished', finishedAt: ticket.completedAt ?? ticket.updatedAt } : { state: 'open' }
}

export function gateStatusOf(store: Store, e: GateIssue): GateIssueStatus {
  return gateIssueStatus(e, gateTicketStateOf(store, e))
}

export function gateIssueView(store: Store, e: GateIssue, now = new Date().toISOString()): GateIssueView {
  const ticket = ticketOf(store, e)
  const since = new Date(Date.parse(now) - RECENT_DAYS * 86_400_000).toISOString()
  return {
    ...e,
    status: gateIssueStatus(e, gateTicketStateOf(store, e, ticket)),
    kinds: kindsSeen(e),
    reading: loadReading(e.sightings),
    recent: e.derived ? (e.derived.over ? 1 : 0) : sightingsSince(e, since),
    cameBack: gateIssueCameBack(e),
    ticketNow: ticket ? { key: ticket.key, status: ticket.status, projectKey: store.projects.find((p) => p.id === ticket.projectId)?.key ?? '' } : null,
  }
}

/**
 * GET /api/gate-health — a codebase's register: the unsolved entries (open or
 * filed) by default, every one with `all`, or those of one status; in the
 * list's order (sortGateIssues). `counts` is over every entry.
 */
export function listGateIssues(store: Store, repo: string, opts: { all?: boolean; status?: GateIssueStatus | null; now?: string } = {}): { issues: GateIssueView[]; counts: ReturnType<typeof gateIssueCounts> } {
  const views = registerOf(store)
    .filter((e) => e.repo === repo)
    .map((e) => gateIssueView(store, e, opts.now))
  const shown = views.filter((v) => (opts.status ? v.status === opts.status : opts.all || isUnsolved(v.status)))
  return { issues: sortGateIssues(shown), counts: gateIssueCounts(views) }
}

/** The codebase's unsolved count — the sidebar's number. */
export function unsolvedGateIssues(store: Store, repo: string): number {
  return registerOf(store).filter((e) => e.repo === repo && isUnsolved(gateStatusOf(store, e))).length
}

export function findGateIssue(store: Store, ref: unknown, repo = ''): GateIssue | undefined {
  const list = repo ? registerOf(store).filter((e) => e.repo === repo) : registerOf(store)
  return findByRef(list, ref)
}

export function lastGatePass(store: Store, repo: string): GatePass | null {
  return passesOf(store).filter((p) => p.repo === repo).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null
}

/** The unsolved test issues a hand-off names, most seen first (knownFlakesText takes the first few). */
export function knownFlakesFor(store: Store, repo: string): KnownFlake[] {
  if (!repo) return []
  return registerOf(store)
    .filter((e) => e.repo === repo && e.family === 'test' && isUnsolved(gateStatusOf(store, e)))
    .sort((a, b) => b.seen - a.seen || b.lastSeenAt.localeCompare(a.lastSeenAt))
    .map((e) => ({ key: e.key, file: e.file, test: e.test, seen: e.seen }))
}

// ── Reporting ───────────────────────────────────────────────────────────────

/** Where a report ran, resolved: the codebase, and the ticket / project / monitor run it names. */
interface Place {
  repo: string
  ticket: Ticket | null
  project: Project | null
  monitorRun: Project | null
}

function placeOf(store: Store, body: Record<string, unknown>): Place | string {
  let ticket: Ticket | null = null
  let project: Project | null = null
  let monitorRun: Project | null = null
  if (body.ticket !== undefined && body.ticket !== null && body.ticket !== '') {
    ticket = findByRef(store.tickets, String(body.ticket)) ?? null
    if (!ticket) return `ticket ${body.ticket} not found — name a ticket, project or repo jTicket knows`
    project = store.projects.find((p) => p.id === ticket!.projectId) ?? null
  }
  if (body.project !== undefined && body.project !== null && body.project !== '') {
    const p = findByRef(store.projects, String(body.project))
    if (!p) return `project ${body.project} not found — name a ticket, project or repo jTicket knows`
    if (p.mode === 'monitor') monitorRun = p
    else project ??= p
  }
  if (body.monitorRun !== undefined && body.monitorRun !== null && body.monitorRun !== '') {
    const p = findByRef(store.projects, String(body.monitorRun))
    if (!p || p.mode !== 'monitor') return `monitorRun ${body.monitorRun} is not a monitor run's project`
    monitorRun = p
  }
  const repo = (project && repoOf(project)) || (monitorRun && repoOf(monitorRun)) || resolveRepo(store, body.repo)
  if (!repo || !knownCodebase(store, repo)) {
    return body.repo ? `repo ${body.repo} is no codebase jTicket knows` : 'name the ticket, project or repo the report ran for — none of those given names a codebase jTicket knows'
  }
  return { repo, ticket, project, monitorRun }
}

/** A report off the wire, checked — the problem in words when it doesn't hold. */
export interface GateReport {
  kind: SightingKind
  gate: Gate
  file: string
  test: string
  suite: string
  error: string
  reruns: number | null
  command: string
  scope: GateScope
  source: SightingSource
  at: string
  sourceRef: string
}

export function cleanGateReport(raw: Record<string, unknown>, opts: { source?: SightingSource; now: string }): GateReport | string {
  const source: SightingSource = opts.source ?? ((SIGHTING_SOURCES as readonly unknown[]).includes(raw.source) ? (raw.source as SightingSource) : 'session')
  const kindRaw = raw.kind === undefined || raw.kind === '' ? 'flake' : raw.kind
  const kinds: readonly unknown[] = source === 'monitor' ? [...REPORTED_KINDS, 'failing'] : REPORTED_KINDS
  if (!kinds.includes(kindRaw)) {
    return kindRaw === 'failing' ? 'kind failing comes only from a monitor pass (source: monitor)' : `kind is one of ${(kinds as string[]).join(', ')}`
  }
  const kind = kindRaw as SightingKind
  const gateRaw = raw.gate === undefined || raw.gate === '' ? 'test' : raw.gate
  if (!isGate(gateRaw)) return `gate is one of ${GATES.join(', ')}`
  const file = str(raw.file, 500)
  const test = str(raw.test, 500)
  const suite = str(raw.suite, 200)
  const error = typeof raw.error === 'string' ? raw.error.slice(0, 20_000) : ''
  if (kind !== 'infra' && !file) return `a ${kind} names its test's file (file) — and its test name (test) when it has one`
  if (kind === 'infra' && !suite && !error.trim()) return 'an infra failure has no test: name its suite and its error'
  let reruns: number | null = null
  if (raw.reruns !== undefined && raw.reruns !== null && raw.reruns !== '') {
    const n = Number(raw.reruns)
    if (!Number.isInteger(n) || n < 0 || n > 50) return 'reruns is how many reruns it took — a whole number'
    reruns = n
  }
  const scope: GateScope = raw.scope === 'whole' || raw.scope === 'filtered' ? raw.scope : ''
  if (raw.scope !== undefined && raw.scope !== '' && !scope) return 'scope is whole or filtered'
  // Only a monitor's transcript sighting is dated in the past: it happened when the session hit it.
  let at = opts.now
  if (raw.at !== undefined && raw.at !== '') {
    if (source !== 'monitor') return 'at is for a monitor reporting a sighting it found in an earlier session — a session reports as it happens'
    const ms = Date.parse(String(raw.at))
    if (!Number.isFinite(ms) || ms > Date.parse(opts.now) + 60_000) return 'at is when the sighting happened — an ISO time, not in the future'
    at = new Date(ms).toISOString()
  }
  let sourceRef = str(raw.sourceRef, 200)
  // A transcript sighting is the session's: the same session and test again adds nothing.
  if (!sourceRef && source === 'monitor' && typeof raw.session === 'string' && raw.session.trim()) sourceRef = `transcript:${raw.session.trim().slice(0, 100)}`
  return { kind, gate: gateRaw, file, test, suite, error, reruns, command: str(raw.command, 400), scope, source, at, sourceRef }
}

export interface ReportOutcome {
  issue: GateIssueView
  sighting: GateSighting | null
  /** The entry was there before this report. */
  existed: boolean
  /** The same source had already reported it: nothing added. */
  duplicate: boolean
  message: string
}

/** The codebase a report lands in — checked as recordGateReport checks it, storing nothing (the caller reads the machine's load for it first). */
export function gateReportRepo(store: Store, raw: unknown, now: string): Result<string> {
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null) as Record<string, unknown> | null
  if (!body) return { ok: false, status: 400, error: 'send a JSON object: {ticket|project|repo, kind, gate, file, test, reruns, …}' }
  const place = placeOf(store, body)
  if (typeof place === 'string') return { ok: false, status: 400, error: place }
  const r = cleanGateReport(body, { now })
  if (typeof r === 'string') return { ok: false, status: 400, error: r }
  return { ok: true, value: place.repo }
}

/**
 * Record one report (the caller saves). `load` is what the machine was doing
 * when it came in (gateLoad.ts) — the caller stamps it, so a report is never
 * refused or slowed for want of it.
 */
export function recordGateReport(
  store: Store,
  raw: unknown,
  ctx: { now: string; load?: Omit<SightingLoad, 'scope'>; source?: SightingSource },
): Result<ReportOutcome> {
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null) as Record<string, unknown> | null
  if (!body) return { ok: false, status: 400, error: 'send a JSON object: {ticket|project|repo, kind, gate, file, test, reruns, …}' }
  const place = placeOf(store, body)
  if (typeof place === 'string') return { ok: false, status: 400, error: place }
  const r = cleanGateReport(body, { source: ctx.source, now: ctx.now })
  if (typeof r === 'string') return { ok: false, status: 400, error: r }
  if (r.source === 'monitor' && !place.monitorRun) return { ok: false, status: 400, error: "a monitor's report names its run's project (monitorRun: PROJ-n)" }
  return { ok: true, value: applyReport(store, place, r, ctx) }
}

function applyReport(store: Store, place: Place, r: GateReport, ctx: { now: string; load?: Omit<SightingLoad, 'scope'> }): ReportOutcome {
  const family = familyOfKind(r.kind) === 'infra' ? 'infra' : 'test'
  const fingerprint = family === 'infra' ? gateFingerprint({ family: 'infra', gate: r.gate, suite: r.suite, error: r.error }) : gateFingerprint({ family: 'test', file: r.file, test: r.test, repo: place.repo })
  const register = registerOf(store)
  let entry = matchGateIssue(register, place.repo, fingerprint)
  const existed = !!entry
  if (!entry) {
    entry = {
      id: newId('gateissue'),
      key: nextKey(store, 'gateIssue'),
      repo: place.repo,
      fingerprint,
      family,
      gate: r.gate,
      file: family === 'test' ? normalizeTestFile(r.file, place.repo) : '',
      test: family === 'test' ? r.test : '',
      suite: family === 'infra' ? r.suite : '',
      error: family === 'infra' ? r.error.trim().slice(0, 2000) : '',
      sightings: [],
      seen: 0,
      reruns: 0,
      firstSeenAt: r.at,
      lastSeenAt: r.at,
      tickets: [],
      fix: null,
      dismissedAt: null,
      derived: null,
      notSeen: null,
      history: [],
      createdAt: ctx.now,
      updatedAt: ctx.now,
    }
    noteEvent(entry, { at: ctx.now, event: 'opened', detail: `${KIND_META[r.kind].label} reported${place.ticket ? ` by ${place.ticket.key}` : place.project ? ` in ${place.project.key}` : ''}` })
    register.push(entry)
  }
  const sighting: GateSighting = {
    id: newId('gatesighting'),
    at: r.at,
    reportedAt: ctx.now,
    kind: r.kind,
    source: r.source,
    sourceRef: r.sourceRef,
    ticketKey: place.ticket?.key ?? '',
    projectKey: place.project?.key ?? '',
    monitorKey: place.monitorRun?.key ?? '',
    reruns: r.reruns,
    command: r.command,
    scope: r.scope,
    error: r.error.trim().slice(0, ERROR_EXCERPT_CAP),
    load: { scope: r.scope, lock: ctx.load?.lock ?? '', agents: ctx.load?.agents ?? null },
  }
  const added = addGateSighting(entry, sighting, gateTicketStateOf(store, entry))
  const view = gateIssueView(store, entry, ctx.now)
  const duplicate = added === 'duplicate'
  return {
    issue: view,
    sighting: duplicate ? null : sighting,
    existed,
    duplicate,
    message: duplicate
      ? `${entry.key} already has this sighting (the same ${r.source} reported it) — nothing added`
      : existed
        ? `${entry.key} already existed — sighting ${entry.seen} added${view.cameBack ? ' (it came back after a fix)' : ''}`
        : `${entry.key} is new`,
  }
}

// ── Fixed inline ────────────────────────────────────────────────────────────

/**
 * A session fixed the test inline: by the entry's key, or by file and test
 * name (a session knows the test, not always the key). Turns an open or filed
 * issue fixed and records the ticket or PR it named. One that matches no
 * entry answers so (`fixed: false`) and stores nothing. The caller saves.
 */
export function recordGateFixed(store: Store, raw: unknown, now: string): Result<{ fixed: boolean; already?: boolean; issue: GateIssueView | null; message: string }> {
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const hasPlace = ['ticket', 'project', 'repo'].some((k) => body[k] !== undefined && body[k] !== '')
  const place = hasPlace ? placeOf(store, body) : null
  if (typeof place === 'string') return { ok: false, status: 400, error: place }
  const issueRef = str(body.issue, 64)
  let entry: GateIssue | undefined
  if (issueRef) {
    entry = findGateIssue(store, issueRef, place?.repo ?? '')
  } else {
    if (!place) return { ok: false, status: 400, error: 'name the issue (issue: GI-n), or the ticket, project or repo with the test (file, test)' }
    const file = str(body.file, 500)
    if (!file) return { ok: false, status: 400, error: 'name the issue (issue: GI-n) or its test (file, and test when it has a name)' }
    entry = matchGateIssue(registerOf(store), place.repo, gateFingerprint({ family: 'test', file, test: str(body.test, 500), repo: place.repo })) ?? undefined
  }
  if (!entry) {
    const what = issueRef || `${str(body.file, 500)}${body.test ? ` › ${str(body.test, 500)}` : ''}`
    return { ok: true, value: { fixed: false, issue: null, message: `Gate health lists no ${what}${place ? ` in ${place.repo}` : ''} — nothing to mark fixed` } }
  }
  if (entry.derived) return { ok: false, status: 409, error: `${entry.key} is derived from the gate figures — it closes by itself when its figure goes back under the line` }
  const before = gateStatusOf(store, entry)
  if (before === 'fixed') return { ok: true, value: { fixed: true, already: true, issue: gateIssueView(store, entry, now), message: `${entry.key} is already fixed` } }
  const pr = str(body.pr, 64)
  entry.fix = { at: now, ticketKey: place?.ticket?.key ?? '', projectKey: place?.project?.key ?? '', pr, note: str(body.note, 300) }
  entry.updatedAt = now
  noteEvent(entry, { at: now, event: 'fixed-inline', detail: `fixed inline${entry.fix.ticketKey ? ` by ${entry.fix.ticketKey}` : ''}${pr ? ` (${pr})` : ''}` })
  return { ok: true, value: { fixed: true, issue: gateIssueView(store, entry, now), message: `${entry.key} is fixed` } }
}

// ── File as ticket, dismiss ─────────────────────────────────────────────────

/**
 * File as ticket: a `bug` on the project the operator picked (in the issue's
 * codebase; gateTicketTargetBlocker), AFK unless `agency: 'hitl'`, labelled
 * `gate:issue`; the entry links it, and finishing it marks the issue fixed.
 * 409 while it is filed, or once fixed. The caller saves.
 */
export function fileGateTicket(
  store: Store,
  ref: unknown,
  body: { project?: unknown; agency?: unknown },
  ts: string,
  base: string,
): Result<{ issue: GateIssueView; ticket: { id: string; key: string; projectKey: string } }> {
  const entry = findGateIssue(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'gate issue not found' }
  if (typeof body.project !== 'string' || !body.project.trim()) return { ok: false, status: 400, error: 'project is required — the project (PROJ-n or id) the ticket goes on' }
  if (body.agency !== undefined && body.agency !== 'afk' && body.agency !== 'hitl') return { ok: false, status: 400, error: 'agency is afk (agents pick the ticket up) or hitl (a human looks first)' }
  const project = findByRef(store.projects, body.project.trim())
  if (!project) return { ok: false, status: 404, error: `project ${body.project} not found` }
  if (repoOf(project) !== entry.repo) return { ok: false, status: 400, error: `${project.key} is in another codebase — ${entry.key} is ${entry.repo}'s` }
  const blocked = gateTicketTargetBlocker(project)
  if (blocked) return { ok: false, status: 409, error: blocked }
  const status = gateStatusOf(store, entry)
  if (status === 'filed') return { ok: false, status: 409, error: `${entry.key} is already filed as ${entry.tickets.at(-1)!.ticketKey}, still open` }
  if (status === 'fixed') return { ok: false, status: 409, error: `${entry.key} is fixed${entry.derived ? ' — its figure is back under the line' : ''}` }
  const view = gateIssueView(store, entry, ts)
  const draft = gateTicketDraft(entry, { agency: body.agency === 'hitl' ? 'hitl' : 'afk', base, kinds: view.kinds, reading: view.reading })
  const ticket = mintTicket(store, project, { ...draft, labels: cleanLabels(draft.labels) }, ts)
  entry.tickets.push({ ticketId: ticket.id, ticketKey: ticket.key, projectId: project.id, projectKey: project.key, at: ts })
  entry.dismissedAt = null
  entry.updatedAt = ts
  noteEvent(entry, { at: ts, event: 'filed', detail: `filed as ${ticket.key} on ${project.key}` })
  return { ok: true, value: { issue: gateIssueView(store, entry, ts), ticket: { id: ticket.id, key: ticket.key, projectKey: project.key } } }
}

/** Dismiss (or, `dismissed: false`, restore) an entry. 409 for a filed one — its ticket is where it is decided. The caller saves. */
export function dismissGateIssue(store: Store, ref: unknown, dismissed: unknown, ts: string): Result<GateIssueView> {
  const entry = findGateIssue(store, ref)
  if (!entry) return { ok: false, status: 404, error: 'gate issue not found' }
  if (typeof dismissed !== 'boolean') return { ok: false, status: 400, error: 'send {dismissed: true} to dismiss, {dismissed: false} to restore' }
  const status = gateStatusOf(store, entry)
  if (dismissed && status === 'filed') return { ok: false, status: 409, error: `${entry.key} is filed as ${entry.tickets.at(-1)!.ticketKey} — close or finish the ticket instead` }
  if (dismissed && status === 'fixed') return { ok: false, status: 409, error: `${entry.key} is fixed — there is nothing to dismiss` }
  if (dismissed !== !!entry.dismissedAt) noteEvent(entry, { at: ts, event: dismissed ? 'dismissed' : 'undismissed', detail: dismissed ? 'dismissed by the operator' : 'restored by the operator' })
  entry.dismissedAt = dismissed ? (entry.dismissedAt ?? ts) : null
  entry.updatedAt = ts
  return { ok: true, value: gateIssueView(store, entry, ts) }
}

// ── A monitor's pass ────────────────────────────────────────────────────────

/**
 * A monitor run's pass over the suite (POST /api/gate-health/passes):
 * `{project: <the monitor run's PROJ-n>, runs: [{outcome: passed|failed,
 * failed?, ms?, note?}], summary?}` — 3 to 5 runs. Recorded on the codebase;
 * every unsolved test issue the pass did not sight (no sighting from this
 * monitor run) is noted as not seen in the last pass and stays where it is:
 * a clean pass closes nothing. The caller saves.
 */
export function recordGatePass(store: Store, raw: unknown, now: string): Result<{ pass: GatePass; notSeen: string[] }> {
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const ref = body.project ?? body.monitorRun
  const project = ref ? findByRef(store.projects, String(ref)) : undefined
  if (!project || project.mode !== 'monitor') return { ok: false, status: 400, error: "project is the monitor run's own project (PROJ-n) — a pass is a monitor's" }
  const repo = repoOf(project)
  if (!repo) return { ok: false, status: 400, error: `${project.key} has no codebase` }
  if (!Array.isArray(body.runs)) return { ok: false, status: 400, error: `runs is the list of the pass's runs, ${MONITOR_PASS_RUNS.min} to ${MONITOR_PASS_RUNS.max}: [{outcome: passed|failed, failed?, ms?}]` }
  if (body.runs.length < MONITOR_PASS_RUNS.min || body.runs.length > MONITOR_PASS_RUNS.max) {
    return { ok: false, status: 400, error: `a pass runs the suite ${MONITOR_PASS_RUNS.min} to ${MONITOR_PASS_RUNS.max} times — this one lists ${body.runs.length}` }
  }
  const runs: GatePass['runs'] = []
  for (const [i, x] of body.runs.entries()) {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    if (r.outcome !== 'passed' && r.outcome !== 'failed') return { ok: false, status: 400, error: `run ${i + 1}: outcome is passed or failed` }
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
    runs.push({ outcome: r.outcome, failed: n(r.failed), ms: n(r.ms), note: str(r.note, 300) })
  }
  const mine = registerOf(store).filter((e) => e.repo === repo)
  const sighted = new Set(mine.filter((e) => e.sightings.some((s) => s.source === 'monitor' && s.monitorKey === project.key)).map((e) => e.id))
  const pass: GatePass = {
    id: newId('gatepass'),
    repo,
    at: now,
    monitorKey: project.monitorRun?.monitorKey ?? '',
    projectKey: project.key,
    runs,
    sightings: sighted.size,
    summary: str(body.summary, 1000),
  }
  const notSeen: string[] = []
  for (const e of mine) {
    if (e.family !== 'test' || sighted.has(e.id) || !isUnsolved(gateStatusOf(store, e))) continue
    e.notSeen = { at: now, runs: runs.length, passId: pass.id }
    noteEvent(e, { at: now, event: 'not-seen', detail: `not seen in ${project.key}'s pass of ${runs.length} runs` })
    e.updatedAt = now
    notSeen.push(e.key)
  }
  const all = passesOf(store)
  all.push(pass)
  const ofRepo = all.filter((p) => p.repo === repo)
  if (ofRepo.length > PASSES_KEPT) {
    const drop = new Set(ofRepo.sort((a, b) => a.at.localeCompare(b.at)).slice(0, ofRepo.length - PASSES_KEPT))
    store.gatePasses = all.filter((p) => !drop.has(p))
  }
  return { ok: true, value: { pass, notSeen } }
}

// ── A merge sweep's flakes ──────────────────────────────────────────────────

export interface SweepFlakes {
  /** Sightings recorded, by entry key. */
  recorded: Array<{ issue: string; file: string; test: string; existed: boolean; duplicate: boolean }>
  /** Entries that could not be read, with why — dropped, never refusing the report. */
  dropped: Array<{ index: number; why: string }>
}

/**
 * The flakes a sweep listed in its merge report (`verify.flakes`): each a
 * sighting in the project's codebase, with the sweep as source and the
 * project named. A malformed entry is dropped and named; it never refuses the
 * report. One sweep's report applied twice adds its sightings once (the
 * sweep's id is the sighting's source). The caller saves.
 */
export function recordSweepFlakes(store: Store, project: Project, raw: unknown, sweepId: string, ctx: { now: string; load?: Omit<SightingLoad, 'scope'> }): SweepFlakes {
  const out: SweepFlakes = { recorded: [], dropped: [] }
  if (raw === undefined || raw === null) return out
  if (!Array.isArray(raw)) {
    out.dropped.push({ index: -1, why: 'verify.flakes is a list of {file, test, kind?, reruns, error?}' })
    return out
  }
  const repo = repoOf(project)
  if (!repo) return { recorded: [], dropped: raw.map((_, index) => ({ index, why: `${project.key} has no codebase` })) }
  const place: Place = { repo, ticket: null, project, monitorRun: null }
  raw.slice(0, 50).forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      out.dropped.push({ index, why: 'a flake is an object {file, test, kind?, reruns, error?}' })
      return
    }
    const r = cleanGateReport({ ...(item as Record<string, unknown>), at: undefined, sourceRef: `sweep:${project.key}:${sweepId}` }, { source: 'sweep', now: ctx.now })
    if (typeof r === 'string') {
      out.dropped.push({ index, why: r })
      return
    }
    const res = applyReport(store, place, r, ctx)
    out.recorded.push({ issue: res.issue.key, file: r.file, test: r.test, existed: res.existed, duplicate: res.duplicate })
  })
  return out
}
