#!/usr/bin/env -S pnpm exec tsx
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MIGRATION_META_DIR, newestSnapshot, settleGenerated } from './lib/migration-snapshots.js'
import { info } from './lib/ui.js'

// `./stubapp db-generate`: drizzle-kit writes the next migration and its
// snapshot, then the snapshot is settled and the older one goes, so the PR
// shows the snapshot as a rename with the lines that changed.
// bin/lib/migration-snapshots.ts says what is settled and why.
//
// It runs where it is called, host or app container, with drizzle-kit's own
// arguments: `./stubapp db-generate --custom --name backfill_x`.

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const metaDir = path.join(repoRoot, MIGRATION_META_DIR)

const before = newestSnapshot(metaDir)
const generate = spawnSync('pnpm', ['exec', 'drizzle-kit', 'generate', ...process.argv.slice(2)], {
  cwd: repoRoot,
  stdio: 'inherit',
})
if (generate.status !== 0)
  process.exit(generate.status ?? 1)

const { rewritten, pruned } = settleGenerated(metaDir, before)
if (rewritten)
  info(`Settled ${MIGRATION_META_DIR}/${rewritten}: the previous key order where the schema is unchanged, and a final newline.`)
for (const name of pruned)
  info(`Deleted ${MIGRATION_META_DIR}/${name}: the folder keeps the newest snapshot only.`)
