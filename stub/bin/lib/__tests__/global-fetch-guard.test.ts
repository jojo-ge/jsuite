import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  API_FETCH_HOME,
  assertNoGlobalFetch,
  collectGlobalFetchSites,
  findGlobalFetchSites,
  findGlobalFetchStubs,
  GLOBAL_FETCH_REGISTER,
  isGlobalFetchScanned,
  isGlobalFetchStubScanned,
  STUB_HELPER,
} from '../global-fetch-guard.js'
import { checkLineRegister } from '../line-scan-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findGlobalFetchSites', () => {
  it('finds a bare call, a generic and a bare read, by line', () => {
    const source = [
      `return $fetch('/api/notes', { method: 'POST', body })`,
      `return $fetch<Thing>('/api/thing')`,
      `const get = $fetch`,
    ].join('\n')

    expect(findGlobalFetchSites(source)).toEqual([
      { line: 1, token: '$fetch' },
      { line: 2, token: '$fetch' },
      { line: 3, token: '$fetch' },
    ])
  })

  it('finds the global named through globalThis or window', () => {
    expect(findGlobalFetchSites(`globalThis.$fetch = api\nconst f = window.$fetch.create({})`).map(hit => hit.token))
      .toEqual(['globalThis.$fetch', 'window.$fetch'])
  })

  it('finds a spec that stubs the global, in any quote, as one token', () => {
    expect(findGlobalFetchSites(`vi.stubGlobal('$fetch', mock)\nvi.stubGlobal("$fetch", mock)`).map(hit => hit.token))
      .toEqual([`vi.stubGlobal('$fetch'`, `vi.stubGlobal('$fetch'`])
  })

  it('finds a useFetch and a useLazyFetch call', () => {
    expect(findGlobalFetchSites(`const a = useFetch(url, {})\nconst b = useLazyFetch('/api/x')`).map(hit => hit.token))
      .toEqual(['useFetch(', 'useLazyFetch('])
  })

  it('finds a generic useFetch and useLazyFetch, reported as the plain call token', () => {
    const source = [
      `const a = useFetch<Note>('/api/notes/1')`,
      `const b = useLazyFetch<Thing[]>('/api/things', {})`,
    ].join('\n')

    expect(findGlobalFetchSites(source)).toEqual([
      { line: 1, token: 'useFetch(' },
      { line: 2, token: 'useLazyFetch(' },
    ])
  })

  it('finds a useFetch and a useLazyFetch with a space before the paren or the generic', () => {
    const source = [
      `const a = useFetch ('/api/notes')`,
      `const b = useLazyFetch ('/x')`,
      `const c = useFetch <Note>('/api/notes/1')`,
    ].join('\n')

    expect(findGlobalFetchSites(source).map(hit => hit.token)).toEqual(['useFetch(', 'useLazyFetch(', 'useFetch('])
  })

  it('lets a register entry for useFetch( match a generic call in that file', () => {
    expect(checkLineRegister(
      [{ file: 'app/composables/useQuery.ts', line: 1, token: findGlobalFetchSites(`useFetch<T>(url, { $fetch: apiFetch })`)[0]!.token }],
      [{ file: 'app/composables/useQuery.ts', tokens: ['useFetch('], reason: 'The read factory.' }],
    )).toEqual({ unregistered: [], stale: [] })
  })

  it('finds a mention in a comment, since comments are read', () => {
    expect(findGlobalFetchSites(` * the \`$fetch\` wrapper`)).toEqual([{ line: 1, token: '$fetch' }])
  })

  it('passes apiFetch, an object key, a member and a longer name', () => {
    const source = [
      `return apiFetch('/api/notes', { method: 'POST' })`,
      `  $fetch: apiFetch as GlobalFetch,`,
      `const { $fetch } = nuxtApp`,
      `api.$fetch('/x')`,
      `my$fetch('/x')`,
      `useFetchNoteList()`,
      `const r = refetch()`,
    ].join('\n')

    expect(findGlobalFetchSites(source).map(hit => hit.token)).toEqual(['$fetch'])
    expect(findGlobalFetchSites(source)[0]!.line).toBe(3)
  })
})

describe('isGlobalFetchScanned', () => {
  it('reads .ts and .vue under app/ and layers/, specs and stories included', () => {
    expect(isGlobalFetchScanned('app/composables/notes/useCreateNote.ts')).toBe(true)
    expect(isGlobalFetchScanned('app/composables/notes/useCreateNote.test.ts')).toBe(true)
    expect(isGlobalFetchScanned('layers/ui/app/components/App/Notes/Card/UIAppNotesCard.stories.ts')).toBe(true)
    expect(isGlobalFetchScanned('app/pages/notes/[id].vue')).toBe(true)
  })

  it('skips the wrapper module, server code, tests outside the roots and other file types', () => {
    expect(isGlobalFetchScanned(API_FETCH_HOME)).toBe(false)
    expect(isGlobalFetchScanned('server/utils/api-handler.ts')).toBe(false)
    expect(isGlobalFetchScanned('test/nuxt/stub-api-fetch.ts')).toBe(false)
    expect(isGlobalFetchScanned('app/README.md')).toBe(false)
  })
})

describe('findGlobalFetchStubs', () => {
  it('finds a stub of the global, in any quote, as one token by line', () => {
    expect(findGlobalFetchStubs(`\nvi.stubGlobal('$fetch', mock)\nvi.stubGlobal("$fetch", mock)`)).toEqual([
      { line: 2, token: `vi.stubGlobal('$fetch'` },
      { line: 3, token: `vi.stubGlobal('$fetch'` },
    ])
  })

  it('passes a bare $fetch, a stubApiFetch and another stubbed global', () => {
    const source = [
      `await $fetch('/api/x')`,
      `mock = stubApiFetch(vi.fn())`,
      `vi.stubGlobal('fetch', mock)`,
    ].join('\n')

    expect(findGlobalFetchStubs(source)).toEqual([])
  })
})

