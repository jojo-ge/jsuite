// Gate health's figures, server side: gathering a codebase's gate runs from
// the session ledger — each session's verification runs, read from its
// transcript with the codebase's own verification rules (as Analytics reads
// them), or from its digest once the transcript is gone — with the merge
// sweeps' tip checks from the run journal and the lock runs from the fleet's
// lock history; then the figures (app/utils/gateFigures.ts) over them, and
// the derived issues they open and close on the capture tick.
//
// Nothing here is stored but the derived issues: every read recomputes, with
// each session's runs memoised against its transcript's size and mtime.
import { statSync } from 'node:fs'
import { DEFAULT_GATE_WINDOW, GATE_WINDOWS, advanceDerived, derivedCandidates, gateStats, recentGateRuns, type GateRun, type GateStats, type RecentGateRun, type SweepCheck } from '../../app/utils/gateFigures'
import { DERIVED_THRESHOLDS } from '../../app/utils/gateFigures'
import { noteEvent, type Gate, type GateIssue } from '../../app/utils/gateIssues'
import type { FleetLockRun } from '../../app/utils/fleetLocks'
import { readSessionDigest } from './harnessCapture'
import { loadSessions, type SessionRecord } from './sessions'
import { findTranscriptPath, readTranscript } from './transcripts'
import { sessionReport, type SessionReport } from './sessionMetrics'
import { loadPrices } from './pricing'
import { commandFamilies } from './shellLine'
import { DEFAULT_VERIFICATION_RULES, type VerificationRun } from './verification'
import type { VerificationRule } from './verificationRules'
import { readJournal } from './runJournal'
import { readLockRuns } from './fleetLocks'
import { loadStore, newId, nextKey, saveStore, type Store } from './store'

const DAY = 86_400_000
/** A session dispatched this long before the window can still have run gates inside it. */
const LEAD_MS = 2 * DAY

/** The window a request asks for, held to the ones offered. */
export function gateWindow(raw: unknown): number {
  const n = Number(raw)
  return (GATE_WINDOWS as readonly number[]).includes(n) ? n : DEFAULT_GATE_WINDOW
}

function rulesFor(store: Pick<Store, 'repos'>, repo: string): VerificationRule[] {
  return [...(store.repos.find((r) => r.path === repo)?.verificationRules ?? []), ...DEFAULT_VERIFICATION_RULES]
}

const memo = new Map<string, { key: string; report: SessionReport }>()

/** A session's report: from its transcript while there is one (the codebase's rules today), else from its digest. */
async function reportOf(row: SessionRecord, rules: VerificationRule[], prices: ReturnType<typeof loadPrices>): Promise<SessionReport | null> {
  const path = findTranscriptPath(row.id)
  if (path) {
    try {
      const st = statSync(path)
      const key = `${st.size}:${st.mtimeMs}:${JSON.stringify(rules.slice(0, rules.length - DEFAULT_VERIFICATION_RULES.length))}`
      const hit = memo.get(row.id)
      if (hit && hit.key === key) return hit.report
      const t = await readTranscript(path)
      if (t) {
        const report = sessionReport(t, { prices, rules })
        memo.set(row.id, { key, report })
        return report
      }
    } catch { /* fall back to the digest */ }
  }
  return readSessionDigest(row.id)?.report ?? null
}

const WHO: Record<string, GateRun['who']> = { implement: 'ticket', research: 'ticket', batch: 'ticket', merge: 'sweep' }

function toGateRun(r: VerificationRun, sessionId: string, row: SessionRecord, who: GateRun['who'], ticketKey: string, required: ReadonlySet<string>): GateRun {
  const endAt = r.wallMs !== null ? new Date(Date.parse(r.at) + r.wallMs).toISOString() : r.at
  return {
    id: `${sessionId}/${r.toolUseId}${r.call ? `#${r.call.n}` : ''}`,
    sessionId,
    at: r.at,
    endAt,
    wallMs: r.wallMs,
    ...(r.call ? { call: r.call } : {}),
    gate: r.category as Gate,
    scope: r.scope,
    command: r.command,
    passed: r.passed,
    failed: r.failed,
    timedOut: r.timedOut,
    who,
    role: row.role,
    ticketKey,
    projectKey: row.projectKey,
    cwd: row.cwd,
    loop: row.loop,
    editsBefore: typeof r.editsBefore === 'number' ? r.editsBefore : null,
    required: commandFamilies(r.command).some((f) => required.has(f)),
    causes: r.causes ?? [],
  }
}

