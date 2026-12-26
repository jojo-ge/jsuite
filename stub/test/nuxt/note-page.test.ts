import type { NoteResponse } from '~~/server/types/notes/note'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorCode } from '~~/shared/api-error'
import NotePage from '~/pages/notes/[id].vue'
import { GENERIC_FAILURE } from '~/utils/failure'
import { fieldRefusal, rawNote, refusal } from './notes'
import { until } from './until'

// The note page, `/notes/[id]`, and its edit form: the form starts from the
// note as read, a save sends what was typed and refills the form from what the
// server kept, and a refusal lands beside the field it names.

// A page mounted on its own has no route: `mountSuspended` pushes a path, but
// the page's `useRoute().params` never sees it. So the route is the one mock.
const route = vi.hoisted(() => ({ params: { id: 'n1' } as Record<string, string> }))
mockNuxtImport('useRoute', () => () => route)

// `logFailure` is the `[label]` seam: a refused read or write logs through it.
const { logFailure } = vi.hoisted(() => ({ logFailure: vi.fn() }))
vi.mock('~/utils/log-failure', () => ({ logFailure }))

/** What the form sends: both fields, as typed. */
interface Edit { title: string, body: string }

const read = vi.fn()
registerEndpoint('/api/notes/n1', { method: 'GET', handler: () => read() })

const patch = vi.fn()
registerEndpoint('/api/notes/n1', { method: 'PATCH', handler: async event => patch(await readBody(event)) })

let stored: NoteResponse

beforeEach(() => {
  // The note is cached by its key: each case reads its own.
  clearNuxtData()
  logFailure.mockReset()
  stored = rawNote(1, { title: 'Groceries', body: 'Eggs.' })
  read.mockReset().mockImplementation(() => stored)
  // The server keeps the edit trimmed, as its schema does.
  patch.mockReset().mockImplementation((edit: Edit) => {
    stored = { ...stored, title: edit.title.trim(), body: edit.body, updatedAt: '2026-12-22T10:00:00.000Z' }
    return stored
  })
})

/** The page, once its read has answered. */
async function mountNote() {
  const wrapper = await mountSuspended(NotePage)
  await until(() => {
    expect(read).toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('Loading the note…')
  })
  return wrapper
}

type Page = Awaited<ReturnType<typeof mountNote>>
const titleInput = (wrapper: Page) => wrapper.get<HTMLInputElement>('#note-title')
const bodyInput = (wrapper: Page) => wrapper.get<HTMLTextAreaElement>('#note-body')
const form = (wrapper: Page) => wrapper.get('form[aria-label="Edit note"]')
/** What the form shows under one of its fields. */
const underField = (wrapper: Page, id: string) => wrapper.get(`#${id}`).element.parentElement!.textContent
const savedLine = (wrapper: Page) => form(wrapper).find('[role="status"]')

describe('the note page\'s edit form', () => {
  it('starts from the note as read', async () => {
    const wrapper = await mountNote()

    expect(form(wrapper).get('h1').text()).toBe('Groceries')
    expect(titleInput(wrapper).element.value).toBe('Groceries')
    expect(bodyInput(wrapper).element.value).toBe('Eggs.')
  })

  it('saves what was typed, says so, and refills the form from what the server kept', async () => {
    const wrapper = await mountNote()

    await titleInput(wrapper).setValue('  Shopping  ')
    await bodyInput(wrapper).setValue('Eggs and milk.')
    await form(wrapper).trigger('submit')
    // The save dirtied the note's read, which fetched what the server kept.
    await until(() => expect(form(wrapper).get('h1').text()).toBe('Shopping'))

    expect(patch).toHaveBeenCalledExactlyOnceWith({ title: '  Shopping  ', body: 'Eggs and milk.' })
    expect(read).toHaveBeenCalledTimes(2)
    expect(savedLine(wrapper).text()).toBe('Saved')
    expect(titleInput(wrapper).element.value).toBe('Shopping')
  })

  it('keeps the form on screen while it saves and while the note reads again', async () => {
    const wrapper = await mountNote()
    const input = titleInput(wrapper).element
    let land!: () => void
    patch.mockImplementationOnce((edit: Edit) => new Promise((resolve) => {
      land = () => resolve({ ...stored, ...edit })
    }))

    await titleInput(wrapper).setValue('Shopping')
    await form(wrapper).trigger('submit')
    await until(() => {
      expect(patch).toHaveBeenCalled()
      expect(form(wrapper).get('button[type="submit"]').attributes('disabled')).toBeDefined()
    })
    expect(wrapper.text()).not.toContain('Loading the note…')

    // The refetch the save asks for answers slowly too: the form must not
    // give way to the loading line while it is out.
    let answer!: () => void
    read.mockImplementationOnce(() => new Promise((resolve) => {
      answer = () => resolve({ ...stored, title: 'Shopping' })
    }))
    land()
    await until(() => expect(read).toHaveBeenCalledTimes(2))
    expect(wrapper.text()).not.toContain('Loading the note…')
    expect(titleInput(wrapper).element).toBe(input)

    answer()
    await until(() => expect(savedLine(wrapper).exists()).toBe(true))
    expect(titleInput(wrapper).element).toBe(input)
    expect(savedLine(wrapper).text()).toBe('Saved')
  })

  it('puts a refused field\'s sentence under it, keeps what was typed and says nothing was saved', async () => {
    const wrapper = await mountNote()
    patch.mockImplementation(() => {
      throw fieldRefusal('title', 'A note needs a title.')
    })

    await titleInput(wrapper).setValue('')
    await bodyInput(wrapper).setValue('Eggs and milk.')
    await form(wrapper).trigger('submit')
    await until(() => expect(underField(wrapper, 'note-title')).toContain('A note needs a title.'))

    expect(underField(wrapper, 'note-body')).not.toContain('A note needs a title.')
    expect(bodyInput(wrapper).element.value).toBe('Eggs and milk.')
    expect(savedLine(wrapper).exists()).toBe(false)
    expect(form(wrapper).find('[role="alert"]').exists()).toBe(false)
    expect(logFailure).toHaveBeenCalledWith('useUpdateNote', expect.anything())
  })

  it('says a save that failed on the server failed, without blaming a field', async () => {
    const wrapper = await mountNote()
    patch.mockImplementation(() => {
      throw refusal(500, ErrorCode.INTERNAL, 'Server Error')
    })

    await form(wrapper).trigger('submit')
    await until(() => expect(form(wrapper).find('[role="alert"]').exists()).toBe(true))

    expect(form(wrapper).get('[role="alert"]').text()).toBe(GENERIC_FAILURE)
    expect(titleInput(wrapper).element.value).toBe('Groceries')
  })
})

describe('the note page', () => {
  it('says the note no longer exists when the read answers NOT_FOUND, and shows no form', async () => {
    read.mockImplementation(() => {
      throw refusal(404, ErrorCode.NOT_FOUND, 'Note not found')
    })
    const wrapper = await mountNote()

    expect(wrapper.get('[role="status"] h1').text()).toBe('This note no longer exists')
    expect(wrapper.find('form').exists()).toBe(false)
  })
})
