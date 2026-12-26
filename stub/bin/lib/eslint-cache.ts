import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Where `bin/check`'s lint step keeps ESLint's result cache.
 *
 * Inside the `app` container, relative to the repo root. `node_modules` there
 * is the container's own anonymous volume, not the bind-mounted repo, so the
 * cache never lands in the working tree and the host never reads a cache the
 * container wrote against other paths.
 */
export const ESLINT_CACHE_DIR = 'node_modules/.cache/eslint'

const PREFIX = 'eslintcache-'

/**
 * The cache file's name for one lockfile. ESLint already drops its cache when
 * its own version or the config changes; a plugin upgrade moves only the
 * lockfile, so the lockfile's hash is in the name and an upgrade starts cold.
 */
export function eslintCacheFileName(lockfile: string | Buffer): string {
  const hash = createHash('sha256').update(lockfile).digest('hex').slice(0, 16)
  return `${PREFIX}${hash}`
}

/**
 * Remove every cache file in `dir` but `keep`: one per older lockfile, which
 * nothing reads again. Files that are not ESLint caches are left alone.
 * Returns the names it removed. A missing `dir` is created, empty.
 */
export function pruneEslintCaches(dir: string, keep: string): string[] {
  mkdirSync(dir, { recursive: true })
  const stale = readdirSync(dir).filter(name => name.startsWith(PREFIX) && name !== keep)
  for (const name of stale)
    rmSync(join(dir, name), { force: true })
  return stale
}

/**
 * ESLint's cache flags. `content`, not the default `metadata`: a checkout or a
 * rebase rewrites mtimes without changing a file, and the bind mount does not
 * promise mtimes either.
 */
export function eslintCacheArgs(cacheFile: string): string[] {
  return ['--cache', '--cache-strategy', 'content', '--cache-location', cacheFile]
}

/**
 * ESLint flags for an explicit file list (`./stubapp lint-fix`): an ignored
 * or vanished name is not an error. Here, beside the other arguments of
 * `eslint-run.ts`, so the lint step of `bin/check` imports nothing from the
 * lint-fix command.
 */
export const FILE_LIST_FLAGS = ['--no-warn-ignored', '--no-error-on-unmatched-pattern'] as const
