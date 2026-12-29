// A codebase's gate issues: what is wrong with its gates — tests, e2e, lint,
// typecheck, guards, build — kept once per issue, with a sighting per time it
// was hit. The register Gate health (/gate-health) reads.
//
// It follows the retro backlog's pattern (retroBacklog.ts): an entry is told
// apart by a **fingerprint**, a second report of the same thing adds a
// sighting to the entry instead of a second entry, and status is read, never
// stored (gateIssueStatus). What counts:
//
//   flake    a test failed, then passed on a rerun of its file alone
//   timeout  a test timed out under load (same reruns)
//   infra    the run could not run — the database not up, a port taken. It
//            has no test name: suite + error, with numbers and paths taken out
//   failing  a monitor's pass found the test red in every run (not flaky)
//
// A flake and a timeout of one test are one entry — the test is the issue;
// each sighting keeps its own kind. Three more kinds are **derived** from the
// gate figures (gateFigures.ts) rather than reported: a gate never green, a
// recurring lint rule or type error, a gate that keeps failing at the merge
// sweep. They open and close by themselves as their figure crosses its line.
//
// Pure (no Nuxt, no store): the server half is server/utils/gateIssues.ts.
// Machine-local — never on the sync wire, not carried by an import.

/** The gates — the verification categories (server/utils/verificationRules.ts) by the same names. */
export const GATES = ['test', 'e2e', 'lint', 'typecheck', 'guards', 'build'] as const
export type Gate = (typeof GATES)[number]
export const isGate = (v: unknown): v is Gate => (GATES as readonly unknown[]).includes(v)
/** The gates as the page (and Analytics) name them. */
export const GATE_LABELS: Record<Gate, string> = { test: 'Tests', e2e: 'End-to-end', lint: 'Lint', typecheck: 'Typecheck', guards: 'Guards', build: 'Build' }

/** What a session or sweep reports. */
export const REPORTED_KINDS = ['flake', 'timeout', 'infra'] as const
/** What only a monitor's pass reports, besides the reported kinds. */
export const MONITOR_ONLY_KINDS = ['failing'] as const
/** What the gate figures open by themselves (gateFigures.ts). */
export const DERIVED_KINDS = ['never-green', 'recurring-cause', 'caught-late'] as const
export type ReportedKind = (typeof REPORTED_KINDS)[number]
export type SightingKind = ReportedKind | (typeof MONITOR_ONLY_KINDS)[number]
export type DerivedKind = (typeof DERIVED_KINDS)[number]
export type GateIssueKind = SightingKind | DerivedKind
export const SIGHTING_KINDS: readonly SightingKind[] = [...REPORTED_KINDS, ...MONITOR_ONLY_KINDS]
export const GATE_ISSUE_KINDS: readonly GateIssueKind[] = [...SIGHTING_KINDS, ...DERIVED_KINDS]

export const KIND_META: Record<GateIssueKind, { label: string; icon: string; hint: string }> = {
  flake: { label: 'Flake', icon: 'i-lucide-shuffle', hint: 'Failed, then passed when its file was rerun alone with nothing changed.' },
  timeout: { label: 'Timeout', icon: 'i-lucide-timer-off', hint: 'Timed out, then passed on a rerun.' },
  infra: { label: 'Infrastructure', icon: 'i-lucide-server-crash', hint: 'The run could not run — a database not up, a port taken. Told apart by its suite and error.' },
  failing: { label: 'Failing', icon: 'i-lucide-circle-x', hint: 'Red in every run of a monitor pass — not flaky, broken.' },
  'never-green': { label: 'Never green', icon: 'i-lucide-octagon-x', hint: 'Enough whole runs in the window and none passed.' },
  'recurring-cause': { label: 'Recurring cause', icon: 'i-lucide-repeat', hint: 'One lint rule or type error failing across many sessions.' },
  'caught-late': { label: 'Caught late', icon: 'i-lucide-alarm-clock-off', hint: 'Red at many merge sweeps: failures ticket sessions should have caught before their PR.' },
}

/** Where a sighting came from: a ticket session, a merge sweep, a monitor's pass, a person at the shell. */
export const SIGHTING_SOURCES = ['session', 'sweep', 'monitor', 'shell'] as const
export type SightingSource = (typeof SIGHTING_SOURCES)[number]

export type GateScope = 'whole' | 'filtered' | ''

/** What the machine was doing when a sighting was reported — stamped by the server, never asked of anyone. */
export interface SightingLoad {
  /** The run's scope as reported ('' unsaid). */
  scope: GateScope
  /** The codebase's machine lock at report time: held or queued for by another run, or free; '' when unknown (no fleet record, no locks command). */
  lock: 'held' | 'queued' | 'free' | ''
  /** Agent sessions herdr saw working; null when herdr couldn't be asked. */
  agents: number | null
}

