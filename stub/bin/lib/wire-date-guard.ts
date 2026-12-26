import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'

/**
 * A response type under `server/types/` names no `Date` (ADR-0012).
 *
 * The response types describe the **serialized** wire: what JSON carries, and
 * so what the client receives. JSON has no `Date` — an instant arrives as an
 * ISO string — so a `createdAt: Date` on a response type is a type that is
 * false the moment it leaves the process, and every client mapper ends up
 * wrapping each such field in `String()` to paper over it. Services serialize
 * with `toISOString()` at the boundary, the types say `string`, mappers take
 * the field as declared, and this guard keeps it that way.
 *
 * **What counts.** `Date` as an identifier anywhere in the code of a tracked
 * `.ts` file under `server/types/` — a field, a union arm, an array, a
 * generic argument. Comments and string literals are blanked first, so prose
 * about a date and a field named `startDate` are both fine.
 *
 * **No file is exempt.** A file under `server/types/` that is not wire at
 * all, and must name a `Date`, is an entry in `NON_WIRE_FILES` with its
 * reason: exempting a file is the only way past the guard, so a new entry
 * needs the reason in the diff that adds it. The two files that are not wire
 * need none today: the handler context (`api.ts`) hands out the time as a
 * `Clock`, and `models.ts` takes its row types from Drizzle, so neither
 * spells `Date`.
 *
 * **What it cannot see.** A `Date` that arrives through a type it does not
 * spell: a Drizzle row type (`InferSelectModel`, `$inferSelect`) used as a
 * response, a `ReturnType<…>` of a service, an import from outside
 * `server/types/`. The service still returns the `Date`, JSON still turns it
 * into a string, and the type still lies. Response types spell their fields
 * out; the nuxt-api-endpoint skill says so.
 *
 * Pure functions decide; `assertNoWireDates` is the only part that touches
 * disk, and takes the tracked-file list as an argument for the reason
 * `doc-corpus-guard` does — `bin/check` has git, the unit container does not.
 */

/** Where the wire types live. Repo-relative, POSIX-separated. */
export const WIRE_TYPES_DIR = 'server/types/'

/** Files under {@link WIRE_TYPES_DIR} that describe the request, not the wire. */
export const NON_WIRE_FILES: ReadonlyMap<string, string> = new Map()

/** One `Date` on a wire type. */
export interface WireDate {
  /** 1-based line. */
  line: number
  /** The source line, trimmed, for the message. */
  text: string
}

/**
 * The source with every comment and string literal replaced by spaces, so
 * line numbers and columns still line up with the original. Template
 * literals are blanked whole, `${}` included: a type file has no business
 * computing a `Date` inside one.
 */
export function blankCommentsAndStrings(source: string): string {
  let out = ''
  let i = 0
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const stop = end === -1 ? source.length : end
      out += blank(source.slice(i, stop))
      i = stop
      continue
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const stop = end === -1 ? source.length : end + 2
      out += blank(source.slice(i, stop))
      i = stop
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < source.length && source[j] !== ch) {
        if (source[j] === '\\')
          j++
        j++
      }
      const stop = Math.min(j + 1, source.length)
      out += blank(source.slice(i, stop))
      i = stop
      continue
    }
    out += ch
    i++
  }
  return out
}

/** Every line whose code names `Date` as an identifier. */
export function findWireDates(source: string): WireDate[] {
  const code = blankCommentsAndStrings(source).split('\n')
  const lines = source.split('\n')
  const found: WireDate[] = []
  for (let i = 0; i < code.length; i++) {
    // `\b` alone would let `startDate` through on the left and `Dates` on the
    // right only by luck of word characters; `$` is an identifier character
    // too, so it is excluded by hand.
    if (/(?<![\w$])Date(?![\w$])/.test(code[i]!))
      found.push({ line: i + 1, text: lines[i]!.trim() })
  }
  return found
}

/** True for a tracked path the guard reads. */
export function isWireTypeFile(relPath: string): boolean {
  return relPath.startsWith(WIRE_TYPES_DIR)
    && relPath.endsWith('.ts')
    && !NON_WIRE_FILES.has(relPath)
}

/**
 * Impure edge for `bin/check`: reads every wire type file in the tracked list
 * and throws one message naming each `Date` it found. A tracked path absent
 * from disk is skipped — a staging state, which `doc-corpus-guard` owns.
 */
export function assertNoWireDates(repoRoot: string, trackedFiles: string[]): void {
  const problems: string[] = []
  for (const relPath of trackedFiles) {
    if (!isWireTypeFile(relPath))
      continue
    const filePath = path.join(repoRoot, relPath)
    if (!fs.existsSync(filePath))
      continue
    for (const hit of findWireDates(fs.readFileSync(filePath, 'utf8')))
      problems.push(`${relPath}:${hit.line} — ${hit.text}`)
  }
  if (problems.length > 0) {
    throw new Error(
      `A response type names \`Date\`, but JSON carries an instant as a string:\n  ${problems.join('\n  ')}\n\n`
      + 'Type the field `string`, and serialize it with `toISOString()` in the service that builds the '
      + 'response (ADR-0012). The client mapper then takes it as it comes, with no `String()`.',
    )
  }
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Wire dates',
  run: ({ repoRoot, tracked }) => assertNoWireDates(repoRoot, tracked),
}
