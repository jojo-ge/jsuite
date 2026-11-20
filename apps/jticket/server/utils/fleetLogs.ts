// Following a fleet log source — a file, a compose project, or a command of
// the codebase's own — and handing new lines to whoever is watching.
//
// One follower per open stream, and nothing runs while nobody watches: `stop`
// kills the child or clears the timer. Every batch carries a `cursor` the
// stream sends as its SSE event id, so a browser that reconnects resumes where
// it was instead of replaying the tail — a byte offset for a file, docker's
// last timestamp for compose.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { parseComposeLine, sortComposeLines, stripAnsi, type ComposeLine, type FleetLogSource } from '../../app/utils/fleet'

export interface LogBatch {
  lines: string[]
  /** Where the stream is now — sent back as Last-Event-ID on a reconnect. */
  cursor: string
  /** The source started over (a truncated file): drop what is on screen first. */
  reset?: boolean
}

export interface LogFollower {
  stop: () => void
}

export interface FollowOptions {
  /** How many lines of history to open with. */
  tail: number
  /** A cursor from an earlier connection; '' = start from the tail. */
  resume: string
  push: (batch: LogBatch) => void
}

const FLUSH_MS = 120
const FILE_POLL_MS = 300
const CHUNK = 1024 * 1024

export const clampTail = (raw: unknown): number => Math.min(Math.max(Number(raw) || 500, 1), 5_000)

