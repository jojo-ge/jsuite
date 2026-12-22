import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { note } from '../../server/database/schema'
import { createNote } from './factories/note.factory'
import { cleanDb, getTestDb } from './setup'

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
