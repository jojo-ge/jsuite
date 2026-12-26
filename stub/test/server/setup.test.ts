import { sql } from 'drizzle-orm'
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { note } from '../../server/database/schema'
import { createNote } from './factories/note.factory'
import { cleanDb, getTestDb, isLockNotAvailable, testDatabaseUrl, truncateDb } from './setup'

// The clean that runs before every backend test (global-setup.ts), so no spec
// depends on another's rows.

const PROBE = 'clean_db_probe'

async function count(table: string) {
  const { rows } = await getTestDb().execute<{ n: number }>(sql.raw(`SELECT count(*)::int AS n FROM "${table}"`))
  return rows[0]!.n
}

describe('cleanDb', () => {
  afterEach(async () => {
    await getTestDb().execute(sql.raw(`DROP TABLE IF EXISTS "${PROBE}"`))
  })

  it('empties the note table', async () => {
    await createNote()
    await createNote()
    expect(await count('note')).toBe(2)

    await cleanDb()

    expect(await count('note')).toBe(0)
  })

  it('empties a table created since the last clean that references a root table', async () => {
    const db = getTestDb()
    await db.execute(sql.raw(`CREATE TABLE "${PROBE}" (id text PRIMARY KEY, note_id text NOT NULL REFERENCES note(id))`))
    const made = await createNote()
    await db.execute(sql.raw(`INSERT INTO "${PROBE}" VALUES ('p1', '${made.id}')`))

    await cleanDb()

    expect(await count(PROBE)).toBe(0)
    expect(await count('note')).toBe(0)
  })
})

// The clean the Playwright fixture runs before every spec, while the E2E dev
// server holds connections of its own.
describe('truncateDb', () => {
  let other: pg.Client | null = null
  afterEach(async () => {
    await other?.end()
    other = null
    await getTestDb().execute(sql.raw(`DROP TABLE IF EXISTS "${PROBE}"`))
  })

  /** A second connection holding a lock on `note` in an open transaction, as a request in flight does. */
  async function holdNote(): Promise<pg.Client> {
    other = new pg.Client({ connectionString: testDatabaseUrl() })
    await other.connect()
    await other.query('BEGIN')
    await other.query('LOCK TABLE note IN ACCESS SHARE MODE')
    return other
  }

  it('empties the note table and a table that references it', async () => {
    const db = getTestDb()
    await db.execute(sql.raw(`CREATE TABLE "${PROBE}" (id text PRIMARY KEY, note_id text NOT NULL REFERENCES note(id))`))
    const made = await createNote()
    await db.execute(sql.raw(`INSERT INTO "${PROBE}" VALUES ('p1', '${made.id}')`))

    await truncateDb()

    expect(await count(PROBE)).toBe(0)
    expect(await count('note')).toBe(0)
  })

  it('waits for a lock held elsewhere to go, then empties the table', async () => {
    await createNote()
    const holder = await holdNote()
    setTimeout(() => void holder.query('COMMIT'), 200)

    await truncateDb()

    expect(await count('note')).toBe(0)
  })

  it('gives up with the lock error once its deadline passes', async () => {
    await createNote()
    await holdNote()

    await expect(truncateDb({ lockDeadlineMs: 100 })).rejects.toSatisfy(isLockNotAvailable)
    await other!.query('COMMIT')
    expect(await count('note')).toBe(1)
  })
})

// Two cases in order: the second runs after the first, and sees none of its rows.
describe('the clean before every test', () => {
  it('leaves a note behind', async () => {
    await createNote({ title: 'Left behind' })
    expect(await getTestDb().select().from(note)).toHaveLength(1)
  })

  it('starts the next test from an empty database', async () => {
    expect(await getTestDb().select().from(note)).toEqual([])
  })
})