/** Every gate run of the codebase's sessions in [from, to], oldest first. */
export async function gateRunsFor(store: Pick<Store, 'repos'>, repo: string, from: string, to: string, sessions: SessionRecord[] = loadSessions()): Promise<{ runs: GateRun[]; sessions: number; missing: number }> {
  const lead = new Date(Date.parse(from) - LEAD_MS).toISOString()
  const rows = sessions.filter((s) => s.repo === repo && s.dispatchedAt >= lead && s.dispatchedAt <= to)
  const rules = rulesFor(store, repo)
  const required = new Set((store.repos.find((r) => r.path === repo)?.requiredInAuto ?? []).flatMap(commandFamilies))
  const prices = loadPrices()
  const runs: GateRun[] = []
  let missing = 0
  for (const row of rows) {
    const report = await reportOf(row, rules, prices)
    if (!report) {
      missing++
      continue
    }
    const own = WHO[row.role] ?? 'other'
    const ticket = row.ticketKey || row.tickets[0] || ''
    for (const r of report.session.verification.runs) runs.push(toGateRun(r, row.id, row, own, ticket, required))
    for (const sub of report.subagents) {
      // An orchestrator's subagents carry its tickets; anyone else's are part of its own work.
      const who = row.role === 'orchestrate' ? (sub.ticketKey ? 'ticket' : 'other') : own
      for (const r of sub.verification.runs) runs.push(toGateRun(r, `${row.id}/${sub.agentId}`, row, who, sub.ticketKey || ticket, required))
    }
  }
  return { runs: runs.filter((r) => r.at >= from && r.at <= to).sort((a, b) => a.at.localeCompare(b.at)), sessions: rows.length, missing }
}

/** The merge sweeps' tip checks in the window, from the run journal's merge-reported events. */
export function sweepChecksFor(repo: string, from: string, to: string): SweepCheck[] {
  const out: SweepCheck[] = []
  for (const e of readJournal()) {
    if (e.kind !== 'merge-reported' || e.repo !== repo || e.at < from || e.at > to) continue
    const v = (e.data?.verify ?? null) as { status?: string; failed?: unknown; tickets?: unknown; summary?: unknown } | null
    if (!v || (v.status !== 'green' && v.status !== 'red' && v.status !== 'skipped')) continue
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : [])
    out.push({ at: e.at, projectKey: e.projectKey, runId: e.runId, status: v.status, failed: list(v.failed), tickets: list(v.tickets), prs: list(e.data?.ungated), summary: typeof v.summary === 'string' ? v.summary : '' })
  }
  return out
}

function lockRunsFor(repo: string, from: string, to: string): FleetLockRun[] {
  try {
    return readLockRuns(repo, from, to)
  } catch {
    return []
  }
}

export interface GateFigures {
  repo: string
  days: number
  from: string
  to: string
  gates: GateStats[]
  runs: RecentGateRun[]
  /** Sessions read, and those whose transcript and digest are both gone. */
  sessions: { read: number; missing: number }
  sweeps: number
  thresholds: typeof DERIVED_THRESHOLDS
}

