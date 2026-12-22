import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { API_FETCH_HOME, assertNoGlobalFetch } from '../global-fetch-guard.js'
import { checkLineRegister } from '../line-scan-guard.js'
import {
  assertWireTypeBoundary,
  collectServerTypeImports,
  collectWireCalls,
  findServerTypeImports,
  findWireCalls,
  isDomainTypesFile,
  isServerTypeImportScanned,
  isWireTypeBoundaryScanned,
  WIRE_CALL_REGISTER,
  WIRE_SERVER_TYPE_REGISTER,
} from '../wire-type-boundary-guard.js'
import { listRepoFiles, useFixtureRepo } from './line-scan-fixtures.js'

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

describe('findWireCalls', () => {
  it('finds each generic the rule names, by line', () => {
    const source = [
      `$fetch<ProofComment>(\`/api/proofs/\${id}/comments\`)`,
      `return useQuery<GetProfileStatsResponse>({ url: '/api/me/stats' })`,
      `useLazyFetch<A, B>({ url })`,
      `useMutation<[string], X>(fn, opts)`,
      `useLazyAsyncData<ServerRecapPhoto, RecapPhoto>({`,
    ].join('\n')

    expect(findWireCalls(source)).toEqual([
      { line: 1, token: '$fetch<' },
      { line: 2, token: 'useQuery<' },
      { line: 3, token: 'useLazyFetch<' },
      { line: 4, token: 'useMutation<' },
      { line: 5, token: 'useLazyAsyncData<' },
    ])
  })

  it('finds Nuxt\'s own fetchers and the paginated factory too', () => {
    const source = [
      `const a = useFetch<Thing>('/api/thing')`,
      `const b = useAsyncData<Thing>('k', () => x)`,
      `const c = await $fetch.raw<Thing>('/api/thing')`,
      `usePaginatedQuery<A>(url)`,
      `useLazyAsyncData<A, B, C>(opts)`,
    ].join('\n')

    expect(findWireCalls(source).map(hit => hit.token)).toEqual([
      'useFetch<',
      'useAsyncData<',
      '$fetch.raw<',
      'usePaginatedQuery<',
      'useLazyAsyncData<',
    ])
  })

  it('finds an annotated transform, whatever its parameter is called', () => {
    expect(findWireCalls(`    transform: (raw: ListGroupInvitesResponse) => raw.map(toGroupInvite),`))
      .toEqual([{ line: 1, token: 'transform: (raw:' }])
    expect(findWireCalls(`transform:(item : X) => item`)).toEqual([{ line: 1, token: 'transform: (item:' }])
  })

  it('finds a raw fetch', () => {
    const source = [
      `response = await fetch(presign.uploadUrl, { method: 'PUT' })`,
      `const originalFetch = window.fetch.bind(window)`,
      `globalThis.fetch = wrapped`,
    ].join('\n')

    expect(findWireCalls(source)).toEqual([
      { line: 1, token: 'fetch(' },
      { line: 2, token: 'window.fetch' },
      { line: 3, token: 'globalThis.fetch' },
    ])
  })

  it('leaves a bare call, a named mapper and names that only contain a fetcher alone', () => {
    const source = [
      `$fetch(\`/api/groups/\${groupId}\`, { method: 'PATCH', body }).then(toUpdatedGroup)`,
      `useQuery({ url: '/api/me', key: meKey, transform: toMe, label: 'useFetchMe' })`,
      `transform: toGroupInvites,`,
      `const { refetch } = thing; refetch()`,
      `api.fetch(url)`,
      `const originalFetch = x; originalFetch(url)`,
      `myUseQuery<T>()`,
      `type F = Parameters<typeof fetch>`,
    ].join('\n')

    expect(findWireCalls(source)).toEqual([])
  })
})

