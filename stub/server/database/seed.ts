/* eslint-disable no-console */
import type { NewNote } from '../types/models'
import { drizzle } from 'drizzle-orm/node-postgres'
import { systemClock } from '../utils/clock'
import { createPgPool } from './pool'
import * as schema from './schema'
import 'dotenv/config'

/**
 * Dev data: a few notes, so the list page has something to show and to page
 * through. `./stubapp db-seed` runs it on an empty database, after the
 * migrations. The ids are readable slugs, which `rowIdSchema` accepts.
 */

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

const pool = createPgPool(DATABASE_URL)
const db = drizzle(pool, { schema })

const MINUTE_MS = 60_000

const NOTES: readonly Pick<NewNote, 'title' | 'body'>[] = [
  { title: 'Welcome', body: 'This app starts with notes: a title, a body and two times. Copy their shape for your own first table.' },
  { title: 'Where the code is', body: 'The table is server/database/schema.ts, the service server/services/note.service.ts, and the routes server/routes/api/notes/.' },
  { title: 'Shopping', body: 'Milk\nBread\nCoffee' },
  { title: 'An empty note', body: '' },
  { title: 'Ideas', body: 'Page through the list with ?page= and ?limit= on GET /api/notes.' },
]

async function seed() {
  // An entry point outside the services, so it reads the wall clock itself
  // (ADR-0011). Each note is a minute older than the one after it, so the
  // list's newest-first order is the order above, reversed.
  const now = systemClock.now().getTime()
  const rows: NewNote[] = NOTES.map((n, i) => {
    const at = new Date(now - (NOTES.length - i) * MINUTE_MS)
    return { id: `seed-note-${i + 1}`, ...n, createdAt: at, updatedAt: at }
  })

  console.log(`Inserting ${rows.length} notes...`)
  await db.insert(schema.note).values(rows)
  console.log('Seed complete.')
}

seed()
  .then(() => pool.end())
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Seed failed:', err)
    process.exit(1)
  })
