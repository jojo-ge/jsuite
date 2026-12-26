// The note's input schemas: what `POST /api/notes` and `PATCH /api/notes/:id`
// accept, before any route or database is involved. A refusal here is the
// route's 422 `VALIDATION_ERROR`.
import { describe, expect, it } from 'vitest'
import { createNoteBodySchema } from '../../server/schemas/notes/create'
import { updateNoteBodySchema } from '../../server/schemas/notes/update'
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from '../../shared/note'

describe('createNoteBodySchema', () => {
  it('takes a title and gives an empty body when none is sent', () => {
    expect(createNoteBodySchema.parse({ title: 'Groceries' })).toEqual({ title: 'Groceries', body: '' })
  })

  it('trims the title', () => {
    expect(createNoteBodySchema.parse({ title: '  Groceries  ', body: 'milk' })).toEqual({ title: 'Groceries', body: 'milk' })
  })

  it.each([
    ['no title', {}],
    ['an empty title', { title: '' }],
    ['a title of spaces', { title: '   ' }],
    ['a title past the limit', { title: 'x'.repeat(NOTE_TITLE_MAX + 1) }],
    ['a body past the limit', { title: 'Groceries', body: 'x'.repeat(NOTE_BODY_MAX + 1) }],
  ])('refuses %s', (_, body) => {
    expect(createNoteBodySchema.safeParse(body).success).toBe(false)
  })

  it('takes a title and a body at their limits', () => {
    const body = { title: 'x'.repeat(NOTE_TITLE_MAX), body: 'y'.repeat(NOTE_BODY_MAX) }
    expect(createNoteBodySchema.parse(body)).toEqual(body)
  })
})

describe('updateNoteBodySchema', () => {
  it('takes either field alone', () => {
    expect(updateNoteBodySchema.parse({ title: ' New title ' })).toEqual({ title: 'New title' })
    expect(updateNoteBodySchema.parse({ body: '' })).toEqual({ body: '' })
  })

  it('refuses a patch that names no field, in words a form can show', () => {
    const result = updateNoteBodySchema.safeParse({})
    expect(result.success).toBe(false)
    expect(result.error?.issues.map(issue => issue.message)).toEqual(['Name at least one field to change'])
  })

  it('refuses an empty title even beside a body', () => {
    expect(updateNoteBodySchema.safeParse({ title: '', body: 'text' }).success).toBe(false)
  })
})
