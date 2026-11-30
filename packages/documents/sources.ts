// Where a document's content came from — pure, importable from client, server
// and scripts via `@jsuite/documents/sources`.
//
// A document may carry `sources` (what it rests on) and a `noSourcesReason`
// (why it has none). A source is either a web page (a URL, with a title) or a
// place in code (a repo-relative path and a line or line range, at a named
// commit); either may carry a short note on what it supports. The reader shows
// them as a Sources section after the last block.
//
// Two jobs live here:
//   - `cleanSources` / `cleanNoSourcesReason` turn what an author sent into
//     what is stored, naming the entry that is malformed (the routes answer 400
//     with that message);
//   - `checkSources` answers whether a document's sources hold — at least one
//     well-formed source, or a reason that is real text — and, when they don't,
//     why. Nothing enforces it here; callers decide what a failure means.

export interface WebSource {
  kind: 'web'
  url: string
  title: string
  /** What this source supports, in a few words. */
  note?: string
}

export interface CodeSource {
  kind: 'code'
  /** Repo-relative file path, e.g. `apps/jticket/server/utils/store.ts`. */
  path: string
  /** First line cited (1-based). */
  line: number
  /** Last line of a range; absent for a single line. */
  endLine?: number
  /** The commit the line numbers are read at — a sha or another name for one. */
  commit: string
  note?: string
}

export type DocSource = WebSource | CodeSource

/** The fields this module reads off a document. */
export interface SourcedDocument {
  sources?: unknown
  noSourcesReason?: unknown
}

const SOURCES_MAX = 200
const TEXT_MAX = 300
const NOTE_MAX = 500
const URL_MAX = 2000
const COMMIT_MAX = 80
const REASON_MAX = 1000

const text = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/** Why a field is too long to store, or null. Never cut: a cut URL is another URL. */
const tooLong = (name: string, value: string, max: number): string | null =>
  value.length > max ? `${name} is ${value.length} characters; at most ${max}` : null

/** A line number as sent: a positive integer, or a numeric string. */
function lineNumber(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN
  return Number.isInteger(n) && n >= 1 ? n : null
}

export type SourceResult = { source: DocSource; error?: undefined } | { source?: undefined; error: string }

/**
 * One source, validated and normalised. `kind` may be left out — a `url` makes
 * it a web source, a `path` a code source. A code source's lines are sent as
 * `line` + an optional `endLine`, or as one string, `line: "12-20"`.
 */
