import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'

/**
 * A tracked file must never carry an unresolved merge conflict.
 *
 * Nothing else in the gate notices one in a doc: the markers are inert prose
 * to Markdown, and neither typecheck nor lint reads a `.md`. A doc that states
 * a rule in two contradictory forms states nothing.
 *
 * **What counts as a conflict.** A `<<<<<<<` line paired with a *later*
 * `>>>>>>>` line. Both, in that order, or this reports nothing. The pairing
 * requirement is the whole design: a lone `=======` is a legal Markdown setext
 * underline, so a guard that flagged
 * one on its own would be false-positive noise from the day it landed. Only
 * between a matched pair is `=======` read as a divider — and `|||||||`, which
 * `diff3`-style conflicts add for the merge base.
 *
 * **Why the markers are built rather than written.** `'<'.repeat(7)` keeps this
 * file, and its spec, free of the literal runs the guard hunts for. Otherwise
 * the guard's own source is the first thing it fails on, and the fix is an
 * exclusion list — which is exactly the hole a future real conflict slips
 * through.
 *
 * Pure functions decide; `assertNoConflictMarkers` is the only part that
 * touches disk. It takes the tracked-file list as an argument because
 * `bin/check` runs on the host where git is, and the unit suite runs in a
 * container where it is not.
 */

/** Marker line prefixes, assembled so this source carries no literal run. */
export const OURS_MARKER = '<'.repeat(7)
export const BASE_MARKER = '|'.repeat(7)
export const DIVIDER_MARKER = '='.repeat(7)
export const THEIRS_MARKER = '>'.repeat(7)

/** One matched `<<<<<<<` … `>>>>>>>` pair, with the dividers found inside it. */
export interface ConflictHunk {
  /** 1-based line of the `<<<<<<<` marker. */
  startLine: number
  /** 1-based line of the `>>>>>>>` marker that closes it. */
  endLine: number
  /** 1-based lines of every `=======` / `|||||||` divider between the two. */
  dividerLines: number[]
}

/**
 * A marker line is the run at the very start of the line, followed by end of
 * line or a space — git writes `<<<<<<< HEAD`, `=======`, `>>>>>>> branch`.
 * Requiring the boundary keeps a longer run of the same character (a `=====…`
 * rule, an ASCII-art divider) from reading as a marker.
 */
function isMarkerLine(line: string, marker: string): boolean {
  if (!line.startsWith(marker))
    return false
  const next = line[marker.length]
  return next === undefined || next === ' ' || next === '\r'
}

/**
 * Pure scan. Returns every matched pair, in file order. An opening marker with
 * no closer is not a conflict as far as this guard is concerned — prose can
 * open with anything, and it is the pair that proves a merge was abandoned.
 */
export function findConflictHunks(source: string): ConflictHunk[] {
  const lines = source.split('\n')
  const hunks: ConflictHunk[] = []
  let openLine: number | null = null
  let dividerLines: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (isMarkerLine(line, OURS_MARKER)) {
      // git cannot nest conflicts, so a second opener means the first never
      // closed. The later one is the live candidate.
      openLine = i + 1
      dividerLines = []
      continue
    }
    if (openLine === null)
      continue
    if (isMarkerLine(line, DIVIDER_MARKER) || isMarkerLine(line, BASE_MARKER)) {
      dividerLines.push(i + 1)
      continue
    }
    if (isMarkerLine(line, THEIRS_MARKER)) {
      hunks.push({ startLine: openLine, endLine: i + 1, dividerLines })
      openLine = null
      dividerLines = []
    }
  }
  return hunks
}

/**
 * Extensions this guard will not read: bytes, not text. Deliberately short —
 * `.svg`, `.plist`, `.storyboard` and `pnpm-lock.yaml` are all text a conflict
 * can land in, so they stay in scope. Everything unlisted is scanned.
 */
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp',
  '.jar', '.zip', '.pdf', '.woff', '.woff2', '.ttf', '.otf',
])

/** True for a tracked path worth reading as text. */
export function isScannableFile(relPath: string): boolean {
  return !BINARY_EXTENSIONS.has(path.extname(relPath).toLowerCase())
}

/**
 * Impure edge for `bin/check`: reads every scannable tracked file and throws
 * one message naming each conflicted file and the lines that prove it. A file
 * listed by git but absent from disk is skipped rather than reported — that is
 * a staging state, not a conflict.
 */
export function assertNoConflictMarkers(repoRoot: string, trackedFiles: string[]): void {
  const problems: string[] = []
  for (const relPath of trackedFiles) {
    if (!isScannableFile(relPath))
      continue
    const filePath = path.join(repoRoot, relPath)
    if (!fs.existsSync(filePath))
      continue
    const hunks = findConflictHunks(fs.readFileSync(filePath, 'utf8'))
    for (const hunk of hunks) {
      const dividers = hunk.dividerLines.length > 0 ? `, divided at ${hunk.dividerLines.join(', ')}` : ''
      problems.push(`${relPath}:${hunk.startLine} — unresolved conflict, closed at line ${hunk.endLine}${dividers}`)
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `Unresolved merge conflicts in tracked files:\n  ${problems.join('\n  ')}\n\n`
      + 'Pick a side and commit the resolution. A file in two states states nothing.',
    )
  }
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Conflict markers',
  run: ({ repoRoot, tracked }) => assertNoConflictMarkers(repoRoot, tracked),
}
