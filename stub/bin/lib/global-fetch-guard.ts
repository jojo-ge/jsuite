import type { LineHit, LineRegisterEntry } from './line-scan-guard.js'
import { defineLineGuard } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * App code calls the API through `apiFetch` (`app/utils/api-fetch.ts`), and the
 * global `$fetch` is Nuxt's own (ADR-0015). From Nuxt 4.5 a bare `$fetch` is
 * an auto-import from `#build/fetch`, bound before any plugin runs, so a
 * plugin that wraps the global wraps nothing: the call goes out without the
 * headers and hooks the api instance adds, and nothing says so.
 *
 * **What counts.** In a `.ts` or `.vue` file under `app/` or `layers/`, specs,
 * stories and comments included:
 * - a bare `$fetch` (a call, a read, a generic);
 * - `globalThis.$fetch` or `window.$fetch`;
 * - a `vi.stubGlobal('$fetch'`: a spec stubs `apiFetch` with `stubApiFetch(mock)`
 *   (`test/nuxt/stub-api-fetch.ts`), which the nuxt project's setup puts back
 *   after each test;
 * - a `useFetch(` or `useLazyFetch(`: its default fetcher is the unwrapped
 *   global, so each one passes `$fetch: apiFetch` and is named in the register.
 *   A generic (`useFetch<Me>(`) or a space before the paren or the generic
 *   counts too, and reports as the plain `useFetch(` / `useLazyFetch(` token,
 *   so one register entry covers the call whatever its spelling.
 *
 * The wrapper module is the one built-in exemption: it builds the api instance
 * from the global.
 *
 * **The register** names each `useFetch` call kept on purpose, a data factory
 * that passes `$fetch: apiFetch`, with its reason.
 *
 * **Under `test/nuxt/`** only the `vi.stubGlobal('$fetch'` shape counts. A
 * spec that stubs the global before boot reaches `apiFetch` only if the plugin
 * happens to read the stub. A bare `$fetch` there passes: a
 * spec may call Nuxt's own fetcher to prove what reaches the wire. The helper
 * `test/nuxt/stub-api-fetch.ts` is exempt, and `test/setup/` is outside the scope.
 *
 * **What it cannot see.** An object key `$fetch:` is a name, not a read, so it
 * passes; that is how `useFetch` takes `apiFetch`, and the register entry for
 * the call is what puts the site in front of a reviewer. A ternary arm spelled
 * `$fetch :` passes for the same reason. A fetcher reached through an alias or
 * a computed key (`globalThis['$fetch']`) passes too.
 *
 * The walk and the message live in `bin/lib/line-scan-guard.ts`; this file
 * gives `defineLineGuard` a `find` of its own.
 */

/** The one module that may read the global: it builds the api instance from it. */
export const API_FETCH_HOME = 'app/utils/api-fetch.ts'

const ROOTS = ['app/', 'layers/']

/** Pure. `.ts` and `.vue` under the roots, specs and stories included, the wrapper module excluded. */
export function isGlobalFetchScanned(file: string): boolean {
  return ROOTS.some(root => file.startsWith(root))
    && /\.(?:ts|vue)$/.test(file)
    && file !== API_FETCH_HOME
}

export const GLOBAL_FETCH_REGISTER: readonly LineRegisterEntry[] = [
  {
    file: 'app/composables/useQuery.ts',
    tokens: ['useFetch('],
    reason: 'The read factory\'s one useFetch, which every useQuery read goes through. It passes '
      + '`$fetch: apiFetch`, so its reads go through the api instance.',
  },
  {
    file: 'app/composables/usePaginatedQuery.ts',
    tokens: ['useFetch('],
    reason: 'The paginated read factory\'s one useFetch, which every list read goes through. It passes '
      + '`$fetch: apiFetch`, so its pages go through the api instance.',
  },
]

/**
 * One alternative per shape, each with one group: the token is that group,
 * except the Nuxt fetchers, whose group holds the bare name and whose token
 * adds the `(`. A name glued to a longer one (`my$fetch`, `useFetchMe(`) or a
 * member (`api.$fetch`) is not a bare match.
 */
