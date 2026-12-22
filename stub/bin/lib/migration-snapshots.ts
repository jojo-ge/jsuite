import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/**
 * What `pnpm db:generate` (bin/db-generate.ts) does to drizzle-kit's
 * snapshots after drizzle-kit writes one, so a migration PR shows the
 * snapshot as a rename with the lines that changed. The rule and its reasons
 * are in bin/lib/migration-snapshot-guard.ts, which holds what is left.
 *
 * Two things drizzle-kit does would hide the change again:
 *
 * - **It keeps every snapshot.** `pruneSnapshots` deletes all but the newest.
 * - **`generate --custom` reorders the keys.** A custom migration changes no
 *   schema, and drizzle-kit writes the previous snapshot back with a new
 *   `id`, but after a parse that puts the keys in its validator's order: the
 *   same schema, with hundreds of lines moved. `settleSnapshotText` writes the previous
 *   text back with the new ids, so that diff is two lines.
 *
 * A snapshot also ends with a newline, which drizzle-kit leaves out and
 * `bin/check`'s `eslint --fix` then adds.
 */

/** The folder drizzle-kit keeps its journal and snapshots in, repo-relative. */
export const MIGRATION_META_DIR = 'server/database/migrations/meta'

const SNAPSHOT_FILE = /_snapshot\.json$/

/**
 * Pure. The snapshots in a listing of the meta folder, oldest first. The sort
 * is the one drizzle-kit applies, so the last name is the one its next
 * generate compares `schema.ts` with.
 */
export function snapshotFiles(names: readonly string[]): string[] {
  return names.filter(name => SNAPSHOT_FILE.test(name)).sort()
}

/** Pure. Every snapshot in the listing but the newest. */
export function staleSnapshots(names: readonly string[]): string[] {
  return snapshotFiles(names).slice(0, -1)
}

/** Impure. Deletes every snapshot in `metaDir` but the newest, and returns the names it deleted. */
export function pruneSnapshots(metaDir: string): string[] {
  if (!fs.existsSync(metaDir))
    return []
  const stale = staleSnapshots(fs.readdirSync(metaDir))
  for (const name of stale)
    fs.rmSync(path.join(metaDir, name))
  return stale
}

/** A snapshot file as read from the meta folder. */
export interface SnapshotOnDisk {
  name: string
  text: string
}

/** Impure. The newest snapshot in `metaDir`, null when there is none. */
export function newestSnapshot(metaDir: string): SnapshotOnDisk | null {
  if (!fs.existsSync(metaDir))
    return null
  const name = snapshotFiles(fs.readdirSync(metaDir)).at(-1)
  return name === undefined ? null : { name, text: fs.readFileSync(path.join(metaDir, name), 'utf8') }
}

type SnapshotJson = Record<string, unknown> & { id?: unknown, prevId?: unknown }

/**
 * Pure. The text a snapshot drizzle-kit just wrote is kept as. When it holds
 * the schema of the snapshot before it, the result is that snapshot's text
 * with the new `id` and `prevId`, so the keys keep their order. Any other
 * snapshot is returned as written. Both end with one newline.
 */
export function settleSnapshotText(previous: string | null, written: string): string {
  const next = JSON.parse(written) as SnapshotJson
  let text = written
  if (previous !== null) {
    const kept = JSON.parse(previous) as SnapshotJson
    const { id: _keptId, prevId: _keptPrevId, ...keptSchema } = kept
    const { id, prevId, ...nextSchema } = next
    if (isDeepStrictEqual(keptSchema, nextSchema))
      text = JSON.stringify({ ...kept, id, prevId }, null, 2)
  }
  return text.endsWith('\n') ? text : `${text}\n`
}

/**
 * Impure. Run after `drizzle-kit generate`, with the newest snapshot as it
 * was before the run. Settles the text of a snapshot the run wrote, then
 * prunes. Returns the snapshot it rewrote, null when the text stood or the
 * run wrote none, and the names it deleted.
 */
export function settleGenerated(metaDir: string, before: SnapshotOnDisk | null): { rewritten: string | null, pruned: string[] } {
  const after = newestSnapshot(metaDir)
  let rewritten: string | null = null
  if (after !== null && after.name !== before?.name) {
    const text = settleSnapshotText(before?.text ?? null, after.text)
    if (text !== after.text) {
      fs.writeFileSync(path.join(metaDir, after.name), text)
      rewritten = after.name
    }
  }
  return { rewritten, pruned: pruneSnapshots(metaDir) }
}
