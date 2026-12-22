import type { UINote } from '../../../../utils/types'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import { formatInstant } from '../../../../utils/date'
import UIAppNotesCard from './UIAppNotesCard.vue'

// The card a note takes in the list: what a reader sees of the note, and where
// a click on it leads. It fetches nothing, so it mounts on its props alone.

const NOTE: UINote = {
  id: 'n1',
  title: 'Groceries',
  body: 'Eggs, milk and bread.',
  updatedAt: '2026-12-22T14:05:00.000Z',
}

function mountCard(note: UINote = NOTE, to = '/notes/n1') {
  return mountSuspended(UIAppNotesCard, { props: { note, to } })
}

describe('the note card', () => {
  it('shows the note\'s title and the start of its body', async () => {
    const card = await mountCard()

    expect(card.get('h2').text()).toBe('Groceries')
    expect(card.get('p').text()).toBe('Eggs, milk and bread.')
  })

  it('leads to the page it is given', async () => {
    const card = await mountCard(NOTE, '/notes/n%2F1')

    expect(card.get('a[data-testid="note-card"]').attributes('href')).toBe('/notes/n%2F1')
  })

  it('says when the note last changed, as a person reads it and as a machine does', async () => {
    const card = await mountCard()
    const time = card.get('time')

    expect(time.attributes('datetime')).toBe(NOTE.updatedAt)
    expect(time.text()).toBe(formatInstant(NOTE.updatedAt))
    expect(card.text()).toContain(`Updated ${formatInstant(NOTE.updatedAt)}`)
  })

  it('leaves the body out when the note has none', async () => {
    const card = await mountCard({ ...NOTE, body: '' })

    expect(card.findAll('p')).toHaveLength(1)
    expect(card.get('p').text()).toMatch(/^Updated /)
  })
})