export interface GateSighting {
  id: string
  /** When it happened — a monitor's transcript sighting is dated when the session hit it. */
  at: string
  /** When it was reported. */
  reportedAt: string
  kind: SightingKind
  source: SightingSource
  /** What made it once — a sweep's id, a session's id; '' when nothing says. A second report with the same ref adds nothing. */
  sourceRef: string
  ticketKey: string
  projectKey: string
  /** The monitor run's project, for a monitor's sighting. */
  monitorKey: string
  reruns: number | null
  command: string
  scope: GateScope
  /** An excerpt, cut to ERROR_EXCERPT_CAP. */
  error: string
  load: SightingLoad
}

export interface GateIssueTicket {
  ticketId: string
  ticketKey: string
  projectId: string
  projectKey: string
  at: string
}

/** A session's report that it fixed the test inline. */
export interface GateIssueFix {
  at: string
  ticketKey: string
  projectKey: string
  pr: string
  note: string
}

/** What opened a derived issue, and where its figure stands now. */
export interface DerivedState {
  kind: DerivedKind
  /** The lint rule, type error code or test file of a recurring cause; '' otherwise. */
  cause: string
  /** The figure now, and the line it is judged against (gateFigures.ts — DERIVED_THRESHOLDS). */
  figure: number
  threshold: number
  /** One line: what the figure is ("0 green of 7 whole runs in 14 days"). */
  detail: string
  /** Whether the figure is over the line now. */
  over: boolean
  /** When it last crossed, and when it last came back under; '' never. */
  crossedAt: string
  recoveredAt: string
  /** When the figure was last evaluated. */
  evaluatedAt: string
}

/** A dated note in an entry's life — read by people; status never comes from it. */
export interface GateIssueEvent {
  at: string
  event: 'opened' | 'sighted-after-fix' | 'filed' | 'fixed-inline' | 'dismissed' | 'undismissed' | 'crossed' | 'recovered' | 'not-seen'
  detail: string
}

/** One entry in a codebase's register (`store.gateIssues`). */
export interface GateIssue {
  id: string
  /** `GI-n` — what people and prompts use. */
  key: string
  repo: string
  /** How a later report is matched to it (gateFingerprint). */
  fingerprint: string
  /** test = about a test (flake, timeout, failing); infra = a suite that could not run; derived = a gate figure over its line. */
  family: 'test' | 'infra' | 'derived'
  gate: Gate
  /** A test issue's file and test name as first reported (test may be '' — a whole file). */
  file: string
  test: string
  /** An infrastructure failure's suite, and its error as first seen. */
  suite: string
  error: string
  /** Oldest first, at most SIGHTINGS_CAP (the oldest dropped); `seen` keeps the true count. */
  sightings: GateSighting[]
  seen: number
  /** Total reruns its sightings cost. */
  reruns: number
  firstSeenAt: string
  lastSeenAt: string
  /** Every ticket it was filed as, oldest first — the last is the one that decides its status. */
  tickets: GateIssueTicket[]
  /** The latest inline fix a session reported. */
  fix: GateIssueFix | null
  dismissedAt: string | null
  derived: DerivedState | null
  /** The last monitor pass that did not see it — it still stands where it was. */
  notSeen: { at: string; runs: number; passId: string } | null
  history: GateIssueEvent[]
  createdAt: string
  updatedAt: string
}

/** A monitor's run of the suite, 3 to 5 times (MONITOR_PASS_RUNS). */
export interface GatePass {
  id: string
  repo: string
  at: string
  monitorKey: string
  projectKey: string
  runs: Array<{ outcome: 'passed' | 'failed'; failed: number | null; ms: number | null; note: string }>
  sightings: number
  summary: string
}
export const MONITOR_PASS_RUNS = { min: 3, max: 5 } as const

/**
 * open = nobody has acted on it; filed = its ticket is open; fixed = its
 * ticket finished, a session fixed it inline, or (derived) its figure came
 * back under the line; dismissed = set aside. Open and filed are the
 * **unsolved** — the sidebar's number.
 */
export type GateIssueStatus = 'open' | 'filed' | 'fixed' | 'dismissed'
export const GATE_ISSUE_STATUSES: readonly GateIssueStatus[] = ['open', 'filed', 'fixed', 'dismissed']
export const isUnsolved = (s: GateIssueStatus) => s === 'open' || s === 'filed'

