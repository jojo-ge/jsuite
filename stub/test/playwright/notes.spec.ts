import { asc } from 'drizzle-orm'
import { note } from '../../server/database/schema'
import { getTestDb } from '../server/setup'
import { expect, test } from './fixtures'
import { APP_BOOT_TIMEOUT } from './helpers'

/** Every note the database holds, oldest first, by title and body. */
async function stored() {
  const rows = await getTestDb().select().from(note).orderBy(asc(note.createdAt))
  return rows.map(({ title, body }) => ({ title, body }))
}

// The example's whole round trip in a browser: the list shows what the
// factory seeded, the form makes a note, the note's page edits it and
// deletes it. Each step is checked on screen and in the database.
test('lists, creates, edits and deletes a note', async ({ page, seed }) => {
  await seed.note({ title: 'Seeded through the factory', body: 'Made before the page opened.', createdAt: new Date('2026-01-01T09:00:00Z'), updatedAt: new Date('2026-01-01T09:00:00Z') })

  // List: the seeded note is on the first page.
  await page.goto('/')
  const list = page.getByRole('region', { name: 'All notes' })
  const cards = list.getByTestId('note-card')
  await expect(cards).toHaveCount(1, { timeout: APP_BOOT_TIMEOUT })
  await expect(cards.first()).toContainText('Seeded through the factory')
  await expect(cards.first()).toContainText('Made before the page opened.')

  // Create: the form's note lands at the top of the list, and the form empties.
  const newNote = page.getByRole('form', { name: 'New note' })
  await newNote.getByLabel('Title').fill('Written in the browser')
  await newNote.getByLabel('Body').fill('Typed into the form.')
  await newNote.getByRole('button', { name: 'Add note' }).click()
  await expect(cards).toHaveCount(2)
  await expect(cards.first()).toContainText('Written in the browser')
  await expect(newNote.getByLabel('Title')).toHaveValue('')
  expect(await stored()).toEqual([
    { title: 'Seeded through the factory', body: 'Made before the page opened.' },
    { title: 'Written in the browser', body: 'Typed into the form.' },
  ])

  // Edit: open the new note, change its title and body, and save.
  await cards.filter({ hasText: 'Written in the browser' }).click()
  await expect(page).toHaveURL(/\/notes\/[^/]+$/)
  const editor = page.getByRole('form', { name: 'Edit note' })
  await expect(editor.getByLabel('Title')).toHaveValue('Written in the browser', { timeout: APP_BOOT_TIMEOUT })
  await editor.getByLabel('Title').fill('Edited in the browser')
  await editor.getByLabel('Body').fill('Changed on its own page.')
  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(editor.getByRole('status')).toHaveText('Saved')
  await expect(editor.getByRole('heading', { name: 'Edited in the browser' })).toBeVisible()
  expect(await stored()).toEqual([
    { title: 'Seeded through the factory', body: 'Made before the page opened.' },
    { title: 'Edited in the browser', body: 'Changed on its own page.' },
  ])

  // Delete: it asks first, then lands on the list without the note.
  await page.getByRole('button', { name: 'Delete note' }).click()
  await page.getByRole('button', { name: 'Yes, delete it' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('Seeded through the factory')
  expect(await stored()).toEqual([
    { title: 'Seeded through the factory', body: 'Made before the page opened.' },
  ])
})
