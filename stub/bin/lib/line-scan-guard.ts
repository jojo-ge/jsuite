import fs from 'node:fs'
import path from 'node:path'

/**
 * The skeleton a line-scan guard is built on: a guard that forbids a pattern,
 * line by line, across a set of tracked files, with an optional register of
 * sites kept on purpose. What a guard forbids is its pattern, its scope and
 * its register; how a site is found and how a failure reads live here once, so
 * a fix to the walk or the message reaches every guard at the same time.
 *
 * Its callers are the guards that call `defineLineGuard`; this header names
 * none of them, so a new guard edits nothing here.
 * Each guard's header says what its pattern counts and which shapes a line regex
 * cannot see.
 *
 * A guard whose sites are not line matches (a tag in an SFC template, a call
 * that spans lines) passes a `find` of its own in place of the `pattern` and
 * keeps the rest — scope, register, message. A `find` may give each hit a
 * `message` of its own, when what to do differs from site to site, and it is
 * handed the file's path as well, for a guard whose reading depends on the
 * language.
 *
 * Pure functions decide; `collect` and `assert` are the only parts that touch
 * disk. The tracked-file list is an argument because `bin/check` runs on the
 * host where git is, and the unit suite runs in a container where it is not.
 */

/** One forbidden token on one line of one file. */
export interface LineSite {
  /** Repo-relative, POSIX-separated, so the message is a clickable path. */
  file: string
  /** 1-based line the token sits on. */
  line: number
  /** The pattern's first capture group, or the whole match when it has none. */
  token: string
  /**
   * What to do about this one site, when the guard's `instead` cannot say it
   * for every site at once. A `find` sets it; a `pattern` never does. It is
   * printed on the site's row and plays no part in the register, which
   * matches on the token.
   */
  message?: string
}

/** A site as one source reads it, before the walk names its file. */
export type LineHit = Omit<LineSite, 'file'>

/** A file allowed to keep every hit of the guard's pattern. */
export interface FileRegisterEntry {
  /** Repo-relative POSIX path. */
  file: string
  /** Why the hits stay. */
  reason: string
}

/** A file allowed to keep only the tokens it names. */
export interface TokenRegisterEntry extends FileRegisterEntry {
  /** Every token the entry allows in that file. */
  tokens: readonly string[]
  /** The ticket that removes the entry, when it is not permanent. */
  until?: string
  /**
   * Text the site's line must hold, for an entry that keeps one site and not
   * every hit of its tokens in the file. Without it the entry covers the token
   * anywhere in the file, so a second, unreasoned site of the same token would
   * pass beside the one the reason names. With it a hit on any other
   * line is unregistered, and the entry is stale once no anchored line holds
   * the token.
   */
  anchor?: string
}

export type LineRegisterEntry = FileRegisterEntry | TokenRegisterEntry

/** The register a guard keeps, and the heading its stale entries fail under. */
export interface LineRegister {
  entries: readonly LineRegisterEntry[]
  staleTitle: string
}

interface LineGuardSpecBase {
  /** Whether a tracked path is one the guard reads. */
  scope: (file: string) => boolean
  /** The heading the sites fail under. */
  title: string
  /** The guidance a failure ends with. */
  instead: string
}

/**
 * What a guard forbids: a line `pattern`, or a `find` of its own for a site a
 * line regex cannot read, such as a tag in an SFC template.
 */
export type LineGuardSpec = LineGuardSpecBase & (
  | {
    /** Must be global. Its first capture group, if it has one, is the token. */
    pattern: RegExp
    find?: never
  }
  | {
    /** Pure scan of one file's source: every hit, in source order. `file` is its repo-relative POSIX path. */
    find: (source: string, file?: string) => LineHit[]
    pattern?: never
  }
)

export interface LineGuard {
  /** Pure. Whether a tracked path is one the guard reads. */
  isScanned: (file: string) => boolean
  /** Pure scan of one file's source. Returns every hit, in source order. `file` is its repo-relative POSIX path. */
  find: (source: string, file?: string) => LineHit[]
  /** Impure edge: reads every scanned tracked file that is on disk, and scans it. */
  collect: (repoRoot: string, trackedFiles: readonly string[]) => LineSite[]
  /** Impure edge for `bin/check`. Throws one message naming every site, by file and line. */
  assert: (repoRoot: string, trackedFiles: readonly string[]) => void
}

export interface RegisteredLineGuard extends Omit<LineGuard, 'assert'> {
  /**
   * Impure edge for `bin/check`. Throws one message naming every unregistered
   * site, by file and line, every register entry with nothing left behind it,
   * and every entry with no reason.
   */
  assert: (repoRoot: string, trackedFiles: readonly string[], entries?: readonly LineRegisterEntry[]) => void
}

/** The roots of the UI rules: the app, and the UI layer's components. */
export const APP_ROOTS = ['app/', 'layers/ui/app/components/App/'] as const

/** The roots, in the words a failure message uses. */
export const APP_ROOTS_PHRASE = `in ${APP_ROOTS.join(' or ')}`

/** Pure. Every file under the roots: specs and stories included. */
export function inAppRoots(file: string): boolean {
  return APP_ROOTS.some(root => file.startsWith(root))
}

/** Pure. The files under the roots, minus specs and stories. */
export function isAppSource(file: string): boolean {
  return inAppRoots(file) && !file.endsWith('.test.ts') && !file.endsWith('.stories.ts')
}

