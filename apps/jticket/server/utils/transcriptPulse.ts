// The watchdog's read of a live session's transcript: is something it started
// still running, and when did it last write anything? herdr says only whether
// a session is working or stopped. A stopped one may be waiting on its own
// background check, and a working one may be hung on a request that will never
// answer.
//
// Transcripts only ever grow and reach tens of MB, and the watchdog looks
// every few seconds: each read takes only the bytes written since the last.
// Analytics' whole-file reader is transcripts.ts. The format is Claude Code's
// own, not a contract: whatever isn't recognised is ignored.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionPulse } from '../../app/utils/autoLoop'
import { findTranscriptPath } from './transcripts'

export interface PulseState {
  /** Ids of the background tasks (a Bash run, an agent, a Monitor, a workflow) launched and not seen to end. */
  live: Set<string>
  /** The newest timestamp of any entry, in ms (0 = none): entries aren't written strictly in order. */
  lastEntryMs: number
  /** Its last turn has ended. False while it waits on the model or on a tool. */
  turnOver: boolean
}

export const newPulseState = (): PulseState => ({ live: new Set(), lastEntryMs: 0, turnOver: false })

/** Fold whole transcript lines into the state. Mutates it. */
export function foldPulse(state: PulseState, text: string): void {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let ev: any
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    if (!ev || typeof ev !== 'object') continue
    const at = Date.parse(ev.timestamp)
    if (at > state.lastEntryMs) state.lastEntryMs = at

    if (ev.type === 'assistant') {
      state.turnOver = ev.message?.stop_reason === 'end_turn' || ev.message?.stop_reason === 'stop_sequence'
    } else if (ev.type === 'system' && ev.subtype === 'turn_duration') {
      state.turnOver = true
    } else if (ev.type === 'user') {
      // What the harness wrote itself (a compaction's summary, a skill's body) opens no turn.
      if (!ev.isMeta && !ev.isCompactSummary) state.turnOver = false
      launched(state, ev.toolUseResult)
    }
    for (const notice of noticeTexts(ev)) ended(state, notice)
  }
}

/** A tool result that says a background task began, or that one was stopped (TaskStop: no notice follows it). */
function launched(state: PulseState, result: any) {
  if (!result || typeof result !== 'object') return
  // A Monitor's result carries its timeout; a task-list tool's `taskId` is something else.
  const id = result.backgroundTaskId ?? (result.status === 'async_launched' ? result.agentId ?? result.taskId : undefined) ?? result.resumedAgentId ?? ('timeoutMs' in result ? result.taskId : undefined)
  if (typeof id === 'string' && id) state.live.add(id)
  if (typeof result.task_id === 'string' && /^Successfully stopped/.test(String(result.message ?? ''))) state.live.delete(result.task_id)
}

/** Where the harness writes a task notification: as it is queued, and as the session is handed it. */
function noticeTexts(ev: any): string[] {
  if (ev.type === 'queue-operation') return [ev.content].filter(isText)
  if (ev.type === 'attachment') return [ev.attachment?.prompt, ev.attachment?.content].filter(isText)
  if (ev.type !== 'user') return []
  const content = ev.message?.content
  if (isText(content)) return [content]
  return Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).filter(isText) : []
}
const isText = (v: unknown): v is string => typeof v === 'string'

/** A notice with a status ends its task; a Monitor's events carry none, except the one saying it expired. */
function ended(state: PulseState, text: string) {
  for (const [notice] of text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)) {
    const id = /<task-id>([^<]+)<\/task-id>/.exec(notice)?.[1]?.trim()
    if (id && (notice.includes('<status>') || notice.includes('<event>[Monitor expired'))) state.live.delete(id)
  }
}

// ── Reading a live file ─────────────────────────────────────────────────────

interface Tail {
  path: string
  /** Bytes folded so far: always the end of a whole line. */
  offset: number
  state: PulseState
}
const tails = new Map<string, Tail>()
/** Sessions followed at once, at most; the ones read longest ago are dropped first. */
const TAILS_MAX = 50

/** A session's pulse, or null when its transcript can't be found or read — nothing is known of it then. */
export function readPulse(sessionId: string): SessionPulse | null {
  const known = tails.get(sessionId)
  const path = known?.path ?? findTranscriptPath(sessionId)
  if (!path) return null
  try {
    let tail = known ?? { path, offset: 0, state: newPulseState() }
    const size = statSync(path).size
    // Shorter than what was read: another file has its name now.
    if (size < tail.offset) tail = { path, offset: 0, state: newPulseState() }
    if (size > tail.offset) {
      const bytes = readRange(path, tail.offset, size)
      // A line still being written waits for the next read.
      const whole = bytes.lastIndexOf(0x0a) + 1
      foldPulse(tail.state, bytes.toString('utf8', 0, whole))
      tail.offset += whole
    }
    tails.delete(sessionId)
    tails.set(sessionId, tail)
    if (tails.size > TAILS_MAX) tails.delete(tails.keys().next().value!)
    const { live, lastEntryMs, turnOver } = tail.state
    if (!lastEntryMs) return null
    return { background: live.size, lastEntryAt: new Date(Math.max(lastEntryMs, subagentsWroteAt(path))).toISOString(), turnOver }
  } catch {
    tails.delete(sessionId)
    return null
  }
}

function readRange(path: string, from: number, to: number): Buffer {
  const fd = openSync(path, 'r')
  try {
    const buf = Buffer.alloc(to - from)
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, from))
  } finally {
    closeSync(fd)
  }
}

/** When any of its subagents last wrote (ms; 0 = none): a session waiting on one writes nothing of its own. */
function subagentsWroteAt(path: string): number {
  const dir = join(path.replace(/\.jsonl$/, ''), 'subagents')
  let files: string[]
  try {
    // A workflow's agents write in folders of their own below it.
    files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
  } catch {
    return 0
  }
  return Math.max(0, ...files.map((f) => statSync(join(dir, f)).mtimeMs))
}
