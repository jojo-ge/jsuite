// The first notification diff after a restart compares the save with the file
// on disk (previousNotifyStore, server/utils/store.ts): it must read a run's
// wait there exactly as it reads it off the store, or tells it again.
import { describe, expect, it, vi } from 'vitest'
import { newAutoLoop } from '../app/utils/autoLoop'
import { noticeSnapshot, storeEvents } from '../app/utils/notifications'
import type { NotifyStore } from '../server/utils/notify'
import type { Project, Ticket } from '../server/utils/store'

let readPrevious: () => NotifyStore
vi.mock('../server/utils/notify', async (actual) => ({
  ...(await actual<object>()),
  notifyStoreSave: (_store: NotifyStore, previous: () => NotifyStore) => { readPrevious = previous },
}))

const AT = '2026-12-30T10:00:00.000Z'

describe('the store as the file on disk has it', () => {
  // The step took T-5 in for the HITL ticket T-8, which holds T-9; T-5 has since become nothing this run can start.
  it.each([
    ['gone to the share peer', { owner: 'importer' }],
    ['on its way there', { transfer: 'pending' }],
    ['claimed by hand', { assignee: 'Sam' }],
  ])('holds a standing wait past a ticket %s, so a restart does not tell it again (TICK-2161)', async (_, theirs) => {
    const { loadStore, saveStore } = await import('../server/utils/store')
    const store = loadStore()
    const auto = { ...newAutoLoop(AT), enabled: true, phase: 'implementing' as const, tickets: ['T-8', 'T-5'], takenIn: { 'T-5': ['T-8'] } }
    store.projects = [{ id: 'p', key: 'PROJ-1', title: 'Shared', mode: 'standard', repo: '/r', share: { key: 's', side: 'creator', peerName: 'Sam' }, auto, createdAt: AT, updatedAt: AT } as unknown as Project]
    const row = (key: string, patch: object) => ({ id: key, key, title: key, projectId: 'p', status: 'todo', labels: ['afk'], blockedBy: [], owner: 'creator', createdAt: AT, updatedAt: AT, ...patch }) as unknown as Ticket
    store.tickets = [row('T-5', theirs), row('T-8', { labels: ['hitl'], blockedBy: ['T-5'] }), row('T-9', { blockedBy: ['T-8'] })]
    saveStore(store)

    const previous = readPrevious()
    const before = noticeSnapshot(previous.projects, previous.tickets)
    const now = loadStore()
    expect(before.projects[0]!.wait).toEqual(['T-8'])
    expect(storeEvents(before, noticeSnapshot(now.projects, now.tickets))).toEqual([])
  })
})
