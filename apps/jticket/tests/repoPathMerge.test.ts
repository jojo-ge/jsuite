import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DATA_FILE, findKnownRepo, loadStore } from '../server/utils/store'

// TICK-873: a store written before repo paths were canonicalised remembers
// one codebase twice (`/x/shop/` and `/x/shop`). Loading it keeps one entry,
// holding the settings stored on either — so a guide or fleet record kept on
// the second is still found.

describe('loading a store that remembers one codebase twice', () => {
  it('folds the entries into one, keeping the fields from either', () => {
    const guide = { body: 'make worktrees like so', root: '/x/shop', sources: [], author: 'claude', updatedAt: '2026-01-01T00:00:00.000Z' }
    const fleet = { state: ['node', 'fleet.mjs'], run: [], notes: '', sources: [], verified: true, author: 'claude', updatedAt: '2026-01-01T00:00:00.000Z' }
    writeFileSync(DATA_FILE, JSON.stringify({
      projects: [], tickets: [], docs: [], prs: [], graphs: [],
      repos: [
        { path: '/x/shop/', slug: '', defaultBranch: 'main', lastUsedAt: '2026-01-01T00:00:00.000Z', prompts: { merge: 'land them' } },
        { path: '/x/shop', slug: 'acme/shop', defaultBranch: '', lastUsedAt: '2026-02-01T00:00:00.000Z', prompts: { merge: 'other', retro: 'look back' }, worktreeGuide: guide, fleet, verifyCeiling: 'light' },
        { path: '/x/other', slug: 'acme/other', defaultBranch: 'main', lastUsedAt: '' },
      ],
    }))

    const store = loadStore()
    expect(store.repos.map((r) => r.path)).toEqual(['/x/shop', '/x/other'])
    const shop = findKnownRepo(store, '/x/shop/')!
    expect(shop.slug).toBe('acme/shop')
    expect(shop.defaultBranch).toBe('main')
    expect(shop.lastUsedAt).toBe('2026-02-01T00:00:00.000Z')
    expect(shop.prompts).toEqual({ merge: 'land them', retro: 'look back' })
    expect(shop.worktreeGuide?.body).toBe('make worktrees like so')
    expect(shop.fleet?.state).toEqual(['node', 'fleet.mjs'])
    expect(shop.verifyCeiling).toBe('light')
  })
})