/** The text of one line of a tracked file, 1-based; empty when the file or the line is not there. */
export type LineText = (file: string, line: number) => string

/** Impure edge. A `LineText` that reads each file from disk once. */
export function readLineText(repoRoot: string): LineText {
  const cache = new Map<string, string[]>()
  return (file, line) => {
    let lines = cache.get(file)
    if (lines === undefined) {
      const filePath = path.join(repoRoot, file)
      lines = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').split('\n') : []
      cache.set(file, lines)
    }
    return lines[line - 1] ?? ''
  }
}

/** Pure. Whether a token entry covers one hit: its file and token, and its anchor's line when it has one. */
function covers(entry: TokenRegisterEntry, hit: LineSite, lineText: LineText): boolean {
  return entry.file === hit.file
    && entry.tokens.includes(hit.token)
    && (entry.anchor === undefined || lineText(hit.file, hit.line).includes(entry.anchor))
}

/**
 * Pure. Splits the found sites against a register: what it does not cover, and
 * what it names that is gone. `lineText` reads a site's line for an anchored
 * entry; without it an anchored entry covers nothing, so it fails closed.
 */
export function checkLineRegister(
  found: readonly LineSite[],
  entries: readonly LineRegisterEntry[],
  lineText: LineText = () => '',
): { unregistered: LineSite[], stale: { file: string, token?: string }[] } {
  const wholeFiles = new Set<string>()
  const tokenEntries: TokenRegisterEntry[] = []
  for (const entry of entries) {
    if ('tokens' in entry)
      tokenEntries.push(entry)
    else
      wholeFiles.add(entry.file)
  }
  const isCovered = (hit: LineSite): boolean => tokenEntries.some(entry => covers(entry, hit, lineText))
  const seenFiles = new Set(found.map(hit => hit.file))
  return {
    unregistered: found.filter(hit => !wholeFiles.has(hit.file) && !isCovered(hit)),
    stale: entries.flatMap(entry => 'tokens' in entry
      ? entry.tokens
          .filter(token => !found.some(hit => hit.token === token && covers(entry, hit, lineText)))
          .map(token => ({ file: entry.file, token }))
      : seenFiles.has(entry.file) ? [] : [{ file: entry.file }]),
  }
}

/**
 * One `file:line — tokens` row per line that holds a site, and per message on
 * that line: hits that carry a message end their row with it
 * (`file:line — tokens — message`), so a line's tokens group only where their
 * message agrees.
 */
function siteRows(sites: readonly LineSite[]): string[] {
  const rows = new Map<string, { where: string, tokens: string[], message?: string }>()
  for (const hit of sites) {
    const where = `${hit.file}:${hit.line}`
    const key = hit.message === undefined ? where : `${where}\n${hit.message}`
    const row = rows.get(key) ?? { where, tokens: [], message: hit.message }
    row.tokens.push(hit.token)
    rows.set(key, row)
  }
  return [...rows.values()].map(({ where, tokens, message }) =>
    `${where} — ${tokens.join(', ')}${message === undefined ? '' : ` — ${message}`}`)
}

/** The `find` a line pattern makes: every match on every line, its first capture group the token. */
function findByLine(pattern: RegExp): (source: string) => LineHit[] {
  return (source) => {
    const hits: LineHit[] = []
    source.split('\n').forEach((text, i) => {
      for (const match of text.matchAll(pattern))
        hits.push({ line: i + 1, token: match[1] ?? match[0] })
    })
    return hits
  }
}

/** Builds one guard from its pattern (or its own `find`), its scope, its message and its register. */
export function defineLineGuard(spec: LineGuardSpec & { register: LineRegister }): RegisteredLineGuard
export function defineLineGuard(spec: LineGuardSpec): LineGuard
export function defineLineGuard(spec: LineGuardSpec & { register?: LineRegister }): RegisteredLineGuard {
  const { scope, title, instead, register } = spec

  const find = spec.find !== undefined ? spec.find : findByLine(spec.pattern)

  function collect(repoRoot: string, trackedFiles: readonly string[]): LineSite[] {
    const found: LineSite[] = []
    for (const file of trackedFiles) {
      const posix = file.split(path.sep).join('/')
      if (!scope(posix))
        continue
      const filePath = path.join(repoRoot, file)
      if (!fs.existsSync(filePath))
        continue
      for (const hit of find(fs.readFileSync(filePath, 'utf8'), posix))
        found.push({ file: posix, ...hit })
    }
    return found
  }

  function assert(repoRoot: string, trackedFiles: readonly string[], entries: readonly LineRegisterEntry[] = register?.entries ?? []): void {
    const { unregistered, stale } = checkLineRegister(collect(repoRoot, trackedFiles), entries, readLineText(repoRoot))
    const parts: string[] = []
    if (unregistered.length > 0)
      parts.push(`${title}:\n  ${siteRows(unregistered).join('\n  ')}\n\n${instead}`)
    if (stale.length > 0) {
      const rows = stale.map(({ file, token }) => (token === undefined ? file : `${file} — ${token}`))
      parts.push(`${register?.staleTitle}:\n  ${rows.join('\n  ')}`)
    }
    const unexplained = entries.filter(entry => !entry.reason.trim())
    if (unexplained.length > 0)
      parts.push(`Register entry with no reason (write why the site stays):\n  ${unexplained.map(entry => entry.file).join('\n  ')}`)
    if (parts.length > 0)
      throw new Error(parts.join('\n\n'))
  }

  return { isScanned: scope, find, collect, assert }
}