describe('isGlobalFetchStubScanned', () => {
  it('reads .ts under test/nuxt/', () => {
    expect(isGlobalFetchStubScanned('test/nuxt/note-page.test.ts')).toBe(true)
  })

  it('skips the stub helper, test/setup/, other test folders and other roots', () => {
    expect(isGlobalFetchStubScanned(STUB_HELPER)).toBe(false)
    expect(isGlobalFetchStubScanned('test/setup/same-origin-fetch.ts')).toBe(false)
    expect(isGlobalFetchStubScanned('test/server/services/note.service.test.ts')).toBe(false)
    expect(isGlobalFetchStubScanned('app/composables/useX.test.ts')).toBe(false)
  })
})

describe('GLOBAL_FETCH_REGISTER', () => {
  it('names only the useQuery and usePaginatedQuery useFetch calls, each with a reason', () => {
    expect(GLOBAL_FETCH_REGISTER).toEqual([
      expect.objectContaining({ file: 'app/composables/useQuery.ts', tokens: ['useFetch('] }),
      expect.objectContaining({ file: 'app/composables/usePaginatedQuery.ts', tokens: ['useFetch('] }),
    ])
    for (const entry of GLOBAL_FETCH_REGISTER)
      expect(entry.reason.trim()).not.toBe('')
  })
})

describe('assertNoGlobalFetch', () => {
  const repo = useFixtureRepo()

  it('passes a tree that calls apiFetch and registers its useFetch', () => {
    repo.write('app/composables/useQuery.ts', `useFetch(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('app/composables/usePaginatedQuery.ts', `useFetch<Page>(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('app/composables/useX.ts', `return apiFetch('/api/x')\n`)
    repo.write(API_FETCH_HOME, `const root = globalThis.$fetch\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), [
      'app/composables/useQuery.ts',
      'app/composables/usePaginatedQuery.ts',
      'app/composables/useX.ts',
      API_FETCH_HOME,
    ])).not.toThrow()
  })

  it('fails an unregistered site by file and line, with the guidance', () => {
    repo.write('app/composables/useQuery.ts', `useFetch(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('app/composables/useX.test.ts', `\nvi.stubGlobal('$fetch', mock)\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), ['app/composables/useQuery.ts', 'app/composables/useX.test.ts']))
      .toThrow(/app\/composables\/useX\.test\.ts:2 — vi\.stubGlobal\('\$fetch'[\s\S]*stubApiFetch/)
  })

  it('fails a nuxt spec that stubs the global, and passes its bare $fetch', () => {
    repo.write('app/composables/useQuery.ts', `useFetch(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('test/nuxt/flow.test.ts', `await $fetch('/api/x')\nvi.stubGlobal('$fetch', mock)\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), ['app/composables/useQuery.ts', 'test/nuxt/flow.test.ts']))
      .toThrow(/A nuxt spec that stubs the global \$fetch:\n {2}test\/nuxt\/flow\.test\.ts:2 — vi\.stubGlobal\('\$fetch'[\s\S]*stubApiFetch/)
  })

  it('passes a nuxt spec that stubs apiFetch', () => {
    repo.write('app/composables/useQuery.ts', `useFetch(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('app/composables/usePaginatedQuery.ts', `useFetch<Page>(url, { $fetch: apiFetch as GlobalFetch })\n`)
    repo.write('test/nuxt/flow.test.ts', `beforeEach(() => { mock = stubApiFetch(vi.fn()) })\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), [
      'app/composables/useQuery.ts',
      'app/composables/usePaginatedQuery.ts',
      'test/nuxt/flow.test.ts',
    ])).not.toThrow()
  })

  it('fails a register entry whose site is gone', () => {
    repo.write('app/composables/useQuery.ts', `return apiFetch(url)\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), ['app/composables/useQuery.ts']))
      .toThrow(/Global-fetch register entry with no such site left[\s\S]*app\/composables\/useQuery\.ts — useFetch\(/)
  })

  it('fails an entry with no reason', () => {
    repo.write('app/composables/useQuery.ts', `useFetch(url)\n`)

    expect(() => assertNoGlobalFetch(repo.dir(), ['app/composables/useQuery.ts'], [
      { file: 'app/composables/useQuery.ts', tokens: ['useFetch('], reason: ' ' },
    ])).toThrow(/Register entry with no reason/)
  })
})

describe('the real tree', () => {
  it('has no unregistered site and no stale entry', () => {
    const found = collectGlobalFetchSites(repoRoot, listRepoFiles(repoRoot, ['app', 'layers']))
    expect(checkLineRegister(found, GLOBAL_FETCH_REGISTER)).toEqual({ unregistered: [], stale: [] })
  })

  it('has no nuxt spec that stubs the global', () => {
    expect(() => assertNoGlobalFetch(repoRoot, listRepoFiles(repoRoot, ['app', 'layers', 'test/nuxt']))).not.toThrow()
  })
})

describe('the note example', () => {
  const repo = useFixtureRepo()

  it('fails the note\'s delete once it calls the global $fetch', () => {
    const file = 'app/composables/notes/useDeleteNote.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(isGlobalFetchScanned(file)).toBe(true)
    expect(real).toContain('apiFetch(`/api/notes/')
    repo.write(file, real.replace('apiFetch(`/api/notes/', '$fetch(`/api/notes/'))
    expect(() => assertNoGlobalFetch(repo.dir(), [file], [])).toThrow(/useDeleteNote\.ts:\d+ — \$fetch/)
  })
})
