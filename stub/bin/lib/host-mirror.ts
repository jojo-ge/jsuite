import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/**
 * A host mirror: a plain copy of a checkout's working tree in a directory of
 * its own, kept in step by `syncMirror`, so a host process can run on it with
 * an install of its own beside the files. `bin/test-e2e` runs a sandbox's
 * E2E from one when its home's host install is not the branch's
 * (e2e-sandbox.ts, `prepareHostMirror`); where it sits is wt.ts's
 * `hostMirrorDir`.
 */

/** The mirror's record of what `syncMirror` put there: the only files it may remove. */
export const MIRROR_MANIFEST = '.host-mirror-manifest'

/**
 * Every file the working tree at `dir` carries, relative to it: tracked, and
 * untracked files git does not ignore. Ignored paths (`node_modules`, `.nuxt`,
 * `.env`) stay out: that is the line between the branch and what this
 * checkout built or was configured with. A tracked file deleted but not yet
 * staged is still listed, because the index holds it; `syncMirror` skips it.
 */
export function listWorkingTreeFiles(dir: string): string[] {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0)
    throw new Error(`git ls-files failed in ${dir}: ${result.stderr?.trim() || result.error?.message || `exit ${result.status}`}`)
  return result.stdout.split('\0').filter(Boolean)
}

/** A file's text, or null when it cannot be read. */
export function readIfPresent(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return null
  }
}

function pruneEmptyDirs(dir: string, stopAt: string): void {
  let current = dir
  while (current !== stopAt && current.startsWith(stopAt + path.sep)) {
    if (!fs.existsSync(current) || fs.readdirSync(current).length > 0)
      return
    fs.rmdirSync(current)
    current = path.dirname(current)
  }
}

/**
 * Mirrors the `files` of `srcDir` (relative paths) into `dstDir`. A file the
 * last sync copied that is no longer listed, or no longer on disk, is removed
 * first, its directory pruned once empty, so a path that turned from a file
 * into a directory is clear before the copy needs it. Then each file is copied
 * when the mirror lacks it or holds another size or mtime, and the mtime is
 * carried over, so the next sync copies only what changed. Nothing else in
 * the mirror is touched: its install, its build output and its test results
 * are its own, and the manifest is what keeps the sync off them.
 */
export function syncMirror(srcDir: string, dstDir: string, files: readonly string[]): { copied: number, removed: number } {
  fs.mkdirSync(dstDir, { recursive: true })
  const manifest = path.join(dstDir, MIRROR_MANIFEST)
  const previous = (readIfPresent(manifest) ?? '').split('\n').filter(Boolean)
  const wanted = new Set(files.filter(rel => fs.statSync(path.join(srcDir, rel), { throwIfNoEntry: false })?.isFile()))

  let removed = 0
  for (const rel of previous) {
    if (wanted.has(rel))
      continue
    const dst = path.join(dstDir, rel)
    if (!fs.existsSync(dst))
      continue
    fs.rmSync(dst, { recursive: true, force: true })
    removed++
    pruneEmptyDirs(path.dirname(dst), dstDir)
  }

  // Every path this sync may write is on the manifest before the first copy,
  // so a sync cut short still leaves the next one able to remove them.
  fs.writeFileSync(manifest, `${[...new Set([...previous, ...wanted])].join('\n')}\n`)
  let copied = 0
  for (const rel of wanted) {
    const src = path.join(srcDir, rel)
    const dst = path.join(dstDir, rel)
    const st = fs.statSync(src)
    const dt = fs.statSync(dst, { throwIfNoEntry: false })
    if (dt?.isFile() && dt.size === st.size && dt.mtime.getTime() === st.mtime.getTime())
      continue
    // A directory where a file goes, the mirror's own: the file wins.
    if (dt && !dt.isFile())
      fs.rmSync(dst, { recursive: true, force: true })
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    fs.utimesSync(dst, st.atime, st.mtime)
    copied++
  }

  fs.writeFileSync(manifest, `${[...wanted].join('\n')}\n`)
  return { copied, removed }
}

/**
 * Pure. A run's arguments as they read from the mirror: one that names a
 * path inside `from`, alone or as a `--flag=<path>` value, names the same
 * path inside `to`. Playwright matches a file filter against the files'
 * paths, so an absolute path into the sandbox would select nothing in the
 * mirror. Relative ones are left alone.
 */
export function mirroredArgs(args: readonly string[], from: string, to: string): string[] {
  const root = path.resolve(from)
  const moved = (p: string) => p === root || p.startsWith(root + path.sep) ? path.join(to, path.relative(root, p)) : p
  return args.map((arg) => {
    const flag = /^(--[^=]+=)(.*)$/.exec(arg)
    return flag ? `${flag[1]}${moved(flag[2]!)}` : moved(arg)
  })
}