export const GATE_STATUS_META: Record<GateIssueStatus, { label: string; icon: string; color: 'warning' | 'primary' | 'success' | 'neutral' }> = {
  open: { label: 'Open', icon: 'i-lucide-circle-dot', color: 'warning' },
  filed: { label: 'Filed', icon: 'i-lucide-ticket', color: 'primary' },
  fixed: { label: 'Fixed', icon: 'i-lucide-circle-check-big', color: 'success' },
  dismissed: { label: 'Dismissed', icon: 'i-lucide-archive-x', color: 'neutral' },
}

export const ERROR_EXCERPT_CAP = 2000
export const SIGHTINGS_CAP = 200
const HISTORY_CAP = 100
const COMMAND_CAP = 400

const str = (v: unknown, cap: number) => (typeof v === 'string' ? v.trim().slice(0, cap) : '')

// ── Fingerprints ────────────────────────────────────────────────────────────

/**
 * A test file as the codebase knows it: relative to the repo, whichever
 * checkout the session ran in. An absolute path loses the repo root, or —
 * a worktree's — everything up to the worktree's own directory
 * (`…/.worktrees/<name>/`, `…-worktrees/<name>/`), so the same test reported
 * from two worktrees is one file. `./` goes, and so does a `:line:col`.
 */
export function normalizeTestFile(file: string, repo = ''): string {
  let f = file.trim().replace(/\\/g, '/').replace(/:\d+(?::\d+)?$/, '')
  const root = repo.replace(/\/+$/, '')
  if (root && f.startsWith(`${root}/`)) f = f.slice(root.length + 1)
  const wt = /(?:^|\/)(?:\.worktrees|[\w.-]*-worktrees|worktrees)\/[^/]+\/(.+)$/.exec(f)
  if (wt) f = wt[1]!
  // A worktree under .data/jreview, .sandbox and the like keeps its tail after the checkout's name.
  return f.replace(/^\.\/+/, '').replace(/\/{2,}/g, '/')
}

