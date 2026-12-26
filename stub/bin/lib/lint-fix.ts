/**
 * `./stubapp lint-fix`: `eslint --fix` on the files a branch changed,
 * or on the paths given, in the checkout's `app` container. When the first
 * `bin/check` of most implement sessions fails on lint, each session runs the
 * whole gate two or three times under the slot lock. This is the quick pass before that gate: no lock,
 * no guard, no typecheck. `bin/check` keeps its own lint step and its rewrite
 * gate; a rewrite this command makes is the session's to read, and
 * `bin/check` passes it once the file is kept.
 *
 * The file list is read on the host (`changed-files.ts`): a sandbox's container has no git directory. ESLint gets the files by
 * name, with `--no-warn-ignored` (`FILE_LIST_FLAGS` in `eslint-cache.ts`, which
 * the in-container runner adds), so a changed file its config ignores (`bin/`,
 * Markdown) is skipped without a word.
 */
import type { ChangeScan } from './changed-files.js'
import fs from 'node:fs'
import path from 'node:path'

export type LintTargets =
  | { ok: true, files: string[], source: 'paths' | 'branch', note: string }
  | { ok: false, error: string }

const toPosix = (p: string) => p.split(path.sep).join('/')

/**
 * Pure. The given paths, repo-relative. A path is read from `cwd`, the folder
 * the command ran in, and one outside the repository is refused.
 */
export function pathsFromArgs(args: readonly string[], cwd: string, repoRoot: string): LintTargets {
  const files: string[] = []
  for (const arg of args) {
    const rel = path.relative(repoRoot, path.resolve(cwd, arg))
    if (rel.startsWith('..') || path.isAbsolute(rel))
      return { ok: false, error: `${arg} is outside the repository at ${repoRoot}` }
    files.push(rel === '' ? '.' : toPosix(rel))
  }
  return { ok: true, files, source: 'paths', note: `${files.length} path${files.length === 1 ? '' : 's'} given` }
}

/**
 * Pure apart from `exists`. The branch's changed files that are still on disk:
 * a rename counts by its new path, and a deleted file is dropped.
 */
export function filesFromScan(scan: ChangeScan, exists: (repoPath: string) => boolean): LintTargets {
  if (!scan.ok)
    return { ok: false, error: `cannot read the branch's changed files: ${scan.error}. Name the paths instead: ./stubapp lint-fix <path>…` }
  const paths = scan.files.map(file => typeof file === 'string' ? file : file.to)
  const files = [...new Set(paths)].filter(exists).sort()
  return {
    ok: true,
    files,
    source: 'branch',
    note: `${files.length} changed file${files.length === 1 ? '' : 's'} since ${scan.baseRef} (merge base ${scan.base.slice(0, 8)})`,
  }
}

export type LintFixArgs =
  | { ok: true, paths: string[], since?: string }
  | { ok: false, error: string }

/** Pure. `[--since <ref>] [path…]`. */
export function parseLintFixArgs(argv: readonly string[]): LintFixArgs {
  const paths: string[] = []
  let since: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--since') {
      const ref = argv[++i]
      if (ref === undefined || ref.startsWith('-'))
        return { ok: false, error: '--since needs a ref: ./stubapp lint-fix --since <ref>' }
      since = ref
    }
    else if (arg.startsWith('--since=')) {
      since = arg.slice('--since='.length)
      if (since === '')
        return { ok: false, error: '--since needs a ref: ./stubapp lint-fix --since <ref>' }
    }
    else if (arg.startsWith('-')) {
      return { ok: false, error: `unknown option ${arg}. Usage: ./stubapp lint-fix [--since <ref>] [path…]` }
    }
    else {
      paths.push(arg)
    }
  }
  if (since !== undefined && paths.length > 0)
    return { ok: false, error: '--since picks the branch\'s changed files; it takes no paths' }
  return since === undefined ? { ok: true, paths } : { ok: true, paths, since }
}

/** The files `lint-fix` lints: the paths given, else the branch's changed files. */
export function lintTargets(
  args: readonly string[],
  options: { cwd: string, repoRoot: string, scan: () => ChangeScan },
): LintTargets {
  if (args.length > 0)
    return pathsFromArgs(args, options.cwd, options.repoRoot)
  return filesFromScan(options.scan(), repoPath => fs.existsSync(path.join(options.repoRoot, repoPath)))
}

/** What `lint-fix` prints after ESLint ran. */
export function lintFixReport(rewritten: readonly string[], status: number): string {
  const lines = rewritten.length === 0
    ? ['eslint --fix rewrote no file.']
    : [
        `eslint --fix rewrote ${rewritten.length === 1 ? 'a file' : `${rewritten.length} files`}:`,
        ...rewritten.map(file => `    ${file}`),
        '  Read each rewrite (git diff -- <file>) before you commit it.',
      ]
  if (status !== 0)
    lines.push(`ESLint exited ${status}: the errors above are left to fix by hand.`)
  return lines.join('\n')
}
