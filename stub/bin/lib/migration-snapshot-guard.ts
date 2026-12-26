import fs from 'node:fs'
import path from 'node:path'
import type { CheckGuard } from './guard-registry.js'
import { MIGRATION_META_DIR, snapshotFiles } from './migration-snapshots.js'

/**
 * The migrations folder keeps one drizzle-kit snapshot: the newest.
 *
 * A snapshot is drizzle-kit's picture of the schema after the last migration,
 * thousands of lines once the schema grows. `drizzle-kit generate` compares `schema.ts` with the
 * newest one, writes the difference as the next `.sql` file, and writes a new
 * full snapshot beside it. Nothing reads an older snapshot again, and nothing
 * reads any snapshot at run time: the migration runner opens the journal and
 * the `.sql` files only.
 *
 * With every snapshot kept, each migration PR adds one more whole snapshot, so
 * a small change reads as thousands of lines, and a hand edit to a snapshot
 * (which decides what the next generate authors) is lost in it. With only the
 * newest kept, the PR deletes the old snapshot and adds the new one, and git
 * shows that pair as one rename with only the lines that changed.
 *
 * `./stubapp db-generate` (bin/db-generate.ts) deletes the older snapshot after
 * drizzle-kit writes the new one, and keeps the key order of a snapshot that
 * a `--custom` migration left unchanged (bin/lib/migration-snapshots.ts).
 * This guard refuses what is left:
 *
 * - **More than one snapshot.** A bare `drizzle-kit generate` wrote one and
 *   deleted nothing, or a rebase brought one back. Delete all but the newest.
 * - **No snapshot.** The next generate would compare `schema.ts` with nothing
 *   and write a migration that creates every table. This happens when a
 *   branch discards its own migration: restore the base branch's snapshot.
 * - **A snapshot that git does not track.** Committed that way, the commit
 *   has no snapshot.
 *
 * It keeps no register. An older snapshot is in git history:
 * `git log --diff-filter=D -- server/database/migrations/meta`.
 */

/**
 * Pure. Why the snapshots break the rule, null when they keep it. `onDisk` is
 * a listing of the meta folder; `tracked` is `git ls-files`, repo-relative. A
 * tracked snapshot that is gone from disk is a deletion on its way to a
 * commit, so the disk decides the count.
 */
export function findSnapshotProblem(onDisk: readonly string[], tracked: readonly string[]): string | null {
  const snapshots = snapshotFiles(onDisk)
  const newest = snapshots.at(-1)
  if (newest === undefined) {
    return `no snapshot in ${MIGRATION_META_DIR}. The next generate would write a migration that creates every table. `
      + `Restore the snapshot of the branch you cut from, for example: git checkout master -- ${MIGRATION_META_DIR}`
  }
  if (snapshots.length > 1) {
    const stale = snapshots.slice(0, -1).map(name => `${MIGRATION_META_DIR}/${name}`)
    return `${snapshots.length} snapshots in ${MIGRATION_META_DIR}. Keep ${newest} and delete the rest: git rm ${stale.join(' ')}`
  }
  const newestPath = `${MIGRATION_META_DIR}/${newest}`
  if (!tracked.includes(newestPath))
    return `git does not track the snapshot: git add ${newestPath}`
  return null
}

/** Impure fs edge for bin/check. Throws when the folder does not hold exactly one tracked snapshot. */
export function assertOneSnapshot(repoRoot: string, tracked: readonly string[]): void {
  const metaDir = path.join(repoRoot, MIGRATION_META_DIR)
  const onDisk = fs.existsSync(metaDir) ? fs.readdirSync(metaDir) : []
  const problem = findSnapshotProblem(onDisk, tracked)
  if (problem)
    throw new Error(`The migrations folder keeps one snapshot, the newest (bin/lib/migration-snapshot-guard.ts):\n  ${problem}`)
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'One migration snapshot',
  run: ({ repoRoot, tracked }) => assertOneSnapshot(repoRoot, tracked),
}
