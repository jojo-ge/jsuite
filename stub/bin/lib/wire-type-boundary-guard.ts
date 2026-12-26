import type { LineHit, LineRegisterEntry } from './line-scan-guard.js'
import { defineLineGuard } from './line-scan-guard.js'
import type { CheckGuard } from './guard-registry.js'

/**
 * The client's types for a response come from the route, not from the caller
 * (nuxt-data-composables, "no explicit generics"). `defineApiHandler`
 * returns the handler's own `Promise<…Response>`, so Nitro's generated route
 * types carry each answer to `apiFetch` and `useFetch` with no generic. The one
 * place a server type is imported on the client is the domain's mapper, in
 * `app/composables/<domain>/types.ts`.
 *
 * What the types check, and what they do not. The mapper's parameter is
 * checked against the route only where the path reaches the fetch inline: a
 * mutation's `apiFetch` with a literal or template-literal path, a
 * `useQuery` read whose `url` is a literal or a getter returning a template
 * literal (`ReadAnswer` in `app/composables/useQuery.ts`), and a list read
 * (`usePaginatedQuery`) whose `url` is written the same way: its item mapper
 * takes the items of the route's page (`ReadPageItem` in
 * `app/composables/usePaginatedQuery.ts`). In each case the path must match
 * a route with that method. A url typed `string` and a path no GET route
 * matches reach no route type: there the
 * mapper is the only place the server type is named, and nothing compares it
 * with the route. A generic written at a call site replaces the route's type with the
 * caller's claim, and nothing compares the two either: ofetch trusts it, and
 * the factories infer from it.
 *
 * Two rules, one register each.
 *
 * **What the call rule counts.** In a `.ts` or `.vue` file under `app/` or
 * `layers/`, specs and stories excluded:
 * - an explicit generic on a fetch or a data factory: `apiFetch<`, `$fetch<`, `$fetch.raw<`,
 *   `useFetch<`, `useLazyFetch<`, `useAsyncData<`, `useLazyAsyncData<`,
 *   `useQuery<`, `useMutation<` and `usePaginatedQuery<`;
 * - an annotated `transform` parameter (`transform: (raw: X) =>`): the mapper
 *   lives in `types.ts`, and the call names it;
 * - a raw `fetch(`, `window.fetch` or `globalThis.fetch`, which skips the api
 *   transport (`app/utils/api-fetch.ts`) and its route types alike.
 *
 * **What the import rule counts.** Under the same roots, an import path into
 * `server/types` — `~~/server/types`, `@@/server/types` or a relative
 * `../server/types` — anywhere but a domain's `app/composables/<domain>/types.ts`.
 *
 * **What it cannot see.** A generic on a line of its own after the name, a
 * fetch reached through an alias (`const get = apiFetch`), a `.then` callback
 * annotated with a server type imported through a `types.ts` re-export, and a
 * server type restated by hand (a twin; `layers/ui/app/utils/types.ts` holds
 * those on purpose, ADR-0004).
 *
 * **The registers.** A data factory is generic by nature, so its entry covers
 * its whole file; a call site never writes a generic. A raw fetch
 * kept on purpose is an entry with its reason. An entry whose site is gone
 * fails too.
 *
 * The walk and the message live in `bin/lib/line-scan-guard.ts`.
 */

const ROOTS = ['app/', 'layers/']

/** Pure. The client's source: `.ts` and `.vue` under the roots, specs and stories excluded. */
export function isWireTypeBoundaryScanned(file: string): boolean {
  return ROOTS.some(root => file.startsWith(root))
    && /\.(?:ts|vue)$/.test(file)
    && !/\.(?:test|spec|stories)\.ts$/.test(file)
}

/** Pure. A domain's mapper module, the one file a server type may be imported into. */
export function isDomainTypesFile(file: string): boolean {
  return /^app\/composables\/[^/]+\/types\.ts$/.test(file)
}

const FACTORY_REASON = 'A data factory: generic over the caller\'s url or thunk, and its mapper. A read factory resolves '
  + 'the route from a url written inline that matches a GET route: ReadAnswer for useQuery, ReadPageItem for '
  + 'usePaginatedQuery. Its callers pass the mapper and write no generic.'

export const WIRE_CALL_REGISTER: readonly LineRegisterEntry[] = [
  { file: 'app/composables/useQuery.ts', reason: FACTORY_REASON },
  { file: 'app/composables/useMutation.ts', reason: FACTORY_REASON },
  { file: 'app/composables/usePaginatedQuery.ts', reason: FACTORY_REASON },
]

export const WIRE_SERVER_TYPE_REGISTER: readonly LineRegisterEntry[] = [
  {
    file: 'app/composables/usePaginatedQuery.ts',
    reason: 'A data factory: it unwraps the `PaginatedResponse` envelope every paginated route answers, which '
      + 'belongs to no one domain\'s types.ts.',
  },
]

/**
 * `$fetch` and `$fetch.raw` overlap with `global-fetch-guard.ts`, which fails
 * every bare `$fetch` under the same roots (ADR-0015). They stay on
 * purpose: that guard exempts the wrapper module
 * (`API_FETCH_HOME`, `app/utils/api-fetch.ts`), and this one does not, so a
 * generic on `$fetch` written there fails only here. Everywhere else both
 * guards name the same site.
 */
