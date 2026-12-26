import type { NewNote } from '../../../server/types/models'
import { note } from '../../../server/database/schema'
import { getTestDb } from '../setup'
import { firstRow } from './first-row'

let noteCounter = 0

/**
 * A note row, with a readable id and title unless `overrides` names them. Its
 * times are the database's defaults; a spec that judges an instant passes
 * `createdAt` and `updatedAt` itself.
 */
export async function createNote(
  overrides: Partial<NewNote> = {},
) {
  noteCounter++
  const db = getTestDb()
  const defaults: NewNote = {
    id: `test-note-${noteCounter}-${Date.now()}`,
    title: `Test note ${noteCounter}`,
    body: `The body of test note ${noteCounter}.`,
  }
  const rows = await db
    .insert(note)
    .values({ ...defaults, ...overrides })
    .returning()
  return firstRow(rows, 'createNote')
}