describe('findServerTypeImports', () => {
  it('finds each spelling of the path into server/types', () => {
    const source = [
      `import type { DeleteProofResponse } from '~~/server/types/proofs/delete'`,
      `import type { X } from "@@/server/types/x"`,
      `import type { PaginatedResponse } from '../../server/types/pagination'`,
    ].join('\n')

    expect(findServerTypeImports(source)).toEqual([
      { line: 1, token: '~~/server/types' },
      { line: 2, token: '@@/server/types' },
      { line: 3, token: '../../server/types' },
    ])
  })

  it('leaves the rest of the server, shared and the UI layer alone', () => {
    const source = [
      `import { GroupMemberRole } from '~~/shared/group-member-role'`,
      `import type { GroupMember } from '~~/layers/ui/app/utils/types'`,
      `import { toGroupMember } from '~/composables/groups/types'`,
      `import type { authClient } from '~/composables/auth.client'`,
    ].join('\n')

    expect(findServerTypeImports(source)).toEqual([])
  })
})

describe('scope', () => {
  it('reads the client\'s source under app/ and layers/', () => {
    expect(isWireTypeBoundaryScanned('app/composables/groups/useCreateGroupInvite.ts')).toBe(true)
    expect(isWireTypeBoundaryScanned('app/pages/unsubscribe.vue')).toBe(true)
    expect(isWireTypeBoundaryScanned('layers/ui/app/composables/useImageUploader.ts')).toBe(true)
  })

  it('leaves specs, stories, the server and other files alone', () => {
    expect(isWireTypeBoundaryScanned('app/composables/groups/useCreateGroupInvite.test.ts')).toBe(false)
    expect(isWireTypeBoundaryScanned('app/x.spec.ts')).toBe(false)
    expect(isWireTypeBoundaryScanned('layers/ui/app/components/App/X/UIAppX.stories.ts')).toBe(false)
    expect(isWireTypeBoundaryScanned('server/routes/api/groups/[id].get.ts')).toBe(false)
    expect(isWireTypeBoundaryScanned('test/nuxt/x.test.ts')).toBe(false)
    expect(isWireTypeBoundaryScanned('app/spa-loading-template.html')).toBe(false)
  })

  it('lets a domain\'s types.ts, and only that file, import a server type', () => {
    expect(isDomainTypesFile('app/composables/groups/types.ts')).toBe(true)
    expect(isServerTypeImportScanned('app/composables/groups/types.ts')).toBe(false)

    expect(isDomainTypesFile('app/composables/groups/types.test.ts')).toBe(false)
    expect(isDomainTypesFile('app/composables/types.ts')).toBe(false)
    expect(isDomainTypesFile('layers/ui/app/utils/types.ts')).toBe(false)
    expect(isServerTypeImportScanned('layers/ui/app/utils/types.ts')).toBe(true)
    expect(isServerTypeImportScanned('app/composables/groups/useFetchGroupInvites.ts')).toBe(true)
  })
})