const FETCHERS = [
  'apiFetch',
  '\\$fetch',
  '\\$fetch\\.raw',
  'useFetch',
  'useLazyFetch',
  'useAsyncData',
  'useLazyAsyncData',
  'useQuery',
  'useMutation',
  'usePaginatedQuery',
].join('|')

/**
 * The token is the shape as the register spells it: `apiFetch<`, `transform: (raw:`,
 * `fetch(` or `window.fetch`. A name glued to a longer one (`refetch(`,
 * `myUseQuery<`) or a member (`api.fetch(`) is not a match.
 */
const CALL_PATTERN = new RegExp([
  `(?<![\\w$.])((?:${FETCHERS})<)`,
  `\\btransform:\\s*\\(\\s*(\\w+)\\s*:`,
  `\\b((?:window|globalThis)\\.fetch)\\b`,
  `(?<![\\w$.])(fetch\\()`,
].join('|'), 'g')

/** The token is the path's root as written: `~~/server/types`, `../../server/types`. */
const SERVER_TYPE_PATTERN = /['"]((?:~~\/|@@\/|(?:\.\.\/)+)server\/types)(?=[/'"])/g

/**
 * `CALL_PATTERN` has one group per shape, and a line pattern's token is its
 * first group, so this `find` folds the match to whichever group it filled.
 * An annotated transform's token is spelled one way whatever its spacing:
 * `transform: (raw:`.
 */
function findCalls(source: string): LineHit[] {
  const hits: LineHit[] = []
  source.split('\n').forEach((text, i) => {
    for (const match of text.matchAll(CALL_PATTERN)) {
      const [, generic, transformParam, globalFetch, bareFetch] = match
      const token = transformParam !== undefined
        ? `transform: (${transformParam}:`
        : generic ?? globalFetch ?? bareFetch ?? match[0]
      hits.push({ line: i + 1, token })
    }
  })
  return hits
}

const callGuard = defineLineGuard({
  scope: isWireTypeBoundaryScanned,
  find: findCalls,
  title: 'A response type claimed at the call site instead of taken from the route',
  instead: 'Write the call bare and map through the domain\'s types.ts: `apiFetch(url, opts).then(toThing)` in a '
    + 'mutation, `transform: toThing` in a read. defineApiHandler types each route\'s answer, so the mapper\'s '
    + 'parameter is checked against the route. A raw fetch goes through `apiFetch`. A site that must stay is a '
    + 'WIRE_CALL_REGISTER entry in bin/lib/wire-type-boundary-guard.ts, with its reason.',
  register: {
    entries: WIRE_CALL_REGISTER,
    staleTitle: 'Wire-call register entry with no such site left in its file (remove it from WIRE_CALL_REGISTER)',
  },
})

const serverTypeGuard = defineLineGuard({
  scope: file => isWireTypeBoundaryScanned(file) && !isDomainTypesFile(file),
  pattern: SERVER_TYPE_PATTERN,
  title: 'A server type imported outside a domain\'s types.ts',
  instead: 'Import it in app/composables/<domain>/types.ts, beside the mapper that takes it, and import the '
    + 'mapper or the app type from there. A file that must import it itself is a WIRE_SERVER_TYPE_REGISTER entry '
    + 'in bin/lib/wire-type-boundary-guard.ts, with its reason.',
  register: {
    entries: WIRE_SERVER_TYPE_REGISTER,
    staleTitle: 'Wire server-type register entry with no server import left in its file (remove it from WIRE_SERVER_TYPE_REGISTER)',
  },
})

export const findWireCalls = callGuard.find
export const collectWireCalls = callGuard.collect
export const findServerTypeImports = serverTypeGuard.find
export const isServerTypeImportScanned = serverTypeGuard.isScanned
export const collectServerTypeImports = serverTypeGuard.collect

/**
 * Impure edge for `bin/check`: both rules, one message. Throws naming every
 * unregistered site and every stale or unexplained entry of either register.
 */
export function assertWireTypeBoundary(
  repoRoot: string,
  trackedFiles: readonly string[],
  registers: { calls?: readonly LineRegisterEntry[], serverTypes?: readonly LineRegisterEntry[] } = {},
): void {
  const failures: string[] = []
  for (const run of [
    () => callGuard.assert(repoRoot, trackedFiles, registers.calls ?? WIRE_CALL_REGISTER),
    () => serverTypeGuard.assert(repoRoot, trackedFiles, registers.serverTypes ?? WIRE_SERVER_TYPE_REGISTER),
  ]) {
    try {
      run()
    }
    catch (err) {
      failures.push(err instanceof Error ? err.message : String(err))
    }
  }
  if (failures.length > 0)
    throw new Error(failures.join('\n\n'))
}

/** This guard's entry in `bin/check`, which finds it by its file name: bin/lib/guard-registry.ts. */
export const checkGuard: CheckGuard = {
  name: 'Wire-type boundary',
  run: ({ repoRoot, tracked }) => assertWireTypeBoundary(repoRoot, tracked),
}