/** A test's name as a match key: spacing, a trailing duration and result marks don't split it. */
export function normalizeTestName(test: string): string {
  return test
    .replace(/[✓✔×✗✘↓]/g, ' ')
    .replace(/\(\s*\d+(?:\.\d+)?\s*m?s\s*\)\s*$/, ' ')
    .replace(/\s+\d+(?:\.\d+)?\s*m?s\s*$/, ' ')
    .replace(/\s*(?:>|›|»)\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * An error as it would read the next time: the first line that says
 * something, with paths, numbers, hex ids and quoted values taken out — so
 * two "port 5433 already in use" and "port 5434 already in use" are one.
 */
export function errorSignature(error: string): string {
  const line =
    error
      .split('\n')
      .map((l) => l.trim())
      .find((l) => /[a-z]/i.test(l)) ?? ''
  return line
    .replace(/(?:[A-Za-z]:)?(?:~|\.{1,2})?(?:\/[\w@.+-]+)+\/?/g, '<path>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<n>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<n>')
    .replace(/\d+(?:\.\d+)*/g, '<n>')
    .replace(/(["'`])[^"'`]*\1/g, '<v>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 200)
}

/**
 * The fingerprint of what a report is about. A test's — flake, timeout or
 * failing — is its file and name, whatever kind or gate: the test is the
 * issue. An infrastructure failure's is its gate, suite and error signature.
 * A derived issue's is its kind, gate and (a recurring cause's) cause.
 */
export function gateFingerprint(
  r:
    | { family: 'test'; file: string; test?: string; repo?: string }
    | { family: 'infra'; gate: Gate; suite?: string; error?: string }
    | { family: 'derived'; kind: DerivedKind; gate: Gate; cause?: string },
): string {
  if (r.family === 'test') return `test:${normalizeTestFile(r.file, r.repo).toLowerCase()}::${normalizeTestName(r.test ?? '')}`
  if (r.family === 'infra') return `infra:${r.gate}:${(r.suite ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}:${errorSignature(r.error ?? '')}`
  return `derived:${r.kind}:${r.gate}${r.cause ? `:${r.cause.trim().toLowerCase()}` : ''}`
}

export const familyOfKind = (k: GateIssueKind): GateIssue['family'] =>
  k === 'infra' ? 'infra' : (DERIVED_KINDS as readonly string[]).includes(k) ? 'derived' : 'test'

// ── Status ──────────────────────────────────────────────────────────────────

/** The entry's current ticket as it stands: 'open', 'finished' (done or merged, at `finishedAt`), or null — never filed, or gone. */
export interface TicketState {
  state: 'open' | 'finished' | null
  finishedAt?: string | null
}

/**
 * Where an entry stands — the one rule every reader uses.
 *
 * A **derived** issue follows its figure: under the line it is fixed (closed
 * by itself); over it, dismissed when dismissed, filed while its ticket is
 * open, else open — a finished ticket with the figure still over didn't hold.
 *
 * A **reported** issue is fixed once its ticket finished or a session fixed
 * it inline — until a later sighting, which makes it open again (it came
 * back: gateIssueCameBack). Otherwise dismissed when dismissed (a dismissed
 * one collects sightings and stays dismissed), filed while its ticket is
 * open, else open.
 */
export function gateIssueStatus(e: Pick<GateIssue, 'derived' | 'dismissedAt' | 'fix' | 'lastSeenAt' | 'tickets'>, ticket: TicketState): GateIssueStatus {
  const hasTicket = e.tickets.length > 0
  if (e.derived) {
    if (!e.derived.over) return 'fixed'
    if (e.dismissedAt) return 'dismissed'
    if (hasTicket && ticket.state === 'open') return 'filed'
    return 'open'
  }
  const fixedAt = latestFix(e, ticket)
  if (fixedAt && !(e.lastSeenAt > fixedAt)) return 'fixed'
  if (e.dismissedAt) return 'dismissed'
  if (hasTicket && ticket.state === 'open') return 'filed'
  return 'open'
}

/** The latest moment the entry was fixed: its finished ticket, or an inline fix — '' when neither. */
export function latestFix(e: Pick<GateIssue, 'fix' | 'tickets'>, ticket: TicketState): string {
  const byTicket = e.tickets.length && ticket.state === 'finished' ? (ticket.finishedAt ?? '') : ''
  const inline = e.fix?.at ?? ''
  return byTicket > inline ? byTicket : inline
}

/** Seen again after a fix (a finished ticket, an inline fix, or an earlier recovery of its figure) — the row says it came back. */
export function gateIssueCameBack(e: Pick<GateIssue, 'history'>): boolean {
  return e.history.some((h) => h.event === 'sighted-after-fix' || (h.event === 'crossed' && h.detail.startsWith('again')))
}

// ── The machine's load ──────────────────────────────────────────────────────

/** The lines the load reading draws — named, and shown on the page. */
export const LOAD_THRESHOLDS = {
  /** Sightings with a known load needed before the reading says anything. */
  minSightings: 3,
  /** At least this share of them under load reads "under load". */
  underLoadShare: 0.75,
  /** At least this many on a quiet machine reads "fails alone". */
  failsAloneMin: 2,
  /** This many agent sessions working at once is a busy machine. */
  busyAgents: 3,
} as const

export type LoadReading = 'under-load' | 'fails-alone' | 'unclear'
export const LOAD_READING_META: Record<LoadReading, { label: string; hint: string }> = {
  'under-load': { label: 'Under load', hint: 'Fails when the machine is busy — a whole-suite run, the lock held or queued for, many agents at work.' },
  'fails-alone': { label: 'Fails alone', hint: 'Fails on a quiet machine too — a filtered run, the lock free, few agents. Look at the test itself.' },
  unclear: { label: 'Unclear', hint: 'Too few sightings with a known load to say.' },
}

/** One sighting's load: busy (any known part says so), quiet (every known part says quiet), or unknown (nothing known). */
export function sightingLoad(l: SightingLoad): 'busy' | 'quiet' | 'unknown' {
  const parts: boolean[] = []
  if (l.scope) parts.push(l.scope === 'whole')
  if (l.lock) parts.push(l.lock !== 'free')
  if (l.agents !== null) parts.push(l.agents >= LOAD_THRESHOLDS.busyAgents)
  if (!parts.length) return 'unknown'
  return parts.some(Boolean) ? 'busy' : 'quiet'
}

/** Under load, fails alone, or unclear — by the thresholds above, over the sightings' loads. */
export function loadReading(sightings: ReadonlyArray<Pick<GateSighting, 'load'>>): LoadReading {
  const loads = sightings.map((s) => sightingLoad(s.load)).filter((x) => x !== 'unknown')
  if (loads.length < LOAD_THRESHOLDS.minSightings) return 'unclear'
  const busy = loads.filter((x) => x === 'busy').length
  if (busy / loads.length >= LOAD_THRESHOLDS.underLoadShare) return 'under-load'
  if (loads.length - busy >= LOAD_THRESHOLDS.failsAloneMin) return 'fails-alone'
  return 'unclear'
}

// ── Recording ───────────────────────────────────────────────────────────────

/** The entry a report is another sighting of: the codebase's entry with its fingerprint, whatever its status — a sighting after a fix reopens it. */
export function matchGateIssue<E extends Pick<GateIssue, 'repo' | 'fingerprint'>>(register: readonly E[], repo: string, fingerprint: string): E | null {
  return register.find((e) => e.repo === repo && e.fingerprint === fingerprint) ?? null
}

/**
 * Add a sighting to an entry (mutates it). `ticket` is the entry's current
 * ticket as it stands — a sighting that turns a fixed entry open again notes
 * that it came back (a past-dated one, before the fix, reopens nothing). A
 * sighting whose `sourceRef` the entry already holds adds nothing
 * ('duplicate'): the same sweep's report applied twice, the same transcript
 * read twice.
 */
export function addGateSighting(e: GateIssue, s: GateSighting, ticket: TicketState = { state: null }): 'added' | 'duplicate' {
  if (s.sourceRef && e.sightings.some((x) => x.sourceRef === s.sourceRef)) return 'duplicate'
  const before = gateIssueStatus(e, ticket)
  const sighting = { ...s, error: s.error.slice(0, ERROR_EXCERPT_CAP), command: s.command.slice(0, COMMAND_CAP) }
  // Sightings stay in time order: a transcript sighting may be dated in the past.
  const at = e.sightings.findIndex((x) => x.at > sighting.at)
  if (at < 0) e.sightings.push(sighting)
  else e.sightings.splice(at, 0, sighting)
  if (e.sightings.length > SIGHTINGS_CAP) e.sightings.splice(0, e.sightings.length - SIGHTINGS_CAP)
  e.seen += 1
  e.reruns += s.reruns ?? 0
  if (!e.firstSeenAt || sighting.at < e.firstSeenAt) e.firstSeenAt = sighting.at
  if (sighting.at > e.lastSeenAt) e.lastSeenAt = sighting.at
  // A later sighting of a fixed entry: it came back (a past-dated one before the fix does not reopen it).
  if (before === 'fixed' && !e.derived && gateIssueStatus(e, ticket) !== 'fixed') {
    noteEvent(e, { at: sighting.reportedAt, event: 'sighted-after-fix', detail: `${KIND_META[sighting.kind].label} again${sighting.ticketKey ? ` in ${sighting.ticketKey}` : ''} after it was fixed` })
  }
  e.notSeen = null
  e.updatedAt = sighting.reportedAt
  return 'added'
}

export function noteEvent(e: Pick<GateIssue, 'history'>, ev: GateIssueEvent): void {
  e.history.push({ ...ev, detail: ev.detail.slice(0, 300) })
  if (e.history.length > HISTORY_CAP) e.history.splice(0, e.history.length - HISTORY_CAP)
}

/** The kinds an entry's sightings carry, most common first. */
export function kindsSeen(e: Pick<GateIssue, 'sightings' | 'derived'>): GateIssueKind[] {
  if (e.derived) return [e.derived.kind]
  const n = new Map<SightingKind, number>()
  for (const s of e.sightings) n.set(s.kind, (n.get(s.kind) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

// ── Listing ─────────────────────────────────────────────────────────────────

/** "Recently" for the list's order: sightings in this many days rank an issue. */
export const RECENT_DAYS = 14

/** One entry as GET /api/gate-health lists it. */
export interface GateIssueView extends GateIssue {
  status: GateIssueStatus
  kinds: GateIssueKind[]
  reading: LoadReading
  /** Sightings in the last RECENT_DAYS. */
  recent: number
  cameBack: boolean
  /** Its current ticket as it stands now — null when never filed, or the ticket is gone. */
  ticketNow: { key: string; status: string; projectKey: string } | null
}

/** Sightings since `since` (ISO). */
export const sightingsSince = (e: Pick<GateIssue, 'sightings'>, since: string) => e.sightings.filter((s) => s.at >= since).length

/**
 * The list's order: unsolved first, then the most sightings in the last
 * RECENT_DAYS, then the most reruns they cost in all, then the latest seen.
 */
export function sortGateIssues<V extends Pick<GateIssueView, 'status' | 'recent' | 'reruns' | 'lastSeenAt' | 'updatedAt'>>(rows: readonly V[]): V[] {
  return [...rows].sort(
    (a, b) =>
      Number(isUnsolved(b.status)) - Number(isUnsolved(a.status)) ||
      b.recent - a.recent ||
      b.reruns - a.reruns ||
      (b.lastSeenAt || b.updatedAt).localeCompare(a.lastSeenAt || a.updatedAt),
  )
}

export function gateIssueCounts(rows: ReadonlyArray<Pick<GateIssueView, 'status'>>): Record<GateIssueStatus, number> & { unsolved: number } {
  const c = { open: 0, filed: 0, fixed: 0, dismissed: 0, unsolved: 0 }
  for (const r of rows) {
    c[r.status]++
    if (isUnsolved(r.status)) c.unsolved++
  }
  return c
}

/** A row's name, in a few words: the test (and file), the suite and error, or the derived figure. */
export function gateIssueTitle(e: Pick<GateIssue, 'family' | 'file' | 'test' | 'suite' | 'error' | 'gate' | 'derived'>): string {
  if (e.family === 'test') return e.test ? `${e.test} — ${e.file}` : e.file
  if (e.family === 'infra') return `${e.suite || e.gate}: ${e.error.split('\n')[0]!.slice(0, 160)}`
  const d = e.derived!
  return `${KIND_META[d.kind].label}: ${d.cause ? `${d.cause} in ${e.gate}` : e.gate}`
}

// ── File as ticket ──────────────────────────────────────────────────────────

/**
 * Why a project can't take a filed gate issue — null when it can: its
 * tickets must be worked and finishable as plain bugs (not record-only, not
 * research, not a backlog item, not done).
 */
export { retroTicketTargetBlocker as gateTicketTargetBlocker } from './retroBacklog'

/** A ticket's fields for a filed issue: the test, file, gate and the latest errors — standing on its own for whoever picks it up. */
export function gateTicketDraft(
  e: Pick<GateIssue, 'key' | 'family' | 'gate' | 'file' | 'test' | 'suite' | 'error' | 'derived' | 'sightings' | 'seen' | 'reruns'>,
  opts: { agency: 'afk' | 'hitl'; base: string; kinds: GateIssueKind[]; reading: LoadReading },
): { title: string; description: string; acceptanceCriteria: string[]; labels: string[]; type: 'bug' } {
  const base = opts.base.replace(/\/$/, '')
  const kinds = opts.kinds.map((k) => KIND_META[k].label.toLowerCase()).join(', ')
  const lines: string[] = []
  let title: string
  let criteria: string[]
  if (e.family === 'test') {
    title = `Gate issue ${e.key}: ${opts.kinds.includes('failing') ? 'failing' : 'flaky'} test ${e.test || e.file}`.slice(0, 200)
    lines.push(`**Test:** ${e.test || '(the whole file)'}`, `**File:** \`${e.file}\``, `**Gate:** ${e.gate}`, `**Seen as:** ${kinds} — ${e.seen} time${e.seen === 1 ? '' : 's'}, ${e.reruns} rerun${e.reruns === 1 ? '' : 's'} in all`, `**Reading:** ${LOAD_READING_META[opts.reading].label} — ${LOAD_READING_META[opts.reading].hint}`, '')
    criteria = [`\`${e.file}\`${e.test ? ` › ${e.test}` : ''} passes when its file is run alone and inside a whole ${e.gate} run, repeatedly, on a busy machine as well as a quiet one`]
  } else if (e.family === 'infra') {
    title = `Gate issue ${e.key}: ${e.suite || e.gate} could not run — ${e.error.split('\n')[0]!.slice(0, 120)}`.slice(0, 200)
    lines.push(`**Suite:** ${e.suite || '(unnamed)'}`, `**Gate:** ${e.gate}`, `**Error:** ${e.error.split('\n')[0]}`, `**Seen:** ${e.seen} time${e.seen === 1 ? '' : 's'}`, '')
    criteria = [`${e.suite || e.gate} starts and runs without the infrastructure failure above`]
  } else {
    const d = e.derived!
    title = `Gate issue ${e.key}: ${KIND_META[d.kind].label.toLowerCase()} — ${d.cause ? `${d.cause} in ` : ''}${e.gate}`.slice(0, 200)
    lines.push(`**Gate:** ${e.gate}`, `**Figure:** ${d.detail} (the line: ${d.threshold})`, `**Why it opened:** ${KIND_META[d.kind].hint}`, '')
    criteria = [`The figure goes back under its line on Gate health — ${d.detail.replace(/\.$/, '')} no longer crosses ${d.threshold}`]
  }
  const errors = e.sightings.filter((s) => s.error).slice(-3).reverse()
  if (errors.length) {
    lines.push('**Latest errors:**', '')
    for (const s of errors) lines.push(`- ${s.at.slice(0, 16).replace('T', ' ')} UTC${s.ticketKey ? ` (${s.ticketKey})` : ''}:`, '', '```', s.error.slice(0, 800), '```', '')
  }
  lines.push(`Gate health: ${base}/gate-health — finishing this ticket marks ${e.key} fixed.`)
  return { title, description: lines.join('\n').trimEnd(), acceptanceCriteria: criteria, labels: [opts.agency, 'gate:issue'], type: 'bug' }
}

// ── What a hand-off says ────────────────────────────────────────────────────

/** How many known flakes a hand-off names; the rest are at the list's address. */
export const KNOWN_FLAKES_IN_HANDOFF = 10

export interface KnownFlake {
  key: string
  file: string
  test: string
  seen: number
}

export const gateHealthUrl = (repo: string) => `http://localhost:43000/api/gate-health?repo=${encodeURIComponent(repo)}`

/**
 * The one case the retry rule leaves alone: a gate that reruns failed files
 * itself. A rerun by hand is not the same run — a filtered one can start from
 * a fresh schema — so it can clear a failure that is real (RF-28).
 */
const GATE_VERDICT_STANDS =
  "But where the codebase's own gate already reruns failed files alone and prints a verdict (`failed alone`, `passed alone`), that verdict stands and nothing is rerun by hand: failed alone is a real failure, passed alone is a flake."

/**
 * The retry rule, said once — every hand-off that ends in the codebase's
 * checks carries it after its template (prompts.ts), and /jimplement says the
 * same with the commands. One line: herdr types the prompt.
 */
export function gateRetryRule(where: string): string {
  return [
    `Gate health: a failing test is rerun on its own, its file alone, up to three times. ${GATE_VERDICT_STANDS}`,
    `Passing on a rerun makes it a flake: report it — \`jt flake <TICKET> file=<test file> test="<test name>" reruns=<n> gate=<test|e2e|…> error=@<file with its output>\` (POST ${where}/issues) — and carry on.`,
    `Still failing after the third rerun makes it a real failure: fix it before finishing, whether or not it is this ticket's own, and report no flake — but if Gate health already lists that test, report it fixed: \`jt flake fixed <TICKET> <GI-n>\` (or file= test=).`,
    `Timeouts and infrastructure failures (a database not up, a port taken) follow the same reruns and are reported with kind=timeout or kind=infra suite=<suite>.`,
  ].join(' ')
}

/**
 * The retry rule as a merge sweep's tip check says it — every form of it
 * (full, light, failed suites, a gate sweep, a graph's merge-down). A sweep
 * writes no code, so a failure that outlives the reruns is a red tip, filed
 * as before; what passed on a rerun goes in the report's `verify.flakes`,
 * which jTicket turns into Gate health sightings. One line.
 */
export function sweepFlakeRule(): string {
  return (
    `A failing test is rerun on its own, its file alone, up to three times. ${GATE_VERDICT_STANDS} ` +
    `One that passes on a rerun is a flake: it does not count against the tip — list it in the report's "verify.flakes" (its file, test, kind — flake, timeout, or infra with its suite — the reruns it took and the first lines of its error), and jTicket records it in Gate health. ` +
    `One still failing after the third rerun is a real failure. The sweep fixes nothing itself, flake or failure.`
  )
}

/** The known flakes, as a hand-off names them — '' with none. Knowing one excuses nothing: the reruns still happen. */
export function knownFlakesText(flakes: readonly KnownFlake[], listUrl: string): string {
  if (!flakes.length) return ''
  const named = flakes.slice(0, KNOWN_FLAKES_IN_HANDOFF).map((f) => `${f.key} ${f.file}${f.test ? ` › ${f.test}` : ''}`)
  const more = flakes.length > named.length ? ` and ${flakes.length - named.length} more` : ''
  return `Known flakes here, most seen first: ${named.join('; ')}${more} (all of them: GET ${listUrl}). Knowing a test is flaky excuses nothing — rerun it as above, and report each sighting.`
}

// ── Coercion ────────────────────────────────────────────────────────────────

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const scopeOf = (v: unknown): GateScope => (v === 'whole' || v === 'filtered' ? v : '')

function coerceLoad(raw: unknown): SightingLoad {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const lock = r.lock === 'held' || r.lock === 'queued' || r.lock === 'free' ? r.lock : ''
  return { scope: scopeOf(r.scope), lock, agents: num(r.agents) }
}

function coerceSighting(raw: unknown): GateSighting | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || typeof r.at !== 'string' || !r.at) return null
  const kind = (SIGHTING_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as SightingKind) : 'flake'
  const source = (SIGHTING_SOURCES as readonly unknown[]).includes(r.source) ? (r.source as SightingSource) : 'session'
  return {
    id: r.id,
    at: r.at,
    reportedAt: str(r.reportedAt, 64) || r.at,
    kind,
    source,
    sourceRef: str(r.sourceRef, 200),
    ticketKey: str(r.ticketKey, 64),
    projectKey: str(r.projectKey, 64),
    monitorKey: str(r.monitorKey, 64),
    reruns: num(r.reruns),
    command: str(r.command, COMMAND_CAP),
    scope: scopeOf(r.scope),
    error: str(r.error, ERROR_EXCERPT_CAP),
    load: coerceLoad(r.load),
  }
}

function coerceTicket(raw: unknown): GateIssueTicket | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.ticketId !== 'string' || !r.ticketId) return null
  return { ticketId: r.ticketId, ticketKey: str(r.ticketKey, 64), projectId: str(r.projectId, 64), projectKey: str(r.projectKey, 64), at: str(r.at, 64) }
}

function coerceDerived(raw: unknown): DerivedState | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || !(DERIVED_KINDS as readonly unknown[]).includes(r.kind)) return null
  return {
    kind: r.kind as DerivedKind,
    cause: str(r.cause, 200),
    figure: num(r.figure) ?? 0,
    threshold: num(r.threshold) ?? 0,
    detail: str(r.detail, 300),
    over: r.over === true,
    crossedAt: str(r.crossedAt, 64),
    recoveredAt: str(r.recoveredAt, 64),
    evaluatedAt: str(r.evaluatedAt, 64),
  }
}

/** The stored shape, defaults filled; null for a record with no id, key or repo. */
export function coerceGateIssue(raw: unknown): GateIssue | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || !r.id || typeof r.key !== 'string' || !r.key || typeof r.repo !== 'string' || !r.repo) return null
  const derived = coerceDerived(r.derived)
  const family: GateIssue['family'] = derived ? 'derived' : r.family === 'infra' ? 'infra' : 'test'
  const sightings = (Array.isArray(r.sightings) ? r.sightings : []).map(coerceSighting).filter((s): s is GateSighting => !!s)
  const fixRaw = (r.fix && typeof r.fix === 'object' ? r.fix : null) as Record<string, unknown> | null
  const notSeenRaw = (r.notSeen && typeof r.notSeen === 'object' ? r.notSeen : null) as Record<string, unknown> | null
  return {
    id: r.id,
    key: r.key,
    repo: r.repo,
    fingerprint: str(r.fingerprint, 600),
    family,
    gate: isGate(r.gate) ? r.gate : 'test',
    file: str(r.file, 500),
    test: str(r.test, 500),
    suite: str(r.suite, 200),
    error: str(r.error, ERROR_EXCERPT_CAP),
    sightings,
    seen: num(r.seen) ?? sightings.length,
    reruns: num(r.reruns) ?? sightings.reduce((n, s) => n + (s.reruns ?? 0), 0),
    firstSeenAt: str(r.firstSeenAt, 64),
    lastSeenAt: str(r.lastSeenAt, 64),
    tickets: (Array.isArray(r.tickets) ? r.tickets : []).map(coerceTicket).filter((t): t is GateIssueTicket => !!t),
    fix: fixRaw && typeof fixRaw.at === 'string' && fixRaw.at ? { at: fixRaw.at, ticketKey: str(fixRaw.ticketKey, 64), projectKey: str(fixRaw.projectKey, 64), pr: str(fixRaw.pr, 64), note: str(fixRaw.note, 300) } : null,
    dismissedAt: str(r.dismissedAt, 64) || null,
    derived,
    notSeen: notSeenRaw && typeof notSeenRaw.at === 'string' ? { at: notSeenRaw.at, runs: num(notSeenRaw.runs) ?? 0, passId: str(notSeenRaw.passId, 64) } : null,
    history: (Array.isArray(r.history) ? r.history : [])
      .filter((h): h is Record<string, unknown> => !!h && typeof h === 'object' && typeof (h as Record<string, unknown>).at === 'string')
      .map((h) => ({ at: h.at as string, event: h.event as GateIssueEvent['event'], detail: str(h.detail, 300) })),
    createdAt: str(r.createdAt, 64),
    updatedAt: str(r.updatedAt, 64),
  }
}

export function coerceGatePass(raw: unknown): GatePass | null {
  const r = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
  if (!r || typeof r.id !== 'string' || typeof r.repo !== 'string' || typeof r.at !== 'string') return null
  return {
    id: r.id,
    repo: r.repo,
    at: r.at,
    monitorKey: str(r.monitorKey, 64),
    projectKey: str(r.projectKey, 64),
    runs: (Array.isArray(r.runs) ? r.runs : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({ outcome: x.outcome === 'failed' ? ('failed' as const) : ('passed' as const), failed: num(x.failed), ms: num(x.ms), note: str(x.note, 300) })),
    sightings: num(r.sightings) ?? 0,
    summary: str(r.summary, 1000),
  }
}