describe('assertWireTypeBoundary', () => {
  const repo = useFixtureRepo()
  const none = { calls: [], serverTypes: [] }

  it('throws on a generic, naming the site and the mapper to write instead', () => {
    repo.write('app/composables/x/useX.ts', `export function useX() {\n  return useMutation(() => $fetch<X>('/api/x'), opts)\n}`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/x/useX.ts'], none))
      .toThrow(/instead of taken from the route:[\s\S]*app\/composables\/x\/useX\.ts:2 — \$fetch<[\s\S]*types\.ts/)
  })

  it('throws on a server type imported outside types.ts, and not inside it', () => {
    repo.write('app/composables/x/useX.ts', `import type { X } from '~~/server/types/x'`)
    repo.write('app/composables/x/types.ts', `import type { X } from '~~/server/types/x'`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/x/useX.ts'], none))
      .toThrow(/outside a domain's types\.ts:[\s\S]*app\/composables\/x\/useX\.ts:1 — ~~\/server\/types/)
    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/x/types.ts'], none)).not.toThrow()
  })

  it('names both rules\' sites in one message', () => {
    repo.write('app/composables/x/useX.ts', `import type { X } from '~~/server/types/x'\nuseQuery<X>({ url })`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/x/useX.ts'], none))
      .toThrow(/useX\.ts:2 — useQuery<[\s\S]*useX\.ts:1 — ~~\/server\/types/)
  })

  it('passes the sites each register names', () => {
    repo.write('app/composables/useQuery.ts', `export function useQuery<TRaw>() {}\nawait $fetch<TRaw>(url)`)
    repo.write('app/composables/y/useY.ts', `useLazyAsyncData<A, B>({})`)
    repo.write('app/composables/usePaginatedQuery.ts', `import type { P } from '../../server/types/pagination'`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/useQuery.ts', 'app/composables/y/useY.ts', 'app/composables/usePaginatedQuery.ts'], {
      calls: [
        { file: 'app/composables/useQuery.ts', reason: 'A factory.' },
        { file: 'app/composables/y/useY.ts', tokens: ['useLazyAsyncData<'], reason: 'Kept on purpose.' },
      ],
      serverTypes: [{ file: 'app/composables/usePaginatedQuery.ts', reason: 'The envelope.' }],
    })).not.toThrow()
  })

  it('fails a token entry that does not cover another token in its file', () => {
    repo.write('app/composables/y/useY.ts', `useLazyAsyncData<A, B>({})\n$fetch<A>(url)`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/y/useY.ts'], {
      calls: [{ file: 'app/composables/y/useY.ts', tokens: ['useLazyAsyncData<'], reason: 'Kept on purpose.' }],
      serverTypes: [],
    })).toThrow(/useY\.ts:2 — \$fetch</)
  })

  it('fails an entry whose site is gone, in either register', () => {
    repo.write('app/composables/y/useY.ts', `useQuery({ url, transform: toY })`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/y/useY.ts'], {
      calls: [{ file: 'app/composables/y/useY.ts', tokens: ['useLazyAsyncData<'], reason: 'Kept on purpose.' }],
      serverTypes: [],
    })).toThrow(/no such site left in its file[\s\S]*useY\.ts — useLazyAsyncData</)
    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/y/useY.ts'], {
      calls: [],
      serverTypes: [{ file: 'app/composables/y/useY.ts', reason: 'Gone.' }],
    })).toThrow(/no server import left in its file[\s\S]*useY\.ts/)
  })

  it('fails an entry with no reason', () => {
    repo.write('app/composables/useQuery.ts', `export function useQuery<TRaw>() {}`)

    expect(() => assertWireTypeBoundary(repo.dir(), ['app/composables/useQuery.ts'], {
      calls: [{ file: 'app/composables/useQuery.ts', reason: ' ' }],
      serverTypes: [],
    })).toThrow(/no reason/)
  })

  it('fails a $fetch generic in the wrapper module, which the global-fetch guard exempts', () => {
    repo.write(API_FETCH_HOME, `const answer = await $fetch<Thing>(url)`)

    expect(() => assertNoGlobalFetch(repo.dir(), [API_FETCH_HOME], [])).not.toThrow()
    expect(() => assertWireTypeBoundary(repo.dir(), [API_FETCH_HOME], none))
      .toThrow(/api-fetch\.ts:1 — \$fetch</)
  })

  it('finds no unregistered site, and no stale entry, in the real tree', () => {
    const files = listRepoFiles(repoRoot, ['app', 'layers'])

    expect(checkLineRegister(collectWireCalls(repoRoot, files), WIRE_CALL_REGISTER))
      .toEqual({ unregistered: [], stale: [] })
    expect(checkLineRegister(collectServerTypeImports(repoRoot, files), WIRE_SERVER_TYPE_REGISTER))
      .toEqual({ unregistered: [], stale: [] })
  })

  it('fails the note\'s detail read once it claims its answer with a generic', () => {
    const file = 'app/composables/notes/useFetchNoteDetail.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain('useQuery({')
    repo.write(file, real.replace('useQuery({', 'useQuery<NoteResponse>({'))
    expect(() => assertWireTypeBoundary(repo.dir(), [file])).toThrow(/useFetchNoteDetail\.ts:\d+ — useQuery</)
  })

  it('fails the note\'s create once it imports its server type itself', () => {
    const file = 'app/composables/notes/useCreateNote.ts'
    const real = fs.readFileSync(path.join(repoRoot, file), 'utf8')
    expect(real).toContain(`from './types'`)
    repo.write(file, real.replace(`import type { CreateNoteInput } from './types'`, `import type { CreateNoteInput } from '~~/server/types/notes/create'`))
    expect(() => assertWireTypeBoundary(repo.dir(), [file])).toThrow(/useCreateNote\.ts:\d+ — ~~\/server\/types/)
  })
})