export function cleanSource(input: unknown): SourceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'must be an object with a `url` (web source) or a `path` (code source)' }
  }
  const raw = input as Record<string, unknown>
  const url = text(raw.url)
  const path = text(raw.path)
  const kind = raw.kind === 'web' || raw.kind === 'code' ? raw.kind : url ? 'web' : path ? 'code' : null
  if (raw.kind !== undefined && raw.kind !== 'web' && raw.kind !== 'code') {
    return { error: `unknown kind ${JSON.stringify(raw.kind)}; use "web" or "code"` }
  }
  if (!kind) return { error: 'has no `url` and no `path`; a source is a web page or a place in code' }
  const note = text(raw.note)
  const long = tooLong('note', note, NOTE_MAX)
  if (long) return { error: long }

  if (kind === 'web') {
    if (!url) return { error: 'a web source needs a `url`' }
    const longUrl = tooLong('url', url, URL_MAX)
    if (longUrl) return { error: longUrl }
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return { error: `url ${JSON.stringify(url)} is not a URL` }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: `url ${JSON.stringify(url)} must be http or https` }
    }
    const title = text(raw.title)
    if (!title) return { error: `web source ${url} needs a \`title\`` }
    const longTitle = tooLong('title', title, TEXT_MAX)
    if (longTitle) return { error: longTitle }
    return { source: { kind: 'web', url, title, ...(note ? { note } : {}) } }
  }

  if (!path) return { error: 'a code source needs a `path`' }
  const longPath = tooLong('path', path, TEXT_MAX)
  if (longPath) return { error: longPath }
  if (path.startsWith('/') || /^[a-z]:[\\/]/i.test(path) || path.split(/[\\/]/).includes('..')) {
    return { error: `path ${JSON.stringify(path)} must be relative to the repo root` }
  }
  const commit = text(raw.commit)
  const longCommit = tooLong('commit', commit, COMMIT_MAX)
  if (longCommit) return { error: longCommit }
  if (!commit) return { error: `code source ${path} needs a \`commit\`; the line numbers are read at one` }
  if (/\s/.test(commit)) return { error: `commit ${JSON.stringify(commit)} must be one word (a sha or ref)` }

  let line: number | null = null
  let endLine: number | null = null
  const range = typeof raw.line === 'string' && raw.line.includes('-') ? raw.line : ''
  if (range) {
    if (raw.endLine !== undefined && raw.endLine !== null) {
      return { error: `code source ${path} sends a range in \`line\` and an \`endLine\`; send one or the other` }
    }
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(range)
    if (!m) return { error: `line range ${JSON.stringify(range)} must read like "12" or "12-20"` }
    line = lineNumber(m[1])
    endLine = m[2] ? lineNumber(m[2]) : null
  } else {
    line = lineNumber(raw.line)
    if (raw.endLine !== undefined && raw.endLine !== null) {
      endLine = lineNumber(raw.endLine)
      if (endLine === null) return { error: `code source ${path} has an endLine that is not a line number` }
    }
  }
  if (line === null) return { error: `code source ${path} needs a \`line\` (a line number, or a range like "12-20")` }
  if (endLine !== null && endLine < line) return { error: `code source ${path} ends (line ${endLine}) before it starts (line ${line})` }

  return {
    source: {
      kind: 'code',
      path,
      line,
      ...(endLine !== null && endLine !== line ? { endLine } : {}),
      commit,
      ...(note ? { note } : {}),
    },
  }
}

export type SourcesResult = { sources: DocSource[]; error?: undefined } | { sources?: undefined; error: string }

/**
 * A source list as stored. `null`/absent is an empty list; anything that is
 * not an array, or holds a malformed entry, is an error naming the entry
 * (`sources[2]: …`).
 */
export function cleanSources(input: unknown): SourcesResult {
  if (input === undefined || input === null) return { sources: [] }
  if (!Array.isArray(input)) return { error: 'sources must be an array' }
  if (input.length > SOURCES_MAX) return { error: `sources holds ${input.length} entries; at most ${SOURCES_MAX}` }
  const out: DocSource[] = []
  for (let i = 0; i < input.length; i++) {
    const r = cleanSource(input[i])
    if (r.error !== undefined) return { error: `sources[${i}]: ${r.error}` }
    out.push(r.source)
  }
  return { sources: out }
}

/** The no-sources reason as stored: trimmed text, or undefined for none. */
export function cleanNoSourcesReason(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const t = input.trim().slice(0, REASON_MAX)
  return t || undefined
}

// What people type when they have nothing to say. Compared after lowercasing
// and stripping everything but letters (any script), digits and spaces.
const PLACEHOLDERS = new Set([
  'n a', 'na', 'none', 'no', 'nil', 'null', 'nothing', 'todo', 'to do', 'tbd', 'tbc', 'tba', 'wip',
  'x', 'xx', 'xxx', 'tk', 'placeholder', 'reason', 'no reason', 'no sources', 'none needed',
  'not applicable', 'not needed', 'see above', 'see below', 'lorem ipsum', 'fixme', 'pending', 'unknown',
])

// A reason that opens with one of these is a note to self ("TODO: later"), not a reason.
const PLACEHOLDER_LEADS = new Set(['todo', 'tbd', 'tbc', 'tba', 'fixme', 'wip', 'xxx', 'tk', 'placeholder'])

