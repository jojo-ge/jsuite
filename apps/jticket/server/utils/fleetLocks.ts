// Fleet locks, server side: running a codebase's `locks` command, and the
// sampler that turns what it reports into a history of lock runs.
//
// The pure logic (the contract, the diff from one sample to the next, the
// stats) is app/utils/fleetLocks.ts. This file:
//
//   reading    the record's `locks` argv, run in the repo root — at most once
//              per LOCKS_MAX_AGE_MS however many readers ask (the Fleet page's
//              watcher and the sampler share it)
//   sampling   every FLEET_LOCK_SAMPLE_MS (server/plugins/fleetLocks.ts), for every
//              codebase whose record has a `locks` command: the locks against
//              the runs being watched; a run that is over is appended to the
//              history. The runs still open are saved too, so a restart picks
//              them up with the steps seen so far.
//   history    .data/jfleet/<repo>/lock-runs-YYYY-MM.jsonl (by the month the
//              run ended), lock-runs.open.json — machine-local, never synced
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  advanceLockRuns,
  cleanFleetLocks,
  cleanLockRun,
  joinFleetLocks,
  lockStats,
  type FleetLock,
  type FleetLockRun,
  type LockStats,
  type OpenLockRun,
} from '../../app/utils/fleetLocks'
import { commandLine, parseFleetOutput, type FleetRecord } from '../../app/utils/fleet'
import { fleetDir, getFleet } from './fleet'
import { enginesEnabled } from './sandbox'
import type { Store } from './store'

export const FLEET_LOCK_SAMPLE_MS = 5_000
const LOCKS_MAX_AGE_MS = 2_500
const LOCKS_TIMEOUT_MS = 10_000

// ── Reading ─────────────────────────────────────────────────────────────────
type LocksRead = { ok: true; locks: FleetLock[] } | { ok: false; error: string }

/** Run a record's `locks` command and check what it printed. */
export function runLocksCommand(repoPath: string, argv: string[]): Promise<LocksRead> {
  const [cmd, ...args] = argv
  return new Promise((resolve) => {
    execFile(cmd!, args, { cwd: repoPath, timeout: LOCKS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } }, (err, stdout, stderr) => {
      if (err) {
        const why = String(stderr ?? '').trim().split('\n').slice(-3).join(' ').slice(0, 400) || err.message
        return resolve({ ok: false, error: `\`${commandLine(argv)}\` failed: ${why}` })
      }
      try {
        const res = cleanFleetLocks(parseFleetOutput(String(stdout ?? '')))
        resolve(res.ok ? res : { ok: false, error: `\`${commandLine(argv)}\`: ${res.error}` })
      } catch (e) {
        resolve({ ok: false, error: `\`${commandLine(argv)}\`: ${e instanceof Error ? e.message : String(e)}` })
      }
    })
  })
}

const cache = new Map<string, { key: string; at: number; value: LocksRead | null; reading: Promise<LocksRead> | null }>()

/** A codebase's locks now — reused when the last read is fresh enough. `{ok: true, locks: []}` with no `locks` command. */
export function currentLocks(repoPath: string, record: FleetRecord | null, maxAgeMs = LOCKS_MAX_AGE_MS): Promise<LocksRead> {
  if (!record?.locks.length) return Promise.resolve({ ok: true, locks: [] })
  const key = JSON.stringify(record.locks)
  let c = cache.get(repoPath)
  if (!c || c.key !== key) {
    c = { key, at: 0, value: null, reading: null }
    cache.set(repoPath, c)
  }
  if (c.value && Date.now() - c.at <= maxAgeMs) return Promise.resolve(c.value)
  if (c.reading) return c.reading
  const entry = c
  entry.reading = runLocksCommand(repoPath, record.locks)
    .then((value) => {
      entry.value = value
      entry.at = Date.now()
      return value
    })
    .finally(() => {
      entry.reading = null
    })
  return entry.reading
}

// ── History ─────────────────────────────────────────────────────────────────
const OPEN_FILE = 'lock-runs.open.json'
const monthFile = (iso: string) => `lock-runs-${iso.slice(0, 7)}.jsonl`