/** The figures beside the issue list: a row per gate, the recent runs joined to the lock history. */
export async function gateFiguresFor(store: Pick<Store, 'repos'>, repo: string, days: number, now = Date.now()): Promise<GateFigures & { all: GateRun[] }> {
  const to = new Date(now).toISOString()
  const from = new Date(now - days * DAY).toISOString()
  const { runs, sessions, missing } = await gateRunsFor(store, repo, from, to)
  const sweeps = sweepChecksFor(repo, from, to)
  return {
    repo,
    days,
    from,
    to,
    gates: gateStats(runs, sweeps),
    runs: recentGateRuns(runs, lockRunsFor(repo, from, to)),
    sessions: { read: sessions - missing, missing },
    sweeps: sweeps.filter((s) => s.status !== 'skipped').length,
    thresholds: DERIVED_THRESHOLDS,
    all: runs,
  }
}

// ── Derived issues ──────────────────────────────────────────────────────────

/**
 * Bring a codebase's derived issues to where its figures stand (mutates the
 * store; the caller saves when it returns > 0): a figure over its line with
 * no entry opens one; every derived entry follows its figure — crossing,
 * recovering, crossing again (advanceDerived). Returns how many entries changed.
 */
export function applyDerivedIssues(store: Store, repo: string, candidates: ReturnType<typeof derivedCandidates>, now: string): number {
  const register = (store.gateIssues ??= [])
  const byPrint = new Map(candidates.map((c) => [c.fingerprint, c]))
  let changed = 0
  for (const e of register) {
    if (e.repo !== repo || !e.derived) continue
    const c = byPrint.get(e.fingerprint) ?? null
    byPrint.delete(e.fingerprint)
    if (advanceDerived(e, c, now).changed) changed++
  }
  for (const c of byPrint.values()) {
    if (!c.over) continue
    const entry: GateIssue = {
      id: newId('gateissue'),
      key: nextKey(store, 'gateIssue'),
      repo,
      fingerprint: c.fingerprint,
      family: 'derived',
      gate: c.gate,
      file: '',
      test: '',
      suite: '',
      error: '',
      sightings: [],
      seen: 0,
      reruns: 0,
      firstSeenAt: now,
      lastSeenAt: now,
      tickets: [],
      fix: null,
      dismissedAt: null,
      derived: { kind: c.kind, cause: c.cause, figure: c.figure, threshold: c.threshold, detail: c.detail, over: true, crossedAt: now, recoveredAt: '', evaluatedAt: now },
      notSeen: null,
      history: [],
      createdAt: now,
      updatedAt: now,
    }
    noteEvent(entry, { at: now, event: 'crossed', detail: `${c.detail} — the line is ${c.threshold}` })
    register.push(entry)
    changed++
  }
  return changed
}

/** The codebases worth evaluating: those with sessions in the window, or derived issues to close. */
function reposToEvaluate(store: Store, sessions: SessionRecord[], from: string): string[] {
  const repos = new Set<string>()
  for (const s of sessions) if (s.repo && s.dispatchedAt >= from) repos.add(s.repo)
  for (const e of store.gateIssues ?? []) if (e.derived) repos.add(e.repo)
  return [...repos]
}

/**
 * The capture tick's pass (server/plugins/autoLoop.ts): evaluate every
 * codebase's derived figures and open or close its derived issues — so the
 * sidebar number is right with no page open. The figures are read first; the
 * store is loaded again just before the write, so nothing written meanwhile
 * is lost.
 */
export async function evaluateDerivedGateIssues(now = Date.now()): Promise<{ repos: number; changed: number }> {
  const days = DERIVED_THRESHOLDS.windowDays
  const from = new Date(now - days * DAY).toISOString()
  const sessions = loadSessions()
  const first = loadStore()
  const computed: Array<{ repo: string; candidates: ReturnType<typeof derivedCandidates> }> = []
  for (const repo of reposToEvaluate(first, sessions, new Date(Date.parse(from) - LEAD_MS).toISOString())) {
    const f = await gateFiguresFor(first, repo, days, now)
    computed.push({ repo, candidates: derivedCandidates(f.gates, f.all, days) })
  }
  const store = loadStore()
  const iso = new Date(now).toISOString()
  let changed = 0
  for (const { repo, candidates } of computed) changed += applyDerivedIssues(store, repo, candidates, iso)
  if (changed) saveStore(store)
  return { repos: computed.length, changed }
}