const PATTERN = new RegExp([
  `(vi\\.stubGlobal\\(\\s*['"\`]\\$fetch['"\`])`,
  `\\b((?:globalThis|window)\\.\\$fetch)\\b`,
  `(?<![\\w$.])(\\$fetch)\\b(?!\\s*:)`,
  `(?<![\\w$.])(useFetch|useLazyFetch)\\s*[<(]`,
].join('|'), 'g')

/** Folds each match to whichever group it filled; `vi.stubGlobal('$fetch'` is spelled one way. */
function findGlobalFetches(source: string): LineHit[] {
  const hits: LineHit[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(PATTERN)) {
      const [, stub, member, bare, nuxtFetch] = match
      const token = stub !== undefined
        ? 'vi.stubGlobal(\'$fetch\''
        : member ?? bare ?? (nuxtFetch !== undefined ? `${nuxtFetch}(` : match[0])
      hits.push({ line: i + 1, token })
    }
  })
  return hits
}

const appGuard = defineLineGuard({
  scope: isGlobalFetchScanned,
  find: findGlobalFetches,
  title: 'The global $fetch, or a Nuxt fetcher that defaults to it, outside app/utils/api-fetch.ts',
  instead: 'Call the API through apiFetch (auto-imported from app/utils/api-fetch.ts): `apiFetch(url, opts)` in '
    + 'place of `$fetch(url, opts)`. A spec stubs it with `stubApiFetch(mock)` from test/nuxt/stub-api-fetch.ts. '
    + 'A read goes through useQuery; a useFetch that must stay passes `$fetch: apiFetch` and is a '
    + 'GLOBAL_FETCH_REGISTER entry in bin/lib/global-fetch-guard.ts, with its reason (ADR-0015).',
  register: {
    entries: GLOBAL_FETCH_REGISTER,
    staleTitle: 'Global-fetch register entry with no such site left in its file (remove it from GLOBAL_FETCH_REGISTER)',
  },
})

export const {
  isScanned: isGlobalFetchGuardScanned,
  find: findGlobalFetchSites,
  collect: collectGlobalFetchSites,
} = appGuard

/** The helper a nuxt spec stubs `apiFetch` with: the one place a stub of the transport may live. */
export const STUB_HELPER = 'test/nuxt/stub-api-fetch.ts'

/** Pure. `.ts` under `test/nuxt/`, the stub helper excluded. */
export function isGlobalFetchStubScanned(file: string): boolean {
  return file.startsWith('test/nuxt/') && file.endsWith('.ts') && file !== STUB_HELPER
}

const STUB_PATTERN = /vi\.stubGlobal\(\s*['"`]\$fetch['"`]/g

/** Pure. Every `vi.stubGlobal('$fetch'`, by line, spelled one way. */
export function findGlobalFetchStubs(source: string): LineHit[] {
  const hits: LineHit[] = []
  source.split('\n').forEach((text, i) => {
    text.match(STUB_PATTERN)?.forEach(() => hits.push({ line: i + 1, token: 'vi.stubGlobal(\'$fetch\'' }))
  })
  return hits
}

const testStubGuard = defineLineGuard({
  scope: isGlobalFetchStubScanned,
  find: findGlobalFetchStubs,
  title: 'A nuxt spec that stubs the global $fetch',
  instead: 'Stub apiFetch per test instead: `beforeEach(() => { mock = stubApiFetch(vi.fn()) })` with '
    + 'stubApiFetch from test/nuxt/stub-api-fetch.ts. The plugin builds the api instance at boot, so a '
    + 'stubbed global reaches app code only by accident of boot order (ADR-0015).',
})

/**
 * Impure edge for `bin/check`: the app rule under `app/` and `layers/`, then the
 * stub rule under `test/nuxt/`. Throws one message naming every site of both.
 */
export function assertNoGlobalFetch(
  repoRoot: string,
  trackedFiles: readonly string[],
  entries: readonly LineRegisterEntry[] = GLOBAL_FETCH_REGISTER,
): void {
  const failures: string[] = []
  for (const run of [
    () => appGuard.assert(repoRoot, trackedFiles, entries),
    () => testStubGuard.assert(repoRoot, trackedFiles),
  ]) {
    try {
      run()
    }
    catch (error) {
      failures.push((error as Error).message)
    }
  }
  if (failures.length > 0)
    throw new Error(failures.join('\n\n'))
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Global fetch',
  run: ({ repoRoot, tracked }) => assertNoGlobalFetch(repoRoot, tracked),
}