function readOpen(repoPath: string): Record<string, OpenLockRun> {
  try {
    const data = JSON.parse(readFileSync(join(fleetDir(repoPath), OPEN_FILE), 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

function writeOpen(repoPath: string, open: Record<string, OpenLockRun>): void {
  const file = join(fleetDir(repoPath), OPEN_FILE)
  writeFileSync(`${file}.tmp`, JSON.stringify(open, null, 1))
  renameSync(`${file}.tmp`, file)
}

function appendRuns(repoPath: string, runs: FleetLockRun[]): void {
  const dir = fleetDir(repoPath)
  for (const run of runs) appendFileSync(join(dir, monthFile(run.endedAt)), `${JSON.stringify(run)}\n`)
}

/** The ended runs whose time overlaps [from, to], oldest first. */
export function readLockRuns(repoPath: string, from: string, to: string): FleetLockRun[] {
  const dir = fleetDir(repoPath)
  const lo = from.slice(0, 7)
  const runs: FleetLockRun[] = []
  for (const f of readdirSync(dir).filter((f) => /^lock-runs-\d{4}-\d\d\.jsonl$/.test(f)).sort()) {
    // A run that ended in this month or later can overlap the window; ended-month files before it cannot.
    if (f.slice(10, 17) < lo) continue
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const run = cleanLockRun(JSON.parse(line))
        if (run && run.endedAt >= from && run.queuedAt <= to) runs.push(run)
      } catch { /* a torn line is skipped */ }
    }
  }
  return runs.sort((a, b) => a.endedAt.localeCompare(b.endedAt))
}

export interface FleetLockHistory {
  repo: string
  from: string
  to: string
  /** The runs still going, as watched so far — the holder's steps up to now. */
  open: OpenLockRun[]
  /** Ended runs, newest first (at most RECENT_CAP). */
  recent: FleetLockRun[]
  stats: LockStats[]
  /** False when nothing is sampling here (a sandbox, JTICKET_FLEET_LOCKS=off): the history isn't growing. */
  recording: boolean
}

const RECENT_CAP = 200

export function fleetLockHistory(repoPath: string, days: number, lockOrder: string[] = []): FleetLockHistory {
  const to = new Date().toISOString()
  const from = new Date(Date.now() - days * 86_400_000).toISOString()
  const runs = readLockRuns(repoPath, from, to)
  return {
    repo: repoPath,
    from,
    to,
    open: Object.values(readOpen(repoPath)).sort((a, b) => a.queuedAt.localeCompare(b.queuedAt)),
    recent: runs.slice(-RECENT_CAP).reverse(),
    stats: lockStats(runs, from, to, lockOrder),
    recording: fleetLockSamplingOn(),
  }
}

// ── Sampling ────────────────────────────────────────────────────────────────
/** Whether this jTicket records lock history: with the engines, unless JTICKET_FLEET_LOCKS says otherwise. */
export function fleetLockSamplingOn(): boolean {
  if (process.env.JTICKET_FLEET_LOCKS === 'off') return false
  if (process.env.JTICKET_FLEET_LOCKS === 'on') return true
  return enginesEnabled()
}

const sampling = new Set<string>()

/** The fleet's environments, from a read at most a minute old — none when the fleet can't be read. */
async function fleetEnvironments(repoPath: string) {
  try {
    return (await getFleet(repoPath, 60_000)).environments
  } catch {
    return []
  }
}

/** One sample of one codebase's locks: runs that ended go to the history. */
export async function sampleRepoLocks(repoPath: string, record: FleetRecord, at = new Date().toISOString(), maxAgeMs = LOCKS_MAX_AGE_MS): Promise<{ finished: number; error: string }> {
  if (sampling.has(repoPath)) return { finished: 0, error: '' }
  sampling.add(repoPath)
  try {
    const read = await currentLocks(repoPath, record, maxAgeMs)
    // A command that failed says nothing about the runs: keep watching them, end none.
    if (!read.ok) return { finished: 0, error: read.error }
    const open = readOpen(repoPath)
    // A run seen for the first time is placed in the fleet then — its project and ticket are fixed from that moment.
    const fresh = read.locks.some((l) => [l.holder, ...l.waiting].some((r) => r && !open[`${l.id}:${r.pid}`]))
    const environments = fresh ? await fleetEnvironments(repoPath) : []
    const { open: next, finished } = advanceLockRuns(open, joinFleetLocks(read.locks, environments), at)
    if (finished.length) appendRuns(repoPath, finished)
    if (JSON.stringify(next) !== JSON.stringify(open)) writeOpen(repoPath, next)
    return { finished: finished.length, error: '' }
  } finally {
    sampling.delete(repoPath)
  }
}

/** Every codebase with a `locks` command, sampled once. */
export async function sampleFleetLocks(store: Store): Promise<void> {
  for (const repo of store.repos ?? []) {
    if (!repo.fleet?.locks?.length || !existsSync(repo.path)) continue
    await sampleRepoLocks(repo.path, repo.fleet).catch((err) => console.error(`[jticket] fleet locks: ${repo.path}:`, err))
  }
}
