import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rawNote } from '~~/test/nuxt/notes'
import { stubApiFetch } from '~~/test/nuxt/stub-api-fetch'
import { noteKey, notesListKey } from './keys'
import { useCreateNote } from './useCreateNote'
import { useDeleteNote } from './useDeleteNote'
import { useUpdateNote } from './useUpdateNote'

// The three note writes: the request each sends, and the reads each names as
// dirtied (ADR-0002). A browser check cannot see those keys — the list is not
// mounted while the note page saves or deletes, and Nuxt refetches it when it
// mounts again — so this spec reads them off `refreshNuxtData`.

const { refreshNuxtData } = vi.hoisted(() => ({ refreshNuxtData: vi.fn() }))
mockNuxtImport('refreshNuxtData', () => refreshNuxtData)

// The `[label]` seam, mocked so a refused write logs into a spy, not the run's output.
const { logFailure } = vi.hoisted(() => ({ logFailure: vi.fn() }))
vi.mock('~/utils/log-failure', () => ({ logFailure }))

const RAW = rawNote(1, { title: 'Groceries', body: 'Eggs.' })
const NOTE = { id: 'n1', title: 'Groceries', body: 'Eggs.', updatedAt: RAW.updatedAt }

let api: ReturnType<typeof vi.fn>

beforeEach(() => {
  refreshNuxtData.mockReset().mockResolvedValue(undefined)
  logFailure.mockReset()
  api = stubApiFetch(vi.fn().mockResolvedValue(RAW))
})

describe('useCreateNote', () => {
  it('posts the note and answers it as the screens show it', async () => {
    const { execute } = useCreateNote()

    await expect(execute({ title: 'Groceries', body: 'Eggs.' })).resolves.toEqual(NOTE)
    expect(api).toHaveBeenCalledWith('/api/notes', { method: 'POST', body: { title: 'Groceries', body: 'Eggs.' } })
  })

  it('dirties the list, where the new note lands', async () => {
    await useCreateNote().execute({ title: 'Groceries', body: '' })

    expect(refreshNuxtData).toHaveBeenCalledExactlyOnceWith(notesListKey)
  })
})

describe('useUpdateNote', () => {
  it('patches the note by its id, one path segment however it is spelt', async () => {
    const { execute } = useUpdateNote()

    await expect(execute('a/b', { title: 'Groceries' })).resolves.toEqual(NOTE)
    expect(api).toHaveBeenCalledWith('/api/notes/a%2Fb', { method: 'PATCH', body: { title: 'Groceries' } })
  })

  it('dirties the note\'s own read and the list its card is on', async () => {
    await useUpdateNote().execute('n1', { body: 'Eggs and milk.' })

    expect(refreshNuxtData).toHaveBeenCalledExactlyOnceWith([noteKey('n1'), notesListKey])
  })

  it('dirties nothing when the edit is refused, and logs it under its own name', async () => {
    const refused = Object.assign(new Error('Refused'), { statusCode: 422 })
    api.mockRejectedValue(refused)

    await expect(useUpdateNote().execute('n1', { title: '' })).resolves.toBeNull()
    expect(refreshNuxtData).not.toHaveBeenCalled()
    expect(logFailure).toHaveBeenCalledWith('useUpdateNote', refused)
  })
})

describe('useDeleteNote', () => {
  it('deletes the note by its id and answers the id that is gone', async () => {
    api.mockResolvedValue({ id: 'a/b' })
    const { execute } = useDeleteNote()

    await expect(execute('a/b')).resolves.toBe('a/b')
    expect(api).toHaveBeenCalledWith('/api/notes/a%2Fb', { method: 'DELETE' })
  })

  it('dirties the list only, never the read of the note just deleted', async () => {
    api.mockResolvedValue({ id: 'n1' })
    await useDeleteNote().execute('n1')

    expect(refreshNuxtData).toHaveBeenCalledExactlyOnceWith(notesListKey)
  })
})