/** Why a reason is not real text, or null when it is. */
export function placeholderReason(reason: string): string | null {
  const plain = reason.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  if (!plain) return `the no-sources reason ${JSON.stringify(reason)} has no words in it`
  if (PLACEHOLDERS.has(plain) || PLACEHOLDER_LEADS.has(plain.split(' ')[0]!)) return `the no-sources reason ${JSON.stringify(reason)} is a placeholder; say why the document has no sources`
  const words = plain.split(' ').filter((w) => /\p{L}/u.test(w))
  if (words.length < 2) return `the no-sources reason ${JSON.stringify(reason)} is one word; say in a sentence why the document has no sources`
  return null
}

export type SourcesVerdict = { ok: true; why?: undefined } | { ok: false; why: string }

/**
 * Whether a document's sources hold: at least one well-formed source, or —
 * with none — a no-sources reason that is real text, not a placeholder such as
 * "n/a", "none" or "todo". When they don't, `why` says what is missing.
 */
export function checkSources(doc: SourcedDocument | null | undefined): SourcesVerdict {
  const sources = doc?.sources
  if (sources !== undefined && sources !== null) {
    const r = cleanSources(sources)
    if (r.error !== undefined) return { ok: false, why: r.error }
    if (r.sources.length) return { ok: true }
  }
  const reason = typeof doc?.noSourcesReason === 'string' ? doc.noSourcesReason.trim() : ''
  if (!reason) return { ok: false, why: 'the document has no sources and no reason for having none; cite at least one source, or say why there are none' }
  const placeholder = placeholderReason(reason)
  return placeholder ? { ok: false, why: placeholder } : { ok: true }
}

// ── Display ───────────────────────────────────────────────────────────────────

/** A commit as shown: a full sha cut to 7 characters, any other name as is. */
export function shortCommit(commit: string): string {
  return /^[0-9a-f]{12,40}$/i.test(commit) ? commit.slice(0, 7) : commit
}

/** `path:line @ commit` (or `path:line-end @ commit`) for a code source. */
export function codeSourceLabel(s: CodeSource): string {
  const lines = s.endLine && s.endLine !== s.line ? `${s.line}-${s.endLine}` : `${s.line}`
  return `${s.path}:${lines} @ ${shortCommit(s.commit)}`
}

/**
 * The well-formed sources of a stored document — what the reader shows, and
 * what a write keeps when it doesn't send its own. A hand-edited file's bad
 * entry is left out rather than failing the read.
 */
export function wellFormedSources(doc: SourcedDocument | null | undefined): DocSource[] {
  const list = Array.isArray(doc?.sources) ? doc.sources : []
  const out: DocSource[] = []
  for (const s of list) {
    const r = cleanSource(s)
    if (r.source) out.push(r.source)
  }
  return out
}

// ── Request bodies ────────────────────────────────────────────────────────────

export interface SourceFields {
  sources?: DocSource[]
  noSourcesReason?: string
}

/** Whether a write's body sends either source field. */
export function sendsSourceFields(body: SourcedDocument): boolean {
  return body.sources !== undefined || body.noSourcesReason !== undefined
}

export type SourceFieldsResult = { fields: SourceFields; error?: undefined } | { fields?: undefined; error: string }

/**
 * The source fields a write stores, from its body: a field the body sends
 * replaces the document's (`sources: []` or `noSourcesReason: ''`/`null`
 * clears it); a field it leaves out keeps what `existing` had. Empty fields
 * come back absent, so a document without them is written exactly as before.
 */
export function sourceFieldsFrom(body: SourcedDocument, existing?: SourcedDocument | null): SourceFieldsResult {
  let sources: DocSource[]
  if (body.sources !== undefined) {
    const r = cleanSources(body.sources)
    if (r.error !== undefined) return { error: r.error }
    sources = r.sources
  } else {
    sources = wellFormedSources(existing)
  }
  if (body.noSourcesReason !== undefined && body.noSourcesReason !== null && typeof body.noSourcesReason !== 'string') {
    return { error: 'noSourcesReason must be a string' }
  }
  const reason = cleanNoSourcesReason(body.noSourcesReason !== undefined ? body.noSourcesReason : existing?.noSourcesReason)
  return { fields: { ...(sources.length ? { sources } : {}), ...(reason ? { noSourcesReason: reason } : {}) } }
}
