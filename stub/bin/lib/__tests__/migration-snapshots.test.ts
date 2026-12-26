import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  newestSnapshot,
  pruneSnapshots,
  settleGenerated,
  settleSnapshotText,
  snapshotFiles,
  staleSnapshots,
} from '../migration-snapshots.js'

/** A snapshot as drizzle-kit writes it: two-space JSON with no final newline. */
const written = (snapshot: object) => JSON.stringify(snapshot, null, 2)

const SCHEMA = { version: '7', tables: { 'public.user': { name: 'user', columns: { id: { name: 'id', type: 'text' } } } }, views: {} }
/** The same schema with the keys in another order, as `generate --custom` writes it. */
const SCHEMA_REORDERED = { version: '7', views: {}, tables: { 'public.user': { columns: { id: { type: 'text', name: 'id' } }, name: 'user' } } }

describe('snapshotFiles', () => {
  it('keeps the snapshots, in the order drizzle-kit sorts them, and skips the journal', () => {
    expect(snapshotFiles(['_journal.json', '0010_snapshot.json', '0002_snapshot.json', 'notes.md']))
      .toEqual(['0002_snapshot.json', '0010_snapshot.json'])
  })
  it('is empty for a folder with no snapshot', () => {
    expect(snapshotFiles(['_journal.json'])).toEqual([])
  })
})

describe('staleSnapshots', () => {
  it('names every snapshot but the newest', () => {
    expect(staleSnapshots(['0049_snapshot.json', '_journal.json', '0050_snapshot.json', '0048_snapshot.json']))
      .toEqual(['0048_snapshot.json', '0049_snapshot.json'])
  })
  it('names nothing when one snapshot is there', () => {
    expect(staleSnapshots(['_journal.json', '0049_snapshot.json'])).toEqual([])
  })
  it('names nothing when no snapshot is there', () => {
    expect(staleSnapshots(['_journal.json'])).toEqual([])
  })
})

describe('settleSnapshotText', () => {
  const previous = `${written({ id: 'a', prevId: '0', ...SCHEMA })}\n`

  it('keeps the previous key order when the schema did not change, and takes the new ids', () => {
    const text = settleSnapshotText(previous, written({ id: 'b', prevId: 'a', ...SCHEMA_REORDERED }))

    expect(text).toBe(`${written({ id: 'b', prevId: 'a', ...SCHEMA })}\n`)
  })
  it('returns a changed schema as written, with a final newline', () => {
    const changed = written({ id: 'b', prevId: 'a', ...SCHEMA, tables: {} })

    expect(settleSnapshotText(previous, changed)).toBe(`${changed}\n`)
  })
  it('returns the first snapshot as written, with a final newline', () => {
    const first = written({ id: 'a', prevId: '0', ...SCHEMA })

    expect(settleSnapshotText(null, first)).toBe(`${first}\n`)
  })
  it('adds no second newline', () => {
    const changed = `${written({ id: 'b', prevId: 'a', ...SCHEMA, tables: {} })}\n`

    expect(settleSnapshotText(previous, changed)).toBe(changed)
  })
})

describe('with a meta folder on disk', () => {
  let metaDir: string
  const write = (name: string, text = '{}\n') => fs.writeFileSync(path.join(metaDir, name), text)
  const read = (name: string) => fs.readFileSync(path.join(metaDir, name), 'utf8')
  const names = () => fs.readdirSync(metaDir).sort()

  beforeEach(() => {
    metaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-snapshots-'))
    write('_journal.json')
  })
  afterEach(() => {
    fs.rmSync(metaDir, { recursive: true, force: true })
  })

  describe('pruneSnapshots', () => {
    it('deletes every snapshot but the newest, and returns the names it deleted', () => {
      write('0048_snapshot.json')
      write('0049_snapshot.json')
      write('0050_snapshot.json')

      expect(pruneSnapshots(metaDir)).toEqual(['0048_snapshot.json', '0049_snapshot.json'])
      expect(names()).toEqual(['0050_snapshot.json', '_journal.json'])
    })
    it('deletes nothing when one snapshot is there', () => {
      write('0049_snapshot.json')

      expect(pruneSnapshots(metaDir)).toEqual([])
      expect(names()).toEqual(['0049_snapshot.json', '_journal.json'])
    })
    it('deletes nothing when the folder is missing', () => {
      expect(pruneSnapshots(path.join(metaDir, 'nowhere'))).toEqual([])
    })
  })

  describe('newestSnapshot', () => {
    it('reads the newest snapshot', () => {
      write('0048_snapshot.json', 'old')
      write('0049_snapshot.json', 'new')

      expect(newestSnapshot(metaDir)).toEqual({ name: '0049_snapshot.json', text: 'new' })
    })
    it('is null when the folder holds no snapshot', () => {
      expect(newestSnapshot(metaDir)).toBeNull()
    })
    it('is null when the folder is missing', () => {
      expect(newestSnapshot(path.join(metaDir, 'nowhere'))).toBeNull()
    })
  })

  describe('settleGenerated', () => {
    const before = { name: '0049_snapshot.json', text: `${written({ id: 'a', prevId: '0', ...SCHEMA })}\n` }

    beforeEach(() => {
      write(before.name, before.text)
    })

    it('after a custom migration: writes the new snapshot in the previous key order and deletes the previous one', () => {
      write('0050_snapshot.json', written({ id: 'b', prevId: 'a', ...SCHEMA_REORDERED }))

      expect(settleGenerated(metaDir, before)).toEqual({ rewritten: '0050_snapshot.json', pruned: ['0049_snapshot.json'] })
      expect(read('0050_snapshot.json')).toBe(`${written({ id: 'b', prevId: 'a', ...SCHEMA })}\n`)
      expect(names()).toEqual(['0050_snapshot.json', '_journal.json'])
    })
    it('after a schema change: keeps what drizzle-kit wrote, ends it with a newline, and deletes the previous one', () => {
      const changed = written({ id: 'b', prevId: 'a', ...SCHEMA, tables: {} })
      write('0050_snapshot.json', changed)

      expect(settleGenerated(metaDir, before)).toEqual({ rewritten: '0050_snapshot.json', pruned: ['0049_snapshot.json'] })
      expect(read('0050_snapshot.json')).toBe(`${changed}\n`)
    })
    it('after a run that wrote nothing: leaves the snapshot as it is', () => {
      expect(settleGenerated(metaDir, before)).toEqual({ rewritten: null, pruned: [] })
      expect(read(before.name)).toBe(before.text)
    })
    it('after the first migration of a folder: ends the snapshot with a newline', () => {
      fs.rmSync(path.join(metaDir, before.name))
      write('0000_snapshot.json', written({ id: 'a', prevId: '0', ...SCHEMA }))

      expect(settleGenerated(metaDir, null)).toEqual({ rewritten: '0000_snapshot.json', pruned: [] })
      expect(read('0000_snapshot.json')).toBe(`${written({ id: 'a', prevId: '0', ...SCHEMA })}\n`)
    })
    it('reports no rewrite when the text already stands', () => {
      const changed = `${written({ id: 'b', prevId: 'a', ...SCHEMA, tables: {} })}\n`
      write('0050_snapshot.json', changed)

      expect(settleGenerated(metaDir, before)).toEqual({ rewritten: null, pruned: ['0049_snapshot.json'] })
    })
    it('deletes older snapshots that a bare drizzle-kit run left, when this run wrote nothing', () => {
      write('0048_snapshot.json')

      expect(settleGenerated(metaDir, before)).toEqual({ rewritten: null, pruned: ['0048_snapshot.json'] })
    })
  })
})
