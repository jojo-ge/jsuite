import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertOneSnapshot, findSnapshotProblem } from '../migration-snapshot-guard.js'
import { MIGRATION_META_DIR, snapshotFiles } from '../migration-snapshots.js'

const tracked = (...names: string[]) => names.map(name => `${MIGRATION_META_DIR}/${name}`)

describe('findSnapshotProblem', () => {
  it('passes for one snapshot that git tracks', () => {
    expect(findSnapshotProblem(['_journal.json', '0049_snapshot.json'], tracked('_journal.json', '0049_snapshot.json'))).toBeNull()
  })
  it('refuses a folder with no snapshot, and says how to restore one', () => {
    const reason = findSnapshotProblem(['_journal.json'], tracked('_journal.json', '0049_snapshot.json'))
    expect(reason).toContain('no snapshot')
    expect(reason).toContain(`git checkout master -- ${MIGRATION_META_DIR}`)
  })
  it('refuses two snapshots, names the newest as the one to keep and the others as the ones to delete', () => {
    const reason = findSnapshotProblem(
      ['0048_snapshot.json', '0050_snapshot.json', '0049_snapshot.json'],
      tracked('0048_snapshot.json', '0049_snapshot.json', '0050_snapshot.json'),
    )
    expect(reason).toContain('3 snapshots')
    expect(reason).toContain('Keep 0050_snapshot.json')
    expect(reason).toContain(`git rm ${MIGRATION_META_DIR}/0048_snapshot.json ${MIGRATION_META_DIR}/0049_snapshot.json`)
  })
  it('refuses a snapshot that git does not track', () => {
    const reason = findSnapshotProblem(['0050_snapshot.json'], tracked('0049_snapshot.json'))
    expect(reason).toContain(`git add ${MIGRATION_META_DIR}/0050_snapshot.json`)
  })
  it('lets a tracked snapshot that is gone from disk pass: that is a deletion on its way to a commit', () => {
    expect(findSnapshotProblem(['0050_snapshot.json'], tracked('0049_snapshot.json', '0050_snapshot.json'))).toBeNull()
  })
})

describe('with a migrations folder on disk', () => {
  let repoRoot: string
  let metaDir: string
  const write = (name: string) => fs.writeFileSync(path.join(metaDir, name), '{}\n')

  beforeEach(() => {
    repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-guard-'))
    metaDir = path.join(repoRoot, MIGRATION_META_DIR)
    fs.mkdirSync(metaDir, { recursive: true })
    write('_journal.json')
  })
  afterEach(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true })
  })

  describe('assertOneSnapshot', () => {
    it('passes for one tracked snapshot', () => {
      write('0049_snapshot.json')

      expect(() => assertOneSnapshot(repoRoot, tracked('_journal.json', '0049_snapshot.json'))).not.toThrow()
    })
    it('throws for two snapshots', () => {
      write('0049_snapshot.json')
      write('0050_snapshot.json')

      expect(() => assertOneSnapshot(repoRoot, tracked('0049_snapshot.json', '0050_snapshot.json'))).toThrow(/2 snapshots/)
    })
    it('throws when the meta folder is missing', () => {
      fs.rmSync(metaDir, { recursive: true })

      expect(() => assertOneSnapshot(repoRoot, [])).toThrow(/no snapshot/)
    })
  })
})

describe('this repo', () => {
  // Reads from disk, not git: the unit suite runs in a sandbox container where git cannot answer.
  it('keeps one snapshot beside the journal', () => {
    const metaDir = path.join(import.meta.dirname, '../../..', MIGRATION_META_DIR)

    expect(snapshotFiles(fs.readdirSync(metaDir))).toHaveLength(1)
  })
})
