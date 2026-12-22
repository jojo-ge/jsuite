// `bin/check`'s lint step: `eslint --fix` with a content cache.
// Runs inside the `app` container — `bin/check` execs it there with
// `pnpm exec tsx` — and is not a `./stubapp` command. It runs in the container
// because the cache lives in the container's `node_modules` (ESLINT_CACHE_DIR),
// which the host cannot see to prune.
//
// `./stubapp lint-fix` passes a file list after `--`; it lints those
// files only, against the same cache. A partial run never prunes the cache's
// other entries (file-entry-cache reconciles without pruning), so the next full
// `bin/check` stays warm. With no list, it lints the whole repository.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { ESLINT_CACHE_DIR, eslintCacheArgs, eslintCacheFileName, FILE_LIST_FLAGS, pruneEslintCaches } from './eslint-cache.js'
import { runChecker } from './typecheck.js'

const cwd = process.cwd()
const dir = join(cwd, ESLINT_CACHE_DIR)
const name = eslintCacheFileName(readFileSync(join(cwd, 'pnpm-lock.yaml')))
for (const stale of pruneEslintCaches(dir, name))
  console.log(`Removed the ESLint cache of another lockfile: ${stale}`)

// pnpm and tsx may or may not hand the `--` on; it is never a file name here.
const files = process.argv.slice(2).filter(arg => arg !== '--')
const targets = files.length > 0 ? [...FILE_LIST_FLAGS, '--', ...files] : []
process.exit(runChecker('pnpm', ['exec', 'eslint', '--fix', ...eslintCacheArgs(join(dir, name)), ...targets]))
