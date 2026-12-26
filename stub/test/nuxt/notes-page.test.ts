import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { getQuery, readBody } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorCode } from '~~/shared/api-error'
import NotesPage from '~/pages/index.vue'
import { fieldRefusal, notesPage, rawNote, refusal } from './notes'
import { until } from './until'

// The note list page, `/`: the notes a page at a time, and the form that adds
// one. The API is the in-process one, answered by the handlers below.

// `logFailure` is the `[label]` seam: a refused read or write logs through it.
const { logFailure } = vi.hoisted(() => ({ logFailure: vi.fn() }))
vi.mock('~/utils/log-failure', () => ({ logFailure }))

const list = vi.fn()
registerEndpoint('/api/notes', { method: 'GET', handler: event => list(getQuery(event)) })

const create = vi.fn()
registerEndpoint('/api/notes', { method: 'POST', handler: async event => create(await readBody(event)) })

/** Five notes, newest first: two pages of three. */
const NOTES = [5, 4, 3, 2, 1].map(n => rawNote(n))

function answerPages(notes = NOTES) {
  list.mockImplementation(({ page, limit }) => notesPage(notes, Number(page), Number(limit)))
}

/** The page, once its first read has answered. */
async function mountList() {
  const wrapper = await mountSuspended(NotesPage)
  await until(() => {
    expect(list).toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('Loading notes…')
  })
  return wrapper
}

type Page = Awaited<ReturnType<typeof mountList>>

function cardTitles(wrapper: Page) {
  return wrapper.findAll('[data-testid="note-card"] h2').map(h => h.text())
}

/** What the new note form shows under one of its fields. */
function underField(wrapper: Page, id: string) {
  return wrapper.get(`#${id}`).element.parentElement!.textContent
}

beforeEach(() => {
  // The list is cached by its key: each case reads its own.
  clearNuxtData()
  list.mockReset()
  create.mockReset()
  logFailure.mockReset()
  answerPages()
})

describe('the note list page', () => {
  it('shows the first page of notes, newest first, three to a page', async () => {
    const wrapper = await mountList()

    expect(list).toHaveBeenCalledWith({ page: '1', limit: '3' })
    expect(cardTitles(wrapper)).toEqual(['Note 5', 'Note 4', 'Note 3'])
    expect(wrapper.get('nav[aria-label="Pages"]').text()).toContain('Page 1 of 2 · 5 notes')
  })

  it('links each card to its note\'s page', async () => {
    const wrapper = await mountList()

    expect(wrapper.findAll('[data-testid="note-card"]').map(a => a.attributes('href')))
      .toEqual(['/notes/n5', '/notes/n4', '/notes/n3'])
  })

  it('steps to the older page and back', async () => {
    const wrapper = await mountList()
    const [newer, older] = wrapper.get('nav[aria-label="Pages"]').findAll('button')

    expect(newer!.attributes('disabled')).toBeDefined()
    await older!.trigger('click')
    await until(() => expect(cardTitles(wrapper)).toEqual(['Note 2', 'Note 1']))
    expect(list).toHaveBeenLastCalledWith({ page: '2', limit: '3' })
    expect(older!.attributes('disabled')).toBeDefined()

    await newer!.trigger('click')
    await until(() => expect(cardTitles(wrapper)).toEqual(['Note 5', 'Note 4', 'Note 3']))
  })

  it('shows no pager when the notes fit on one page', async () => {
    answerPages(NOTES.slice(0, 2))
    const wrapper = await mountList()

    expect(cardTitles(wrapper)).toEqual(['Note 5', 'Note 4'])
    expect(wrapper.find('nav[aria-label="Pages"]').exists()).toBe(false)
  })

  it('says so when there are no notes yet', async () => {
    answerPages([])
    const wrapper = await mountList()

    expect(wrapper.text()).toContain('No notes yet. Add the first one above.')
    expect(wrapper.find('[data-testid="note-card"]').exists()).toBe(false)
  })

  it('shows why the first read failed, and reads again on Try again', async () => {
    list.mockImplementation(() => {
      throw refusal(400, ErrorCode.BAD_REQUEST, 'The page is out of range')
    })
    const wrapper = await mountList()

    const alert = wrapper.get('section [role="alert"]')
    expect(alert.text()).toContain('The page is out of range')
    expect(logFailure).toHaveBeenCalledWith('useFetchNoteList', expect.anything())

    answerPages()
    await alert.get('button').trigger('click')
    await until(() => expect(cardTitles(wrapper)).toEqual(['Note 5', 'Note 4', 'Note 3']))
    expect(wrapper.find('section [role="alert"]').exists()).toBe(false)
  })
})

describe('the new note form', () => {
  it('adds the note, empties the form and reads the first page again', async () => {
    const wrapper = await mountList()
    const made = rawNote(6, { title: 'Groceries', body: 'Eggs.' })
    create.mockImplementation(() => {
      answerPages([made, ...NOTES])
      return made
    })

    await wrapper.get('#new-note-title').setValue('Groceries')
    await wrapper.get('#new-note-body').setValue('Eggs.')
    await wrapper.get('form[aria-label="New note"]').trigger('submit')
    await until(() => expect(cardTitles(wrapper)).toEqual(['Groceries', 'Note 5', 'Note 4']))

    expect(create).toHaveBeenCalledWith({ title: 'Groceries', body: 'Eggs.' })
    expect(wrapper.get<HTMLInputElement>('#new-note-title').element.value).toBe('')
    expect(wrapper.get<HTMLTextAreaElement>('#new-note-body').element.value).toBe('')
  })

  it('puts a refused field\'s sentence under it and keeps what was typed', async () => {
    const wrapper = await mountList()
    create.mockImplementation(() => {
      throw fieldRefusal('title', 'A note needs a title.')
    })

    await wrapper.get('#new-note-body').setValue('Eggs.')
    await wrapper.get('form[aria-label="New note"]').trigger('submit')
    await until(() => expect(underField(wrapper, 'new-note-title')).toContain('A note needs a title.'))

    expect(underField(wrapper, 'new-note-body')).not.toContain('A note needs a title.')
    expect(wrapper.get<HTMLTextAreaElement>('#new-note-body').element.value).toBe('Eggs.')
    expect(cardTitles(wrapper)).toEqual(['Note 5', 'Note 4', 'Note 3'])
  })
})