function readRange(file: string, from: number, to: number): string {
  const fd = openSync(file, 'r')
  try {
    const len = Math.max(0, to - from)
    const buf = Buffer.alloc(len)
    const read = readSync(fd, buf, 0, len, from)
    return buf.subarray(0, read).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const sizeOf = (file: string): number => {
  try {
    return statSync(file).size
  } catch {
    return -1
  }
}

/** The last `tail` lines of a file, without reading more than its last megabyte. */
export function tailFile(file: string, tail: number): string[] {
  const size = sizeOf(file)
  if (size <= 0) return []
  const text = stripAnsi(readRange(file, Math.max(0, size - CHUNK), size))
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.slice(-tail)
}

function followFile(file: string, opts: FollowOptions): LogFollower {
  let pos: number
  let partial = ''
  const size = sizeOf(file)
  const resume = /^\d+$/.test(opts.resume) ? Number(opts.resume) : -1
  if (resume >= 0 && size >= 0 && resume <= size) {
    pos = resume
  } else {
    pos = Math.max(size, 0)
    const lines = size > 0 ? tailFile(file, opts.tail) : []
    opts.push({ lines, cursor: String(pos), reset: true })
  }
  const timer = setInterval(() => {
    const now = sizeOf(file)
    if (now < 0) return
    let reset = false
    if (now < pos) {
      // Truncated or replaced (a new job's log): start over from the top.
      pos = 0
      partial = ''
      reset = true
    }
    if (now === pos && !reset) return
    const to = Math.min(now, pos + CHUNK)
    const text = partial + stripAnsi(readRange(file, pos, to))
    pos = to
    const lines = text.split('\n')
    partial = lines.pop() ?? ''
    if (lines.length || reset) opts.push({ lines, cursor: String(pos - Buffer.byteLength(partial)), reset })
  }, FILE_POLL_MS)
  return { stop: () => clearInterval(timer) }
}

/** A child's stdout and stderr as lines, in batches, until it is stopped. */
function followChild(child: ChildProcess, onLines: (lines: string[]) => void, onEnd: (note: string) => void): LogFollower {
  let partial = ''
  let pending: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  const flush = () => {
    timer = null
    if (!pending.length || stopped) return
    const lines = pending
    pending = []
    onLines(lines)
  }
  const feed = (chunk: Buffer) => {
    const lines = (partial + chunk.toString('utf8')).split('\n')
    partial = lines.pop() ?? ''
    pending.push(...lines.map(stripAnsi))
    if (!timer) timer = setTimeout(flush, FLUSH_MS)
  }
  child.stdout?.on('data', feed)
  child.stderr?.on('data', feed)
  child.on('error', (err) => {
    if (!stopped) onEnd(`[could not follow: ${err.message}]`)
  })
  child.on('exit', (code) => {
    if (partial) pending.push(stripAnsi(partial))
    partial = ''
    flush()
    if (!stopped) onEnd(`[log stream ended${code ? ` — exit ${code}` : ''}]`)
  })
  return {
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      child.kill('SIGTERM')
    },
  }
}

export function composeLogArgs(source: Extract<FleetLogSource, { kind: 'compose' }>, opts: { tail: number; since?: string; follow: boolean }): string[] {
  return [
    'compose',
    '-p',
    source.project,
    'logs',
    '--no-color',
    '--timestamps',
    ...(opts.follow ? ['--follow'] : []),
    ...(opts.since ? ['--since', opts.since] : ['--tail', String(opts.tail)]),
    ...(source.service ? ['--no-log-prefix', source.service] : []),
  ]
}

function followCompose(cwd: string, source: Extract<FleetLogSource, { kind: 'compose' }>, opts: FollowOptions): LogFollower {
  const since = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(opts.resume) ? opts.resume : ''
  const child = spawn('docker', composeLogArgs(source, { tail: opts.tail, since, follow: true }), { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let cursor = since
  // The history arrives service by service; hold it until it stops coming,
  // then put it on one timeline. After that, lines are already in order.
  let opening: ComposeLine[] | null = []
  let openTimer: ReturnType<typeof setTimeout> | null = null
  const startedAt = Date.now()
  const emit = (rows: ComposeLine[], reset: boolean) => {
    const fresh = rows.filter((r) => !since || !r.ts || r.ts > since)
    for (const r of fresh) if (r.ts > cursor) cursor = r.ts
    if (fresh.length || reset) opts.push({ lines: fresh.map((r) => r.text), cursor, reset })
  }
  const open = () => {
    openTimer = null
    if (!opening) return
    const rows = sortComposeLines(opening)
    opening = null
    emit(since ? rows : rows.slice(-opts.tail), !since)
  }
  const follower = followChild(
    child,
    (lines) => {
      const rows = lines.filter(Boolean).map(parseComposeLine)
      if (!opening) return emit(sortComposeLines(rows), false)
      opening.push(...rows)
      if (openTimer) clearTimeout(openTimer)
      openTimer = setTimeout(open, Date.now() - startedAt > 2_500 ? 0 : 400)
    },
    (note) => {
      open()
      opts.push({ lines: [note], cursor })
    },
  )
  // Nothing in the history at all (a project with no containers yet): still open.
  openTimer = setTimeout(open, 1_500)
  return {
    stop: () => {
      if (openTimer) clearTimeout(openTimer)
      follower.stop()
    },
  }
}

function followCommand(cwd: string, source: Extract<FleetLogSource, { kind: 'command' }>, opts: FollowOptions): LogFollower {
  const [cmd, ...args] = source.argv
  const child = spawn(cmd!, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' } })
  let first = true
  let n = 0
  return followChild(
    child,
    (lines) => {
      n += lines.length
      // A command prints its own history; keep the opening burst to the tail asked for.
      opts.push({ lines: first ? lines.slice(-opts.tail) : lines, cursor: String(n), reset: first })
      first = false
    },
    (note) => opts.push({ lines: [note], cursor: String(n), reset: first }),
  )
}

/** A file source's path: as given when absolute, else under the repo. */
export function logFilePath(repoPath: string, path: string): string {
  return isAbsolute(path) ? path : resolve(repoPath, path)
}

/** Follow one log source until `stop()`. `repoPath` is where compose and commands run, and what a relative file path is under. */
export function followFleetLog(repoPath: string, source: FleetLogSource, opts: FollowOptions): LogFollower {
  if (source.kind === 'file') return followFile(logFilePath(repoPath, source.path), opts)
  if (source.kind === 'compose') return followCompose(repoPath, source, opts)
  return followCommand(repoPath, source, opts)
}

/** A source's last lines, once — for a caller that wants text, not a stream. null = this source can only be followed. */
export function readFleetLogTail(repoPath: string, source: FleetLogSource, tail: number): Promise<string | null> {
  if (source.kind === 'file') return Promise.resolve(tailFile(logFilePath(repoPath, source.path), tail).join('\n'))
  if (source.kind === 'command') return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile('docker', composeLogArgs(source, { tail, follow: false }), { cwd: repoPath, maxBuffer: 32 * 1024 * 1024, timeout: 20_000 }, (err, stdout, stderr) => {
      if (err) return resolve(String(stderr || err.message))
      const rows = sortComposeLines(stripAnsi(String(stdout)).split('\n').filter(Boolean).map(parseComposeLine))
      resolve(rows.slice(-tail).map((r) => r.text).join('\n'))
    })
  })
}
