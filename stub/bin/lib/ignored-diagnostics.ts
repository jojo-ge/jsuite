// The Nuxt typecheck pass judges what git tracks, not what sits on one disk.
// vue-tsc checks every page on disk, so in the main checkout a gitignored
// scratch page would fail `bin/check` with errors no branch tip can carry, and
// each session would have to prove so in a sandbox. Same stance as the
// guards (`tracked-files.ts`).
//
// The list of ignored paths comes from the host: `bin/check` asks git there
// (`listIgnoredPaths`) and hands it to `nuxt-typecheck.ts` in the `app`
// container through `IGNORED_PATHS_ENV`. Inside a sandbox's or a slot's
// container the worktree's `.git` points into a checkout that is not mounted,
// so git cannot answer there.
//
// Generated trees stay judged although git ignores them: a diagnostic in
// `.nuxt/` comes from tracked config and sources, and so does reach a tip.
import type { Git } from './changed-files.js'

/** The environment variable that carries the JSON array of ignored paths into the container. */
export const IGNORED_PATHS_ENV = 'STUBAPP_TYPECHECK_IGNORED'

// Ignored, but generated from tracked files: their diagnostics are kept.
const GENERATED_SEGMENTS = new Set(['.nuxt', '.output', 'node_modules'])

// What a type checker can read. Other ignored files (`.env`, build logs) are
// left out so the list, which `runInApp` prints, stays short.
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue)$/

const LS_IGNORED = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']

/**
 * Pure. Keep the ignored paths whose diagnostics may be dropped: whole
 * directories (git prints them with a trailing `/`) and source files, minus
 * anything under a generated tree.
 */
export function droppableIgnoredPaths(paths: string[]): string[] {
  return paths.filter((p) => {
    if (p.split('/').some(segment => GENERATED_SEGMENTS.has(segment)))
      return false
    return p.endsWith('/') || SOURCE_FILE.test(p)
  })
}

/**
 * Host. The ignored paths of the checkout `git` runs in, repo-relative.
 * A git failure answers no paths, so every diagnostic is kept.
 */
export function listIgnoredPaths(git: Git): string[] {
  const res = git(LS_IGNORED)
  if (res.status !== 0)
    return []
  return droppableIgnoredPaths(res.stdout.split('\0').filter(Boolean))
}

/** Pure. The ignored paths as `IGNORED_PATHS_ENV` carries them. */
export function encodeIgnoredPaths(paths: string[]): string {
  return JSON.stringify(paths)
}

/** Pure. Read `IGNORED_PATHS_ENV` back. Unset, empty or malformed: no paths, so nothing is dropped. */
export function decodeIgnoredPaths(value: string | undefined): string[] {
  if (!value)
    return []
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : []
  }
  catch {
    return []
  }
}

/** Pure. Is `file` (as vue-tsc prints it, relative to the repo root) one of `ignored`, or under one? */
export function isIgnored(file: string, ignored: string[]): boolean {
  const path = file.replace(/^\.\//, '')
  return ignored.some(entry => entry.endsWith('/') ? path.startsWith(entry) : path === entry)
}

// vue-tsc with `--pretty false`: `app/x.vue(12,3): error TS2322: message`, and
// any continuation lines of the message indented below it.
const FILE_DIAGNOSTIC = /^(.+?)\(\d+,\d+\): (error|warning|message) TS\d+:/

export interface FilteredOutput {
  /** The checker's output without the dropped diagnostics. */
  kept: string
  /** How many diagnostics were dropped. */
  dropped: number
  /** The files they were in, in order of first appearance. */
  droppedFiles: string[]
}

/**
 * Pure. Drop every diagnostic whose file is in `ignored`, with its
 * continuation lines. Every other line is kept as it stands.
 */
export function filterDiagnostics(output: string, ignored: string[]): FilteredOutput {
  const kept: string[] = []
  const droppedFiles: string[] = []
  let dropped = 0
  let dropping = false
  for (const line of output.split('\n')) {
    const header = FILE_DIAGNOSTIC.exec(line)
    if (header) {
      dropping = isIgnored(header[1]!, ignored)
      if (dropping) {
        dropped++
        if (!droppedFiles.includes(header[1]!))
          droppedFiles.push(header[1]!)
      }
    }
    else if (!/^\s/.test(line)) {
      // An unindented line that is no file diagnostic ends the one before it.
      dropping = false
    }
    if (!dropping)
      kept.push(line)
  }
  return { kept: kept.join('\n'), dropped, droppedFiles }
}

// tsc's exit statuses for a run that found diagnostics, emitted or not.
const DIAGNOSTICS_PRESENT = new Set([1, 2])

/**
 * Pure. The exit code of the pass once the dropped diagnostics are gone.
 * A run that failed only for them passes: it found diagnostics, every one was
 * dropped, and nothing else was printed, on stdout or stderr. Anything else —
 * a kept diagnostic, a crash, a signal, a config error — keeps its own code.
 */
export function filteredExitCode(status: number, filtered: FilteredOutput, stderr: string): number {
  if (status === 0 || !DIAGNOSTICS_PRESENT.has(status) || filtered.dropped === 0)
    return status
  if (filtered.kept.trim() !== '' || stderr.trim() !== '')
    return status
  return 0
}

/** Pure. The one line the pass prints for what it dropped, or null when it dropped nothing. */
export function droppedNote(filtered: FilteredOutput): string | null {
  if (filtered.dropped === 0)
    return null
  const n = filtered.dropped
  const files = filtered.droppedFiles
  return `Ignored ${n} diagnostic${n === 1 ? '' : 's'} in ${files.length} gitignored file${files.length === 1 ? '' : 's'}: ${files.join(', ')}`
}

export interface FilteredCheckerRun {
  exitCode: number
  /** What to print on stdout: the kept output. */
  stdout: string
  /** The one line `droppedNote` gives, or null. */
  note: string | null
}

/**
 * Pure. A captured checker run with the diagnostics of `ignored` files dropped.
 */
export function filterCheckerRun(run: { exitCode: number, stdout: string, stderr: string }, ignored: string[]): FilteredCheckerRun {
  const filtered = filterDiagnostics(run.stdout, ignored)
  return {
    exitCode: filteredExitCode(run.exitCode, filtered, run.stderr),
    stdout: filtered.kept,
    note: droppedNote(filtered),
  }
}
